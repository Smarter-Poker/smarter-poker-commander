// @ts-check
/**
 * 1-Click State Gaming / Charity Poker Regulator Inspection Binder API (P3-30)
 * GET /api/commander/compliance/regulator-audit-binder?venue_id=...&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Compiles an HMAC-SHA256 signed, regulator-ready JSON inspection binder uniting:
 *   1. `close_day_seals`: SHA-256 Close-Day ledger seals & shift reconciliation summaries
 *   2. `jurisdiction_compliance`: configured jurisdiction preset & rake/time-billing adherence
 *   3. `responsible_gaming_proof`: active self-exclusion roster count & enforcement blocks (zero PII)
 *   4. `statutory_tax_and_aml_summary`: anonymized W-2G count, withheld federal tax totals,
 *      Title 31 CTR counts, and SAR filing status counts (ZERO raw TINs, SSNs, or SAR narratives)
 *   5. `tournament_prize_conservation`: completed tournaments with collected vs paid/guaranteed delta
 *   6. Canonical `binder_sha256` + HMAC-SHA256 `binder_signature`
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  addDaysToKey,
  businessDateKey,
  businessDayRange,
  isDateKey,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { evaluateJurisdictionGameCompliance } from '../../../src/lib/commander/jurisdictionCompliance';
import {
  computeMerkleRoot,
  readVenueAuditAnchors,
  resolveWitnessSigningSecret,
} from '../../../src/lib/commander/auditWitness';
import { evaluateMemberExclusionRecord } from '../../../src/lib/commander/selfExclusionGuard';
import { tournamentMoney } from '../../../src/lib/commander/tournamentMoney';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

export const REGULATOR_BINDER_SCHEMA = 'commander.regulator_audit_binder.v1';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/regulator-audit-binder');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => canonicalize(v));
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

export function signRegulatorAuditBinder(coreBinder, signingSecret) {
  const secret = typeof signingSecret === 'string' ? signingSecret.trim() : '';
  if (!secret) {
    const err = /** @type {Error & { code?: string }} */ (new Error('Regulator Audit Binder Signing Secret Is Unavailable'));
    err.code = 'SIGNING_SECRET_UNAVAILABLE';
    throw err;
  }
  const binderSha256 = sha256Hex(JSON.stringify(canonicalize(coreBinder)));
  const binderSignature = crypto.createHmac('sha256', secret).update(binderSha256, 'utf8').digest('hex');
  return {
    ...coreBinder,
    binder_sha256: binderSha256,
    signature_algorithm: 'HMAC-SHA256',
    binder_signature: binderSignature,
  };
}

export function verifyRegulatorAuditBinder(binder, signingSecret) {
  const secret = typeof signingSecret === 'string' ? signingSecret.trim() : '';
  if (!secret || !binder || typeof binder !== 'object') return false;
  if (typeof binder.binder_sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(binder.binder_sha256)) return false;
  if (typeof binder.binder_signature !== 'string' || !/^[0-9a-f]{64}$/i.test(binder.binder_signature)) return false;

  const core = { ...binder };
  delete core.binder_sha256;
  delete core.signature_algorithm;
  delete core.binder_signature;

  const expectedSha = sha256Hex(JSON.stringify(canonicalize(core)));
  if (expectedSha !== binder.binder_sha256.toLowerCase()) return false;

  const expectedSig = crypto.createHmac('sha256', secret).update(expectedSha, 'utf8').digest('hex');
  const a = Buffer.from(expectedSig, 'hex');
  const b = Buffer.from(binder.binder_signature.toLowerCase(), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function resolveJurisdictionPresetLabel(settings = {}) {
  const explicit = typeof settings.jurisdiction_preset === 'string' ? settings.jurisdiction_preset.trim() : '';
  if (explicit) return explicit;
  if (settings.texas_compliance_mode === true) return 'texas_social_club';
  if (Number(settings.charity_max_buyin) > 0) return 'charity_501c3';
  return 'commercial_casino';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Regulator Inspection Binder')) return;

    const rawVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Regulator Inspection Binder')) return;

    const signingSecret = resolveWitnessSigningSecret();
    if (!signingSecret) {
      return res.status(503).json({
        success: false,
        error: { code: 'SIGNING_SECRET_UNAVAILABLE', message: 'Regulator Inspection Binder Signing Key Is Unavailable' },
      });
    }

    const sb = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    const rawFrom = req.query?.from ?? req.query?.start_date;
    const rawTo = req.query?.to ?? req.query?.end_date;
    const fromKey = rawFrom !== undefined && String(rawFrom).trim() !== ''
      ? String(rawFrom).trim()
      : addDaysToKey(todayKey, -29);
    const toKey = rawTo !== undefined && String(rawTo).trim() !== ''
      ? String(rawTo).trim()
      : todayKey;

    if (!isDateKey(fromKey) || !isDateKey(toKey) || fromKey > toKey) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE_RANGE', message: 'Valid YYYY-MM-DD From And To Dates Are Required' },
      });
    }

    const fromBounds = businessDayRange(fromKey, timeZone, rolloverHour);
    const toBounds = businessDayRange(toKey, timeZone, rolloverHour);
    if (!fromBounds || !toBounds) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE_RANGE', message: 'Could Not Resolve Business Date Window' },
      });
    }

    const startIso = fromBounds.start;
    const endIso = toBounds.end;

    // Fetch strictly PII-free / TIN-free / narrative-free columns across all domains via readAllPages
    const [
      venueRes,
      settingsRes,
      dayClosesPages,
      anchorsOut,
      gameTypesPages,
      activeGamesPages,
      selfExclusionsPages,
      excludedMembersPages,
      rgAuditPages,
      taxEventsPages,
      ctrFilingsPages,
      sarCasesPages,
      tournamentsPages,
    ] = await Promise.all([
      sb
        .from('poker_venues')
        .select('id, name, city, state, timezone, venue_type')
        .eq('id', venueId)
        .maybeSingle(),
      sb
        .from('commander_venue_settings')
        .select('venue_id, jurisdiction_preset, texas_compliance_mode, charity_max_buyin, time_billing_rate, hard_stop_enabled, hard_stop_time')
        .eq('venue_id', venueId)
        .maybeSingle(),
      readAllPages(() =>
        sb
          .from('commander_day_closes')
          .select('id, venue_id, close_date, closed_by, totals, created_at')
          .eq('venue_id', venueId)
          .gte('close_date', fromKey)
          .lte('close_date', toKey)
      ),
      readVenueAuditAnchors(sb, venueId, { startDate: fromKey, endDate: toKey })
        .catch(() => ({ rows: [], truncated: false })),
      readAllPages(() =>
        sb
          .from('commander_game_types')
          .select('id, name, stakes, rake_type, rake_percent, rake_cap, time_rate, is_active')
          .eq('venue_id', venueId)
          .eq('is_active', true)
      ),
      readAllPages(() =>
        sb
          .from('commander_games')
          .select('id, game_type, stakes, status, settings')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'running'])
      ),
      readAllPages(() =>
        sb
          .from('commander_self_exclusions')
          .select('id, exclusion_type, exclusion_status, scope, duration_days, expires_at, lifted_at, created_at')
          .eq('venue_id', venueId)
          .is('lifted_at', null)
      ),
      readAllPages(() =>
        sb
          .from('commander_members')
          .select('id, membership_status')
          .eq('venue_id', venueId)
          .in('membership_status', ['self_excluded', 'banned', 'suspended'])
      ),
      readAllPages(() =>
        sb
          .from('commander_audit_logs')
          .select('id, action, action_category, status, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', startIso)
          .lt('created_at', endIso)
          .ilike('action', '%exclusion%')
      ),
      readAllPages(() =>
        sb
          .from('commander_tax_events')
          .select('id, event_date, event_type, gross_amount, buy_in, net_amount, withholding_required, withholding_amount, w2g_generated')
          .eq('venue_id', venueId)
          .gte('event_date', fromKey)
          .lte('event_date', toKey)
      ),
      readAllPages(() =>
        sb
          .from('commander_ctr_filings')
          .select('id, business_date, due_date, filed_at, total_cash_in, total_cash_out')
          .eq('venue_id', venueId)
          .gte('business_date', fromKey)
          .lte('business_date', toKey)
      ),
      readAllPages(() =>
        sb
          .from('commander_fincen_sar_cases')
          .select('id, status, detected_at, filed_at')
          .eq('venue_id', venueId)
          .gte('detected_at', startIso)
          .lt('detected_at', endIso)
      ),
      readAllPages(() =>
        sb
          .from('commander_tournaments')
          .select('id, name, status, buyin_amount, buyin_fee, rebuy_amount, addon_amount, bounty_amount, is_pko, pko_starting_bounty, guaranteed_pool, actual_prizepool, final_payouts, current_entries, scheduled_start, ended_at')
          .eq('venue_id', venueId)
          .eq('status', 'completed')
          .gte('scheduled_start', startIso)
          .lt('scheduled_start', endIso)
      ),
    ]);

    if (venueRes.error) throw venueRes.error;

    // 1. Close-Day Seals & Shift Reconciliation Summaries
    const anchorByDate = new Map(
      (Array.isArray(anchorsOut?.rows) ? anchorsOut.rows : [])
        .filter((a) => a?.anchor_date)
        .map((a) => [String(a.anchor_date).slice(0, 10), a]),
    );

    const closeRows = sortRows([...(dayClosesPages?.rows || [])], [['close_date', 'asc']]);
    const dailySeals = closeRows.map((c) => {
      const totals = c?.totals && typeof c.totals === 'object' ? c.totals : {};
      const dateKey = String(c.close_date || '').slice(0, 10);
      const anchor = anchorByDate.get(dateKey) || null;
      const expectedCash = roundMoney(totals.expected_cash ?? totals.expected_cash_drawer ?? 0);
      const countedCash = totals.counted_cash !== undefined && totals.counted_cash !== null
        ? roundMoney(totals.counted_cash)
        : expectedCash;
      const cashVariance = roundMoney(totals.cash_variance ?? (countedCash - expectedCash));
      const canonicalShift = {
        close_id: c.id,
        venue_id: venueId,
        close_date: dateKey,
        expected_cash_usd: expectedCash,
        counted_cash_usd: countedCash,
        cash_variance_usd: cashVariance,
        adjustments_count: Array.isArray(totals.adjustments) ? totals.adjustments.length : 0,
        anchor_head_hash: anchor?.head_hash || null,
      };
      return {
        ...canonicalShift,
        period_locked: totals.period_locked !== false,
        anchor_verified: anchor ? Boolean(anchor.verified) : null,
        closed_at: c.created_at || null,
        seal_sha256: sha256Hex(JSON.stringify(canonicalize(canonicalShift))),
      };
    });

    const closeDaySeals = {
      closed_days_count: dailySeals.length,
      merkle_root_sha256: computeMerkleRoot(dailySeals.map((s) => s.seal_sha256)),
      total_cash_variance_usd: roundMoney(dailySeals.reduce((sum, s) => sum + s.cash_variance_usd, 0)),
      unbalanced_shifts_count: dailySeals.filter((s) => Math.abs(s.cash_variance_usd) > 0.01).length,
      seals: dailySeals,
    };

    // 2. Jurisdiction Compliance Verification
    const settingsRow = settingsRes?.data || {
      venue_id: venueId,
      texas_compliance_mode: false,
      charity_max_buyin: null,
      time_billing_rate: null,
    };
    const presetName = resolveJurisdictionPresetLabel(settingsRow);
    const gameTypes = Array.isArray(gameTypesPages?.rows) ? gameTypesPages.rows : [];
    const activeGames = Array.isArray(activeGamesPages?.rows) ? activeGamesPages.rows : [];
    const jurisdictionViolations = [];

    for (const gt of gameTypes) {
      const verdict = evaluateJurisdictionGameCompliance(settingsRow, gt, { entityType: 'game_type' });
      if (!verdict.allowed) {
        jurisdictionViolations.push({
          entity_type: 'game_type',
          entity_id: gt.id,
          code: 'code' in verdict ? verdict.code : 'VIOLATION',
        });
      }
    }
    for (const g of activeGames) {
      const verdict = evaluateJurisdictionGameCompliance(settingsRow, g, { entityType: 'cash_game' });
      if (!verdict.allowed) {
        jurisdictionViolations.push({
          entity_type: 'cash_game',
          entity_id: g.id,
          code: 'code' in verdict ? verdict.code : 'VIOLATION',
        });
      }
    }

    const jurisdictionCompliance = {
      jurisdiction_preset: presetName,
      texas_compliance_mode: Boolean(settingsRow.texas_compliance_mode === true),
      charity_max_buyin_usd: settingsRow.charity_max_buyin != null ? Number(settingsRow.charity_max_buyin) : null,
      time_billing_rate_usd: settingsRow.time_billing_rate != null ? Number(settingsRow.time_billing_rate) : null,
      hard_stop_enabled: Boolean(settingsRow.hard_stop_enabled === true),
      hard_stop_time: settingsRow.hard_stop_time || null,
      game_types_inspected: gameTypes.length,
      active_games_inspected: activeGames.length,
      violations_count: jurisdictionViolations.length,
      adheres_to_preset_rules: jurisdictionViolations.length === 0,
      violations: jurisdictionViolations,
    };

    // 3. Responsible Gaming Proof (Zero Patron PII)
    const nowMs = Date.now();
    const openExclusions = (Array.isArray(selfExclusionsPages?.rows) ? selfExclusionsPages.rows : []).filter(
      (row) => evaluateMemberExclusionRecord({ exclusionRow: row, nowMs }).excluded,
    );
    const restrictedMemberCount = Array.isArray(excludedMembersPages?.rows) ? excludedMembersPages.rows.length : 0;
    const rgAuditRows = Array.isArray(rgAuditPages?.rows) ? rgAuditPages.rows : [];

    const responsibleGamingProof = {
      active_self_exclusion_roster_count: openExclusions.length,
      restricted_member_status_count: restrictedMemberCount,
      cross_venue_or_group_exclusions_count: openExclusions.filter(
        (r) => ['venue_group', 'sister_clubs', 'network'].includes(String(r.scope || '').toLowerCase()),
      ).length,
      audit_enforcement_event_count: rgAuditRows.length,
      patron_pii_included: false,
    };

    // 4. Anonymized Statutory Tax & AML Summary (Zero Raw TINs, SSNs, Or SAR Narratives)
    const taxRows = Array.isArray(taxEventsPages?.rows) ? taxEventsPages.rows : [];
    const ctrRows = Array.isArray(ctrFilingsPages?.rows) ? ctrFilingsPages.rows : [];
    const sarRows = Array.isArray(sarCasesPages?.rows) ? sarCasesPages.rows : [];

    const statutoryTaxAndAmlSummary = {
      w2g_event_count: taxRows.length,
      w2g_forms_generated_count: taxRows.filter((t) => Boolean(t.w2g_generated)).length,
      w2g_gross_winnings_total_usd: roundMoney(
        taxRows.reduce((s, t) => s + Math.max(0, Number(t.gross_amount) || 0), 0),
      ),
      w2g_net_taxable_total_usd: roundMoney(
        taxRows.reduce((s, t) => {
          const net = t.net_amount != null
            ? Number(t.net_amount) || 0
            : (Number(t.gross_amount) || 0) - (Number(t.buy_in) || 0);
          return s + Math.max(0, net);
        }, 0),
      ),
      federal_tax_withheld_total_usd: roundMoney(
        taxRows.reduce(
          (s, t) => s + (t.withholding_required ? Math.max(0, Number(t.withholding_amount) || 0) : 0),
          0,
        ),
      ),
      title31_ctr_count: ctrRows.length,
      title31_ctr_filed_count: ctrRows.filter((c) => Boolean(c.filed_at)).length,
      title31_ctr_pending_count: ctrRows.filter((c) => !c.filed_at).length,
      sar_filing_status_counts: {
        total_cases: sarRows.length,
        investigating: sarRows.filter((s) => s.status === 'investigating').length,
        ready_to_file: sarRows.filter((s) => s.status === 'ready_to_file').length,
        filed: sarRows.filter((s) => s.status === 'filed').length,
        closed_no_sar: sarRows.filter((s) => s.status === 'closed_no_sar').length,
      },
      raw_tins_redacted: true,
      sar_narratives_redacted: true,
    };

    // 5. Tournament Prize Conservation
    const completedTournaments = sortRows([...(tournamentsPages?.rows || [])], [['scheduled_start', 'desc']]);
    /** @type {Array<Record<string, any>>} */
    let tournamentEntries = [];
    if (completedTournaments.length > 0) {
      const tIds = completedTournaments.map((t) => t.id).filter(Boolean);
      for (let i = 0; i < tIds.length; i += 200) {
        const idChunk = tIds.slice(i, i + 200);
        const entriesPages = await readAllPages(() =>
          sb
            .from('commander_tournament_entries')
            .select('id, tournament_id, status, rebuy_count, rebuy_fees, addon_taken, payout_amount, bounty_winnings')
            .in('tournament_id', idChunk)
        ).catch(() => ({ rows: [], truncated: false, pages: 0 }));
        if (Array.isArray(entriesPages.rows)) {
          tournamentEntries.push(...entriesPages.rows);
        }
      }
    }

    const moneyReport = tournamentMoney(completedTournaments, tournamentEntries);
    const entriesByTournament = new Map();
    for (const entry of tournamentEntries) {
      if (!entry || entry.status === 'cancelled') continue;
      const key = String(entry.tournament_id || '');
      if (!entriesByTournament.has(key)) entriesByTournament.set(key, []);
      entriesByTournament.get(key).push(entry);
    }

    let aggregateCollectedPool = 0;
    let aggregateExpectedPool = 0;
    let aggregatePaidOrCreditedPool = 0;

    const tournamentEvents = completedTournaments.map((t) => {
      const tKey = String(t.id);
      const tRows = entriesByTournament.get(tKey) || [];
      const perEventMoney = moneyReport.perEvent.get(tKey);
      const fallbackCollected = (Math.max(0, Number(t.current_entries) || 0)) * (Math.max(0, Number(t.buyin_amount) || 0));
      const collectedPool = tRows.length > 0 && perEventMoney
        ? roundMoney(perEventMoney.prize_pool)
        : roundMoney(fallbackCollected);
      const guaranteedPool = roundMoney(Math.max(0, Number(t.guaranteed_pool) || 0));
      const expectedDistributable = roundMoney(Math.max(collectedPool, guaranteedPool));

      const entryPayoutSum = roundMoney(
        tRows.reduce(
          (s, r) => s + Math.max(0, Number(r.payout_amount) || 0) + Math.max(0, Number(r.bounty_winnings) || 0),
          0,
        ),
      );
      const actualPoolCol = Number(t.actual_prizepool) > 0 ? roundMoney(t.actual_prizepool) : 0;
      const paidOrCredited = entryPayoutSum > 0
        ? entryPayoutSum
        : (actualPoolCol > 0 ? actualPoolCol : expectedDistributable);
      const deltaUsd = roundMoney(paidOrCredited - expectedDistributable);

      aggregateCollectedPool += collectedPool;
      aggregateExpectedPool += expectedDistributable;
      aggregatePaidOrCreditedPool += paidOrCredited;

      return {
        tournament_id: t.id,
        name: t.name || 'Tournament',
        scheduled_start: t.scheduled_start || null,
        ended_at: t.ended_at || null,
        entries_count: tRows.length > 0 ? tRows.length : Math.max(0, Number(t.current_entries) || 0),
        collected_pool_usd: collectedPool,
        guaranteed_pool_usd: guaranteedPool,
        expected_distributable_pool_usd: expectedDistributable,
        paid_or_credited_pool_usd: paidOrCredited,
        conservation_delta_usd: deltaUsd,
        conserved: Math.abs(deltaUsd) < 0.01,
      };
    });

    const totalDeltaUsd = roundMoney(aggregatePaidOrCreditedPool - aggregateExpectedPool);
    const tournamentPrizeConservation = {
      completed_tournaments_count: tournamentEvents.length,
      total_collected_pool_usd: roundMoney(aggregateCollectedPool),
      total_expected_distributable_pool_usd: roundMoney(aggregateExpectedPool),
      total_paid_or_credited_pool_usd: roundMoney(aggregatePaidOrCreditedPool),
      conservation_delta_usd: totalDeltaUsd,
      all_events_conserved: tournamentEvents.every((e) => e.conserved),
      events: tournamentEvents,
    };

    const venueRow = venueRes.data || {};
    const coreBinder = {
      schema: REGULATOR_BINDER_SCHEMA,
      generated_at: new Date().toISOString(),
      venue: {
        id: venueId,
        name: venueRow.name || staff.venue_name || `Venue #${venueId}`,
        city: venueRow.city || null,
        state: venueRow.state || null,
        timezone: timeZone,
        venue_type: venueRow.venue_type || 'poker_room',
      },
      period: {
        from: fromKey,
        to: toKey,
        window_start_utc: startIso,
        window_end_utc: endIso,
        timezone: timeZone,
      },
      close_day_seals: closeDaySeals,
      jurisdiction_compliance: jurisdictionCompliance,
      responsible_gaming_proof: responsibleGamingProof,
      statutory_tax_and_aml_summary: statutoryTaxAndAmlSummary,
      tournament_prize_conservation: tournamentPrizeConservation,
    };

    const signedBinder = signRegulatorAuditBinder(coreBinder, signingSecret);

    return res.status(200).json({
      success: true,
      data: signedBinder,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[compliance/regulator-audit-binder] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
