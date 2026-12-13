/**
 * Virtual Drawing API (Table Captain parity, QA 2026-12-07 O-11)
 * GET  /api/commander/promotions/:id/drawing - entries, tickets and draw history
 * POST /api/commander/promotions/:id/drawing - { action }
 *   add_entry       { member_id | player_name, tickets }   desk staff
 *   remove_entry    { key }                                 desk staff
 *   add_qualifying  { from?, to? }                          desk staff: tickets from seat time
 *   set_rules       { hours_per_ticket, exclude_previous_winners }  owner / manager
 *   draw            { prize_value? }                        owner / manager
 * See src/lib/commander/drawing.js for the storage and the fair pick.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { recomputePromotionTotals } from '../../../../src/lib/commander/promotionTotals';
import {
  emptyDrawing, entryKey, ticketsOf, eligibleEntries, pickWinner, newSeed, qualifyingTicketsFromMinutes,
} from '../../../../src/lib/commander/drawing';
import { businessDayRange, businessDateKey } from '../../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { drawingRecordFor, trimDrawRecords, verifyDrawingRecord } from '../../../../src/lib/commander/drawingRecord';
import { canDo } from '../../../../src/lib/commander/promotionRoles';
import {
  beginPromoIdempotency,
  refuseIneligiblePromoPlayer,
  getIneligibleDrawingEntryKeys,
} from '../../../../src/lib/commander/promotionCompliance';
import { createSignedReceiptVerification } from '../../../../src/lib/commander/receiptVerification';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/[id]/drawing');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const MAX_TICKETS_PER_ADD = 1000;
const MAX_ENTRIES = 2000;

function view(promo, drawing) {
  const entries = drawing.entries.map((e) => ({ ...e, tickets: ticketsOf(e) }));
  return {
    promotion: { id: promo.id, name: promo.name, prize_value: promo.prize_value, prize_type: promo.prize_type, status: promo.status },
    entries,
    total_tickets: entries.reduce((s, e) => s + e.tickets, 0),
    // Each draw says whether its dispute record re-derives the same winner
    // and matches its receipt; a draw made before records has none.
    draws: drawing.draws.map((d) => {
      const signed = (!d?.verification_token && (d?.award_id || promo?.id))
        ? createSignedReceiptVerification({
          k: 'drawing',
          id: d.award_id || promo.id,
          v: promo.venue_id,
          amount: Math.max(0, Number(d.prize_value ?? promo.prize_value) || 0),
        })
        : null;
      const verifyFields = d?.verification_token
        ? {
          verification_token: d.verification_token,
          verification_url: d.verification_url || null,
        }
        : (signed ? { verification_token: signed.token, verification_url: signed.url } : {});
      if (!d?.record) return { ...d, ...verifyFields, record_check: { present: false } };
      if (!Array.isArray(d.record.entrants)) return { ...d, ...verifyFields, record_check: { present: true, trimmed: true } };
      const check = verifyDrawingRecord(d.record);
      return { ...d, ...verifyFields, record_check: { present: true, ok: check.ok, receipt_ok: check.receiptOk, winner_matches: check.winnerKey === d?.winner?.key } };
    }),
    hours_per_ticket: drawing.hours_per_ticket,
    exclude_previous_winners: drawing.exclude_previous_winners,
  };
}

async function loadPromo(id) {
  return getSupabase()
    .from('commander_promotions')
    .select('id, venue_id, name, promotion_type, prize_type, prize_value, status, settings, start_date, end_date, updated_at')
    .eq('id', id)
    .maybeSingle();
}

/** Save settings.drawing only if nobody else saved since we read (optimistic). */
async function saveDrawing(promo, drawing) {
  const nextSettings = { ...(promo.settings || {}), drawing };
  let q = getSupabase()
    .from('commander_promotions')
    .update({ settings: nextSettings, updated_at: new Date().toISOString() })
    .eq('id', promo.id)
    .eq('venue_id', promo.venue_id);
  q = promo.updated_at ? q.eq('updated_at', promo.updated_at) : q.is('updated_at', null);
  const { data, error } = await q.select('id').maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'POST' && !applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (!canDo(staff, 'drawing.view')) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Drawings Is Not Available For Your Role' } });
    }

    const { id } = req.query;
    const { data: promo, error } = await loadPromo(id);
    if (error) throw error;
    if (!promo) return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    if (denyCrossVenue(res, staff, promo, 'Promotion')) return;
    if (promo.promotion_type !== 'drawing') {
      return res.status(400).json({ success: false, error: 'This Promotion Is Not A Drawing' });
    }

    if (req.method === 'GET') {
      return res.status(200).json({ success: true, data: view(promo, emptyDrawing(promo.settings)) });
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '');
    const idem = await beginPromoIdempotency(getSupabase(), req, res, {
      venueId: promo.venue_id,
      operation: `promo.drawing.${action || 'unknown'}`,
      intent: {
        promotion_id: String(id),
        action,
        member_id: body.member_id || null,
        player_name: body.player_name || null,
        tickets: body.tickets ?? null,
        prize_value: body.prize_value ?? null,
      },
    });
    if (idem.handled) return undefined;

    try {
      // Two staff saving at once: re-read and retry a few times.
      for (let attempt = 0; attempt < 4; attempt++) {
        const current = attempt === 0 ? promo : (await loadPromo(id)).data;
        if (!current) {
          await idem.fail();
          return res.status(404).json({ success: false, error: 'Promotion Not Found' });
        }
        const outcome = await applyAction(current, action, body, staff, res);
        if (outcome.responded) {
          await idem.fail();
          return undefined;
        }
        const saved = await saveDrawing(current, outcome.drawing);
        if (!saved) continue;
        if (outcome.after) await outcome.after();
        const fresh = (await loadPromo(id)).data || current;
        const responsePayload = {
          success: true,
          message: outcome.message,
          data: { ...view(fresh, emptyDrawing(fresh.settings)), last_draw: outcome.lastDraw || null },
        };
        await idem.commit(200, responsePayload);
        return res.status(200).json(responsePayload);
      }
      await idem.fail();
      return res.status(409).json({ success: false, error: 'The Drawing Changed While Saving - Please Try Again' });
    } catch (innerErr) {
      await idem.fail().catch(() => {});
      throw innerErr;
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[drawing] report failed'); }
    console.warn('[drawing] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
    return undefined;
  }
}

function refuse(res, status, message) {
  res.status(status).json({ success: false, error: message });
  return { responded: true };
}

async function applyAction(promo, action, body, staff, res) {
  const drawing = emptyDrawing(promo.settings);
  const nowIso = new Date().toISOString();
  const staffName = staff?.display_name || staff?.name || 'Staff';
  const staffId = staff?.id || null;

  if (action === 'add_entry') {
    const tickets = Math.floor(Number(body.tickets ?? 1));
    if (!Number.isFinite(tickets) || tickets < 1 || tickets > MAX_TICKETS_PER_ADD) {
      return refuse(res, 400, `Tickets Must Be A Whole Number From 1 To ${MAX_TICKETS_PER_ADD}`);
    }
    let memberId = null;
    let playerName = String(body.player_name || '').trim().slice(0, 120);
    if (body.member_id) {
      const { data: member, error } = await getSupabase()
        .from('commander_members')
        .select('id, first_name, last_name, venue_id')
        .eq('id', String(body.member_id))
        .eq('venue_id', promo.venue_id)
        .maybeSingle();
      if (error) throw error;
      if (!member) return refuse(res, 404, 'Member Not Found At This Venue');
      const eligibility = await refuseIneligiblePromoPlayer(getSupabase(), res, {
        venueId: promo.venue_id,
        memberId: member.id,
      });
      if (eligibility.refused) return { responded: true };
      memberId = member.id;
      playerName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || playerName;
    }
    if (!playerName) return refuse(res, 400, 'Choose A Member Or Enter A Player Name');
    const key = entryKey({ member_id: memberId, player_name: playerName });
    const existing = drawing.entries.find((e) => e.key === key);
    if (existing) {
      existing.manual_tickets = (Number(existing.manual_tickets) || 0) + tickets;
    } else {
      if (drawing.entries.length >= MAX_ENTRIES) return refuse(res, 400, 'This Drawing Has The Maximum Number Of Entries');
      drawing.entries.push({ key, member_id: memberId, player_name: playerName, manual_tickets: tickets, qualifying_tickets: 0, added_by: staffName, added_at: nowIso });
    }
    return { drawing, message: `Added ${tickets} ${tickets === 1 ? 'Ticket' : 'Tickets'} For ${playerName}` };
  }

  if (action === 'remove_entry') {
    const key = String(body.key || '');
    const before = drawing.entries.length;
    drawing.entries = drawing.entries.filter((e) => e.key !== key);
    if (drawing.entries.length === before) return refuse(res, 404, 'Entry Not Found');
    return { drawing, message: 'Entry Removed' };
  }

  if (action === 'set_rules') {
    if (!canDo(staff, 'drawing.rules')) {
      return refuse(res, 403, 'Owner Or Manager Role Required To Change Drawing Rules');
    }
    if (body.hours_per_ticket !== undefined) {
      const h = Number(body.hours_per_ticket);
      if (!Number.isFinite(h) || h <= 0 || h > 24) return refuse(res, 400, 'Hours Per Ticket Must Be Between 0 And 24');
      drawing.hours_per_ticket = h;
    }
    if (body.exclude_previous_winners !== undefined) drawing.exclude_previous_winners = Boolean(body.exclude_previous_winners);
    return { drawing, message: 'Drawing Rules Saved' };
  }

  if (action === 'add_qualifying') {
    // Seat time from time billing sessions of members, in the promotion's
    // date window (or today's business day when it has none).
    const { timeZone: tz, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), promo.venue_id);
    const fromKey = String(body.from || promo.start_date || '').slice(0, 10);
    const toKey = String(body.to || promo.end_date || '').slice(0, 10);
    const today = businessDayRange(businessDateKey(new Date(), tz, rolloverHour), tz, rolloverHour);
    const startIso = fromKey ? businessDayRange(fromKey, tz, rolloverHour)?.start : today?.start;
    const endIso = toKey ? businessDayRange(toKey, tz, rolloverHour)?.end : today?.end;
    if (!startIso || !endIso) return refuse(res, 400, 'Invalid Date Window');
    const { rows: sessions } = await readAllPages(
      () => getSupabase()
        .from('commander_table_sessions')
        .select('id, member_id, player_name, started_at, ended_at, total_paused_minutes')
        .eq('venue_id', promo.venue_id)
        .not('member_id', 'is', null)
        .gte('started_at', startIso)
        .lt('started_at', endIso),
      { maxRows: 50000 }
    );
    const minutesByMember = new Map();
    const nameByMember = new Map();
    const nowMs = Date.now();
    for (const s of sessions || []) {
      const st = new Date(s.started_at).getTime();
      const en = s.ended_at ? new Date(s.ended_at).getTime() : nowMs;
      if (!Number.isFinite(st) || !Number.isFinite(en) || en <= st) continue;
      const mins = Math.max(0, (en - st) / 60000 - (Number(s.total_paused_minutes) || 0));
      minutesByMember.set(s.member_id, (minutesByMember.get(s.member_id) || 0) + mins);
      if (s.player_name) nameByMember.set(s.member_id, s.player_name);
    }
    // Filter out self-excluded, banned, or suspended members before assigning
    // qualifying tickets so ineligible players never inflate total_tickets.
    const candidateEntries = [];
    const seenCandidateKeys = new Set();
    for (const e of drawing.entries) {
      if (e?.member_id && !seenCandidateKeys.has(e.key)) {
        seenCandidateKeys.add(e.key);
        candidateEntries.push({ key: e.key, member_id: e.member_id });
      }
    }
    for (const [memberId, minutes] of minutesByMember) {
      if (qualifyingTicketsFromMinutes(minutes, drawing.hours_per_ticket) <= 0) continue;
      const key = entryKey({ member_id: memberId });
      if (!seenCandidateKeys.has(key)) {
        seenCandidateKeys.add(key);
        candidateEntries.push({ key, member_id: memberId });
      }
    }
    const ineligibleKeys = await getIneligibleDrawingEntryKeys(getSupabase(), promo.venue_id, candidateEntries);

    // Qualifying tickets are recomputed, never stacked: pressing twice gives the same count.
    for (const e of drawing.entries) e.qualifying_tickets = 0;
    drawing.entries = drawing.entries.filter(
      (e) => !(ineligibleKeys.has(e.key) && (Number(e.manual_tickets) || 0) <= 0)
    );
    let qualified = 0;
    for (const [memberId, minutes] of minutesByMember) {
      const t = qualifyingTicketsFromMinutes(minutes, drawing.hours_per_ticket);
      if (t <= 0) continue;
      const key = entryKey({ member_id: memberId });
      if (ineligibleKeys.has(key)) continue;
      qualified += 1;
      const existing = drawing.entries.find((e) => e.key === key);
      if (existing) existing.qualifying_tickets = t;
      else drawing.entries.push({ key, member_id: memberId, player_name: nameByMember.get(memberId) || 'Member', manual_tickets: 0, qualifying_tickets: t, added_by: 'Seat Time', added_at: nowIso });
    }
    return { drawing, message: `${qualified} ${qualified === 1 ? 'Member Qualifies' : 'Members Qualify'} From Seat Time` };
  }

  if (action === 'draw') {
    if (!canDo(staff, 'drawing.draw')) {
      return refuse(res, 403, 'Owner Or Manager Role Required To Draw A Winner');
    }
    // Self-excluded, banned, or suspended members cannot win a promotion.
    const excludedKeys = await getIneligibleDrawingEntryKeys(getSupabase(), promo.venue_id, drawing.entries);
    const pool = eligibleEntries(drawing, excludedKeys);
    if (pool.length === 0) return refuse(res, 400, 'No Eligible Entries To Draw From');
    const seed = newSeed();
    const pick = pickWinner(pool, seed);
    if (!pick) return refuse(res, 400, 'No Eligible Entries To Draw From');
    const prize = body.prize_value !== undefined && body.prize_value !== '' ? Number(body.prize_value) : Number(promo.prize_value || 0);
    if (!Number.isFinite(prize) || prize < 0) return refuse(res, 400, 'Prize Value Must Be Zero Or More');
    const drawId = `draw-${seed.slice(0, 12)}`;
    const record = {
      id: drawId,
      drawn_at: nowIso,
      drawn_by_id: staffId,
      drawn_by_name: staffName,
      seed,
      total_tickets: pick.total,
      ticket_index: pick.index,
      eligible_entries: pool.length,
      winner: { key: pick.entry.key, member_id: pick.entry.member_id || null, player_name: pick.entry.player_name },
      prize_value: Math.round(prize),
      award_id: null,
      // Dispute record (2026-12-11): who was in the draw, with how many
      // tickets, in the order the tickets were laid out, and how the pick was
      // made, so anyone can re-derive the winner (drawingRecord.js).
      record: drawingRecordFor(pool, seed, pick, {
        excluded_self_excluded: excludedKeys.size,
        excluded_previous_winners: drawing.exclude_previous_winners,
      }),
    };
    drawing.draws = trimDrawRecords([record, ...drawing.draws].slice(0, 200));
    return {
      drawing,
      lastDraw: record,
      message: `Winner: ${pick.entry.player_name}`,
      after: async () => {
        if (!(prize > 0)) {
          const promoVerification = createSignedReceiptVerification({
            k: 'drawing',
            id: promo.id,
            v: promo.venue_id,
            amount: 0,
          });
          if (promoVerification) {
            record.verification_token = promoVerification.token;
            record.verification_url = promoVerification.url;
            record.verification_qr_data_url = promoVerification.verification_qr_data_url;
          }
          return;
        }
        let resolvedPlayerId = null;
        if (pick.entry.member_id) {
          const { data: winnerMember, error: memberErr } = await getSupabase()
            .from('commander_members')
            .select('id, user_id')
            .eq('id', String(pick.entry.member_id))
            .eq('venue_id', promo.venue_id)
            .maybeSingle();
          if (memberErr) {
            console.warn('[drawing] winner member lookup warning:', memberErr.message || memberErr);
          } else if (winnerMember?.user_id) {
            resolvedPlayerId = winnerMember.user_id;
          }
        }
        const insertAward = (approvedBy) => getSupabase()
          .from('commander_promotion_awards')
          .insert({
            promotion_id: promo.id,
            venue_id: promo.venue_id,
            player_id: resolvedPlayerId,
            player_name: pick.entry.player_name,
            award_type: 'drawing',
            prize_value: Math.round(prize),
            prize_description: `${promo.name} Drawing Winner`,
            status: 'approved',
            approved_by: approvedBy,
            approved_at: nowIso,
            notes: `Drawing ${drawId}`,
            metadata: { draw_id: drawId, member_id: pick.entry.member_id || null, seed, ticket_index: pick.index, total_tickets: pick.total, method: record.record.method, receipt: record.record.receipt },
          })
          .select('id')
          .maybeSingle();
        let { data: award, error } = await insertAward(staffId);
        // An owner signed in without a staff row has no commander_staff id.
        if (error && String(error.code) === '23503') ({ data: award, error } = await insertAward(null));
        if (error) {
          console.error('[drawing] award insert failed:', error.message || error);
          return;
        }
        record.award_id = award?.id || null;
        const drawVerification = record.award_id
          ? createSignedReceiptVerification({
            k: 'drawing',
            id: record.award_id,
            v: promo.venue_id,
            amount: Math.round(prize),
          })
          : null;
        if (drawVerification) {
          record.verification_token = drawVerification.token;
          record.verification_url = drawVerification.url;
          record.verification_qr_data_url = drawVerification.verification_qr_data_url;
        }
        for (let linkAttempt = 0; linkAttempt < 4; linkAttempt++) {
          const { data: fresh } = await loadPromo(promo.id);
          if (!fresh) break;
          const d = emptyDrawing(fresh.settings);
          d.draws = d.draws.map((x) => (x.id === drawId
            ? {
              ...x,
              award_id: record.award_id,
              ...(drawVerification ? { verification_token: drawVerification.token, verification_url: drawVerification.url } : {}),
            }
            : x));
          if (await saveDrawing(fresh, d)) break;
        }
        await recomputePromotionTotals(getSupabase(), promo.id, 'promotions/[id]/drawing', promo.venue_id);
      },
    };
  }

  return refuse(res, 400, 'Unknown Drawing Action');
}
