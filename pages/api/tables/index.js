/**
 * Commander Tables API - GET/POST /api/commander/tables
 * List tables or create new table
 * Reference: Phase 2 - Table CRUD
 *
 * DEAD COLUMNS - DO NOT TRUST (documented 2026-08-20)
 * ---------------------------------------------------
 * `commander_tables.occupied_seats` and `commander_tables.player_count` are
 * real columns with a default of 0, and this route returns them because it
 * selects `*`. Nothing in this codebase writes either one, and production
 * already proves they have drifted: ten rows carry non-zero values and on most
 * of them the two columns disagree with each other (occupied_seats 3 alongside
 * player_count 5 on the same table).
 *
 * They are deliberately NOT maintained. A denormalised seat count fed from
 * every seating path (seat.js, seat-draw.js, the claim-seat RPC, table breaks,
 * eliminations, cash sit-downs) is exactly how a counter drifts, and there is
 * no single write path to hang it on. The columns are left in place rather
 * than dropped so no deploy can race a schema change.
 *
 * Live occupancy comes from rows, not counters:
 *   - cash:       commander_table_seats where status = 'occupied'
 *                 (merged onto each table below as `seats`)
 *   - tournament: commander_tournament_entries with a table_number/seat_number
 *                 and status in ('seated','active') - see
 *                 pages/api/tournaments/[id]/tables.js
 *
 * If you need a count, derive it. Do not read these two columns.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead, shortDisplayName } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { loadVenueSettings } from '../../../src/lib/commander/venueSettings';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { hasPermission } from '../../../src/lib/commander/roleGuard';
import { readAllPages, readAllOffsetPages } from '../../../src/lib/commander/pagedRead';
import { venueDisplayBrand } from '../../../src/lib/commander/venueDisplayBrand';

// 2026-12-10 route audit (CMD-B). Creating tables (up to 50 a call) and saving
// the floor layout answered any staff session. The staff page's own keys say
// who runs the floor: Manage Games (owner, manager, dual rate, floor) for the
// Tables and Floor pages, and Manage Waitlist (those plus brush) for the
// waitlist desk, which opens a table when it seats the first player. A
// dealer, cashier or security session holds neither unless the owner grants it.
function denyTableChange(res, staff, keys) {
  if (keys.some((key) => hasPermission(staff, key))) return false;
  res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: 'Changing Tables Is Not Available For Your Role' }
  });
  return true;
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tables/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // 2026-08-20 audit fix: was guardWriteStaff, which returns `true` for GET
    // without verifying anything - the table list embeds occupied seats with
    // player_name, so any venue's floor and seated players were public.
    // Paired room TVs may read GET with redacted player names.
    const _authResult = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase)
      : await guardStaff(req, res);
    if (!_authResult) return;

    switch (req.method) {
      case 'GET':
        return handleGet(req, res, _authResult);
      case 'POST':
        return handlePost(req, res, _authResult);
      case 'PATCH':
        return handlePatchBatch(req, res, _authResult);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// Fail-closed venue ownership check via shared venueScope.js (replaces legacy
// hand-rolled check that returned false when staff.venue_id was null/undefined).
async function handleGet(req, res, staff) {
  try {
    const { venue_id, status } = req.query;

    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' }
      });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Tables')) return;

    // Try with game + seats join first, fallback to simple query
    let data, error;
    try {
      const result = await getSupabase()
        .from('commander_tables')
        .select(`
          *,
          commander_games!commander_games_table_id_fkey (
            id,
            game_type,
            stakes,
            table_id,
            status,
            current_players,
            test_batch:settings->>test_batch,
            max_players
          )
        `)
        .eq('venue_id', venue_id)
        .order('table_number', { ascending: true });

      if (result.error) throw result.error;
      data = result.data;

      // Also fetch seat occupancy data. This is the ONLY trustworthy cash-side
      // occupancy source on this route (see the dead-column note at the top).
      // 2026-08-20 audit fix: the limit was 100, which is fewer rows than a
      // 12-table room fills. The truncated tail silently read as empty seats,
      // so the lobby board under-counted a busy room.
      try {
        const { rows: seats } = await readAllOffsetPages(
          () => getSupabase()
            .from('commander_table_seats')
            .select('table_number, seat_number, status, player_name, seated_at, away_status, away_since, missed_blinds')
            .eq('venue_id', venue_id)
            .eq('status', 'occupied'),
          { orderColumns: [['table_number', true], ['seat_number', true]], maxRows: 50000 }
        );
        // Merge seats into table data
        if (seats && data) {
          const seatsByTable = {};
          seats.forEach(s => {
            if (!seatsByTable[s.table_number]) seatsByTable[s.table_number] = [];
            seatsByTable[s.table_number].push(
              staff?.isTvDevice
                ? { ...s, player_name: shortDisplayName(s.player_name) }
                : s
            );
          });
          data = data.map(t => ({ ...t, seats: seatsByTable[t.table_number] || [] }));
        }
      } catch (seatsErr) {
        console.error('[tables] seats lookup failed:', seatsErr?.message || seatsErr);
      }

      // 2026-08-20: commander_table_seats is sparse in practice (8 rows in
      // production against 92 live sessions), so a lobby board derived from it
      // alone advertises a nearly empty room. commander_table_sessions IS
      // maintained on every seat-in and unseat, so it is the trustworthy
      // headcount for cash tables. Exposed as seated_count alongside the seat
      // array, which stays authoritative for WHICH seats are taken when it has
      // rows.
      try {
        const { rows: liveSessions } = await readAllPages(
          () => getSupabase()
            .from('commander_table_sessions')
            .select('id, table_number')
            .eq('venue_id', venue_id)
            .in('status', ['active', 'paused', 'meal_break']),
          { maxRows: 50000 }
        );
        if (liveSessions && data) {
          const countByTable = {};
          liveSessions.forEach(s => {
            countByTable[s.table_number] = (countByTable[s.table_number] || 0) + 1;
          });
          data = data.map(t => ({
            ...t,
            seated_count: Math.max(
              countByTable[t.table_number] || 0,
              Array.isArray(t.seats) ? t.seats.length : 0
            )
          }));
        }
      } catch (e) {
        console.warn('[tables] live session count failed (non-critical):', e?.message || e);
      }

      // Fetch tournament details and live seated tournament entrants for tournament tables
      try {
        const tournamentIds = [...new Set((data || []).filter(t => t.tournament_id).map(t => t.tournament_id))];
        if (tournamentIds.length > 0) {
          const [
            { data: tournaments, error: tournamentsErr },
            { data: tournamentEntries, error: entriesErr },
          ] = await Promise.all([
            getSupabase()
              .from('commander_tournaments')
              .select('id, name, status, buyin_amount, buyin_fee, current_level, players_remaining, current_entries, starting_chips, tournament_type, test_batch:settings->>test_batch')
              .in('id', tournamentIds)
              .limit(100),
            getSupabase()
              .from('commander_tournament_entries')
              .select('tournament_id, table_number, seat_number, status, player_name, current_chips, registered_at')
              .in('tournament_id', tournamentIds)
              .in('status', ['registered', 'seated', 'active'])
              .not('table_number', 'is', null)
              .not('seat_number', 'is', null)
              .order('table_number', { ascending: true })
              .order('seat_number', { ascending: true })
              .limit(1000),
          ]);
          if (tournamentsErr) console.error('[tables] tournaments lookup failed:', tournamentsErr.message || tournamentsErr);
          if (entriesErr) console.error('[tables] tournament entries lookup failed:', entriesErr.message || entriesErr);

          const tournMap = tournaments
            ? Object.fromEntries(tournaments.map(t => [t.id, t]))
            : {};
          const entriesByTourneyTable = {};
          for (const entry of tournamentEntries || []) {
            const key = `${entry.tournament_id}:${entry.table_number}`;
            if (!entriesByTourneyTable[key]) entriesByTourneyTable[key] = [];
            entriesByTourneyTable[key].push({
              table_number: entry.table_number,
              seat_number: entry.seat_number,
              status: 'occupied',
              player_name: staff?.isTvDevice
                ? shortDisplayName(entry.player_name)
                : entry.player_name,
              current_chips: entry.current_chips ?? null,
              seated_at: entry.registered_at || null,
              is_tournament: true,
            });
          }

          data = data.map((t) => {
            if (!t.tournament_id) return t;
            const tournament = tournMap[t.tournament_id] || null;
            const isLiveTournament = !tournament || ['registration', 'running', 'paused', 'final_table'].includes(String(tournament.status || '').toLowerCase());
            const tourneySeats = isLiveTournament
              ? (entriesByTourneyTable[`${t.tournament_id}:${t.table_number}`] || [])
              : [];
            const existingSeats = Array.isArray(t.seats) ? t.seats : [];
            const mergedSeats = existingSeats.length > 0 ? existingSeats : tourneySeats;
            return {
              ...t,
              tournament,
              seats: mergedSeats,
              seated_count: Math.max(t.seated_count || 0, mergedSeats.length),
            };
          });
        }
      } catch { /* tournament join non-critical */ }
    } catch {
      // Fallback: simple query without FK join
      const result = await getSupabase()
        .from('commander_tables')
        .select('*')
        .eq('venue_id', venue_id)
        .order('table_number', { ascending: true })
        .limit(100)
      data = result.data;
      error = result.error;
    }

    if (status) {
      data = (data || []).filter(t => t.status === status);
    }

    if (error) {
      console.warn('Commander tables query error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Tables' }
      });
    }

    let venueLogoUrl = null;
    let venueName = null;
    try {
      const [settingsRes, venueRes] = await Promise.all([
        getSupabase()
          .from('commander_venue_settings')
          .select('club_logo_url, desk_logo_url:desk_customization->>logoUrl')
          .eq('venue_id', venue_id)
          .maybeSingle(),
        getSupabase()
          .from('poker_venues')
          .select('id, name, logo_url')
          .eq('id', venue_id)
          .maybeSingle(),
      ]);
      const brand = venueDisplayBrand(venueRes?.data || null, venue_id);
      venueName = venueRes?.data?.name || brand.name || null;
      venueLogoUrl = settingsRes?.data?.club_logo_url
        || settingsRes?.data?.desk_logo_url
        || settingsRes?.data?.desk_customization?.logoUrl
        || brand.logo_url
        || null;
    } catch { /* non-critical venue branding read */ }

    return res.status(200).json({
      success: true,
      data: {
        tables: data || [],
        venue_logo_url: venueLogoUrl,
        venue_name: venueName,
      }
    });
  } catch (error) {
    console.warn('Commander tables GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePost(req, res, _authResult) {
  try {
    if (denyTableChange(res, _authResult, ['manage_games', 'manage_waitlist'])) return;
    const {
      venue_id,
      table_number,
      table_name,
      max_seats: requestedSeats,
      features = {},
      position_x,
      position_y,
      game_type,
      stakes,
      tables: bulkTables
    } = req.body || {};

    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' }
      });
    }

    if (denyCrossVenue(res, _authResult, { venue_id }, 'Tables')) return;

    // Room settings: "Default Seats Per Table" fills a missing seat count and
    // "Max Tables" caps how many tables the room has (wave-2 QA D-8).
    const roomSettings = await loadVenueSettings(venue_id, getSupabase());
    const defaultSeats = roomSettings.default_seats_per_table;
    const max_seats = parseInt(requestedSeats, 10) || defaultSeats;
    const tableCap = async (adding) => {
      if (!roomSettings.max_tables) return null;
      const { count, error: cntErr } = await getSupabase()
        .from('commander_tables')
        .select('id', { count: 'exact', head: true })
        .eq('venue_id', venue_id);
      if (cntErr) return null;
      if ((Number(count) || 0) + adding > roomSettings.max_tables) {
        res.status(409).json({
          success: false,
          error: {
            code: 'MAX_TABLES',
            message: `This Room Is Set To ${roomSettings.max_tables} Tables (Settings > Max Tables)`,
          },
        });
        return true;
      }
      return null;
    };

    // Batch table creation (avoids closing modal mid-loop or hitting rate limits)
    if (Array.isArray(bulkTables) && bulkTables.length > 0) {
      if (bulkTables.length > 50) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Maximum 50 Tables Per Batch' }
        });
      }

      const { data: existingRows, error: existingRowsErr } = await getSupabase()
        .from('commander_tables')
        .select('table_number')
        .eq('venue_id', venue_id);
      if (existingRowsErr) {
        console.error('[tables] existing tables lookup failed:', existingRowsErr.message || existingRowsErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Existing Tables' }
        });
      }
      const existingSet = new Set((existingRows || []).map(r => Number(r.table_number)));

      const toInsert = [];
      const skipped = [];
      const seenInBatch = new Set();

      for (const item of bulkTables) {
        const tNum = parseInt(item?.table_number, 10);
        if (!Number.isInteger(tNum) || tNum < 1) continue;
        if (existingSet.has(tNum) || seenInBatch.has(tNum)) {
          skipped.push(tNum);
          continue;
        }
        seenInBatch.add(tNum);
        const row = {
          venue_id,
          table_number: tNum,
          table_name: item.table_name || `Table ${tNum}`,
          max_seats: parseInt(item.max_seats, 10) || defaultSeats,
          status: 'available',
          features: item.features || {}
        };
        if (item.position_x !== undefined) row.position_x = item.position_x;
        if (item.position_y !== undefined) row.position_y = item.position_y;
        if (item.game_type) row.game_type = String(item.game_type).toUpperCase();
        if (item.stakes) row.stakes = item.stakes;
        toInsert.push(row);
      }

      if (toInsert.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'All Requested Table Numbers Already Exist At This Venue' }
        });
      }
      if (await tableCap(toInsert.length)) return;

      const { data: created, error: bulkErr } = await getSupabase()
        .from('commander_tables')
        .insert(toInsert)
        .select();

      if (bulkErr) {
        console.warn('Commander bulk table create error:', bulkErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Create Tables' }
        });
      }

      if (_authResult && _authResult.id) {
        await logAction(AuditActions.TABLE_CREATE, {
          venueId: venue_id,
          staffId: _authResult.id,
          targetId: venue_id,
          targetType: 'commander_tables',
          targetName: `${(created || []).length} Tables`,
          metadata: { count: (created || []).length, skipped },
          req
        });
      }

      return res.status(201).json({
        success: true,
        data: { tables: created || [], created: (created || []).length, skipped }
      });
    }

    if (!table_number) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID And Table Number Are Required' }
      });
    }

    // Check if table number already exists at venue
    const { data: existing, error: existingErr } = await getSupabase()
      .from('commander_tables')
      .select('id')
      .eq('venue_id', venue_id)
      .eq('table_number', table_number)
      .maybeSingle();
    if (existingErr) {
      console.error('[tables] duplicate table check failed:', existingErr.message || existingErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Table Number' }
      });
    }

    if (existing) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Table Number Already Exists At This Venue' }
      });
    }

    if (await tableCap(1)) return;

    const insertData = {
      venue_id,
      table_number,
      table_name: table_name || `Table ${table_number}`,
      max_seats,
      status: 'available',
      features,
      position_x,
      position_y
    };
    if (game_type) insertData.game_type = game_type.toUpperCase();
    if (stakes) insertData.stakes = stakes;

    const { data: table, error } = await getSupabase()
      .from('commander_tables')
      .insert(insertData)
      .select()
      .maybeSingle();

    if (error) {
      console.warn('Commander table create error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Create Table' }
      });
    }

    if (!table) return res.status(500).json({ success: false, error: 'Failed To Create Table' });

    // Audit log
    if (_authResult && _authResult.id) {
      await logAction(AuditActions.TABLE_CREATE, {
        venueId: venue_id,
        staffId: _authResult.id,
        targetId: table.id,
        targetType: 'commander_tables',
        targetName: insertData.table_name,
        metadata: { max_seats, game_type, stakes },
        req
      });
    }

    return res.status(201).json({
      success: true,
      data: { table }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander tables POST error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePatchBatch(req, res, staff) {
  try {
    if (denyTableChange(res, staff, ['manage_games'])) return;
    const { venue_id, updates } = req.body || {};
    const effectiveVenueId = venue_id ?? staff?.venue_id;

    if (!effectiveVenueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' }
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Tables')) return;

    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Layout Updates Array Is Required' }
      });
    }

    if (updates.length > 200) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Maximum 200 Tables Per Layout Save' }
      });
    }

    const parsedUpdates = [];
    const seen = new Set();
    const fields = ['position_x', 'position_y', 'rotation'];
    for (const item of updates) {
      const patch = {};
      const validId = typeof item?.id === 'string' && Boolean(item.id.trim()) && !seen.has(item.id);
      let validFields = true;
      for (const field of fields) {
        if (item?.[field] === undefined) continue;
        const value = item[field];
        if (!Number.isFinite(value) || Math.abs(Math.round(value)) > 2147483647) {
          validFields = false;
          break;
        }
        const rounded = Math.round(value);
        patch[field] = field === 'rotation' ? ((rounded % 360) + 360) % 360 : rounded;
      }
      const expected = item?.expected;
      const validExpected = expected === undefined || (expected != null &&
        fields.every(field => expected[field] === null || Number.isFinite(expected[field])));
      if (!validId || !validFields || !validExpected || Object.keys(patch).length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Each Table Must Have A Unique ID And Valid Numeric Layout Values' }
        });
      }
      seen.add(item.id);
      parsedUpdates.push({ id: item.id, patch, expected });
    }

    let updatedCount = 0;
    const failedIds = [];
    const conflictIds = [];
    for (const { id, patch, expected } of parsedUpdates) {
      let query = getSupabase()
        .from('commander_tables')
        .update(patch)
        .eq('id', id)
        .eq('venue_id', effectiveVenueId);
      // Scope the write to the layout the operator originally edited.
      if (expected) {
        for (const field of fields) {
          query = expected[field] === null ? query.is(field, null) : query.eq(field, expected[field]);
        }
      }
      const { data: saved, error: uErr } = await query.select('id').maybeSingle();

      if (uErr || !saved) {
        failedIds.push(id);
        if (!uErr && expected) conflictIds.push(id);
      } else {
        updatedCount += 1;
      }
    }

    const data = { updated: updatedCount, failed: failedIds.length, failedIds };
    if (conflictIds.length) data.conflictIds = conflictIds;
    if (failedIds.length > 0 && updatedCount === 0) {
      return res.status(conflictIds.length ? 409 : 500).json({
        success: false,
        error: conflictIds.length
          ? { code: 'LAYOUT_CONFLICT', message: 'The Saved Layout Changed' }
          : { code: 'DATABASE_ERROR', message: 'Failed To Save Floor Layout' },
        data
      });
    }

    return res.status(200).json({ success: true, data });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander tables batch PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
