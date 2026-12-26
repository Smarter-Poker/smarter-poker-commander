import { buildCageZReport, openingBankForDay, readCageTransactions, readSnapshotRows, roundMoney } from '../../src/lib/commander/cageReport';
/**
 * Shift Handoff API
 * POST  /api/commander/shift-handoff - Create new handoff (outgoing floor) with live floor, cage, promos & incidents snapshot
 * GET   /api/commander/shift-handoff - List handoffs for venue (+ optional live_preview & staff_roster)
 * PATCH /api/commander/shift-handoff - Acknowledge handoff (with optional 4-digit PIN counter-signature; 409 on duplicate)
 */
import { readAttemptKey } from '../../src/lib/commander/attemptKey';
import { createClient } from '../../src/lib/supabaseServerClient';
import { readDrawers } from '../../src/lib/commander/cashierDrawersRead';
import { guardStaff, verifyPin } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { openPinGate, sendPinRefusal } from '../../src/lib/commander/pinGuessBudget';
import { denyUnlessRole, hasRole, SUPERVISOR_ROLES } from '../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange } from '../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { isInternalPairingRow } from '../../src/lib/commander/tvPairing';
import { isTvDevice } from '../../src/lib/commander/tvSchedule';
import { classifyTvHealth } from '../../src/lib/commander/displayPrefs';
import {
  verifyStaffWebAuthnAssertion,
  resolveExpectedWebAuthnContext,
} from '../../src/lib/commander/webauthnPasskey';

const TV_HEARTBEAT_STALE_MS = 2 * 60 * 1000;
const DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES = 240;

function resolveCardTimePricingSettings(settingsRow) {
  const rawRate = Number(settingsRow?.time_billing_rate);
  const hourlyRate = Number.isFinite(rawRate) && rawRate > 0
    ? Math.round((rawRate + Number.EPSILON) * 100) / 100
    : null;
  const tcConfig = settingsRow?.desk_customization?.tc_config;
  const rawThreshold = settingsRow?.manual_time_manager_threshold_minutes
    ?? tcConfig?.manual_time_manager_threshold_minutes
    ?? settingsRow?.desk_customization?.manual_time_manager_threshold_minutes;
  const parsedThreshold = Number(rawThreshold);
  const managerThreshold = Number.isFinite(parsedThreshold) && parsedThreshold > 0
    ? Math.round(parsedThreshold)
    : DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES;
  return { hourlyRate, managerThreshold };
}

async function readBusinessDayCardTimeSummary(supabase, venueId, range, settingsRow) {
  const { hourlyRate, managerThreshold } = resolveCardTimePricingSettings(settingsRow);
  const rows = [];
  if (range?.start && range?.end) {
    try {
      for (let offset = 0; offset < 10000; offset += 500) {
        const res = await supabase
          .from('commander_card_time_receipts')
          .select('id, before_minutes, after_minutes, kind')
          .eq('venue_id', venueId)
          .in('kind', ['manual', 'reversal'])
          .gte('created_at', range.start)
          .lt('created_at', range.end)
          .order('id', { ascending: true })
          .range(offset, offset + 499)
          .then((r) => r, () => ({ data: [], error: null }));
        if (res?.error) {
          console.warn('[shift-handoff] card time adjustments lookup warning:', res.error.message || res.error);
          break;
        }
        const page = Array.isArray(res?.data) ? res.data : [];
        rows.push(...page);
        if (page.length < 500) break;
      }
    } catch (err) {
      console.warn('[shift-handoff] card time adjustments summary warning:', err?.message || err);
    }
  }

  let addedMinutes = 0;
  let deductedMinutes = 0;
  let reversedMinutes = 0;
  let netMinutes = 0;
  let reversalCount = 0;
  let highValueCount = 0;

  for (const row of rows) {
    const beforeMin = Number(row.before_minutes) || 0;
    const afterMin = Number(row.after_minutes) || 0;
    const delta = afterMin - beforeMin;
    netMinutes += delta;
    if (Math.abs(delta) >= managerThreshold) {
      highValueCount += 1;
    }
    if (row.kind === 'reversal') {
      reversalCount += 1;
      reversedMinutes += Math.abs(delta);
    } else if (delta > 0) {
      addedMinutes += delta;
    } else if (delta < 0) {
      deductedMinutes += Math.abs(delta);
    }
  }

  const rawEstimate = hourlyRate > 0
    ? Math.round(((netMinutes / 60) * hourlyRate) * 100) / 100
    : null;
  const estimatedValueNet = rawEstimate === null ? null : (Object.is(rawEstimate, -0) ? 0 : rawEstimate);

  return {
    count: rows.length,
    added_minutes: addedMinutes,
    deducted_minutes: deductedMinutes,
    reversed_minutes: reversedMinutes,
    net_minutes: netMinutes,
    reversal_count: reversalCount,
    high_value_count: highValueCount,
    hourly_rate: hourlyRate,
    manager_threshold_minutes: managerThreshold,
    estimated_value_net: estimatedValueNet,
  };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('shift-handoff');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function normalizeHandoff(row) {
  if (!row) return null;
  const raw = row.table_snapshot;
  if (Array.isArray(raw)) {
    return {
      ...row,
      table_snapshot: raw,
      cage_snapshot: null,
      active_promotions: [],
      open_incidents_snapshot: [],
      pending_floor_calls_snapshot: [],
      tv_fleet_snapshot: null,
      card_time_adjustments_snapshot: null,
      paused_tournaments_snapshot: [],
      upcoming_freerolls: [],
    };
  }
  if (raw && typeof raw === 'object') {
    return {
      ...row,
      table_snapshot: Array.isArray(raw.tables) ? raw.tables : [],
      cage_snapshot: raw.cage_snapshot || null,
      active_promotions: Array.isArray(raw.active_promotions) ? raw.active_promotions : [],
      open_incidents_snapshot: Array.isArray(raw.open_incidents) ? raw.open_incidents : [],
      pending_floor_calls_snapshot: Array.isArray(raw.pending_floor_calls) ? raw.pending_floor_calls : [],
      tv_fleet_snapshot: raw.tv_fleet && typeof raw.tv_fleet === 'object' ? raw.tv_fleet : null,
      card_time_adjustments_snapshot: raw.card_time_adjustments && typeof raw.card_time_adjustments === 'object' ? raw.card_time_adjustments : null,
      paused_tournaments_snapshot: Array.isArray(raw.paused_tournaments) ? raw.paused_tournaments : [],
      upcoming_freerolls: Array.isArray(raw.upcoming_freerolls) ? raw.upcoming_freerolls : [],
    };
  }
  return {
    ...row,
    table_snapshot: [],
    cage_snapshot: null,
    active_promotions: [],
    open_incidents_snapshot: [],
    pending_floor_calls_snapshot: [],
    tv_fleet_snapshot: null,
    card_time_adjustments_snapshot: null,
    paused_tournaments_snapshot: [],
    upcoming_freerolls: [],
  };
}

/**
 * Fail-safe readiness snapshot of freerolls scheduled within [-2h, +12h] or currently 'running'
 * so incoming floor supervisors immediately see roster readiness, RSVPs, audit flags, and disputes.
 */
export async function fetchUpcomingFreerollsHandoffSnapshot(supabase, venueId, nowMs = Date.now()) {
  if (!supabase || typeof supabase.from !== 'function' || !venueId) return [];
  const baseNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const minWindowMs = baseNowMs - 2 * 3600 * 1000;
  const maxWindowMs = baseNowMs + 12 * 3600 * 1000;

  try {
    const safeRows = async (buildQuery) => {
      try {
        const q = buildQuery();
        if (!q || typeof q.then !== 'function') return [];
        const res = await q.then((r) => r, () => ({ data: [], error: null }));
        if (res?.error || !Array.isArray(res?.data)) return [];
        return res.data;
      } catch {
        return [];
      }
    };

    const rawFreerolls = await safeRows(() => {
      let q = supabase
        .from('commander_freerolls')
        .select('id, venue_id, name, scheduled_date, status, prize_pool, progressive_pool_accrued');
      if (typeof q?.eq === 'function') q = q.eq('venue_id', venueId);
      if (typeof q?.limit === 'function') q = q.limit(100);
      return q;
    });

    const matching = rawFreerolls
      .filter((fr) => {
        if (!fr || !fr.id) return false;
        if (fr.venue_id !== undefined && String(fr.venue_id) !== String(venueId)) return false;
        const status = String(fr.status || '').toLowerCase();
        if (status === 'cancelled' || status === 'completed') return false;
        if (status === 'running') return true;
        if (!fr.scheduled_date) return false;
        const schedMs = Date.parse(String(fr.scheduled_date));
        return Number.isFinite(schedMs) && schedMs >= minWindowMs && schedMs <= maxWindowMs;
      })
      .sort((a, b) => {
        const aRun = String(a.status || '').toLowerCase() === 'running' ? 0 : 1;
        const bRun = String(b.status || '').toLowerCase() === 'running' ? 0 : 1;
        if (aRun !== bRun) return aRun - bRun;
        const ta = a.scheduled_date ? Date.parse(String(a.scheduled_date)) : Number.MAX_SAFE_INTEGER;
        const tb = b.scheduled_date ? Date.parse(String(b.scheduled_date)) : Number.MAX_SAFE_INTEGER;
        return ta - tb;
      });

    if (matching.length === 0) return [];
    const frIds = matching.map((fr) => fr.id);

    const [qualRows, disputeRows] = await Promise.all([
      safeRows(() => {
        let q = supabase
          .from('commander_freeroll_qualifications')
          .select('freeroll_id, is_qualified, is_alternate, rsvp_status, audit_flag, integrity_score, integrity_flags');
        if (typeof q?.in === 'function') q = q.in('freeroll_id', frIds);
        if (typeof q?.limit === 'function') q = q.limit(1000);
        return q;
      }),
      safeRows(() => {
        let q = supabase
          .from('commander_freeroll_hour_disputes')
          .select('freeroll_id, venue_id, status');
        if (typeof q?.eq === 'function') q = q.eq('venue_id', venueId).eq('status', 'pending');
        if (typeof q?.in === 'function') q = q.in('freeroll_id', frIds);
        if (typeof q?.limit === 'function') q = q.limit(1000);
        return q;
      }),
    ]);

    const frIdSet = new Set(frIds.map((id) => String(id)));
    const qualsByFr = new Map();
    for (const q of qualRows) {
      if (!q || !frIdSet.has(String(q.freeroll_id))) continue;
      const key = String(q.freeroll_id);
      const arr = qualsByFr.get(key) || [];
      arr.push(q);
      qualsByFr.set(key, arr);
    }

    const disputesByFr = new Map();
    for (const d of disputeRows) {
      if (!d || !frIdSet.has(String(d.freeroll_id))) continue;
      if (d.venue_id !== undefined && String(d.venue_id) !== String(venueId)) continue;
      if (d.status !== undefined && String(d.status).toLowerCase() !== 'pending') continue;
      const key = String(d.freeroll_id);
      disputesByFr.set(key, (disputesByFr.get(key) || 0) + 1);
    }

    return matching.map((fr) => {
      const key = String(fr.id);
      const rows = qualsByFr.get(key) || [];
      let qualifiedCount = 0;
      let confirmedRsvpCount = 0;
      let alternateCount = 0;
      let flaggedAuditCount = 0;

      for (const r of rows) {
        if (r.is_alternate) {
          alternateCount += 1;
        } else if (r.is_qualified) {
          qualifiedCount += 1;
          if (r.rsvp_status === 'confirmed') confirmedRsvpCount += 1;
        }
        const hasFlag =
          Boolean(r.audit_flag) ||
          (Array.isArray(r.integrity_flags) && r.integrity_flags.length > 0) ||
          (r.integrity_score !== undefined && r.integrity_score !== null && Number(r.integrity_score) < 80);
        if (hasFlag) flaggedAuditCount += 1;
      }

      const prizePool = roundMoney(
        Math.max(0, (Number(fr.prize_pool) || 0) + (Number(fr.progressive_pool_accrued) || 0))
      );

      return {
        id: fr.id,
        name: fr.name || 'Club Free Roll',
        scheduled_date: fr.scheduled_date || null,
        status: fr.status || 'qualifying',
        prize_pool: prizePool,
        qualified_count: qualifiedCount,
        confirmed_rsvp_count: confirmedRsvpCount,
        alternate_count: alternateCount,
        flagged_audit_count: flaggedAuditCount,
        pending_disputes_count: disputesByFr.get(key) || 0,
      };
    });
  } catch (err) {
    console.warn('[shift-handoff] upcoming freerolls snapshot warning:', err?.message || err);
    return [];
  }
}

async function fetchLiveFloorSnapshot(supabase, venueId, { timeZone, rolloverHour }) {
  const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const range = businessDayRange(todayKey, timeZone, rolloverHour);

  const [tables, waitlistRes, incidents, games, activePromos, floorCalls, cashRows, members, settings, drawers] = await Promise.all([
    readSnapshotRows(() => supabase.from('commander_tables').select('id, table_number, table_name, status, game_type, stakes, max_seats').eq('venue_id', venueId).eq('status', 'in_use')),
    supabase.from('commander_waitlist').select('id', { count: 'exact', head: true }).eq('venue_id', venueId).in('status', ['waiting', 'called']),
    readSnapshotRows(() => supabase.from('commander_incidents').select('id, incident_type, severity, description, created_at').eq('venue_id', venueId).eq('incident_status', 'open').order('created_at', { ascending: false })),
    readSnapshotRows(() => supabase.from('commander_games').select('id, table_id, game_type, stakes, current_players, max_players, status').eq('venue_id', venueId).in('status', ['waiting', 'running'])),
    readSnapshotRows(() => supabase.from('commander_promotions').select('id, name, promotion_type, prize_value').eq('venue_id', venueId).eq('is_active', true)),
    readSnapshotRows(() => supabase.from('commander_floor_calls').select('id, table_number, reason, priority, status, created_at').eq('venue_id', venueId).in('status', ['pending', 'acknowledged', 'en_route']).order('created_at', { ascending: false })),
    readCageTransactions(supabase, venueId, range),
    readSnapshotRows(() => supabase.from('commander_members').select('id, time_balance_minutes').eq('venue_id', venueId).gt('time_balance_minutes', 0)),
    supabase.from('commander_venue_settings').select('*').eq('venue_id', venueId).maybeSingle(),
    readDrawers(supabase, venueId, todayKey),
  ]);

  if (settings.error) throw settings.error;
  if (waitlistRes.error) throw waitlistRes.error;
  if (!Number.isInteger(waitlistRes.count)) throw new Error('Waitlist Count Unavailable');
  const bank = openingBankForDay(settings.data, todayKey);
  const cageSummary = {
    ...buildCageZReport(cashRows, bank ?? 0),
    opening_bank_recorded: bank !== null,
    outstanding_card_minutes: members.reduce((sum, member) => sum + Number(member.time_balance_minutes), 0),
    business_date: todayKey,
    // Whose cash it is (2026-12-18): the incoming shift sees each cashier's drawer.
    drawers: drawers.map((d) => ({
      staff_name: d.staff_name, status: d.status, opening_cash: Number(d.opening_cash),
      // An open drawer's expected cash is not said: its count is still to come, blind.
      expected_cash: d.status === 'closed' ? Number(d.expected_cash) : null,
      counted_cash: d.status === 'closed' ? Number(d.counted_cash) : null,
      variance: d.status === 'closed' ? Number(d.variance) : null,
    })),
  };

  const totalPlayers = games.reduce((sum, g) => sum + (g.current_players || 0), 0);
  const tableSnapshot = tables.map((t) => {
    const game = games.find((g) => String(g.table_id) === String(t.id));
    return {
      table_number: t.table_number,
      table_name: t.table_name,
      game: game ? `${String(game.game_type || '').toUpperCase()} ${game.stakes || ''}`.trim() : (t.game_type ? `${String(t.game_type).toUpperCase()} ${t.stakes || ''}`.trim() : 'No Game'),
      players: game ? (game.current_players || 0) : 0,
      max_seats: game ? (game.max_players || t.max_seats || 9) : (t.max_seats || 9),
    };
  });

  // Proactive TV Fleet Health Summary (non-fatal if display rows are unavailable)
  let tvFleet = null;
  try {
    const { data: displayRows, error: dispErr } = await supabase
      .from('commander_table_displays')
      .select('device_id, device_name, device_type, is_online, last_heartbeat, config')
      .eq('venue_id', venueId)
      .limit(200);
    if (dispErr) {
      console.warn('[shift-handoff] tv fleet read warning:', dispErr.message || dispErr);
    } else if (Array.isArray(displayRows)) {
      const nowMs = Date.now();
      const tvs = displayRows.filter((d) => !isInternalPairingRow(d) && isTvDevice(d));
      let online = 0;
      let offline = 0;
      let degraded = 0;
      let hdmiOff = 0;
      const offlineNames = [];
      const degradedNames = [];
      for (const dev of tvs) {
        const hbMs = dev.last_heartbeat ? Date.parse(dev.last_heartbeat) : NaN;
        const freshOnline = dev.is_online === true && Number.isFinite(hbMs) && (nowMs - hbMs) <= TV_HEARTBEAT_STALE_MS;
        const enriched = { ...dev, is_online: freshOnline };
        const health = classifyTvHealth(enriched);
        const label = dev.device_name || dev.device_id;
        if (freshOnline) {
          online += 1;
          if (health.status === 'degraded') {
            degraded += 1;
            degradedNames.push(label);
          }
          if (dev.config?.telemetry?.hdmi_connected === false) {
            hdmiOff += 1;
          }
        } else {
          offline += 1;
          offlineNames.push(label);
        }
      }
      tvFleet = {
        total: tvs.length,
        online,
        offline,
        degraded,
        hdmi_off: hdmiOff,
        offline_names: offlineNames.slice(0, 12),
        degraded_names: degradedNames.slice(0, 12),
      };
    }
  } catch (dispCatchErr) {
    console.warn('[shift-handoff] tv fleet summary warning:', dispCatchErr?.message || dispCatchErr);
  }

  const [cardTimeAdjustments, upcomingFreerolls] = await Promise.all([
    readBusinessDayCardTimeSummary(
      supabase,
      venueId,
      range,
      settings.data || null,
    ),
    fetchUpcomingFreerollsHandoffSnapshot(supabase, venueId, Date.now()),
  ]);

  // Active paused tournaments summary (non-fatal if tournament read is unavailable)
  let pausedTournaments = [];
  try {
    const { data: tourneyRows, error: tourneyErr } = await supabase
      .from('commander_tournaments')
      .select('id, name, status, current_level, settings')
      .eq('venue_id', venueId)
      .in('status', ['paused', 'running', 'final_table'])
      .limit(50);
    if (tourneyErr) {
      console.warn('[shift-handoff] paused tournaments read warning:', tourneyErr.message || tourneyErr);
    } else if (Array.isArray(tourneyRows)) {
      const nowMs = Date.now();
      pausedTournaments = tourneyRows
        .filter((t) => {
          const cs = t?.settings?.clock_state && typeof t.settings.clock_state === 'object' ? t.settings.clock_state : {};
          return t?.status === 'paused' || (cs.isRunning === false && Boolean(cs.pausedAt || cs.pause_started_at || cs.final_hands?.active));
        })
        .map((t) => {
          const cs = t?.settings?.clock_state && typeof t.settings.clock_state === 'object' ? t.settings.clock_state : {};
          const pausedIso = cs.pause_started_at || cs.pausedAt || null;
          const pausedMs = pausedIso ? Date.parse(pausedIso) : NaN;
          const pausedMinutes = Number.isFinite(pausedMs) ? Math.max(0, Math.floor((nowMs - pausedMs) / 60000)) : 0;
          const handForHand = Boolean(cs.hand_for_hand || t.status === 'hand_for_hand' || cs.pre_break_status === 'hand_for_hand');
          const finalHands = cs.final_hands && cs.final_hands.active ? cs.final_hands : null;
          return {
            id: t.id,
            name: t.name || 'Tournament',
            status: t.status || 'paused',
            on_break: Boolean(cs.on_break),
            hand_for_hand: handForHand,
            final_hands: finalHands,
            pause_reason: cs.pause_reason || (cs.on_break ? 'On Break' : null),
            paused_at: pausedIso,
            paused_minutes: pausedMinutes,
            estimated_resume_at: cs.estimated_resume_at || null,
          };
        });
    }
  } catch (tCatchErr) {
    console.warn('[shift-handoff] paused tournaments summary warning:', tCatchErr?.message || tCatchErr);
  }

  return {
    tables_count: tables.length,
    total_players: totalPlayers,
    waitlist_count: waitlistRes.count,
    incidents_count: incidents.length,
    table_snapshot: tableSnapshot,
    cage_summary: cageSummary,
    card_time_adjustments: cardTimeAdjustments,
    tv_fleet: tvFleet,
    paused_tournaments: pausedTournaments,
    upcoming_freerolls: upcomingFreerolls,
    active_promotions: activePromos.map((p) => ({
      id: p.id,
      name: p.name,
      promotion_type: p.promotion_type || null,
      prize_amount: p.prize_value ?? null,
    })),
    open_incidents: incidents.map((i) => ({
      id: i.id,
      incident_type: i.incident_type,
      severity: i.severity,
      description: i.description,
    })),
    pending_floor_calls: floorCalls.map((fc) => ({
      id: fc.id,
      table_number: fc.table_number,
      reason: fc.reason,
      priority: fc.priority,
      status: fc.status,
    })),
  };
}

/**
 * The incoming staff member a caller names (2026-12-09). The id was stored as
 * given, so a handoff could name a staff member of another room, a removed
 * one, or anyone at all. It must be an active staff row of this room; the
 * name is taken from that row. Returns { staff }, { refused } or { error }.
 */
async function resolveIncomingStaff(supabase, venueId, incomingStaffId) {
  const id = String(incomingStaffId || '').trim();
  if (!id || id.length > 64) return { refused: true };
  const { data, error } = await supabase
    .from('commander_staff')
    .select('id, venue_id, is_active, display_name, role')
    .eq('id', id)
    .maybeSingle();
  if (error) return { error };
  if (!data || data.is_active === false || data.venue_id === null || data.venue_id === undefined
    || String(data.venue_id) !== String(venueId)) {
    return { refused: true };
  }
  return { staff: data };
}

const MAX_HANDOFF_NAME = 120;
const MAX_HANDOFF_TEXT = 4000;

const INCOMING_REFUSED = { code: 'INVALID_INCOMING_STAFF', message: 'Incoming Staff Must Be Active Staff Of This Room' };
const INCOMING_UNAVAILABLE = { code: 'STAFF_CHECK_UNAVAILABLE', message: 'Could Not Verify The Incoming Staff Member, Try Again' };

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = await guardStaff(req, res);
    if (!_g) return;
    // Shift Handoff is a floor/manager screen and carries the cage snapshot:
    // cashier and dealer sessions are refused (wave-2 QA D-4).
    if (denyUnlessRole(res, _g, SUPERVISOR_ROLES, 'Shift Handoff')) return;

    if (req.method === 'POST') return createHandoff(req, res, _g);
    if (req.method === 'GET') return listHandoffs(req, res, _g);
    if (req.method === 'PATCH') return acknowledgeHandoff(req, res, _g);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

/** One handoff of this room by id, or null. */
async function findHandoff(supabase, venueId, id) {
  const { data, error } = await supabase
    .from('commander_shift_handoffs').select('*').eq('id', id).eq('venue_id', venueId).maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * A sign-off on a handoff that is no longer pending (2026-12-18). The person who
 * signed it gets the answer they lost; anybody else is told who signed.
 */
async function answerSignedHandoff(res, supabase, venueId, handoffId, staffId) {
  const signed = await findHandoff(supabase, venueId, handoffId);
  if (signed?.status === 'acknowledged' && signed.incoming_staff_id && String(signed.incoming_staff_id) === String(staffId)) {
    return res.status(200).json({ success: true, replayed: true, data: { handoff: normalizeHandoff(signed) } });
  }
  const by = signed?.acknowledged_at && signed.incoming_staff_name ? ` By ${signed.incoming_staff_name}` : '';
  return res.status(409).json({
    success: false,
    error: { code: 'ALREADY_ACKNOWLEDGED', message: `Handoff Already Acknowledged${by}` },
  });
}

async function createHandoff(req, res, staff) {
  const {
    venue_id,
    notes,
    issues,
    vip_alerts,
    pending_actions,
    incoming_staff_name,
    incoming_staff_id,
    cash_drawer_count,
    chip_rack_count,
  } = req.body || {};

  const effectiveVenueId = venue_id ?? staff.venue_id;
  if (!effectiveVenueId) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }
  // 2026-12-10 route audit (CMD-J): the outgoing name came from the body, so
  // a handoff could be filed under another person's name (the id beside it
  // was already the session's). The name is the signed session's staff row
  // (guardStaff re-reads it); the body's staff_name is no longer read.
  const outgoingName = String(
    staff.display_name || staff.name || 'Floor Staff'
  ).trim().slice(0, MAX_HANDOFF_NAME) || 'Floor Staff';
  for (const [label, value] of [['Notes', notes], ['Issues', issues], ['VIP Alerts', vip_alerts], ['Pending Actions', pending_actions]]) {
    if (value !== undefined && value !== null && String(value).length > MAX_HANDOFF_TEXT) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: `${label} Must Be At Most ${MAX_HANDOFF_TEXT} Characters` } });
    }
  }

  if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Venue')) return;

  try {
    const supabase = getSupabase();

    // 2026-12-18: the press carries the new row's id. Sent again after a lost
    // answer it finds its own row; the primary key refuses a second one even
    // when both requests run at once.
    const attemptKey = readAttemptKey(req);
    if (attemptKey) {
      const filed = await findHandoff(supabase, effectiveVenueId, attemptKey);
      if (filed) return res.status(200).json({ success: true, replayed: true, data: { handoff: normalizeHandoff(filed) } });
    }

    // SH-P0-5: Always use verified staff session UUID (works for PIN terminals AND owner logins) — NEVER zero-UUID!
    const outgoingStaffId = staff.id || staff.user_id || staff.linked_user_id || null;

    const businessContext = await fetchVenueBusinessContext(getSupabase(), effectiveVenueId);
    const live = await fetchLiveFloorSnapshot(supabase, effectiveVenueId, businessContext);

    const parsedDrawer = (cash_drawer_count !== undefined && cash_drawer_count !== null && cash_drawer_count !== '')
      ? roundMoney(cash_drawer_count)
      : null;
    const parsedChipRack = (chip_rack_count !== undefined && chip_rack_count !== null && chip_rack_count !== '')
      ? roundMoney(chip_rack_count)
      : null;
    const cashVariance = parsedDrawer !== null
      ? roundMoney(parsedDrawer - (live.cage_summary.expected_cash_drawer || 0))
      : null;

    const packedSnapshot = {
      tables: live.table_snapshot,
      cage_snapshot: {
        ...live.cage_summary,
        device_pending_count: Number.isSafeInteger(req.body.device_pending_count) && req.body.device_pending_count >= 0
          ? req.body.device_pending_count : null,
        cash_drawer_count: parsedDrawer,
        chip_rack_count: parsedChipRack,
        cash_variance: cashVariance,
      },
      active_promotions: live.active_promotions,
      open_incidents: live.open_incidents,
      pending_floor_calls: live.pending_floor_calls,
      upcoming_freerolls: live.upcoming_freerolls || [],
      ...(live.card_time_adjustments ? { card_time_adjustments: live.card_time_adjustments } : {}),
      ...(live.tv_fleet ? { tv_fleet: live.tv_fleet } : {}),
      ...(Array.isArray(live.paused_tournaments) ? { paused_tournaments: live.paused_tournaments } : {}),
    };

    let incomingStaffRow = null;
    if (incoming_staff_id !== undefined && incoming_staff_id !== null && incoming_staff_id !== '') {
      const incoming = await resolveIncomingStaff(supabase, effectiveVenueId, incoming_staff_id);
      if (incoming.error) {
        console.error('[shift-handoff] incoming staff lookup error:', incoming.error.message || incoming.error);
        return res.status(503).json({ success: false, error: INCOMING_UNAVAILABLE });
      }
      if (incoming.refused) return res.status(400).json({ success: false, error: INCOMING_REFUSED });
      incomingStaffRow = incoming.staff;
    }

    const insertRow = {
      ...(attemptKey ? { id: attemptKey } : {}),
      venue_id: effectiveVenueId,
      outgoing_staff_id: outgoingStaffId,
      outgoing_staff_name: outgoingName,
      incoming_staff_name: incomingStaffRow
        ? (incomingStaffRow.display_name || 'Floor Staff')
        : (incoming_staff_name ? String(incoming_staff_name).trim().slice(0, MAX_HANDOFF_NAME) : null),
      shift_date: live.cage_summary.business_date,
      open_tables_count: live.tables_count,
      active_players_count: live.total_players,
      waitlist_count: live.waitlist_count,
      open_incidents_count: live.incidents_count,
      notes: notes ? String(notes).trim() : null,
      issues: issues ? String(issues).trim() : null,
      vip_alerts: vip_alerts ? String(vip_alerts).trim() : null,
      pending_actions: pending_actions ? String(pending_actions).trim() : null,
      table_snapshot: packedSnapshot,
    };
    if (incomingStaffRow) insertRow.incoming_staff_id = incomingStaffRow.id;

    const { data: handoff, error } = await supabase
      .from('commander_shift_handoffs')
      .insert(insertRow)
      .select()
      .maybeSingle();

    if (error && attemptKey && String(error.code) === '23505') {
      const filed = await findHandoff(supabase, effectiveVenueId, attemptKey);
      if (filed) return res.status(200).json({ success: true, replayed: true, data: { handoff: normalizeHandoff(filed) } });
    }
    if (error) throw error;

    await recordStaffAction({
      staff,
      req,
      category: 'shift_handoff',
      action: 'create',
      targetType: 'commander_shift_handoffs',
      targetId: handoff?.id,
      targetName: 'Shift Handoff',
      changes: { outgoing: insertRow.outgoing_staff_name, incoming: insertRow.incoming_staff_name, cash_drawer_count: parsedDrawer },
      message: `Shift Handoff Filed By ${insertRow.outgoing_staff_name}`,
      detail: insertRow.incoming_staff_name ? `To ${insertRow.incoming_staff_name}` : '',
    });

    return res.status(201).json({ success: true, data: { handoff: normalizeHandoff(handoff) } });
  } catch (error) {
    console.warn('Create handoff error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function listHandoffs(req, res, staff) {
  const { venue_id, limit = 30, status: filterStatus, include_live } = req.query;

  const effectiveVenueId = venue_id ?? staff.venue_id;
  if (!effectiveVenueId) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }

  if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Venue')) return;

  try {
    const supabase = getSupabase();

    // "Was it recorded?" (2026-12-18): one handoff by its own id, when the
    // answer to filing it or signing it never arrived.
    if (req.query.attempt_key !== undefined) {
      const attemptKey = readAttemptKey({ body: { idempotency_key: req.query.attempt_key } });
      if (!attemptKey) return res.status(400).json({ success: false, error: { code: 'INVALID_ATTEMPT_KEY', message: 'Invalid Attempt Key' } });
      const filed = await findHandoff(supabase, effectiveVenueId, attemptKey);
      return res.status(200).json({ success: true, data: { recorded: Boolean(filed), handoff: normalizeHandoff(filed) } });
    }

    let query = supabase
      .from('commander_shift_handoffs')
      .select('*')
      .eq('venue_id', effectiveVenueId)
      .order('created_at', { ascending: false })
      .limit(Math.min(parseInt(limit, 10) || 30, 500));

    if (filterStatus && filterStatus !== 'all') query = query.eq('status', filterStatus);

    const { data: handoffs, error } = await query;
    if (error) throw error;

    const payload = {
      handoffs: (handoffs || []).map(normalizeHandoff),
    };

    if (include_live === '1' || include_live === 'true') {
      const tz = await fetchVenueBusinessContext(supabase, effectiveVenueId);
      const [livePreview, rosterRes] = await Promise.all([
        fetchLiveFloorSnapshot(supabase, effectiveVenueId, tz),
        supabase
          .from('commander_staff')
          .select('id, display_name, role')
          .eq('venue_id', effectiveVenueId)
          .eq('is_active', true)
          .in('role', SUPERVISOR_ROLES)
          .order('display_name', { ascending: true })
          .limit(100),
      ]);

      if (rosterRes.error) throw rosterRes.error;

      payload.live_preview = livePreview;
      payload.card_time_adjustments = livePreview.card_time_adjustments;
      payload.staff_roster = (rosterRes.data || []).map((s) => ({
        id: s.id,
        display_name: s.display_name || 'Floor Staff',
        role: s.role || 'floor',
      }));
    } else {
      const tz = await fetchVenueBusinessContext(supabase, effectiveVenueId);
      const businessDate = businessDateKey(new Date(), tz.timeZone, tz.rolloverHour);
      const range = businessDayRange(businessDate, tz.timeZone, tz.rolloverHour);
      const settingsRes = await supabase
        .from('commander_venue_settings')
        .select('*')
        .eq('venue_id', effectiveVenueId)
        .maybeSingle()
        .then((r) => r, () => ({ data: null, error: null }));
      if (settingsRes?.error) {
        console.warn('[shift-handoff] venue settings lookup warning:', settingsRes.error.message || settingsRes.error);
      }
      payload.card_time_adjustments = await readBusinessDayCardTimeSummary(
        supabase,
        effectiveVenueId,
        range,
        settingsRes?.data || null,
      );
    }

    const responseBody = { success: true, data: payload };
    return res.status(200).json(responseBody);
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('List handoffs error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function snapshotVenuePromoEscrowBalanceCents(supabase, venueId) {
  try {
    const vInt = Number(venueId);
    if (!Number.isFinite(vInt) || vInt <= 0) return 0;
    let q = supabase
      .from('commander_jackpot_ledger')
      .select('pool_key, balance_after_cents, created_at, id')
      .eq('venue_id', vInt);
    if (typeof q?.order === 'function') {
      q = q.order('created_at', { ascending: false }).order('id', { ascending: false });
    }
    if (typeof q?.limit === 'function') q = q.limit(500);
    const res = await q.then((r) => r, () => ({ data: [], error: null }));
    if (res?.error || !Array.isArray(res?.data)) return 0;
    const seenPools = new Set();
    let totalCents = 0;
    for (const row of res.data) {
      const pk = String(row?.pool_key || 'main_jackpot');
      if (seenPools.has(pk)) continue;
      seenPools.add(pk);
      const bal = Math.round(Number(row?.balance_after_cents) || 0);
      if (bal > 0) totalCents += bal;
    }
    return totalCents;
  } catch {
    return 0;
  }
}

async function acknowledgeHandoff(req, res, staff) {
  const { handoff_id, staff_name, pin_code, incoming_staff_id, webauthn_assertion } = req.body || {};

  if (!handoff_id) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Handoff ID Required' } });
  }

  const supabase = getSupabase();
  const { data: target, error: targetErr } = await supabase
    .from('commander_shift_handoffs')
    .select('id, venue_id, status, outgoing_staff_id, outgoing_staff_name')
    .eq('id', handoff_id)
    .maybeSingle();

  if (targetErr) {
    console.error('[shift-handoff] Handoff lookup error:', targetErr.message || targetErr);
    return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
  }

  if (!target) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Handoff Not Found' } });
  }

  if (denyCrossVenue(res, staff, target, 'Shift Handoff')) return;

  try {
    // SH-P0-5 + SH-P1-2 + Phase 2 #16: counter-signature accepts a verified WebAuthn
    // hardware passkey assertion, a verified 4-digit PIN, or the authenticated session.
    const sessionStaffId = staff.id || staff.user_id || staff.linked_user_id || null;
    let verifiedIncomingId = sessionStaffId;
    let verifiedIncomingName = String(staff.display_name || staff.name || staff_name || '').trim();
    const hasPin = pin_code !== undefined && pin_code !== null && String(pin_code).trim() !== '';
    const hasWebAuthn = Boolean(webauthn_assertion && typeof webauthn_assertion === 'object');
    let countersignMethod = 'session';

    if (!hasPin && !hasWebAuthn && incoming_staff_id !== undefined && incoming_staff_id !== null && incoming_staff_id !== ''
      && String(incoming_staff_id) !== String(sessionStaffId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'PIN_REQUIRED', message: 'Their PIN Is Required To Acknowledge For Another Staff Member' },
      });
    }

    if (hasWebAuthn) {
      const { rpId, allowedOrigins } = resolveExpectedWebAuthnContext(req, {
        expectedRpId: webauthn_assertion.rp_id,
        expectedOrigin: webauthn_assertion.expected_origin,
      });
      const passkeyRes = await verifyStaffWebAuthnAssertion(supabase, {
        venueId: target.venue_id,
        assertion: webauthn_assertion,
        purpose: 'shift_handoff',
        expectedRpId: rpId,
        expectedOrigin: allowedOrigins,
        requiredRoles: SUPERVISOR_ROLES,
      });
      if (!passkeyRes.valid) {
        return res.status(passkeyRes.status || 401).json({
          success: false,
          error: { code: passkeyRes.code || 'INVALID_PASSKEY', message: passkeyRes.message || 'Passkey Counter-Signature Failed' },
        });
      }
      verifiedIncomingId = passkeyRes.staff.id;
      verifiedIncomingName = passkeyRes.staff.display_name || passkeyRes.staff.name || verifiedIncomingName || 'Floor Staff';
      countersignMethod = 'webauthn';
    } else if (hasPin) {
      // 2026-12-08 (wave 2): wrong counter-sign PINs draw on the session's guess budget.
      const pinGate = await openPinGate(supabase, { staff, venueId: target.venue_id, tag: 'shift-handoff' });
      if (pinGate.refusal) return sendPinRefusal(res, pinGate.refusal);
      const pinStaff = await verifyPin(target.venue_id, String(pin_code).trim());
      if (!pinStaff) {
        const down = await pinGate.fail();
        if (down) return sendPinRefusal(res, down);
        return res.status(401).json({
          success: false,
          error: { code: 'INVALID_PIN', message: 'Invalid Staff PIN. Please Try Again.' },
        });
      }
      if (!hasRole(pinStaff, SUPERVISOR_ROLES)) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'SUPERVISOR_ROLE_REQUIRED',
            message: 'Counter-Signing Shift Handoff Requires A Supervisor PIN (Owner, Manager, Floor, Or Dual Rate)',
          },
        });
      }
      verifiedIncomingId = pinStaff.id;
      verifiedIncomingName = pinStaff.display_name || pinStaff.name || verifiedIncomingName || 'Floor Staff';
      countersignMethod = 'pin';
    } else if (!hasRole(staff, SUPERVISOR_ROLES)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SUPERVISOR_ROLE_REQUIRED',
          message: 'Acknowledging Shift Handoff Requires A Supervisor Role',
        },
      });
    }

    if (!verifiedIncomingName) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Incoming Staff Name Or PIN Required' },
      });
    }

    // SH-P0-4: a duplicate Acknowledge is a 409 Conflict, checked after the PIN/Passkey
    // so the one who signed can be told so.
    if (target.status !== 'pending') {
      return await answerSignedHandoff(res, supabase, target.venue_id, handoff_id, verifiedIncomingId);
    }

    // Two-Person Separation-of-Duties Guard (#16 + prelaunchLaneA):
    // Outgoing filer cannot counter-sign their own handoff when the room has another active supervisor.
    const hasDistinctSessionSupervisor = Boolean(
      (hasPin || hasWebAuthn)
      && hasRole(staff, SUPERVISOR_ROLES)
      && sessionStaffId
      && verifiedIncomingId
      && String(sessionStaffId) !== String(verifiedIncomingId)
    );

    if (
      !hasDistinctSessionSupervisor
      && target.outgoing_staff_id
      && verifiedIncomingId
      && String(verifiedIncomingId) === String(target.outgoing_staff_id)
    ) {
      const { data: activeSupervisors, error: supRosterErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('venue_id', target.venue_id)
        .eq('is_active', true)
        .in('role', SUPERVISOR_ROLES)
        .limit(10);
      if (supRosterErr) {
        console.error('[shift-handoff] supervisor roster check error:', supRosterErr.message || supRosterErr);
        return res.status(503).json({
          success: false,
          error: { code: 'STAFF_CHECK_UNAVAILABLE', message: 'Could Not Verify Room Supervisor Roster' },
        });
      }
      const hasDistinctSupervisor = (activeSupervisors || []).some(
        (row) => row?.id && String(row.id) !== String(target.outgoing_staff_id)
      );
      if (hasDistinctSupervisor) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'SELF_HANDOFF_FORBIDDEN',
            message: 'Incoming Counter-Signing Supervisor Must Be Distinct From The Outgoing Supervisor',
          },
        });
      }
    }

    const promoEscrowBalanceCents = await snapshotVenuePromoEscrowBalanceCents(supabase, target.venue_id);

    const { data: handoff, error } = await supabase
      .from('commander_shift_handoffs')
      .update({
        incoming_staff_id: verifiedIncomingId,
        incoming_staff_name: verifiedIncomingName,
        acknowledged_at: new Date().toISOString(),
        status: 'acknowledged',
        countersign_method: countersignMethod,
        promo_escrow_balance_cents: promoEscrowBalanceCents,
      })
      .eq('id', handoff_id)
      .eq('venue_id', target.venue_id)
      .eq('status', 'pending')
      .select()
      .maybeSingle();

    if (error) throw error;

    // Atomic race protection: if another terminal acknowledged simultaneously, return 409 (never fake 200!)
    if (!handoff) return await answerSignedHandoff(res, supabase, target.venue_id, handoff_id, verifiedIncomingId);

    await recordStaffAction({
      staff,
      req,
      category: 'shift_handoff',
      action: 'acknowledge',
      targetType: 'commander_shift_handoffs',
      targetId: handoff_id,
      targetName: 'Shift Handoff',
      changes: {
        incoming: verifiedIncomingName,
        countersign_method: countersignMethod,
        promo_escrow_balance_cents: promoEscrowBalanceCents,
      },
      message: `Shift Handoff Acknowledged By ${verifiedIncomingName} (${countersignMethod.toUpperCase()})`,
    });

    return res.status(200).json({ success: true, data: { handoff: normalizeHandoff(handoff) } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Acknowledge handoff error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
