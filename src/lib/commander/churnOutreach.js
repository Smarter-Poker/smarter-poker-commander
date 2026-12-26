/**
 * Closed-Loop Churn Win-Back Outreach, 14-Day Return Attribution & Comp-to-Revenue Ratio
 *
 * Pure deterministic calculation helpers (zero I/O, zero external services).
 */

export const COMP_RATIO_THRESHOLDS = Object.freeze({
  elevatedPct: 15,
  overCompedPct: 25,
});

export const ALLOWED_OUTREACH_CHANNELS = Object.freeze(['in_app', 'sms', 'email']);
export const CHURN_WINBACK_CAMPAIGN_KIND = 'churn_winback';
export const WINBACK_COOLDOWN_DAYS = 7;
export const MAX_WINBACK_COMP_AMOUNT = 500;
export const WINBACK_DUAL_CUSTODY_THRESHOLD = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

function safeNonNeg(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function round1(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normId(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function normName(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseMs(value) {
  if (!value) return NaN;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Compute Comp-to-Revenue ratio and classify ROI status.
 *
 * Thresholds:
 *  - <= 15% : 'healthy'
 *  - > 15% and <= 25% : 'elevated'
 *  - > 25% (or comps issued with $0 revenue) : 'over_comped'
 *
 * Handles divide-by-zero safely (never returns NaN or Infinity).
 * Includes membership revenue alongside cash buy-ins, time billing, and tournament fees
 * so Texas-style membership clubs are never falsely flagged as Over-Comped.
 *
 * @param {{ compsIssued?: number, cashBuyins?: number, timeRevenue?: number, membershipRevenue?: number, tournamentFees?: number }} input
 * @returns {{ comp_to_revenue_pct: number, status: 'healthy' | 'elevated' | 'over_comped', comps_issued: number, revenue_base: number }}
 */
export function computeCompToRevenueRatio({
  compsIssued = 0,
  cashBuyins = 0,
  timeRevenue = 0,
  membershipRevenue = 0,
  tournamentFees = 0,
} = {}) {
  const comps = round2(safeNonNeg(compsIssued));
  const buyins = round2(safeNonNeg(cashBuyins));
  const timeRev = round2(safeNonNeg(timeRevenue));
  const memberRev = round2(safeNonNeg(membershipRevenue));
  const tourneyFees = round2(safeNonNeg(tournamentFees));
  const revenueBase = round2(buyins + timeRev + memberRev + tourneyFees);

  if (comps <= 0) {
    return {
      comp_to_revenue_pct: 0,
      status: 'healthy',
      comps_issued: 0,
      revenue_base: revenueBase,
    };
  }

  if (revenueBase <= 0) {
    return {
      comp_to_revenue_pct: 100,
      status: 'over_comped',
      comps_issued: comps,
      revenue_base: 0,
    };
  }

  const pct = round1((comps / revenueBase) * 100);
  let status = 'healthy';
  if (pct > COMP_RATIO_THRESHOLDS.overCompedPct) {
    status = 'over_comped';
  } else if (pct > COMP_RATIO_THRESHOLDS.elevatedPct) {
    status = 'elevated';
  }

  return {
    comp_to_revenue_pct: pct,
    status,
    comps_issued: comps,
    revenue_base: revenueBase,
  };
}

/**
 * Identify whether a notification row represents a churn win-back outreach.
 * Supports both venue-scoped `commander_notifications` rows (`metadata.campaign_kind === 'churn_winback'`)
 * and legacy `notification_type === 'churn_winback'` records.
 */
export function isChurnWinbackRow(row) {
  if (!row || typeof row !== 'object') return false;
  const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : null;
  if (meta && (meta.campaign_kind === CHURN_WINBACK_CAMPAIGN_KIND || meta.source === CHURN_WINBACK_CAMPAIGN_KIND)) {
    return true;
  }
  if (row.notification_type === CHURN_WINBACK_CAMPAIGN_KIND) return true;
  return false;
}

function stripMemberPrefix(id) {
  const s = normId(id);
  return s.startsWith('member:') ? s.slice(7) : s;
}

/**
 * Build the set of normalized member/player keys for an outreach row or target
 * so 7-day duplicate-outreach cooldowns match reliably regardless of whether
 * the caller passed `member_id`, `player_id`, or `member:<uuid>`.
 */
export function extractOutreachMemberKeys(record) {
  const src = record && typeof record === 'object' ? record : {};
  const meta = src.metadata && typeof src.metadata === 'object' ? src.metadata : {};
  const keys = new Set();

  const mId = stripMemberPrefix(meta.member_id || src.member_id);
  const pId = stripMemberPrefix(meta.player_id || src.player_id || src.user_id);
  const linkedUid = stripMemberPrefix(meta.linked_user_id);
  const name = normName(meta.player_name || src.player_name);

  if (mId) keys.add(`id:${mId}`);
  if (pId) keys.add(`id:${pId}`);
  if (linkedUid) keys.add(`id:${linkedUid}`);
  if (keys.size === 0 && name) keys.add(`name:${name}`);
  return keys;
}

/**
 * Check whether an outreach was already sent to this player/member at this venue
 * within the cooldown window (default 7 days).
 *
 * @param {Array<object>} venueLogs
 * @param {{ memberId?: string|null, playerId?: string|null, linkedUserId?: string|null, playerName?: string|null, nowMs?: number, cooldownDays?: number }} target
 * @returns {{ blocked: boolean, last_sent_at: string|null, cooldown_ends_at: string|null, existing_id: string|null }}
 */
export function findRecentOutreachForMember(
  venueLogs = [],
  { memberId = null, playerId = null, linkedUserId = null, playerName = null, nowMs = Date.now(), cooldownDays = WINBACK_COOLDOWN_DAYS } = {}
) {
  const targetKeys = extractOutreachMemberKeys({
    member_id: memberId,
    player_id: playerId,
    metadata: { linked_user_id: linkedUserId, player_name: playerName },
  });
  if (targetKeys.size === 0) {
    return { blocked: false, last_sent_at: null, cooldown_ends_at: null, existing_id: null };
  }

  const safeCooldownDays = Number.isFinite(Number(cooldownDays)) && Number(cooldownDays) > 0
    ? Number(cooldownDays)
    : WINBACK_COOLDOWN_DAYS;
  const cutoffMs = nowMs - safeCooldownDays * DAY_MS;

  let latestMatch = null;
  let latestMs = -Infinity;

  for (const row of Array.isArray(venueLogs) ? venueLogs : []) {
    if (!isChurnWinbackRow(row)) continue;
    const sentMs = parseMs(row.sent_at || row.created_at);
    if (!Number.isFinite(sentMs) || sentMs < cutoffMs) continue;

    const rowKeys = extractOutreachMemberKeys(row);
    let matches = false;
    for (const k of targetKeys) {
      if (rowKeys.has(k)) {
        matches = true;
        break;
      }
    }
    if (matches && sentMs > latestMs) {
      latestMs = sentMs;
      latestMatch = row;
    }
  }

  if (!latestMatch) {
    return { blocked: false, last_sent_at: null, cooldown_ends_at: null, existing_id: null };
  }

  return {
    blocked: true,
    last_sent_at: new Date(latestMs).toISOString(),
    cooldown_ends_at: new Date(latestMs + safeCooldownDays * DAY_MS).toISOString(),
    existing_id: latestMatch.id || null,
  };
}

/**
 * Match each `churn_winback` outreach notification against subsequent
 * `commander_checkins` and `commander_table_sessions` within `windowDays`
 * (default 14 days) of `sent_at` to measure closed-loop return conversion.
 *
 * @param {Array<object>} outreachLogs
 * @param {Array<object>} checkins
 * @param {Array<object>} sessions
 * @param {number} [windowDays=14]
 * @returns {{ sent_count: number, returned_count: number, conversion_rate_pct: number, window_days: number, per_player: Array<object> }}
 */
export function computeReturnAttribution(
  outreachLogs = [],
  checkins = [],
  sessions = [],
  windowDays = 14
) {
  const safeWindowDays = Number.isFinite(Number(windowDays)) && Number(windowDays) > 0
    ? Math.min(90, Math.round(Number(windowDays)))
    : 14;
  const windowMs = safeWindowDays * DAY_MS;

  // Build return-event indices keyed by member_id, player_id, and normalized player_name
  const eventsByMemberId = new Map();
  const eventsByPlayerId = new Map();
  const eventsByName = new Map();

  const pushEvent = (map, key, event) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(event);
  };

  for (const c of Array.isArray(checkins) ? checkins : []) {
    if (!c || typeof c !== 'object') continue;
    const tsMs = parseMs(c.checked_in_at || c.created_at);
    if (!Number.isFinite(tsMs)) continue;
    const ev = { ms: tsMs, iso: new Date(tsMs).toISOString(), source: 'checkin' };
    pushEvent(eventsByMemberId, normId(c.member_id), ev);
    pushEvent(eventsByPlayerId, normId(c.player_id), ev);
  }

  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s || typeof s !== 'object') continue;
    const tsMs = parseMs(s.started_at || s.check_in_at || s.created_at);
    if (!Number.isFinite(tsMs)) continue;
    const ev = { ms: tsMs, iso: new Date(tsMs).toISOString(), source: 'table_session' };
    pushEvent(eventsByMemberId, normId(s.member_id), ev);
    pushEvent(eventsByPlayerId, normId(s.player_id), ev);
    pushEvent(eventsByName, normName(s.player_name), ev);
  }

  const eligibleLogs = (Array.isArray(outreachLogs) ? outreachLogs : []).filter((row) => {
    if (!row || typeof row !== 'object') return false;
    if (!isChurnWinbackRow(row)) return false;
    return Number.isFinite(parseMs(row.sent_at || row.created_at));
  });

  const sortedLogs = [...eligibleLogs].sort(
    (a, b) => parseMs(b.sent_at || b.created_at) - parseMs(a.sent_at || a.created_at)
  );

  // Deduplicate multi-channel inserts sharing the same idempotency_key (e.g. in_app + push
  // emitted together by POST /api/commander/ai/churn-winback), preferring sent/in_app rows.
  const dedupedLogs = [];
  const byIdempotencyKey = new Map();
  for (const log of sortedLogs) {
    const meta = log.metadata && typeof log.metadata === 'object' ? log.metadata : {};
    const idemKey = normId(meta.idempotency_key);
    if (!idemKey) {
      dedupedLogs.push(log);
      continue;
    }
    const existingIdx = byIdempotencyKey.get(idemKey);
    if (existingIdx === undefined) {
      byIdempotencyKey.set(idemKey, dedupedLogs.length);
      dedupedLogs.push(log);
    } else {
      const existing = dedupedLogs[existingIdx];
      const existingScore = (existing.status === 'sent' ? 2 : 0) + (existing.channel === 'in_app' ? 1 : 0);
      const nextScore = (log.status === 'sent' ? 2 : 0) + (log.channel === 'in_app' ? 1 : 0);
      if (nextScore > existingScore) {
        dedupedLogs[existingIdx] = log;
      }
    }
  }

  const perPlayer = dedupedLogs.map((log) => {
    const meta = log.metadata && typeof log.metadata === 'object' ? log.metadata : {};
    const sentAtIso = log.sent_at || log.created_at;
    const sentMs = parseMs(sentAtIso);
    const windowEndMs = sentMs + windowMs;

    const rawPlayerId = normId(meta.player_id || log.player_id || log.user_id);
    const rawLinkedUid = normId(meta.linked_user_id || log.player_id);
    const rawMemberId = normId(meta.member_id || log.member_id || (rawPlayerId.startsWith('member:') ? rawPlayerId.slice(7) : ''));
    const rawName = normName(meta.player_name || log.player_name);

    const candidates = [];
    if (rawMemberId && eventsByMemberId.has(rawMemberId)) {
      candidates.push(...eventsByMemberId.get(rawMemberId));
    }
    if (rawPlayerId) {
      if (eventsByPlayerId.has(rawPlayerId)) candidates.push(...eventsByPlayerId.get(rawPlayerId));
      if (eventsByMemberId.has(rawPlayerId)) candidates.push(...eventsByMemberId.get(rawPlayerId));
    }
    if (rawLinkedUid && rawLinkedUid !== rawPlayerId) {
      if (eventsByPlayerId.has(rawLinkedUid)) candidates.push(...eventsByPlayerId.get(rawLinkedUid));
    }
    if (rawName && eventsByName.has(rawName)) {
      candidates.push(...eventsByName.get(rawName));
    }

    let earliest = null;
    for (const ev of candidates) {
      if (ev.ms >= sentMs && ev.ms <= windowEndMs) {
        if (!earliest || ev.ms < earliest.ms) {
          earliest = ev;
        }
      }
    }

    const returned = Boolean(earliest);
    const daysToReturn = returned ? round1((earliest.ms - sentMs) / DAY_MS) : null;
    const compAmount = round2(safeNonNeg(meta.comp_amount));

    return {
      outreach_id: log.id || null,
      player_id: rawPlayerId || rawMemberId || null,
      member_id: rawMemberId || null,
      player_name: String(meta.player_name || log.player_name || 'Player').trim(),
      offer_title: String(meta.offer_title || log.title || 'Win-Back Offer').trim(),
      offer_code: String(meta.offer_code || '').trim(),
      offer_type: String(meta.offer_type || (compAmount > 0 ? 'combined' : 'in_app_offer')).trim(),
      comp_amount: compAmount,
      comp_credited: meta.comp_credited !== undefined ? Boolean(meta.comp_credited) : compAmount > 0,
      channel: String(meta.channel || log.channel || 'in_app').trim(),
      message: String(log.message || log.body || '').trim(),
      status: String(log.status || 'sent').trim(),
      issued_by: String(meta.issued_by || '').trim(),
      sent_at: new Date(sentMs).toISOString(),
      returned,
      returned_at: returned ? earliest.iso : null,
      days_to_return: daysToReturn,
      return_source: returned ? earliest.source : null,
    };
  });

  const sentCount = perPlayer.length;
  const returnedCount = perPlayer.filter((p) => p.returned).length;
  const conversionRatePct = sentCount > 0 ? round1((returnedCount / sentCount) * 100) : 0;

  return {
    sent_count: sentCount,
    returned_count: returnedCount,
    conversion_rate_pct: conversionRatePct,
    window_days: safeWindowDays,
    per_player: perPlayer,
  };
}

/**
 * Validate POST payload for recording a tracked internal churn win-back offer
 * with optional welcome-back comp credit.
 *
 * @param {object} body
 * @returns {{ ok: boolean, error?: string, value?: object }}
 */
export function validateWinBackOutreachPayload(body) {
  const src = body && typeof body === 'object' ? body : {};
  const playerId = normId(src.player_id || src.member_id);
  const memberId = normId(src.member_id || (playerId.startsWith('member:') ? playerId.slice(7) : ''));
  const playerName = String(src.player_name || '').trim().slice(0, 120);
  const offerTitle = String(src.offer_title || 'Come-Back Offer').trim().slice(0, 140);
  const offerCode = String(src.offer_code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 40);
  const channel = String(src.channel || 'in_app').trim().toLowerCase();
  const message = String(src.message || '').trim().slice(0, 1000);

  let compAmount = 0;
  if (src.comp_amount !== undefined && src.comp_amount !== null && src.comp_amount !== '') {
    const parsedComp = Number(src.comp_amount);
    if (!Number.isFinite(parsedComp) || parsedComp < 0 || parsedComp > MAX_WINBACK_COMP_AMOUNT) {
      return { ok: false, error: `Comp Amount Must Be Between $0 And $${MAX_WINBACK_COMP_AMOUNT.toLocaleString()}` };
    }
    compAmount = round2(parsedComp);
  }
  const creditComp = src.credit_comp !== false;
  const rawOfferType = String(src.offer_type || '').trim().toLowerCase();
  const offerType = ['in_app_offer', 'comp_credit', 'combined'].includes(rawOfferType)
    ? rawOfferType
    : (compAmount > 0 && creditComp ? 'combined' : 'in_app_offer');

  if (!playerId && !memberId) {
    return { ok: false, error: 'Player ID Is Required' };
  }
  if (!playerName) {
    return { ok: false, error: 'Player Name Is Required' };
  }
  if (!ALLOWED_OUTREACH_CHANNELS.includes(channel)) {
    return { ok: false, error: 'Channel Must Be In-App, SMS, Or Email' };
  }
  if (!message) {
    return { ok: false, error: 'Win-Back Message Is Required' };
  }

  return {
    ok: true,
    value: {
      player_id: playerId || memberId,
      member_id: memberId || null,
      player_name: playerName,
      offer_title: offerTitle || 'Come-Back Offer',
      offer_code: offerCode,
      offer_type: offerType,
      comp_amount: compAmount,
      credit_comp: creditComp,
      channel,
      message,
    },
  };
}

export default {
  COMP_RATIO_THRESHOLDS,
  ALLOWED_OUTREACH_CHANNELS,
  CHURN_WINBACK_CAMPAIGN_KIND,
  WINBACK_COOLDOWN_DAYS,
  MAX_WINBACK_COMP_AMOUNT,
  WINBACK_DUAL_CUSTODY_THRESHOLD,
  computeCompToRevenueRatio,
  isChurnWinbackRow,
  extractOutreachMemberKeys,
  findRecentOutreachForMember,
  computeReturnAttribution,
  validateWinBackOutreachPayload,
};
