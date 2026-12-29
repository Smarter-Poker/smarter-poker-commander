/**
 * Promotions Compliance, Money Hardening & Payout Lifecycle Helper
 *
 * Centralizes all server-side compliance and money safeguards for High Hands,
 * Promotion Awards, Drawings, and Progressive/Reserve Bad Beat Jackpots on
 * existing live PostgreSQL tables (zero schema changes required):
 *
 *  1. Self-Exclusion & Banned-Player Gate:
 *     Checks `commander_self_exclusions` (active, unlifted, unexpired, by
 *     member_id or player_id / linked user_id, venue or global/network scope)
 *     AND `commander_members.membership_status IN ('banned', 'suspended')`.
 *  2. Request-Level Idempotency:
 *     Uses `commander_floor_operation_receipts(venue_id, request_id, operation, intent, result)`
 *     so timeout-after-commit retries replay the exact stored receipt without
 *     double-paying or double-awarding.
 *  3. Auto-Draft W-2G Tax Events:
 *     Inserts an idempotent draft row into `commander_tax_events` whenever a
 *     payout meets or exceeds `minimumReportingAmount()` (w2gRules.js).
 *  4. Dual-Custody Second-Staff PIN Check:
 *     Enforces a second distinct authorized staff PIN for payouts meeting or
 *     exceeding `desk_customization.dual_custody_promo_threshold` (default $600,
 *     0 disables) without modifying `dualCustody.js`.
 *  5. Felt Photo Proof Validation:
 *     Validates data:image/* (<= 300 KB) or HTTPS image URLs for High Hands
 *     and Jackpot hits.
 *  6. Thermal Payout Slip + Digital Winner Receipt + Opted-In Big-Win Alerts:
 *     Queues `commander_print_jobs` (`job_type: 'payout'`, `status: 'queued'`),
 *     writes `commander_notifications` winner receipt + WebPush, and optionally
 *     notifies opted-in players when `big_win_player_alerts_enabled` is true.
 *  7. Promo Fund Solvency & Backup BBJ Auto-Seed:
 *     Computes Reserve Ratio / Burn-Rate warnings and atomically transfers
 *     configured seed amounts from a mapped Backup Pool on main BBJ hit.
 */
import crypto from 'node:crypto';
import { verifyPin } from './auth';
import { assertCardMatchesVenue, escapeIlikeExact, parseScanPayload } from './memberQrLookup';
import { openPinGate, sendPinRefusal } from './pinGuessBudget';
import { canDo, roleOf } from './promotionRoles';
import { isSameStaffIdentity, refuseWithoutDualCustody } from './dualCustody';
import { evaluateMemberExclusionRecord, exclusionAppliesToVenue, getExcludedPlayerIdsForVenue } from './selfExclusionGuard';
import {
  claimFloorReceipt,
  settleFloorReceipt,
  receiptConflict,
  isFloorRequestId,
} from './floorOperationServer';
import {
  minimumReportingAmount,
  BACKUP_WITHHOLDING_RATE,
  backupWithholdingAmount,
  backupWithholdingRequired,
} from './w2gRules';
import { lastTinStatus, NO_TIN_NOTE } from './taxEvents';
import { businessDateKey } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { enqueuePrintJob } from './printQueue';
import { sendWebPushToPlayer } from './webPushSender';
import { insertDedicatedRow, readDedicatedRows, toCents, fromCents, toVenueIdInt } from './dedicatedLedgerAdapter';
import { progressivePoolKey, staffActor } from './progressiveJackpotLedger';
import { DESK_VERSION_COLUMNS, patchDeskKeyIfUnchanged } from './deskCustomizationWrite';
import { computePromoFundSolvency } from './promotionsLedger';
import { readAllPages } from './pagedRead';
import { isAutomationPaused } from './automationPause';
import {
  loadEffectivePlayerNotificationPrefs,
  isBigWinNotificationOptedIn,
  isPushNotificationAllowed,
} from './playerNotificationPrefs';

export { computePromoFundSolvency };

export const DEFAULT_DUAL_CUSTODY_PROMO_THRESHOLD = 600;
export const MAX_FELT_PHOTO_BYTES = 300 * 1024;
export const MAX_FELT_PHOTO_URL_LENGTH = 2048;
export const MAX_BIG_WIN_ALERT_RECIPIENTS = 50;
export const RESERVE_POOL_KEYS = Object.freeze(['primary_bbj', 'backup_bbj', 'high_hand_pool', 'splash_pot_pool']);

export const DUAL_CUSTODY_THRESHOLD_PATH = ['dual_custody_promo_threshold'];
export const BIG_WIN_PLAYER_ALERTS_PATH = ['big_win_player_alerts_enabled'];
export const BACKUP_JACKPOT_MAP_PATH = ['backup_jackpot_map'];

const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const HTTPS_URL_RE = /^https:\/\/[^\s<>"'`]+$/i;
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

function roundMoney(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function isMissingTableError(error) {
  return Boolean(error && MISSING_TABLE_CODES.has(String(error.code || '')));
}

function exclusionAppliesToVenueOrGlobal(row, venueId) {
  if (!row) return false;
  const scope = String(row.scope || '').trim().toLowerCase();
  if (scope === 'network' || scope === 'global') return true;
  return exclusionAppliesToVenue(row, venueId);
}

/**
 * Pure reader for Promotions compliance & alert settings stored inside
 * `commander_venue_settings.desk_customization`.
 */
export function readPromoComplianceSettings(desk) {
  const obj = desk && typeof desk === 'object' ? desk : {};
  const promos = obj.promotions && typeof obj.promotions === 'object' ? obj.promotions : {};
  const rawThreshold = obj.dual_custody_promo_threshold ?? promos.dual_custody_promo_threshold;
  const parsedThreshold = rawThreshold === undefined || rawThreshold === null || rawThreshold === ''
    ? DEFAULT_DUAL_CUSTODY_PROMO_THRESHOLD
    : Number(rawThreshold);
  const dualCustodyThreshold = Number.isFinite(parsedThreshold) && parsedThreshold >= 0
    ? roundMoney(parsedThreshold)
    : DEFAULT_DUAL_CUSTODY_PROMO_THRESHOLD;

  const rawMap = obj.backup_jackpot_map && typeof obj.backup_jackpot_map === 'object' && !Array.isArray(obj.backup_jackpot_map)
    ? obj.backup_jackpot_map
    : {};
  const backupJackpotMap = {};
  for (const [mainId, backupId] of Object.entries(rawMap)) {
    const k = String(mainId || '').trim();
    const v = String(backupId || '').trim();
    if (k && v && k !== v) backupJackpotMap[k] = v;
  }

  return {
    tv_big_wins: promos.tv_big_wins !== false,
    dual_custody_promo_threshold: dualCustodyThreshold,
    big_win_player_alerts_enabled: obj.big_win_player_alerts_enabled === true,
    backup_jackpot_map: backupJackpotMap,
  };
}

/**
 * Pure validator for Felt Photo Proof attachments.
 * Accepts data:image/(png|jpeg|jpg|webp|gif);base64,... <= 300 KB or https:// URL.
 */
export function validateFeltPhotoProof(rawInput) {
  if (rawInput === undefined || rawInput === null) {
    return { ok: true, url: null, error: null };
  }
  const raw = String(rawInput).trim();
  if (!raw) return { ok: true, url: null, error: null };

  if (HTTPS_URL_RE.test(raw)) {
    if (raw.length > MAX_FELT_PHOTO_URL_LENGTH) {
      return { ok: false, url: null, error: 'Felt Photo Proof URL Is Too Long' };
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:') {
        return { ok: false, url: null, error: 'Felt Photo Proof Must Use HTTPS Or An Image Upload' };
      }
      return { ok: true, url: raw, error: null };
    } catch {
      return { ok: false, url: null, error: 'Felt Photo Proof URL Is Invalid' };
    }
  }

  const m = raw.match(DATA_IMAGE_RE);
  if (m) {
    const b64 = m[2].replace(/\s+/g, '');
    const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    const decodedBytes = Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
    if (decodedBytes === 0) {
      return { ok: false, url: null, error: 'Felt Photo Proof Image Is Empty' };
    }
    if (decodedBytes > MAX_FELT_PHOTO_BYTES) {
      return { ok: false, url: null, error: 'Felt Photo Proof Must Be 300 KB Or Smaller' };
    }
    const mime = m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase();
    return { ok: true, url: `data:image/${mime};base64,${b64}`, error: null };
  }

  return {
    ok: false,
    url: null,
    error: 'Felt Photo Proof Must Be A PNG, JPEG, WEBP, Or GIF Image Under 300 KB Or An HTTPS URL',
  };
}

/**
 * Pure solvency calculator is defined in promotionsLedger.js (client-safe)
 * and re-exported here for server callers.
 */

// ============================================================================
// 1. Self-Exclusion & Banned-Player Gate
// ============================================================================

/**
 * Checks whether a player/member is eligible to enter, win, or be paid a
 * promotion, high hand, drawing, or jackpot.
 * Fail-closed: DB errors return `{ eligible: false, status: 503 }`.
 */
export async function checkPromoPlayerEligibility(supabase, {
  venueId = null,
  memberId = null,
  playerId = null,
} = {}) {
  const cleanMemberId = memberId ? String(memberId).trim() : null;
  const cleanPlayerId = playerId ? String(playerId).trim() : null;

  if (!supabase || (!cleanMemberId && !cleanPlayerId)) {
    return { eligible: true, member: null, resolved_user_id: cleanPlayerId || null };
  }

  const nowMs = Date.now();
  const matchedMembers = [];
  const seenMemberIds = new Set();

  const addMembers = (rows) => {
    for (const row of rows || []) {
      if (!row?.id || seenMemberIds.has(String(row.id))) continue;
      seenMemberIds.add(String(row.id));
      matchedMembers.push(row);
    }
  };

  try {
    // 1. Look up commander_members within venue by memberId, playerId as member.id, or playerId as member.user_id
    if (venueId !== null && venueId !== undefined) {
      const lookups = [];
      if (cleanMemberId) {
        lookups.push(
          supabase
            .from('commander_members')
            .select('id, venue_id, user_id, first_name, last_name, membership_status, membership_active, notes')
            .eq('venue_id', venueId)
            .eq('id', cleanMemberId)
            .limit(5)
        );
      }
      if (cleanPlayerId) {
        if (cleanPlayerId !== cleanMemberId) {
          lookups.push(
            supabase
              .from('commander_members')
              .select('id, venue_id, user_id, first_name, last_name, membership_status, membership_active, notes')
              .eq('venue_id', venueId)
              .eq('id', cleanPlayerId)
              .limit(5)
          );
        }
        lookups.push(
          supabase
            .from('commander_members')
            .select('id, venue_id, user_id, first_name, last_name, membership_status, membership_active, notes')
            .eq('venue_id', venueId)
            .eq('user_id', cleanPlayerId)
            .limit(5)
        );
      }

      const memberResults = await Promise.all(lookups);
      for (const res of memberResults) {
        if (res?.error) {
          if (isMissingTableError(res.error)) continue;
          console.warn('[promotionCompliance] member eligibility lookup error:', res.error.message || res.error);
          return {
            eligible: false,
            unavailable: true,
            status: 503,
            code: 'COMPLIANCE_CHECK_UNAVAILABLE',
            error: 'Could Not Verify Player Eligibility. Please Try Again.',
          };
        }
        addMembers(res?.data);
      }
    }

    // Check banned / suspended / note-tagged self-exclusion on matched members
    for (const member of matchedMembers) {
      const status = String(member.membership_status || '').trim().toLowerCase();
      if (status === 'banned' || status === 'suspended') {
        return {
          eligible: false,
          status: 403,
          code: 'PLAYER_BANNED',
          error: status === 'banned'
            ? 'Player Is Banned And Ineligible For Promotions Or Payouts'
            : 'Player Is Suspended And Ineligible For Promotions Or Payouts',
          member_id: member.id,
          membership_status: status,
        };
      }
      const verdict = evaluateMemberExclusionRecord({ member, nowMs });
      if (verdict.excluded) {
        return {
          eligible: false,
          status: 403,
          code: 'PLAYER_EXCLUDED',
          error: 'Player Has An Active Self-Exclusion And Is Ineligible For Promotions Or Payouts',
          member_id: member.id,
          exclusion_type: verdict.exclusion_type,
          expires_at: verdict.expires_at,
        };
      }
    }

    // 2. Check commander_self_exclusions by BOTH member_id and player_id (including linked member.user_id)
    const candidateMemberIds = [...new Set([
      cleanMemberId,
      ...matchedMembers.map((m) => String(m.id)),
    ].filter(Boolean))];
    const candidatePlayerIds = [...new Set([
      cleanPlayerId,
      ...matchedMembers.map((m) => (m.user_id ? String(m.user_id) : null)),
    ].filter(Boolean))];

    const exLookups = [];
    if (candidateMemberIds.length > 0) {
      exLookups.push(
        supabase
          .from('commander_self_exclusions')
          .select('id, venue_id, member_id, player_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
          .in('member_id', candidateMemberIds)
          .is('lifted_at', null)
          .limit(50)
      );
    }
    if (candidatePlayerIds.length > 0) {
      exLookups.push(
        supabase
          .from('commander_self_exclusions')
          .select('id, venue_id, member_id, player_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
          .in('player_id', candidatePlayerIds)
          .is('lifted_at', null)
          .limit(50)
      );
    }

    if (exLookups.length > 0) {
      const exResults = await Promise.all(exLookups);
      for (const res of exResults) {
        if (res?.error) {
          if (isMissingTableError(res.error)) continue;
          console.warn('[promotionCompliance] self-exclusion lookup error:', res.error.message || res.error);
          return {
            eligible: false,
            unavailable: true,
            status: 503,
            code: 'COMPLIANCE_CHECK_UNAVAILABLE',
            error: 'Could Not Verify Responsible Gaming Exclusion Status. Please Try Again.',
          };
        }
        for (const row of res?.data || []) {
          if (!exclusionAppliesToVenueOrGlobal(row, venueId)) continue;
          const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
          if (verdict.excluded) {
            return {
              eligible: false,
              status: 403,
              code: 'PLAYER_EXCLUDED',
              error: 'Player Has An Active Self-Exclusion And Is Ineligible For Promotions Or Payouts',
              exclusion_id: row.id || null,
              exclusion_type: verdict.exclusion_type,
              expires_at: verdict.expires_at,
            };
          }
        }
      }
    }

    const primaryMember = matchedMembers[0] || null;
    const resolvedUserId = primaryMember?.user_id
      || (cleanPlayerId && cleanPlayerId !== primaryMember?.id ? cleanPlayerId : null)
      || null;

    return {
      eligible: true,
      member: primaryMember,
      resolved_user_id: resolvedUserId,
    };
  } catch (err) {
    console.warn('[promotionCompliance] eligibility check failed:', err?.message || err);
    return {
      eligible: false,
      unavailable: true,
      status: 503,
      code: 'COMPLIANCE_CHECK_UNAVAILABLE',
      error: 'Could Not Verify Player Eligibility. Please Try Again.',
    };
  }
}

/**
 * Writes HTTP 403 / 503 and returns `{ refused: true, verdict }` if player is ineligible.
 */
export async function refuseIneligiblePromoPlayer(supabase, res, { venueId = null, memberId = null, playerId = null } = {}) {
  const verdict = await checkPromoPlayerEligibility(supabase, { venueId, memberId, playerId });
  if (!verdict.eligible) {
    res.status(verdict.status || 403).json({
      success: false,
      code: verdict.code || 'PLAYER_EXCLUDED',
      error: verdict.error || 'Player Is Ineligible For Promotions Or Payouts',
    });
    return { refused: true, verdict };
  }
  return { refused: false, verdict };
}

/**
 * Returns the set of drawing entry keys that belong to self-excluded, banned,
 * or suspended players (matching member_id, player_id, or linked user_id).
 */
export async function getIneligibleDrawingEntryKeys(supabase, venueId, entries = []) {
  const ineligibleKeys = new Set();
  if (!supabase || !venueId || !Array.isArray(entries) || entries.length === 0) return ineligibleKeys;

  const memberEntries = entries.filter((e) => e && e.member_id);
  if (memberEntries.length === 0) return ineligibleKeys;

  const nowMs = Date.now();
  const memberIds = [...new Set(memberEntries.map((e) => String(e.member_id)))];
  const userIdByMemberId = new Map();

  // 1. Check commander_members status & resolve linked user_ids in chunks of 100
  for (let i = 0; i < memberIds.length; i += 100) {
    const chunk = memberIds.slice(i, i + 100);
    const { data: members, error } = await supabase
      .from('commander_members')
      .select('id, user_id, membership_status, notes')
      .eq('venue_id', venueId)
      .in('id', chunk)
      .limit(100);
    if (error) {
      if (isMissingTableError(error)) break;
      throw error;
    }
    for (const m of members || []) {
      if (m.user_id) userIdByMemberId.set(String(m.id), String(m.user_id));
      const verdict = evaluateMemberExclusionRecord({ member: m, nowMs });
      if (verdict.excluded) {
        for (const entry of memberEntries) {
          if (String(entry.member_id) === String(m.id)) ineligibleKeys.add(entry.key);
        }
      }
    }
  }

  // 2. Check commander_self_exclusions (active, unlifted, unexpired) scoped to venue/network/global, paginated
  const venueInt = toVenueIdInt(venueId);
  const venueFilter = Number.isInteger(venueInt)
    ? `venue_id.eq.${venueInt},scope.eq.network,scope.eq.global,venue_id.is.null`
    : `venue_id.eq.${String(venueId)},scope.eq.network,scope.eq.global,venue_id.is.null`;
  let exRows = [];
  try {
    const paged = await readAllPages(
      () => supabase
        .from('commander_self_exclusions')
        .select('id, venue_id, member_id, player_id, exclusion_type, exclusion_status, scope, expires_at, lifted_at')
        .is('lifted_at', null)
        .or(venueFilter),
      { maxRows: 50000 }
    );
    exRows = paged.rows || [];
  } catch (exErr) {
    if (!isMissingTableError(exErr)) {
      throw exErr;
    }
  }

  const excludedMemberIds = new Set();
  const excludedPlayerIds = new Set();
  for (const row of exRows || []) {
    if (!exclusionAppliesToVenueOrGlobal(row, venueId)) continue;
    const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
    if (!verdict.excluded) continue;
    if (row.member_id) excludedMemberIds.add(String(row.member_id));
    if (row.player_id) excludedPlayerIds.add(String(row.player_id));
  }

  for (const entry of memberEntries) {
    const mid = String(entry.member_id);
    const uid = userIdByMemberId.get(mid) || null;
    if (excludedMemberIds.has(mid) || excludedPlayerIds.has(mid) || (uid && excludedPlayerIds.has(uid))) {
      ineligibleKeys.add(entry.key);
    }
  }

  return ineligibleKeys;
}

// ============================================================================
// 2. Request-Level Idempotency (commander_floor_operation_receipts)
// ============================================================================

export function readIdempotencyKey(req) {
  const fromHeader = req?.headers?.['idempotency-key']
    || req?.headers?.['Idempotency-Key']
    || req?.headers?.['x-idempotency-key'];
  const raw = fromHeader || req?.body?.idempotency_key || '';
  const trimmed = String(raw || '').trim();
  return trimmed ? trimmed.slice(0, 128) : null;
}

/**
 * Normalizes any non-empty idempotency key string into a deterministic UUID
 * suitable for `commander_floor_operation_receipts.request_id` (type uuid).
 */
export function normalizeIdempotencyUuid(rawKey, operation = 'promo') {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) return null;
  if (isFloorRequestId(trimmed)) return trimmed.toLowerCase();
  const hex = crypto.createHash('sha256').update(`promo-idem:${operation}:${trimmed}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Claim or replay a request-level idempotency receipt.
 * If a previous attempt already committed, immediately replays the exact stored
 * status & JSON payload (`handled: true`).
 */
export async function beginPromoIdempotency(supabase, req, res, { venueId, operation, intent }) {
  /** @type {(httpStatus?: any, body?: any) => Promise<void>} */
  const noopCommit = async (_httpStatus, _body) => {};
  const rawKey = readIdempotencyKey(req);
  if (!rawKey) {
    return { active: false, handled: false, commit: noopCommit, fail: async () => {} };
  }

  const requestId = normalizeIdempotencyUuid(rawKey, operation);
  const venueInt = toVenueIdInt(venueId);
  if (!requestId || !Number.isInteger(venueInt)) {
    return { active: false, handled: false, commit: noopCommit, fail: async () => {} };
  }

  let claim;
  try {
    claim = await claimFloorReceipt(supabase, venueInt, requestId, operation, intent || {});
  } catch (err) {
    if (isMissingTableError(err)) {
      return { active: false, handled: false, commit: noopCommit, fail: async () => {} };
    }
    throw err;
  }

  if (claim.state === 'replay') {
    const stored = claim.result && typeof claim.result === 'object' ? claim.result : {};
    const status = Number(stored.http_status) || 200;
    const body = stored.body !== undefined ? stored.body : stored;
    res.setHeader('Idempotency-Replayed', 'true');
    res.status(status).json(body);
    return { active: true, handled: true, replayed: true, commit: noopCommit, fail: async () => {} };
  }

  if (claim.state !== 'claimed') {
    receiptConflict(res, claim);
    return { active: true, handled: true, replayed: false, commit: noopCommit, fail: async () => {} };
  }

  let settled = false;
  return {
    active: true,
    handled: false,
    requestId,
    async commit(httpStatus, body) {
      if (settled) return;
      settled = true;
      const { error } = await settleFloorReceipt(supabase, venueInt, requestId, {
        status: 'succeeded',
        http_status: httpStatus,
        body,
      });
      if (error) {
        console.warn('[promotionCompliance] receipt settle warning:', error.message || error);
      }
    },
    async fail() {
      if (settled) return;
      settled = true;
      const { error } = await settleFloorReceipt(supabase, venueInt, requestId, { status: 'failed' });
      if (error) {
        console.warn('[promotionCompliance] receipt fail-mark warning:', error.message || error);
      }
    },
  };
}

// ============================================================================
// 3. Dual-Custody Second-Staff PIN Verification
// ============================================================================

function sameStaffIdentity(a, b) {
  if (!a || !b || a === true || b === true) return false;
  if (a.id && b.id && String(a.id) === String(b.id)) return true;
  const aUid = a.user_id || a.linked_user_id || null;
  const bUid = b.user_id || b.linked_user_id || null;
  if (aUid && bUid && String(aUid) === String(bUid)) return true;
  return false;
}

/**
 * Enforces a second distinct staff PIN for promotion/high-hand/jackpot payouts
 * meeting or exceeding `desk_customization.dual_custody_promo_threshold`
 * (default $600; 0 disables).
 */
/**
 * Verifies a staff PIN or staff badge QR for a promotion payout approval, with
 * the PIN guess budget. Answers the request and returns null on any refusal;
 * returns { staff, method } otherwise. Shared by the dual-custody second staff
 * and the expired-ID manager override (promoPayoutIdStop.js): one verifier.
 */
export async function verifyPromoStaffPin(supabase, res, {
  pin = '', venueId = null, actorStaff = null, tag = 'promo-dual-custody', verifyPinFn = verifyPin,
  codes = { invalid: 'INVALID_APPROVER_PIN', wrongVenue: 'DUAL_CUSTODY_WRONG_VENUE' }, extra = {}, who = 'Second Staff',
} = {}) {
  const pinGate = await openPinGate(supabase, { staff: actorStaff, venueId, tag });
  if (pinGate.refusal) {
    sendPinRefusal(res, pinGate.refusal);
    return null;
  }

  let approver = null;
  const parsedBadge = parseScanPayload(pin);
  const isBadgeScan = /^STAFF-[A-Za-z0-9-]{2,}$/i.test(parsedBadge);
  if (isBadgeScan) {
    const otherClub = assertCardMatchesVenue(parsedBadge, venueId);
    if (otherClub) {
      res.status(403).json({
        success: false,
        code: codes.wrongVenue,
        ...extra,
        error: otherClub.error,
      });
      return null;
    }
    if (supabase && typeof supabase.from === 'function') {
      const { data: badgeStaff, error: badgeErr } = await supabase
        .from('commander_staff')
        .select('id, venue_id, user_id, linked_user_id, role, is_active, display_name')
        .eq('venue_id', venueId)
        .ilike('qr_code', escapeIlikeExact(parsedBadge))
        .eq('is_active', true)
        .maybeSingle();
      if (!badgeErr && badgeStaff) approver = badgeStaff;
    }
  } else {
    approver = await verifyPinFn(venueId, pin);
  }
  if (!approver || approver.is_active === false) {
    const locked = await pinGate.fail();
    if (locked) {
      sendPinRefusal(res, locked);
      return null;
    }
    res.status(403).json({
      success: false,
      code: codes.invalid,
      ...extra,
      error: isBadgeScan ? `Invalid ${who} PIN Or Badge QR` : `Invalid ${who} PIN`,
    });
    return null;
  }

  if (approver.venue_id !== undefined && approver.venue_id !== null && String(approver.venue_id) !== String(venueId)) {
    res.status(403).json({
      success: false,
      code: codes.wrongVenue,
      ...extra,
      error: 'Approving Staff Is Not Authorized For This Venue',
    });
    return null;
  }

  return { staff: approver, method: isBadgeScan ? 'staff_badge' : 'pin' };
}

export async function refuseLoweringPromoDualCustodyThreshold(supabase, req, res, {
  venueId,
  actorStaff,
  terminalStaff = null,
  nextThreshold,
} = {}) {
  const numericNext = roundMoney(Number(nextThreshold));
  const { data: settingsRow, error: settingsErr } = await supabase
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();

  if (settingsErr && !isMissingTableError(settingsErr)) {
    console.error('[promotionCompliance] threshold read error:', settingsErr.message || settingsErr);
    res.status(503).json({
      success: false,
      code: 'DUAL_CUSTODY_CHECK_UNAVAILABLE',
      error: 'Could Not Read Current Promotion Dual Custody Settings',
    });
    return true;
  }

  const current = readPromoComplianceSettings(settingsRow?.desk_customization).dual_custody_promo_threshold;
  const isLoweringOrDisabling = numericNext === 0 || numericNext < current;
  if (!isLoweringOrDisabling) return false;

  // Venue owner may lower/disable directly; non-owner managers require a second distinct manager co-sign
  if (roleOf(actorStaff) === 'owner') return false;

  return await refuseWithoutDualCustody(supabase, res, {
    venueId,
    amount: 0,
    actorStaff,
    terminalStaff,
    req,
    what: 'Lowering Or Disabling The Promotion Dual-Custody Threshold',
    forceDualCustody: true,
  });
}

export async function refuseCompSelfDealing(supabase, req, res, {
  venueId,
  actorStaff,
  terminalStaff = null,
  targetMember = null,
  targetPlayerId = null,
  approvalOut = null,
} = {}) {
  const targetDescriptor = {
    id: targetMember?.id || null,
    user_id: targetMember?.user_id || targetPlayerId || null,
  };
  const staffMemberIds = [actorStaff?.member_id, terminalStaff?.member_id]
    .filter(Boolean)
    .map((v) => String(v).trim().toLowerCase());
  const targetMemberId = targetMember?.id ? String(targetMember.id).trim().toLowerCase() : '';

  const actorIsTarget =
    isSameStaffIdentity(actorStaff, targetDescriptor)
    || (terminalStaff && isSameStaffIdentity(terminalStaff, targetDescriptor))
    || Boolean(targetMemberId && staffMemberIds.includes(targetMemberId));

  if (!actorIsTarget) return false;

  const selfId = actorStaff?.id || actorStaff?.user_id || actorStaff?.linked_user_id || 'self';
  return await refuseWithoutDualCustody(supabase, res, {
    venueId,
    amount: 0,
    actorStaff,
    terminalStaff,
    req,
    what: 'A Comp Action On Your Own Account',
    processedBy: String(selfId),
    forceDualCustody: true,
    approvalOut,
  });
}

export async function enforcePromoDualCustody(supabase, req, res, {
  venueId = null,
  amount = 0,
  actorStaff = null,
  what = 'Promotion Payout',
  verifyPinFn = verifyPin,
} = {}) {
  const numericAmount = roundMoney(Number(amount) || 0);
  if (!(numericAmount > 0)) {
    return { ok: true, required: false, threshold: DEFAULT_DUAL_CUSTODY_PROMO_THRESHOLD, approver: null };
  }

  const { data: settingsRow, error: settingsErr } = await supabase
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();

  if (settingsErr && !isMissingTableError(settingsErr)) {
    console.error('[promotionCompliance] dual-custody threshold lookup error:', settingsErr.message || settingsErr);
    res.status(503).json({
      success: false,
      code: 'DUAL_CUSTODY_CHECK_UNAVAILABLE',
      error: 'Could Not Read The Dual Custody Threshold. Please Try Again.',
    });
    return { ok: false, responded: true };
  }

  const settings = readPromoComplianceSettings(settingsRow?.desk_customization);
  const threshold = settings.dual_custody_promo_threshold;

  if (threshold <= 0 || numericAmount < threshold) {
    return { ok: true, required: false, threshold, approver: null };
  }

  const rawPin = req?.body?.approver_pin
    ?? req?.body?.approver_qr
    ?? req?.body?.second_staff_pin
    ?? req?.body?.dual_custody_pin
    ?? req?.headers?.['x-approver-pin']
    ?? req?.headers?.['x-approver-qr']
    ?? '';
  const pin = String(rawPin || '').trim();

  if (!pin) {
    res.status(409).json({
      success: false,
      code: 'DUAL_CUSTODY_REQUIRED',
      threshold,
      amount: numericAmount,
      error: `Second Staff PIN Required For ${what} Of $${threshold.toLocaleString('en-US')} Or More`,
    });
    return { ok: false, responded: true };
  }

  const verified = await verifyPromoStaffPin(supabase, res, { pin, venueId, actorStaff, verifyPinFn, extra: { threshold } });
  if (!verified) return { ok: false, responded: true };
  const approver = verified.staff;
  const isBadgeScan = verified.method === 'staff_badge';

  if (!canDo(approver, 'promo.dual_custody_approve')) {
    res.status(403).json({
      success: false,
      code: 'DUAL_CUSTODY_ROLE_FORBIDDEN',
      threshold,
      error: 'An Authorized Second Staff Member Must Approve This Payout',
    });
    return { ok: false, responded: true };
  }

  if (sameStaffIdentity(actorStaff, approver)) {
    res.status(403).json({
      success: false,
      code: 'DUAL_CUSTODY_SAME_STAFF',
      threshold,
      error: 'A Different Authorized Staff Member Must Enter Their PIN',
    });
    return { ok: false, responded: true };
  }

  return {
    ok: true,
    required: true,
    threshold,
    approver: {
      id: approver.id || null,
      display_name: approver.display_name || approver.name || 'Staff',
      role: String(approver.role || '').trim().toLowerCase(),
      approved_at: new Date().toISOString(),
      authorization_method: isBadgeScan ? 'staff_badge' : 'pin',
    },
  };
}

// ============================================================================
// 4. Auto-Draft W-2G Tax Event
// ============================================================================

export async function resolveMemberUserId(supabase, venueId, memberId, playerId) {
  if (!supabase) return playerId || null;
  const cleanMemberId = memberId ? String(memberId).trim() : null;
  const cleanPlayerId = playerId ? String(playerId).trim() : null;

  if (cleanMemberId && venueId !== null && venueId !== undefined) {
    const { data, error } = await supabase
      .from('commander_members')
      .select('id, user_id')
      .eq('venue_id', venueId)
      .eq('id', cleanMemberId)
      .maybeSingle();
    if (!error && data?.user_id) return data.user_id;
  }

  if (cleanPlayerId && venueId !== null && venueId !== undefined) {
    const { data, error } = await supabase
      .from('commander_members')
      .select('id, user_id')
      .eq('venue_id', venueId)
      .eq('id', cleanPlayerId)
      .maybeSingle();
    if (!error && data) {
      return data.user_id || null;
    }
  }

  return cleanPlayerId || null;
}

export async function resolvePromoTaxContext(supabase, {
  venueId = null,
  amount = 0,
  paidAt = null,
  timeZone = null,
  rolloverHour = null,
} = {}) {
  const gross = roundMoney(Math.max(0, Number(amount) || 0));
  let tz = timeZone;
  let roll = rolloverHour;
  if (!tz && supabase && venueId) {
    const ctx = await fetchVenueBusinessContext(supabase, venueId);
    tz = ctx.timeZone;
    roll = ctx.rolloverHour;
  }
  const paidDate = paidAt ? new Date(paidAt) : new Date();
  const eventDate = businessDateKey(
    Number.isNaN(paidDate.getTime()) ? new Date() : paidDate,
    tz || 'America/Chicago',
    roll ?? 0
  );
  const minInfo = minimumReportingAmount(eventDate);
  return {
    gross,
    eventDate,
    threshold: minInfo.amount,
    reportable: gross >= minInfo.amount,
  };
}

/**
 * Automatically creates an idempotent draft row in `commander_tax_events`
 * whenever a high hand, promotion award, or jackpot payout meets or exceeds
 * `minimumReportingAmount()` (w2gRules.js).
 */
export async function draftPromoW2gTaxEvent(supabase, {
  venueId = null,
  eventType = 'promotion',
  amount = 0,
  playerId = null,
  memberId = null,
  playerName = '',
  sourceKey = '',
  description = '',
  paidAt = null,
  timeZone = null,
  rolloverHour = null,
} = {}) {
  try {
    const gross = roundMoney(Math.max(0, Number(amount) || 0));
    if (!supabase || !venueId || gross <= 0) {
      return { created: false, reportable: false, duplicate: false, threshold: null, event: null };
    }

    let tz = timeZone;
    let roll = rolloverHour;
    if (!tz) {
      const ctx = await fetchVenueBusinessContext(supabase, venueId);
      tz = ctx.timeZone;
      roll = ctx.rolloverHour;
    }

    const paidDate = paidAt ? new Date(paidAt) : new Date();
    const eventDate = businessDateKey(Number.isNaN(paidDate.getTime()) ? new Date() : paidDate, tz, roll ?? 0);
    const minInfo = minimumReportingAmount(eventDate);

    if (gross < minInfo.amount) {
      return { created: false, reportable: false, duplicate: false, threshold: minInfo.amount, event: null };
    }

    const cleanSource = String(sourceKey || '').trim();
    const sourceTag = cleanSource ? `[Source: ${cleanSource}]` : '';
    const allowedTypes = new Set(['high_hand', 'bad_beat_jackpot', 'promotion', 'cash_jackpot', 'other']);
    const normalizedType = allowedTypes.has(eventType) ? eventType : 'promotion';

    // Idempotent dedupe by sourceTag within venue + event_type + event_date
    if (sourceTag) {
      const { data: candidates, error: dupErr } = await supabase
        .from('commander_tax_events')
        .select('id, event_type, event_date, gross_amount, w2g_generated, notes')
        .eq('venue_id', toVenueIdInt(venueId))
        .eq('event_type', normalizedType)
        .eq('event_date', eventDate)
        .limit(200);
      if (dupErr && !isMissingTableError(dupErr)) {
        console.warn('[promotionCompliance] W-2G dedupe lookup warning:', dupErr.message || dupErr);
      } else if (Array.isArray(candidates)) {
        const hit = candidates.find((row) => String(row.notes || '').includes(sourceTag));
        if (hit) {
          return { created: false, reportable: true, duplicate: true, threshold: minInfo.amount, event: hit };
        }
      }
    }

    const resolvedUserId = await resolveMemberUserId(supabase, venueId, memberId, playerId);
    const tinStatus = await lastTinStatus(supabase, venueId, resolvedUserId);
    const withholdingReq = backupWithholdingRequired(tinStatus);
    const withholdingAmt = withholdingReq ? backupWithholdingAmount(normalizedType, gross, gross) : null;

    const noteParts = [
      playerName ? `[Player: ${String(playerName).trim()}]` : '',
      sourceTag,
      description ? String(description).trim() : '',
      !tinStatus ? NO_TIN_NOTE : '',
    ].filter(Boolean);

    const insertRow = {
      venue_id: toVenueIdInt(venueId),
      player_id: resolvedUserId || null,
      event_type: normalizedType,
      event_date: eventDate,
      gross_amount: gross,
      buy_in: 0,
      net_amount: gross,
      withholding_required: withholdingReq,
      withholding_rate: withholdingReq ? BACKUP_WITHHOLDING_RATE : null,
      withholding_amount: withholdingAmt,
      w2g_generated: false,
      tin_status: tinStatus || null,
      tin_status_at: tinStatus ? new Date().toISOString() : null,
      notes: noteParts.join(' '),
    };

    const { data: inserted, error: insertErr } = await supabase
      .from('commander_tax_events')
      .insert(insertRow)
      .select('*')
      .maybeSingle();

    if (insertErr) {
      if (!isMissingTableError(insertErr)) {
        console.warn('[promotionCompliance] W-2G draft insert warning:', insertErr.message || insertErr);
      }
      return { created: false, reportable: true, duplicate: false, threshold: minInfo.amount, event: null };
    }

    return { created: true, reportable: true, duplicate: false, threshold: minInfo.amount, event: inserted || null };
  } catch (err) {
    console.warn('[promotionCompliance] draftPromoW2gTaxEvent warning:', err?.message || err);
    return { created: false, reportable: false, duplicate: false, threshold: null, event: null };
  }
}

/**
 * Cleans up auto-drafted W-2G tax events when a paid promotion award is voided.
 * Deletes ungenerated drafts (`w2g_generated` falsy) and appends `[VOIDED]` to
 * already-generated W-2G records so IRS audit trails stay accurate.
 */
export async function voidPromoW2gTaxEvents(supabase, { venueId = null, sourceKey = '' } = {}) {
  const result = { matched: 0, deleted: 0, annotated: 0 };
  try {
    const cleanSource = String(sourceKey || '').trim();
    const venueInt = toVenueIdInt(venueId);
    if (!supabase || !cleanSource || !Number.isInteger(venueInt)) {
      return result;
    }
    const sourceTag = `[Source: ${cleanSource}]`;
    let rows = [];
    try {
      const paged = await readAllPages(
        () => supabase
          .from('commander_tax_events')
          .select('id, w2g_generated, notes')
          .eq('venue_id', venueInt),
        { maxRows: 50000 }
      );
      rows = paged.rows || [];
    } catch (readErr) {
      if (!isMissingTableError(readErr)) {
        console.warn('[promotionCompliance] voidPromoW2gTaxEvents read warning:', readErr?.message || readErr);
      }
      return result;
    }

    const matching = rows.filter((row) => String(row.notes || '').includes(sourceTag));
    result.matched = matching.length;
    for (const row of matching) {
      if (!row.w2g_generated) {
        const { error: delErr } = await supabase
          .from('commander_tax_events')
          .delete()
          .eq('id', row.id)
          .eq('venue_id', venueInt);
        if (delErr) {
          console.warn('[promotionCompliance] voidPromoW2gTaxEvents delete warning:', delErr.message || delErr);
        } else {
          result.deleted += 1;
        }
      } else {
        const existingNotes = String(row.notes || '').trim();
        if (!existingNotes.includes('[VOIDED]')) {
          const { error: updErr } = await supabase
            .from('commander_tax_events')
            .update({ notes: `${existingNotes} [VOIDED]`.trim() })
            .eq('id', row.id)
            .eq('venue_id', venueInt);
          if (updErr) {
            console.warn('[promotionCompliance] voidPromoW2gTaxEvents annotate warning:', updErr.message || updErr);
          } else {
            result.annotated += 1;
          }
        }
      }
    }
    return result;
  } catch (err) {
    console.warn('[promotionCompliance] voidPromoW2gTaxEvents warning:', err?.message || err);
    return result;
  }
}

// ============================================================================
// 5. Thermal Payout Slip + Digital Winner Receipt + Opted-In Big-Win Alerts
// ============================================================================

/**
 * Builds the structured thermal payout slip payload passed either to
 * `enqueuePrintJob` or directly to `fn_commander_promo_payout_atomic`.
 */
export function buildPromoPayoutSlipPayload({
  kind = 'promotion',
  winnerName = 'Winner',
  amount = 0,
  promotionName = 'Room Promotion',
  tableNumber = null,
  handDescription = '',
  paidAt = null,
  paidBy = 'Staff',
  dualCustodyApprover = null,
  w2gRequired = false,
  referenceId = '',
  verificationToken = '',
  verificationUrl = '',
  verificationQrDataUrl = '',
} = {}) {
  const amt = roundMoney(Math.max(0, Number(amount) || 0));
  if (!(amt > 0)) return null;

  const kindLabel = kind === 'high_hand'
    ? 'High Hand Payout'
    : kind === 'bad_beat'
      ? 'Bad Beat Jackpot Payout'
      : kind === 'drawing'
        ? 'Drawing Winner Payout'
        : 'Promotion Payout';
  const stamp = paidAt || new Date().toISOString();

  const lines = [
    { label: 'Payout', value: `$${amt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` },
    { label: 'Type', value: kindLabel },
    { label: 'Promotion', value: String(promotionName || kindLabel) },
    ...(tableNumber ? [{ label: 'Table', value: `Table ${tableNumber}` }] : []),
    ...(handDescription ? [{ label: 'Reason', value: String(handDescription) }] : []),
    ...(paidBy ? [{ label: 'Paid By', value: String(paidBy) }] : []),
    ...(dualCustodyApprover?.display_name ? [{
      label: dualCustodyApprover.authorization_method === 'pin' ? 'PIN Authorized By' : 'Dual-Custody Approver',
      value: String(dualCustodyApprover.display_name),
    }] : []),
    { label: 'W-2G Form', value: w2gRequired ? 'Required - Collect TIN' : 'Not Required' },
    ...(referenceId ? [{ label: 'Reference', value: String(referenceId) }] : []),
  ];

  const receipt = {
    receipt_kind: 'payout_slip',
    slip_type: 'payout_slip',
    actionType: 'payout',
    receipt_label: kindLabel,
    tournamentName: promotionName || kindLabel,
    playerName: winnerName || 'Winner',
    amount: amt,
    timestamp: stamp,
    table_number: tableNumber || null,
    paid_by: paidBy || 'Staff',
    dual_custody_approver: dualCustodyApprover?.display_name || null,
    w2g_required: Boolean(w2gRequired),
    reference_id: referenceId || null,
    ...(verificationToken ? { verification_token: String(verificationToken) } : {}),
    ...(verificationUrl ? { verification_url: String(verificationUrl) } : {}),
    ...(verificationQrDataUrl ? { verification_qr_data_url: String(verificationQrDataUrl) } : {}),
    lines,
  };

  /** @type {Record<string, any>} */
  const meta = {
    slip_type: 'payout_slip',
    kind,
    reference_id: referenceId || null,
    w2g_required: Boolean(w2gRequired),
  };

  return {
    title: `${kindLabel}: ${winnerName || 'Winner'} ($${amt.toLocaleString('en-US')})`,
    source: 'promotions_payout',
    receipts: [receipt],
    meta,
  };
}

/**
 * Queues a thermal payout voucher in `commander_print_jobs` using live CHECK
 * values (`job_type: 'payout'`, `status: 'queued'`) with structured slip_type
 * payload. Non-blocking; never throws.
 */
export async function enqueuePromoPayoutSlip(supabase, {
  venueId = null,
  kind = 'promotion',
  winnerName = 'Winner',
  amount = 0,
  promotionName = 'Room Promotion',
  tableNumber = null,
  handDescription = '',
  paidAt = null,
  paidBy = 'Staff',
  paidById = null,
  dualCustodyApprover = null,
  w2gRequired = false,
  referenceId = '',
  verificationToken = '',
  verificationUrl = '',
  verificationQrDataUrl = '',
} = {}) {
  try {
    if (!supabase || !venueId) return null;
    const built = buildPromoPayoutSlipPayload({
      kind,
      winnerName,
      amount,
      promotionName,
      tableNumber,
      handDescription,
      paidAt,
      paidBy,
      dualCustodyApprover,
      w2gRequired,
      referenceId,
      verificationToken,
      verificationUrl,
      verificationQrDataUrl,
    });
    if (!built) return null;

    return await enqueuePrintJob(supabase, {
      venueId,
      jobType: 'payout',
      title: built.title,
      source: built.source,
      tableNumber: tableNumber || null,
      createdBy: paidById || null,
      receipts: built.receipts,
      meta: built.meta,
    });
  } catch (err) {
    console.warn('[promotionCompliance] enqueuePromoPayoutSlip warning:', err?.message || err);
    return null;
  }
}

/**
 * Records a digital winner receipt in `commander_notifications` (channel: in_app,
 * notification_type: winner) and attempts WebPush via `sendWebPushToPlayer`.
 * Non-blocking; never fails a payout.
 */
export async function sendWinnerDigitalReceipt(supabase, {
  venueId = null,
  playerId = null,
  memberId = null,
  winnerName = 'Winner',
  kind = 'promotion',
  amount = 0,
  promotionName = 'Room Promotion',
  referenceId = '',
  paidAt = null,
} = {}) {
  try {
    const amt = roundMoney(Math.max(0, Number(amount) || 0));
    if (!supabase || !venueId || amt <= 0) {
      return { notification_id: null, push: { sent: 0, skipped: 'invalid_input' } };
    }

    const resolvedUserId = await resolveMemberUserId(supabase, venueId, memberId, playerId);
    const formatted = `$${amt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const title = kind === 'high_hand'
      ? `High Hand Winner Receipt: ${formatted}`
      : kind === 'bad_beat'
        ? `Bad Beat Jackpot Receipt: ${formatted}`
        : kind === 'drawing'
          ? `Drawing Winner Receipt: ${formatted}`
          : `Promotion Payout Receipt: ${formatted}`;
    const message = `${winnerName || 'Winner'} Paid ${formatted} For ${promotionName || 'Room Promotion'}.`;
    const nowIso = paidAt || new Date().toISOString();

    let notificationId = null;
    const { data: notif, error: notifErr } = await supabase
      .from('commander_notifications')
      .insert({
        venue_id: toVenueIdInt(venueId),
        player_id: resolvedUserId || null,
        notification_type: 'winner',
        channel: 'in_app',
        status: 'sent',
        title,
        message,
        sent_at: nowIso,
        metadata: {
          receipt_type: 'promo_payout',
          kind,
          amount: amt,
          promotion_name: promotionName || null,
          winner_name: winnerName || null,
          reference_id: referenceId || null,
          paid_at: nowIso,
        },
      })
      .select('id')
      .maybeSingle();

    if (notifErr) {
      if (!isMissingTableError(notifErr)) {
        console.warn('[promotionCompliance] winner notification insert warning:', notifErr.message || notifErr);
      }
    } else {
      notificationId = notif?.id || null;
    }

    let push = { sent: 0, skipped: 'no_linked_user' };
    if (resolvedUserId) {
      push = await sendWebPushToPlayer(supabase, {
        venueId: toVenueIdInt(venueId),
        playerId: resolvedUserId,
        payload: {
          title,
          body: message,
          url: '/commander/my-promos',
          tag: `promo-receipt-${referenceId || Date.now()}`,
        },
      });
    }

    return { notification_id: notificationId, user_id: resolvedUserId || null, push };
  } catch (err) {
    console.warn('[promotionCompliance] sendWinnerDigitalReceipt warning:', err?.message || err);
    return { notification_id: null, push: { sent: 0, error: 'failed' } };
  }
}

/**
 * Sends bounded, non-blocking Big-Win Room Alerts to players who opted in
 * via `commander_player_preferences`, ONLY when venue setting
 * `desk_customization.big_win_player_alerts_enabled === true`.
 */
export async function sendOptedInBigWinRoomAlerts(supabase, {
  venueId = null,
  winnerUserId = null,
  winnerName = '',
  kind = 'high_hand',
  amount = 0,
  promotionName = '',
  referenceId = '',
} = {}) {
  try {
    const amt = roundMoney(Math.max(0, Number(amount) || 0));
    if (!supabase || !venueId || amt <= 0) {
      return { sent: 0, skipped: 'invalid_input' };
    }

    if (await isAutomationPaused(supabase, venueId)) {
      return {
        sent: 0,
        push_sent: 0,
        skipped: 'automation_paused',
      };
    }

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (settingsErr) {
      if (!isMissingTableError(settingsErr)) {
        console.warn('[promotionCompliance] big-win alert setting read warning:', settingsErr.message || settingsErr);
      }
      return { sent: 0, skipped: 'settings_error' };
    }

    const settings = readPromoComplianceSettings(settingsRow?.desk_customization);
    if (!settings.big_win_player_alerts_enabled) {
      return { sent: 0, skipped: 'disabled' };
    }

    const venueIdInt = toVenueIdInt(venueId);
    const { data: prefRows, error: prefErr } = await supabase
      .from('commander_player_preferences')
      .select('player_id, venue_id, notification_preferences')
      .eq('venue_id', venueIdInt)
      .not('player_id', 'is', null)
      .limit(200);
    if (prefErr) {
      if (!isMissingTableError(prefErr)) {
        console.warn('[promotionCompliance] player preferences read warning:', prefErr.message || prefErr);
      }
      return { sent: 0, skipped: 'preferences_error' };
    }

    // Also include linked venue members who may have global (venue_id IS NULL) preferences
    const candidatePlayerIds = new Set();
    for (const row of prefRows || []) {
      if (row?.player_id) candidatePlayerIds.add(String(row.player_id));
    }
    try {
      const { data: linkedMembers, error: memErr } = await supabase
        .from('commander_members')
        .select('user_id')
        .eq('venue_id', venueIdInt)
        .not('user_id', 'is', null)
        .limit(200);
      if (!memErr) {
        for (const m of linkedMembers || []) {
          if (m?.user_id) candidatePlayerIds.add(String(m.user_id));
        }
      }
    } catch {
      // Non-fatal in minimal test stubs where commander_members is not queried
    }

    const effectivePrefsMap = await loadEffectivePlayerNotificationPrefs(
      supabase,
      venueIdInt,
      Array.from(candidatePlayerIds),
      { venueRows: prefRows || [] }
    );

    const excludedIds = new Set((await getExcludedPlayerIdsForVenue(supabase, venueId)).map(String));
    const recipients = [];
    const pushRecipients = [];
    const seen = new Set();
    for (const [pid, prefs] of effectivePrefsMap.entries()) {
      if (!pid || seen.has(pid)) continue;
      if (winnerUserId && pid === String(winnerUserId)) continue;
      if (excludedIds.has(pid)) continue;
      if (!isBigWinNotificationOptedIn(prefs)) continue;
      seen.add(pid);
      recipients.push(pid);
      if (isPushNotificationAllowed(prefs)) {
        pushRecipients.push(pid);
      }
      if (recipients.length >= MAX_BIG_WIN_ALERT_RECIPIENTS) break;
    }

    if (recipients.length === 0) {
      return { sent: 0, push_sent: 0, skipped: 'no_opted_in_players' };
    }

    const formatted = `$${amt.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
    const title = kind === 'bad_beat'
      ? `Bad Beat Jackpot Hit: ${formatted}`
      : `Big Win Alert: ${formatted}`;
    const message = `${promotionName || (kind === 'bad_beat' ? 'Bad Beat Jackpot' : 'High Hand')} Paid ${formatted}${winnerName ? ` To ${winnerName}` : ''}.`;
    const nowIso = new Date().toISOString();

    const notifRows = recipients.map((pid) => ({
      venue_id: venueIdInt,
      player_id: pid,
      notification_type: 'promotion',
      channel: 'in_app',
      status: 'sent',
      title,
      message,
      sent_at: nowIso,
      metadata: {
        alert_type: 'big_win_room_alert',
        kind,
        amount: amt,
        reference_id: referenceId || null,
      },
    }));

    const { error: insErr } = await supabase
      .from('commander_notifications')
      .insert(notifRows);
    if (insErr && !isMissingTableError(insErr)) {
      console.warn('[promotionCompliance] big-win room alert insert warning:', insErr.message || insErr);
    }

    const pushResults = await Promise.allSettled(
      pushRecipients.map((pid) => sendWebPushToPlayer(supabase, {
        venueId: venueIdInt,
        playerId: pid,
        payload: {
          title,
          body: message,
          url: '/commander/my-promos',
          tag: `big-win-${referenceId || Date.now()}`,
        },
      }))
    );

    const pushSent = pushResults.reduce((acc, r) => (
      r.status === 'fulfilled' ? acc + (Number(r.value?.sent) || 0) : acc
    ), 0);

    return { sent: recipients.length, push_sent: pushSent, skipped: null };
  } catch (err) {
    console.warn('[promotionCompliance] sendOptedInBigWinRoomAlerts warning:', err?.message || err);
    return { sent: 0, error: 'failed' };
  }
}

// ============================================================================
// 6. Backup BBJ Auto-Seed (Atomic Ledger Conservation: transfer_out + seed_in)
// ============================================================================

/**
 * When a main progressive jackpot pool is hit and mapped in
 * `desk_customization.backup_jackpot_map`, transfers up to `seedAmount` from
 * the mapped backup pool (another progressive jackpot OR a reserve pool key)
 * and writes BOTH `transfer_out` and `seed_in` entries into `commander_jackpot_ledger`.
 */
export async function executeProgressiveBackupAutoSeed(supabase, {
  venueId,
  mainJackpot,
  seedAmount,
  balanceAfterPayout = null,
  staff,
  nowIso = new Date().toISOString(),
} = {}) {
  const targetSeed = roundMoney(Math.max(0, Number(seedAmount) || 0));
  if (!supabase || !venueId || !mainJackpot?.id || targetSeed <= 0) {
    return { seeded: false, transfer_amount: 0, backup_pool_id: null, ledger_recorded: true, ledger_warning: null };
  }
  const hasExplicitPostPayout =
    balanceAfterPayout !== null &&
    balanceAfterPayout !== undefined &&
    Number.isFinite(Number(balanceAfterPayout));
  const baseAfterPayout = hasExplicitPostPayout ? roundMoney(Math.max(0, Number(balanceAfterPayout))) : null;
  const resolveSeedInBalance = (transferAmount) => (
    baseAfterPayout !== null
      ? roundMoney(baseAfterPayout + transferAmount)
      : roundMoney(mainJackpot.current_amount ?? transferAmount)
  );

  const { data: settingsRow, error: settingsErr } = await supabase
    .from('commander_venue_settings')
    .select(DESK_VERSION_COLUMNS)
    .eq('venue_id', venueId)
    .maybeSingle();
  if (settingsErr) {
    console.warn('[promotionCompliance] backup auto-seed settings read failed:', settingsErr.message || settingsErr);
    return { seeded: false, transfer_amount: 0, backup_pool_id: null, ledger_recorded: true, ledger_warning: null };
  }

  const settings = readPromoComplianceSettings(settingsRow?.desk_customization);
  const backupId = settings.backup_jackpot_map[String(mainJackpot.id)] || null;
  if (!backupId || backupId === String(mainJackpot.id)) {
    return { seeded: false, transfer_amount: 0, backup_pool_id: null, ledger_recorded: true, ledger_warning: null };
  }

  const actor = staffActor(staff);
  const venueInt = toVenueIdInt(venueId);

  // Case A: Mapped to a reserve pool key (e.g. 'backup_bbj')
  if (RESERVE_POOL_KEYS.includes(backupId)) {
    const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const jpState = desk.tc_config?.jackpot_pools && typeof desk.tc_config.jackpot_pools === 'object'
      ? desk.tc_config.jackpot_pools
      : {};
    const poolsSource = jpState.pools && typeof jpState.pools === 'object' ? jpState.pools : jpState;
    const pools = {};
    for (const key of RESERVE_POOL_KEYS) {
      pools[key] = roundMoney(Math.max(0, Number(poolsSource[key]) || 0));
    }
    const dedicated = await readDedicatedRows(supabase, 'jackpot_ledger', venueId, {
      limit: 50,
      in: { pool_key: [backupId] },
    });
    if (dedicated.available && dedicated.rows.length > 0) {
      pools[backupId] = roundMoney(Math.max(0, fromCents(dedicated.rows[0].balance_after_cents)));
    }
    const available = pools[backupId];
    const transferAmount = roundMoney(Math.min(targetSeed, available));
    if (transferAmount <= 0) {
      return { seeded: false, transfer_amount: 0, backup_pool_id: backupId, reason: 'backup_empty', ledger_recorded: true, ledger_warning: null };
    }
    const backupAfter = roundMoney(available - transferAmount);
    const nextPools = { ...pools, [backupId]: backupAfter };
    const existingEntries = Array.isArray(jpState.entries) ? jpState.entries : [];
    const transferEntry = {
      id: crypto.randomUUID(),
      at: nowIso,
      pool: backupId,
      entry_type: 'transfer_out',
      amount: transferAmount,
      balance_after: backupAfter,
      actor,
      note: `Auto-Seed Transfer To ${mainJackpot.name || mainJackpot.id}`,
      target_pool: progressivePoolKey(mainJackpot.id),
    };
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRow,
      path: ['tc_config', 'jackpot_pools'],
      value: { ...nextPools, entries: [transferEntry, ...existingEntries].slice(0, 200) },
      updatedBy: staff && staff !== true ? staff.id || null : null,
    });
    if (saved.conflict || saved.error) {
      return { seeded: false, transfer_amount: 0, backup_pool_id: backupId, reason: 'backup_conflict', ledger_recorded: false, ledger_warning: 'Backup Pool Auto-Seed Failed' };
    }

    const outRow = await insertDedicatedRow(supabase, 'jackpot_ledger', {
      id: transferEntry.id,
      venue_id: venueInt,
      pool_key: backupId,
      entry_type: 'transfer_out',
      amount_cents: toCents(transferAmount),
      balance_after_cents: toCents(backupAfter),
      notes: `Auto-Seed Transfer Out To ${mainJackpot.name || mainJackpot.id}`,
      created_by: actor,
      created_at: nowIso,
    });
    const mainBalanceAfterSeed = resolveSeedInBalance(transferAmount);
    const inRow = await insertDedicatedRow(supabase, 'jackpot_ledger', {
      id: crypto.randomUUID(),
      venue_id: venueInt,
      pool_key: progressivePoolKey(mainJackpot.id),
      entry_type: 'seed_in',
      amount_cents: toCents(transferAmount),
      balance_after_cents: toCents(mainBalanceAfterSeed),
      notes: `Auto-Seeded From Backup Reserve Pool (${backupId})`,
      created_by: actor,
      created_at: nowIso,
    });
    const recorded = Boolean(outRow.available && outRow.row && inRow.available && inRow.row);
    return {
      seeded: true,
      backup_pool_id: backupId,
      backup_pool_type: 'reserve',
      transfer_amount: transferAmount,
      backup_balance_after: backupAfter,
      main_balance_after: mainBalanceAfterSeed,
      ledger_recorded: recorded,
      ledger_warning: recorded ? null : 'Backup Auto-Seed Saved; Ledger Entry Not Recorded',
    };
  }

  // Case B: Mapped to another progressive jackpot row in commander_progressive_jackpots
  const { data: backupRow, error: backupErr } = await supabase
    .from('commander_progressive_jackpots')
    .select('*')
    .eq('id', backupId)
    .eq('venue_id', venueId)
    .maybeSingle();
  if (backupErr || !backupRow || String(backupRow.status || 'active').toLowerCase() !== 'active') {
    return { seeded: false, transfer_amount: 0, backup_pool_id: backupId, reason: 'backup_unavailable', ledger_recorded: true, ledger_warning: null };
  }

  const backupBalance = roundMoney(Math.max(0, Number(backupRow.current_amount) || 0));
  const transferAmount = roundMoney(Math.min(targetSeed, backupBalance));
  if (transferAmount <= 0) {
    return { seeded: false, transfer_amount: 0, backup_pool_id: backupId, reason: 'backup_empty', ledger_recorded: true, ledger_warning: null };
  }

  const backupAfter = roundMoney(backupBalance - transferAmount);
  const { data: updatedBackup, error: updateErr } = await supabase
    .from('commander_progressive_jackpots')
    .update({ current_amount: backupAfter })
    .eq('id', backupRow.id)
    .eq('venue_id', venueId)
    .eq('current_amount', backupRow.current_amount)
    .select('*')
    .maybeSingle();
  if (updateErr || !updatedBackup) {
    return { seeded: false, transfer_amount: 0, backup_pool_id: backupId, reason: 'backup_conflict', ledger_recorded: false, ledger_warning: 'Backup Pool Auto-Seed Failed' };
  }

  const outRow = await insertDedicatedRow(supabase, 'jackpot_ledger', {
    id: crypto.randomUUID(),
    venue_id: venueInt,
    pool_key: progressivePoolKey(backupRow.id),
    entry_type: 'transfer_out',
    amount_cents: toCents(transferAmount),
    balance_after_cents: toCents(backupAfter),
    notes: `Auto-Seed Transfer Out To ${mainJackpot.name || mainJackpot.id}`,
    created_by: actor,
    created_at: nowIso,
  });
  const mainBalanceAfterSeed = resolveSeedInBalance(transferAmount);
  const inRow = await insertDedicatedRow(supabase, 'jackpot_ledger', {
    id: crypto.randomUUID(),
    venue_id: venueInt,
    pool_key: progressivePoolKey(mainJackpot.id),
    entry_type: 'seed_in',
    amount_cents: toCents(transferAmount),
    balance_after_cents: toCents(mainBalanceAfterSeed),
    notes: `Auto-Seeded From Backup Pool (${backupRow.name || backupRow.id})`,
    created_by: actor,
    created_at: nowIso,
  });

  const recorded = Boolean(outRow.available && outRow.row && inRow.available && inRow.row);
  return {
    seeded: true,
    backup_pool_id: backupRow.id,
    backup_pool_name: backupRow.name || null,
    backup_pool_type: 'progressive',
    transfer_amount: transferAmount,
    backup_balance_after: backupAfter,
    main_balance_after: mainBalanceAfterSeed,
    ledger_recorded: recorded,
    ledger_warning: recorded ? null : 'Backup Auto-Seed Saved; Ledger Entry Not Recorded',
  };
}

export default {
  DEFAULT_DUAL_CUSTODY_PROMO_THRESHOLD,
  MAX_FELT_PHOTO_BYTES,
  MAX_BIG_WIN_ALERT_RECIPIENTS,
  DUAL_CUSTODY_THRESHOLD_PATH,
  BIG_WIN_PLAYER_ALERTS_PATH,
  BACKUP_JACKPOT_MAP_PATH,
  readPromoComplianceSettings,
  validateFeltPhotoProof,
  computePromoFundSolvency,
  checkPromoPlayerEligibility,
  refuseIneligiblePromoPlayer,
  getIneligibleDrawingEntryKeys,
  readIdempotencyKey,
  normalizeIdempotencyUuid,
  beginPromoIdempotency,
  enforcePromoDualCustody,
  draftPromoW2gTaxEvent,
  voidPromoW2gTaxEvents,
  enqueuePromoPayoutSlip,
  sendWinnerDigitalReceipt,
  sendOptedInBigWinRoomAlerts,
  executeProgressiveBackupAutoSeed,
};
