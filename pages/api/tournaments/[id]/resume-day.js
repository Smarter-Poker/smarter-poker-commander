/**
 * Day 2 Resume API
 * POST /api/commander/tournaments/[id]/resume-day
 *
 * The other half of bag-and-tag. Brings the bagged field back to the tables:
 *  1. Every 'bagged' entry is restored to 'seated' with the chip count that
 *     was recorded when they bagged (commander_tournaments.day_end_chip_counts,
 *     falling back to the copy stamped on the entry's metadata, then to the
 *     stack still on the row).
 *  2. A fresh RANDOM seat draw is run across the tables currently assigned to
 *     the tournament. Same balanced round-robin fill as seat-draw.js: the
 *     least-occupied table is offered first so no table starts short-handed,
 *     and the seat within a table is random.
 *  3. current_day is advanced and the tournament goes back to 'running'.
 *  4. Seat assignment cards are queued for the floor print station so a
 *     returning player can be told where to sit without the TD reading a list
 *     out loud.
 *
 * Body: { day?: number }  (default: current_day + 1)
 *
 * Refuses when there is nothing bagged, or when no table is assigned - the
 * bag-and-tag that closed the previous day RELEASED the tables back to the
 * room, so the floor has to assign them again before the field can sit down.
 */
import crypto from 'node:crypto';
import { seatMovePatch } from '../../../../src/lib/commander/seatMovePatch';
import { verifyDay2BagSealToken } from '../../../../src/lib/commander/physicalPresenceCrypto';
import { notifySeatTables } from '../../../../src/lib/commander/seatTableSync';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../src/lib/commander/serviceRequestReroute';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { secureShuffle } from '../../../../src/lib/commander/secureShuffle';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { logAction } from '../../../../src/lib/commander/audit';
import { enqueuePrintJob } from '../../../../src/lib/commander/printQueue';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { rowConflict, countCollisions } from '../../../../src/lib/commander/dbErrors';
import { issueTournamentTicket } from '../../../../src/lib/commander/tournamentTicketToken';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { resumedDayClockState } from '../../../../src/lib/commander/dayClock';
import { runInBatches } from '../../../../src/lib/commander/batchAsync';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/resume-day');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveBagSealSecret() {
  const raw = String(
    process.env.COMMANDER_PIN_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  ).trim();
  if (!raw) return '';
  return raw.length >= 16 ? raw : crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function isMissingBagSealColumnError(err) {
  if (!err) return false;
  const text = `${err.code || ''} ${err.message || ''}`;
  return /42703|PGRST204|column .* does not exist|could not find the .* column|unknown column/i.test(text);
}

function normalizeBagSealTokensInput(raw) {
  if (raw === undefined || raw === null) return null;
  const pairs = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        const parts = item.trim().split('.');
        pairs.push({ entryId: parts[1] || null, token: item.trim() });
      } else if (item && typeof item === 'object') {
        const tok = String(item.token || item.bag_seal_qr_token || '').trim();
        const eId = item.entry_id ? String(item.entry_id).trim() : (tok.split('.')[1] || null);
        pairs.push({ entryId: eId, token: tok });
      } else {
        pairs.push({ entryId: null, token: '' });
      }
    }
    return pairs;
  }
  if (typeof raw === 'object') {
    for (const [entryId, tokenVal] of Object.entries(raw)) {
      pairs.push({
        entryId: String(entryId).trim(),
        token: String(tokenVal ?? '').trim(),
      });
    }
    return pairs;
  }
  return [{ entryId: null, token: String(raw) }];
}

// Seat draws: cryptographic order, not the predictable built-in generator (2026-12-10, security leftovers).
const shuffle = secureShuffle;

/** day_end_chip_counts is stored keyed by entry_id, but older rows are arrays. */
function chipCountsByEntry(raw) {
  if (Array.isArray(raw)) {
    const out = {};
    for (const row of raw) {
      if (!row?.entry_id) continue;
      out[String(row.entry_id)] = row;
    }
    return out;
  }
  if (raw && typeof raw === 'object') return raw;
  return {};
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
    // (owner, manager, dual rate, floor). This route answered any staff session.
    if (denyNonDirector(res, staff)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { id: tournamentId } = req.query;
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' }
      });
    }

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, name, status, is_multi_day, total_days, current_day, flight_label, settings, buyin_amount, day_end_chip_counts')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.error('[resume-day] tournament read failed', {
        tournamentId, code: tErr.code, message: tErr.message, details: tErr.details
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read The Tournament' }
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // One shared check. This was one of three hand-written spellings, and
    // this one fell OPEN on a null or 0 venue_id.
    if (denyCrossVenue(res, staff, tournament)) return;

    if (!tournament.is_multi_day) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NOT_MULTI_DAY',
          message: 'This Is Not A Multi-Day Tournament. There Is No Day To Resume.'
        }
      });
    }
    if (['completed', 'cancelled'].includes(tournament.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: 'This Tournament Has Already Finished' }
      });
    }

    const currentDay = Number(tournament.current_day) || 1;
    const totalDays = Number(tournament.total_days) || null;
    const requestedDay = Number(req.body?.day);
    let targetDay = Number.isInteger(requestedDay) && requestedDay > 0
      ? requestedDay
      : currentDay + 1;
    if (totalDays && targetDay > totalDays) targetDay = totalDays;

    // ── Who is coming back ──
    let baggedEntries;
    try {
      try {
        ({ rows: baggedEntries } = await readAllPages(
          () => getSupabase()
            .from('commander_tournament_entries')
            .select('id, player_id, player_name, status, current_chips, bag_serial_number, bag_seal_hmac, metadata')
            .eq('tournament_id', tournamentId)
            .eq('status', 'bagged'),
          { maxRows: 50000 }
        ));
      } catch (wideErr) {
        if (!isMissingBagSealColumnError(wideErr)) throw wideErr;
        ({ rows: baggedEntries } = await readAllPages(
          () => getSupabase()
            .from('commander_tournament_entries')
            .select('id, player_id, player_name, status, current_chips, metadata')
            .eq('tournament_id', tournamentId)
            .eq('status', 'bagged'),
          { maxRows: 50000 }
        ));
      }
    } catch (eErr) {
      console.error('[resume-day] bagged entries read failed', {
        tournamentId, code: eErr.code, message: eErr.message, details: eErr.details
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Entries' }
      });
    }

    const returning = baggedEntries || [];
    if (returning.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NO_BAGGED_ENTRIES',
          message: 'No Bagged Players To Bring Back. Run End Day, Bag And Tag First.'
        }
      });
    }

    // ── P3-27: Verify Cryptographic Day-2 BAG1.<hmac> Tamper-Seal Tokens When Supplied ──
    const suppliedBagSeals = normalizeBagSealTokensInput(req.body?.bag_seal_tokens);
    const verifiedBagEntryIds = new Set();
    if (suppliedBagSeals !== null) {
      if (suppliedBagSeals.length === 0) {
        return res.status(409).json({
          success: false,
          code: 'BAG_SEAL_TAMPER_DETECTED',
          message: 'Chip Bag Seal Verification Failed',
          error: {
            code: 'BAG_SEAL_TAMPER_DETECTED',
            message: 'Chip Bag Seal Verification Failed',
          },
        });
      }
      const secret = resolveBagSealSecret();
      const storedForVerify = chipCountsByEntry(tournament.day_end_chip_counts);
      const returningById = new Map(returning.map((e) => [String(e.id), e]));

      for (const pair of suppliedBagSeals) {
        const entryRow = pair.entryId ? returningById.get(String(pair.entryId)) : null;
        if (!entryRow || !pair.token) {
          return res.status(409).json({
            success: false,
            code: 'BAG_SEAL_TAMPER_DETECTED',
            message: 'Chip Bag Seal Verification Failed',
            error: {
              code: 'BAG_SEAL_TAMPER_DETECTED',
              message: 'Chip Bag Seal Verification Failed',
              entry_id: pair.entryId || null,
            },
          });
        }

        const storedEntry = storedForVerify[String(entryRow.id)];
        const storedChipsNum = Number(storedEntry?.chips ?? storedEntry?.chip_count);
        const metaChipsNum = Number(entryRow.metadata?.bagged_chips);
        const liveChipsNum = Number(entryRow.current_chips);
        const expectedChips = Number.isFinite(storedChipsNum) && storedChipsNum > 0
          ? storedChipsNum
          : (Number.isFinite(metaChipsNum) && metaChipsNum > 0
            ? metaChipsNum
            : (Number.isFinite(liveChipsNum) && liveChipsNum > 0 ? liveChipsNum : null));

        const expectedBagSerial =
          storedEntry?.bag_serial_number ||
          entryRow.bag_serial_number ||
          entryRow.metadata?.bag_serial_number ||
          null;

        const verification = verifyDay2BagSealToken(pair.token, {
          tournamentId,
          expectedEntryId: String(entryRow.id),
          expectedChips,
          ...(expectedBagSerial ? { expectedBagSerial } : {}),
          secret,
        });

        const storedHmac = entryRow.bag_seal_hmac || entryRow.metadata?.bag_seal_hmac || null;
        const hmacMatchesStored = !storedHmac || verification.hmac === storedHmac;

        if (!verification.valid || !hmacMatchesStored) {
          return res.status(409).json({
            success: false,
            code: 'BAG_SEAL_TAMPER_DETECTED',
            message: 'Chip Bag Seal Verification Failed',
            error: {
              code: 'BAG_SEAL_TAMPER_DETECTED',
              message: 'Chip Bag Seal Verification Failed',
              reason: !verification.valid ? verification.reason : 'stored_hmac_mismatch',
              entry_id: String(entryRow.id),
            },
          });
        }

        verifiedBagEntryIds.add(String(entryRow.id));
      }
    }

    // ── Tables ──
    // Read commander_tables directly. bag-and-tag released them, so this is
    // the check that tells the floor to assign tables again.
    const { data: dbTables, error: tblErr } = await getSupabase()
      .from('commander_tables')
      .select('table_number, max_seats')
      .eq('venue_id', tournament.venue_id)
      .eq('tournament_id', tournamentId)
      .order('table_number', { ascending: true })
      .limit(200);

    if (tblErr) {
      console.error('[resume-day] tables read failed', {
        tournamentId, code: tblErr.code, message: tblErr.message, details: tblErr.details
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read The Tournament Tables' }
      });
    }

    const tables = (dbTables || []).map(t => ({
      table_number: t.table_number,
      max_seats: Math.min(12, Math.max(2, Number(t.max_seats) || 9))
    }));

    if (tables.length < 1) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NO_TABLES_ASSIGNED',
          message: 'No Tables Are Assigned To This Tournament. Closing The Previous Day Released Them Back To The Room. Assign Tables First, Then Resume.'
        }
      });
    }

    // ── Occupancy ──
    // Anyone already holding a seat (a re-entry seated this morning, or a
    // player the floor placed by hand) keeps it, exactly like seat-draw.js.
    // LIVE_SEAT_STATUSES mirrors uq_commander_entries_live_seat: a re-entry
    // registered this morning is 'registered' and holds a chair, so omitting
    // it made the resume draw hand that chair to somebody else.
    let liveSeated;
    try {
      ({ rows: liveSeated } = await readAllPages(
        () => getSupabase()
          .from('commander_tournament_entries')
          .select('id, table_number, seat_number, player_name')
          .eq('tournament_id', tournamentId)
          .in('status', LIVE_SEAT_STATUSES),
        { maxRows: 50000 }
      ));
    } catch (seatErr) {
      console.error('[resume-day] occupancy read failed', {
        tournamentId, code: seatErr.code, message: seatErr.message, details: seatErr.details
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Verify Open Seats' }
      });
    }

    const seated = (liveSeated || []).filter(e => e.table_number && e.seat_number);
    const occupied = new Set(seated.map(e => `${e.table_number}:${e.seat_number}`));

    const openSeats = [];
    for (const t of tables) {
      for (let s = 1; s <= t.max_seats; s++) {
        const key = `${t.table_number}:${s}`;
        if (!occupied.has(key)) openSeats.push({ table_number: t.table_number, seat_number: s });
      }
    }

    if (openSeats.length < returning.length) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NOT_ENOUGH_SEATS',
          message: `Only ${openSeats.length} Open Seats For ${returning.length} Returning Players. Assign More Tables And Retry.`
        }
      });
    }

    // ── Balanced random draw ──
    const seatsByTable = new Map();
    for (const seat of openSeats) {
      if (!seatsByTable.has(seat.table_number)) seatsByTable.set(seat.table_number, []);
      seatsByTable.get(seat.table_number).push(seat);
    }
    for (const [k, v] of seatsByTable) seatsByTable.set(k, shuffle(v));

    const occupancy = new Map(tables.map(t => [t.table_number, 0]));
    for (const e of seated) {
      if (occupancy.has(e.table_number)) occupancy.set(e.table_number, occupancy.get(e.table_number) + 1);
    }

    const storedCounts = chipCountsByEntry(tournament.day_end_chip_counts);
    const drawOrder = shuffle(returning);
    const assignments = [];

    for (const entry of drawOrder) {
      let target = null;
      let best = Infinity;
      for (const [tableNumber, seats] of seatsByTable) {
        if (seats.length === 0) continue;
        const occ = occupancy.get(tableNumber) || 0;
        if (occ < best) { best = occ; target = tableNumber; }
      }
      if (target === null) break;
      const seat = seatsByTable.get(target).pop();
      occupancy.set(target, (occupancy.get(target) || 0) + 1);

      // Chip count, most trustworthy source first:
      //  1. current_chips on the entry. bag-and-tag never clears it, and a
      //     floor correction made while the player was bagged lands here.
      //  2. the tournament's day_end_chip_counts record for this entry.
      //  3. the copy stamped on the entry's own metadata at bag time.
      // 2 and 3 exist so a stack is still recoverable if something zeroed the
      // row overnight, which would otherwise seat a live player with nothing.
      const stored = storedCounts[String(entry.id)];
      const storedChips = Number(stored?.chips ?? stored?.chip_count);
      const metaChips = Number(entry.metadata?.bagged_chips);
      const liveChips = Number(entry.current_chips);
      const chips = Number.isFinite(liveChips) && liveChips > 0
        ? liveChips
        : (Number.isFinite(storedChips) && storedChips > 0
          ? storedChips
          : (Number.isFinite(metaChips) && metaChips > 0 ? metaChips : 0));

      assignments.push({
        entry_id: entry.id,
        player_name: entry.player_name,
        table_number: seat.table_number,
        seat_number: seat.seat_number,
        chips,
        metadata: entry.metadata || {}
      });
    }

    // Re-verify every drawn seat is STILL empty immediately before writing.
    // The draw reads, shuffles in memory, then writes; a concurrent seating
    // action can take one of these chairs inside that window. Aborting is
    // correct: re-running a resume draw is cheap, two players on one seat is
    // a floor incident.
    const drawnTables = [...new Set(assignments.map(a => a.table_number))];
    if (drawnTables.length > 0) {
      const { data: recheck, error: recheckErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, table_number, seat_number, player_name')
        .eq('tournament_id', tournamentId)
        // Same occupancy rule as the read above.
        .in('status', LIVE_SEAT_STATUSES)
        .in('table_number', drawnTables);

      if (recheckErr) {
        console.error('[resume-day] seat re-verification failed', {
          tournamentId, code: recheckErr.code, message: recheckErr.message, details: recheckErr.details
        });
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Verify Drawn Seats' }
        });
      }

      const drawnIds = new Set(assignments.map(a => a.entry_id));
      const taken = (recheck || []).find(e =>
        !drawnIds.has(e.id) &&
        assignments.some(a => a.table_number === e.table_number && a.seat_number === e.seat_number)
      );
      if (taken) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'SEAT_OCCUPIED',
            message: `Draw Aborted: Seat ${taken.seat_number} At Table ${taken.table_number} Was Taken By ${taken.player_name || 'Another Player'}. Resume Again.`
          }
        });
      }
    }

    // ── Apply (batched concurrency of 10 so large Day 2 fields never time out) ──
    const resumedAt = new Date().toISOString();
    const seatedNow = [];
    const errors = [];

    const verifierUuid = UUID_RE.test(String(staff?.id || '')) ? String(staff.id) : null;

    await runInBatches(assignments, 10, async (a) => {
      const isSealVerified = verifiedBagEntryIds.has(String(a.entry_id));
      const writeResumeSeat = (includeSealColumns) =>
        getSupabase()
          .from('commander_tournament_entries')
          .update({
            // Yesterday's dealer check says nothing about today's chair.
            ...seatMovePatch({ status: 'bagged', metadata: a.metadata }, { table: a.table_number, seat: a.seat_number }, {
              at: resumedAt,
              metadata: {
                resumed_at: resumedAt,
                resumed_day: targetDay,
                resumed_chips: a.chips,
                ...(isSealVerified
                  ? {
                      unbag_verified_at: resumedAt,
                      unbag_verified_by: staff?.id || null,
                    }
                  : {}),
              },
            }),
            current_chips: a.chips,
            ...(includeSealColumns
              ? {
                  unbag_verified_at: resumedAt,
                  unbag_verified_by: verifierUuid,
                }
              : {}),
          })
          .eq('id', a.entry_id)
          .eq('tournament_id', tournamentId)
          // Only a still-bagged entry can be resumed, so a double-tap writes
          // zero rows instead of re-seating a player who already sat down.
          .eq('status', 'bagged')
          .select('id')
          .maybeSingle();

      let { data: saved, error: uErr } = await writeResumeSeat(isSealVerified);
      if (uErr && isSealVerified && isMissingBagSealColumnError(uErr)) {
        ({ data: saved, error: uErr } = await writeResumeSeat(false));
      }

      if (uErr) {
        // One returning player's collision must not abort the whole resume:
        // the rest of the field still sits down and the failures are listed
        // individually so the floor can place those players by hand.
        const row = rowConflict(uErr, {
          entryId: a.entry_id,
          playerName: a.player_name,
          tableNumber: a.table_number,
          seatNumber: a.seat_number,
          action: 'Day Resume'
        });
        // `message` is the field this route has always used; `error` and
        // `collision` are the shared shape.
        errors.push({ ...row, message: row.error });
      } else if (!saved) {
        // Another request seated this player first, in a different chair. This
        // draw's chair is not theirs, so it gets no card.
        const message = `${a.player_name || 'This Player'} Was Already Seated By Another Device`;
        errors.push({ entry_id: a.entry_id, player_name: a.player_name, code: 'ENTRY_CHANGED', error: message, message, collision: false });
      } else {
        seatedNow.push(a);
      }
    });

    const collided = countCollisions(errors);

    if (seatedNow.length === 0 && errors.every(e => e.code === 'ENTRY_CHANGED')) {
      return res.status(409).json({
        success: false,
        error: { code: 'DAY_ALREADY_RESUMED', message: 'Another Device Already Brought These Players Back. Reload The Table Map.' }
      });
    }
    if (seatedNow.length === 0) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'No Player Could Be Seated. Nothing Was Changed.' }
      });
    }

    const { error: tUpdateErr } = await getSupabase()
      .from('commander_tournaments')
      .update({
        current_day: targetDay,
        status: 'running'
      })
      .eq('id', tournamentId);

    // 2026-12-07 QA sweep: keep the level clock in step with the day. See
    // src/lib/commander/dayClock.js for why.
    {
      const priorClock = (tournament.settings && tournament.settings.clock_state) || null;
      const { error: clockErr } = await getSupabase().rpc('commander_clock_write', {
        p_tournament_id: tournamentId,
        p_clock_state: resumedDayClockState(priorClock, Date.now())
      });
      if (clockErr) {
        console.error('[resume-day.js] clock state write failed', { tournamentId, code: clockErr.code, message: clockErr.message });
      }
    }

    if (tUpdateErr) {
      console.error('[resume-day] tournament update failed', {
        tournamentId, code: tUpdateErr.code, message: tUpdateErr.message, details: tUpdateErr.details
      });
    }

    const storedBagMap = chipCountsByEntry(tournament.day_end_chip_counts);
    const resumeRerouteMoves = seatedNow
      .map((a) => {
        const stored = storedBagMap[String(a.entry_id)] || null;
        const prevTable = stored?.table_number ?? a.metadata?.bagged_table ?? null;
        const prevSeat = stored?.seat_number ?? a.metadata?.bagged_seat ?? null;
        if (prevTable == null) return null;
        return {
          fromTableNumber: prevTable,
          fromSeatNumber: prevSeat,
          toTableNumber: a.table_number,
          toSeatNumber: a.seat_number,
          playerId: a.player_id || null,
          playerName: a.player_name || null,
        };
      })
      .filter(Boolean);
    if (resumeRerouteMoves.length > 0) {
      await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
        venueId: tournament.venue_id,
        moves: resumeRerouteMoves,
        reason: 'tournament_day_resumed',
      });
    }

    notifySeatTables({
      venueId: tournament.venue_id,
      tournamentId,
      tables: seatedNow.map(a => a.table_number),
      reason: 'day_resumed',
    });

    // ── Seat assignment cards ──
    let venueName = '';
    let venueLogoUrl = null;
    let venueCity = null;
    let venueState = null;
    if (tournament.venue_id) {
      const { data: venueRow, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('name, logo_url, city, state')
        .eq('id', tournament.venue_id)
        .maybeSingle();
      if (venueErr) {
        console.error('[resume-day] Venue lookup error:', venueErr.message || venueErr);
      }
      venueName = venueRow?.name || '';
      venueLogoUrl = venueRow?.logo_url || null;
      venueCity = venueRow?.city || null;
      venueState = venueRow?.state || null;
    }

    const receipts = seatedNow.map(a => ({
      venue_name: venueName,
      venue_logo_url: venueLogoUrl,
      venue_city: venueCity,
      venue_state: venueState,
      tournament_name: `${tournament.name} - Day ${targetDay}`,
      buyin_amount: tournament.buyin_amount || null,
      player_name: a.player_name,
      // A returning player is not moving FROM anywhere, so the moved-from line
      // is deliberately omitted rather than printed with blanks.
      from_table: null,
      from_seat: null,
      to_table: a.table_number,
      to_seat: a.seat_number,
      chips: a.chips,
      seat_ticket: issueTournamentTicket({ venueId: tournament.venue_id, tournamentId, entryId: a.entry_id }),
      timestamp: resumedAt
    }));

    const job = await enqueuePrintJob(getSupabase(), {
      venueId: tournament.venue_id,
      tournamentId,
      jobType: 'seat_change',
      receipts,
      title: `Day ${targetDay} Seat Draw, ${receipts.length} Seat Card${receipts.length === 1 ? '' : 's'}`,
      source: 'resume_day',
      createdBy: staff.id || null,
      meta: { day: targetDay, total_days: totalDays }
    });

    await logAction({ action: 'resume_day', category: 'tournament' }, {
      venueId: tournament.venue_id,
      staffId: staff.id,
      targetId: tournamentId,
      targetType: 'commander_tournaments',
      targetName: tournament.name,
      metadata: {
        day: targetDay,
        players_returned: seatedNow.length,
        tables_used: tables.length,
        errors: errors.length,
        seat_collisions: collided
      },
      req
    });

    return res.status(200).json({
      // A partial resume is NOT a success: some players have no seat.
      success: errors.length === 0,
      data: {
        day: targetDay,
        total_days: totalDays,
        players_returned: seatedNow.length,
        tables_used: tables.map(t => t.table_number),
        assignments: seatedNow.map(a => ({
          entry_id: a.entry_id,
          player_name: a.player_name,
          table_number: a.table_number,
          seat_number: a.seat_number,
          chips: a.chips
        })),
        print_job_id: job?.id || null,
        players_failed: errors.length,
        seat_collisions: collided,
        errors: errors.length > 0 ? errors : undefined,
        message: errors.length === 0
          ? `Day ${targetDay} Under Way. ${seatedNow.length} Player${seatedNow.length === 1 ? '' : 's'} Drawn Across ${tables.length} Table${tables.length === 1 ? '' : 's'}. Seat Cards Are Waiting At The Print Station.`
          : `Day ${targetDay} Partially Started. ${seatedNow.length} Of ${assignments.length} Players Seated, ${errors.length} Failed${collided > 0 ? `, ${collided} Because The Seat Was Already Taken` : ''}. Seat Those Players By Hand.`
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[resume-day] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Day Resume Failed' }
      });
    }
  }
}
