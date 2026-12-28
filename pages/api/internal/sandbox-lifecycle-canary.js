/**
 * Weekly Pre-Friday Full-Lifecycle Sandbox Canary (P3-05)
 * GET | POST /api/commander/internal/sandbox-lifecycle-canary
 *
 * Dual authentication matching internal Commander probes:
 *   1. `X-Probe-Ticket: v1.<ms>.<hmac>` verified with `SUPABASE_JWT_SECRET`
 *      (`verifyProbeTicket` in `src/lib/probe/ticket.js`), OR
 *   2. `Authorization: Bearer <CRON_SECRET>` (constant-time SHA-256 comparison
 *      against `CRON_SECRET` / `INTERNAL_API_KEY`).
 *   Returns 503 if neither secret is configured, 401 on invalid credentials.
 *
 * Executes a fast, deterministic, 100% non-destructive 6-stage qualification:
 *   1. `waitlist_hazard_calibration`
 *   2. `time_billing_and_preset_guard`
 *   3. `tournament_payout_conservation`
 *   4. `w2g_tin_encryption_roundtrip`
 *   5. `title31_rolling_24h_rpc_probe`
 *   6. `close_day_sha256_root`
 *
 * Records execution telemetry to `cron_execution_log`
 * (`job_name: '/commander/internal/sandbox-lifecycle-canary'`) and returns
 * HTTP 200 when all 6 stages pass (500 if any stage fails so Open Claw alerts).
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { verifyProbeTicket } from '../../../src/lib/probe/ticket';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { computeWaitlistEta } from '../../../src/lib/commander/waitlistEtaEngine';
import { evaluateJurisdictionGameCompliance } from '../../../src/lib/commander/jurisdictionCompliance';
import { tournamentMoney } from '../../../src/lib/commander/tournamentMoney';
import { roundPayoutsToDenomination } from '../../../src/lib/commander/payoutRounding';
import {
  encryptTinV1,
  decryptTinV1,
  sanitizeTaxEventRecord,
} from '../../../src/lib/commander/tinCrypto';
import { computeAnchorChainDigest } from '../../../src/lib/commander/auditWitness';
import { evaluateRolling24hCashThresholds } from '../../../src/lib/commander/rolling24hTitle31';

export const CRON_JOB_NAME = '/commander/internal/sandbox-lifecycle-canary';
export const CANARY_VENUE_ID = 1828;
export const CANARY_PATRON_KEY = '__canary_probe_nonexistent__';
export const CANARY_ADDITIONAL_CENTS = 1_000_100;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('internal/sandbox-lifecycle-canary');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

export function verifyCanaryAuth(req, env = process.env) {
  const ticketSecret = typeof env?.SUPABASE_JWT_SECRET === 'string' ? env.SUPABASE_JWT_SECRET.trim() : '';
  const bearerSecrets = [env?.CRON_SECRET, env?.INTERNAL_API_KEY]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter((s) => s.length > 0);

  if (!ticketSecret && bearerSecrets.length === 0) {
    return {
      ok: false,
      status: 503,
      code: 'SECRET_NOT_CONFIGURED',
      error: 'Neither SUPABASE_JWT_SECRET Nor CRON_SECRET Is Configured For Sandbox Canary',
      via: null,
    };
  }

  const rawTicket = req?.headers?.['x-probe-ticket'] ?? req?.headers?.['X-Probe-Ticket'];
  if (ticketSecret && rawTicket) {
    const ticketCheck = verifyProbeTicket(rawTicket, ticketSecret);
    if (ticketCheck.ok) {
      return { ok: true, via: 'hub-ticket' };
    }
  }

  const rawAuth = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  const presented = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  if (presented && bearerSecrets.length > 0) {
    const presentedDigest = crypto.createHash('sha256').update(presented, 'utf8').digest();
    let matched = false;
    for (const secret of bearerSecrets) {
      const expectedDigest = crypto.createHash('sha256').update(secret, 'utf8').digest();
      if (crypto.timingSafeEqual(presentedDigest, expectedDigest)) {
        matched = true;
      }
    }
    if (matched) {
      return { ok: true, via: 'cron-secret' };
    }
  }

  return {
    ok: false,
    status: 401,
    code: 'UNAUTHORIZED',
    error: 'Valid Probe Ticket Or Internal Cron Bearer Required',
    via: null,
  };
}

async function runStage(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    return {
      stage: name,
      passed: true,
      duration_ms: Date.now() - t0,
      detail: detail || {},
      error: null,
    };
  } catch (err) {
    return {
      stage: name,
      passed: false,
      duration_ms: Date.now() - t0,
      detail: null,
      error: String(err?.message || err || 'Stage Assertion Failed'),
    };
  }
}

/**
 * Pure/testable 6-stage non-destructive lifecycle canary qualification.
 */
export async function runSandboxLifecycleCanary(supabase) {
  const startedAt = Date.now();
  const stages = [];

  // Stage 1: waitlist_hazard_calibration
  stages.push(await runStage('waitlist_hazard_calibration', () => {
    const syntheticSessions = [
      { game_type: 'NLH', stakes: '1/3', status: 'completed', duration_minutes: 65 },
      { game_type: 'NLH', stakes: '1/3', status: 'completed', duration_minutes: 85 },
      { game_type: 'NLH', stakes: '1/3', status: 'completed', duration_minutes: 95 },
      { game_type: 'NLH', stakes: '1/3', status: 'completed', duration_minutes: 115 },
    ];
    const etaPos1 = computeWaitlistEta({
      queuePosition: 1,
      activeTableCount: 3,
      completedSessions: syntheticSessions,
      gameType: 'NLH',
      stakes: '1/3',
      openSeatsNow: 0,
    });
    const etaPos5 = computeWaitlistEta({
      queuePosition: 5,
      activeTableCount: 3,
      completedSessions: syntheticSessions,
      gameType: 'NLH',
      stakes: '1/3',
      openSeatsNow: 0,
    });

    const p50Pos1 = Number(etaPos1.expected_minutes);
    const p80Pos1 = Math.min(
      Number(etaPos1.max_minutes),
      Math.max(p50Pos1, Math.round(p50Pos1 + 0.6 * (Number(etaPos1.max_minutes) - p50Pos1))),
    );
    const p50Pos5 = Number(etaPos5.expected_minutes);
    const p80Pos5 = Math.min(
      Number(etaPos5.max_minutes),
      Math.max(p50Pos5, Math.round(p50Pos5 + 0.6 * (Number(etaPos5.max_minutes) - p50Pos5))),
    );

    if (!(p50Pos1 > 0 && p50Pos1 <= p80Pos1)) {
      throw new Error(`Waitlist P50/P80 Monotonicity Broken At Position 1 (p50=${p50Pos1}, p80=${p80Pos1})`);
    }
    if (!(p50Pos5 > 0 && p50Pos5 <= p80Pos5 && p50Pos1 <= p50Pos5 && p80Pos1 <= p80Pos5)) {
      throw new Error(`Waitlist Queue Depth Monotonicity Broken (pos1=${p50Pos1}/${p80Pos1}, pos5=${p50Pos5}/${p80Pos5})`);
    }

    return {
      pos1_p50_minutes: p50Pos1,
      pos1_p80_minutes: p80Pos1,
      pos5_p50_minutes: p50Pos5,
      pos5_p80_minutes: p80Pos5,
      turnover_per_table_hour: etaPos1.turnover_per_table_hour,
    };
  }));

  // Stage 2: time_billing_and_preset_guard
  stages.push(await runStage('time_billing_and_preset_guard', () => {
    const texasRakeAttempt = evaluateJurisdictionGameCompliance(
      { texas_compliance_mode: true, charity_max_buyin: null },
      { rake_type: 'pot', rake_percent: 5, rake_cap: 10 },
      { entityType: 'cash_game' },
    );
    const texasTimeBillingAttempt = evaluateJurisdictionGameCompliance(
      { texas_compliance_mode: true, charity_max_buyin: null },
      { rake_type: 'time', rake_percent: 0, rake_cap: 0, time_rate: 12 },
      { entityType: 'cash_game' },
    );
    const californiaCharityOverCap = evaluateJurisdictionGameCompliance(
      { texas_compliance_mode: false, charity_max_buyin: 200 },
      { buyin_amount: 180, buyin_fee: 30 },
      { entityType: 'tournament' },
    );
    const commercialStandard = evaluateJurisdictionGameCompliance(
      { texas_compliance_mode: false, charity_max_buyin: null },
      { rake_type: 'pot', rake_percent: 10, rake_cap: 6 },
      { entityType: 'cash_game' },
    );

    if (texasRakeAttempt.allowed !== false || texasRakeAttempt.code !== 'TEXAS_CH47_RAKE_FORBIDDEN') {
      throw new Error('Texas Ch. 47 Zero-Rake Guard Failed To Block Pot Rake');
    }
    if (texasTimeBillingAttempt.allowed !== true) {
      throw new Error('Texas Ch. 47 Time-Billing Preset Rejected Valid Zero-Rake Game');
    }
    if (californiaCharityOverCap.allowed !== false || californiaCharityOverCap.code !== 'CHARITY_BUYIN_CAP_EXCEEDED') {
      throw new Error('Charity / Municipal Cap Guard Failed To Block Excess Buy-In');
    }
    if (commercialStandard.allowed !== true) {
      throw new Error('Commercial Casino Preset Rejected Valid Pot-Rake Configuration');
    }

    return {
      texas_pot_rake_blocked: true,
      texas_time_billing_allowed: true,
      charity_cap_enforced: true,
      commercial_rake_allowed: true,
    };
  }));

  // Stage 3: tournament_payout_conservation
  stages.push(await runStage('tournament_payout_conservation', () => {
    const syntheticTournament = {
      id: 'canary-tourn-1',
      name: 'Canary PKO Freezeout',
      status: 'completed',
      buyin_amount: 150,
      buyin_fee: 25,
      rebuy_amount: 150,
      addon_amount: 100,
    };
    const bountyPerEntryUsd = 50;
    const entries = Array.from({ length: 12 }, (_, idx) => ({
      id: `canary-entry-${idx + 1}`,
      tournament_id: 'canary-tourn-1',
      status: 'eliminated',
      rebuy_count: idx < 3 ? 1 : 0,
      rebuy_fees: idx < 3 ? 25 : 0,
      addon_taken: idx < 4,
    }));

    const totals = tournamentMoney([syntheticTournament], entries);
    const totalEntryUnits = totals.entries + totals.rebuys;
    const bountyPoolCents = totalEntryUnits * bountyPerEntryUsd * 100;
    const totalPrizePoolCents = Math.round(totals.prize_pools * 100);
    const regularLadderPoolCents = totalPrizePoolCents - bountyPoolCents;
    const regularLadderPoolUsd = regularLadderPoolCents / 100;

    const rawShares = [0.50, 0.30, 0.20].map((pct) => regularLadderPoolUsd * pct);
    const rounded = roundPayoutsToDenomination(rawShares, regularLadderPoolUsd, 5);
    const paidLadderCents = rounded.amounts.reduce((s, v) => s + Math.round(v * 100), 0);
    const conservationDeltaCents = (paidLadderCents + bountyPoolCents) - totalPrizePoolCents;

    if (conservationDeltaCents !== 0 || regularLadderPoolCents <= 0) {
      throw new Error(`Tournament Payout + Bounty Conservation Delta Non-Zero (${conservationDeltaCents} cents)`);
    }

    return {
      total_prize_pool_cents: totalPrizePoolCents,
      regular_ladder_pool_cents: paidLadderCents,
      bounty_pool_cents: bountyPoolCents,
      house_fees_cents: Math.round(totals.fees * 100),
      conservation_delta_cents: conservationDeltaCents,
    };
  }));

  // Stage 4: w2g_tin_encryption_roundtrip
  stages.push(await runStage('w2g_tin_encryption_roundtrip', () => {
    const ephemeralEnv = {
      ACCOUNTING_TOKEN_KEY: crypto.randomBytes(32).toString('base64'),
    };
    const syntheticTin = '123-45-6789';
    const ciphertext = encryptTinV1(syntheticTin, { venueId: CANARY_VENUE_ID }, ephemeralEnv);
    if (!ciphertext.startsWith('v1:')) {
      throw new Error('Encrypted TIN Envelope Missing v1 Prefix');
    }
    const decrypted = decryptTinV1(ciphertext, { venueId: CANARY_VENUE_ID }, ephemeralEnv);
    if (decrypted !== '123456789') {
      throw new Error('AES-256-GCM TIN Round-Trip Mismatch');
    }

    let crossVenueBlocked = false;
    try {
      decryptTinV1(ciphertext, { venueId: 9999 }, ephemeralEnv);
    } catch {
      crossVenueBlocked = true;
    }
    if (!crossVenueBlocked) {
      throw new Error('AES-256-GCM Venue AAD Binding Failed To Reject Cross-Venue Decryption');
    }

    const sanitized = sanitizeTaxEventRecord({
      id: 'canary-tax-1',
      tin_ciphertext_v1: ciphertext,
      tin_hmac_sha256: 'deadbeef',
      tin_last4: '6789',
    });
    if ('tin_ciphertext_v1' in sanitized || 'tin_hmac_sha256' in sanitized || sanitized.has_encrypted_tin !== true) {
      throw new Error('Tax Event Sanitizer Leaked Ciphertext Or Blind Index');
    }

    return {
      envelope_prefix_valid: true,
      roundtrip_verified: true,
      cross_venue_aad_enforced: true,
      sanitizer_redaction_verified: true,
    };
  }));

  // Stage 5: title31_rolling_24h_rpc_probe
  stages.push(await runStage('title31_rolling_24h_rpc_probe', async () => {
    if (!supabase || typeof supabase.rpc !== 'function') {
      throw new Error('Supabase RPC Client Is Required For Rolling 24h Title 31 Probe');
    }
    const { data, error } = await supabase.rpc('commander_rolling_24h_cash_aggregation', {
      p_venue_id: CANARY_VENUE_ID,
      p_patron_key: CANARY_PATRON_KEY,
      p_additional_cents: CANARY_ADDITIONAL_CENTS,
    });
    if (error) {
      throw new Error(`RPC Error: ${error.message || error.code || 'Unknown Error'}`);
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object') {
      throw new Error('Rolling 24h Title 31 RPC Returned Empty Payload');
    }

    const cashIn24hCents = row.cash_in_24h_cents !== undefined
      ? Number(row.cash_in_24h_cents)
      : Math.round((Number(row.player_cash_in_total) || 0) * 100);
    const evaluated = evaluateRolling24hCashThresholds({
      cashIn24hCents,
      cashOut24hCents: Number(row.cash_out_24h_cents) || 0,
      additionalInCents: CANARY_ADDITIONAL_CENTS,
    });
    const projectedRequiresCtr = row.projected_requires_ctr !== undefined
      ? Boolean(row.projected_requires_ctr)
      : evaluated.projected_requires_ctr;

    if (cashIn24hCents !== 0) {
      throw new Error(`Expected Nonexistent Canary Patron cash_in_24h_cents === 0, Got ${cashIn24hCents}`);
    }
    if (projectedRequiresCtr !== true) {
      throw new Error('Expected projected_requires_ctr === true For $10,001.00 Probe');
    }

    return {
      cash_in_24h_cents: cashIn24hCents,
      additional_cents: CANARY_ADDITIONAL_CENTS,
      projected_requires_ctr: projectedRequiresCtr,
      writes_executed: 0,
    };
  }));

  // Stage 6: close_day_sha256_root
  stages.push(await runStage('close_day_sha256_root', () => {
    const canonicalShifts = [
      {
        id: 'canary-anchor-1',
        venue_key: CANARY_VENUE_ID,
        anchor_date: '2026-12-25',
        head_seq: 101,
        head_hash: '1111111111111111111111111111111111111111111111111111111111111111',
        verified: true,
        anchored_at: '2026-12-25T10:00:00.000Z',
      },
      {
        id: 'canary-anchor-2',
        venue_key: CANARY_VENUE_ID,
        anchor_date: '2026-12-26',
        head_seq: 204,
        head_hash: '2222222222222222222222222222222222222222222222222222222222222222',
        verified: true,
        anchored_at: '2026-12-26T10:00:00.000Z',
      },
      {
        id: 'canary-anchor-3',
        venue_key: CANARY_VENUE_ID,
        anchor_date: '2026-12-27',
        head_seq: 312,
        head_hash: '3333333333333333333333333333333333333333333333333333333333333333',
        verified: true,
        anchored_at: '2026-12-27T10:00:00.000Z',
      },
    ];

    const first = computeAnchorChainDigest(CANARY_VENUE_ID, canonicalShifts);
    const reversedInput = computeAnchorChainDigest(CANARY_VENUE_ID, [...canonicalShifts].reverse());

    if (
      first.all_verified !== true
      || !/^[0-9a-f]{64}$/.test(first.merkle_root)
      || first.merkle_root !== reversedInput.merkle_root
      || first.chain_digest !== reversedInput.chain_digest
    ) {
      throw new Error('Close-Day SHA-256 Merkle Root Determinism Verification Failed');
    }

    return {
      merkle_root: first.merkle_root,
      chain_digest: first.chain_digest,
      anchor_count: first.anchor_count,
      all_verified: first.all_verified,
    };
  }));

  const durationMs = Date.now() - startedAt;
  const failedStages = stages.filter((s) => !s.passed);
  const allPassed = stages.length === 6 && failedStages.length === 0;

  return {
    ok: allPassed,
    all_passed: allPassed,
    stage_count: stages.length,
    passed_count: stages.length - failedStages.length,
    failed_count: failedStages.length,
    duration_ms: durationMs,
    writes_executed: 0,
    stages,
    executed_at: new Date().toISOString(),
  };
}

async function recordCanaryRun(supabase, { startedAt, report, authVia }) {
  if (!supabase || typeof supabase.from !== 'function') return;
  try {
    const failedSummary = report.stages
      .filter((s) => !s.passed)
      .map((s) => `${s.stage}: ${s.error}`)
      .join('; ')
      .slice(0, 500);

    const metadata = {
      ok: report.ok,
      stage_count: report.stage_count,
      passed_count: report.passed_count,
      failed_count: report.failed_count,
      writes_executed: 0,
      auth: authVia,
      stages: report.stages,
    };

    const insertChain = supabase
      .from('cron_execution_log')
      .insert({
        job_name: CRON_JOB_NAME,
        status: report.all_passed ? 'success' : 'error',
        started_at: new Date(startedAt).toISOString(),
        completed_at: new Date().toISOString(),
        duration_ms: report.duration_ms,
        result: metadata,
        error: report.all_passed ? null : (failedSummary || 'Sandbox Canary Stage Failed'),
      });

    const res = typeof insertChain?.abortSignal === 'function'
      ? await insertChain.abortSignal(AbortSignal.timeout(4000))
      : await insertChain;
    if (res?.error) {
      console.warn('[sandbox-lifecycle-canary] cron_execution_log write warning:', res.error.message || res.error);
    }
  } catch (err) {
    console.warn('[sandbox-lifecycle-canary] cron_execution_log write warning:', err?.message || err);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const auth = verifyCanaryAuth(req);
    if (!auth.ok) {
      return res.status(auth.status).json({
        success: false,
        error: { code: auth.code, message: auth.error },
      });
    }

    const startedAt = Date.now();
    const sb = getSupabase();
    const report = await runSandboxLifecycleCanary(sb);

    await recordCanaryRun(sb, {
      startedAt,
      report,
      authVia: auth.via,
    });

    const statusCode = report.all_passed ? 200 : 500;
    return res.status(statusCode).json({
      success: report.all_passed,
      job_name: CRON_JOB_NAME,
      status: report.all_passed ? 'success' : 'error',
      ...report,
      metadata: {
        auth: auth.via,
        stage_count: report.stage_count,
        passed_count: report.passed_count,
        failed_count: report.failed_count,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[internal/sandbox-lifecycle-canary] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
