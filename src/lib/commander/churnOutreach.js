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
 *
 * @param {{ compsIssued?: number, cashBuyins?: number, timeRevenue?: number, tournamentFees?: number }} input
 * @returns {{ comp_to_revenue_pct: number, status: 'healthy' | 'elevated' | 'over_comped', comps_issued: number, revenue_base: number }}
 */
export function computeCompToRevenueRatio({
  compsIssued = 0,
  cashBuyins = 0,
  timeRevenue = 0,
  tournamentFees = 0,
} = {}) {
  const comps = round2(safeNonNeg(compsIssued));
  const buyins = round2(safeNonNeg(cashBuyins));
  const timeRev = round2(safeNonNeg(timeRevenue));
  const tourneyFees = round2(safeNonNeg(tournamentFees));
  const revenueBase = round2(buyins + timeRev + tourneyFees);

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
    if (row.notification_type && row.notification_type !== 'churn_winback') return false;
    return Number.isFinite(parseMs(row.sent_at || row.created_at));
  });

  const sortedLogs = [...eligibleLogs].sort(
    (a, b) => parseMs(b.sent_at || b.created_at) - parseMs(a.sent_at || a.created_at)
  );

  const perPlayer = sortedLogs.map((log) => {
    const meta = log.metadata && typeof log.metadata === 'object' ? log.metadata : {};
    const sentAtIso = log.sent_at || log.created_at;
    const sentMs = parseMs(sentAtIso);
    const windowEndMs = sentMs + windowMs;

    const rawPlayerId = normId(meta.player_id || log.player_id || log.user_id);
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

    return {
      outreach_id: log.id || null,
      player_id: rawPlayerId || rawMemberId || null,
      member_id: rawMemberId || null,
      player_name: String(meta.player_name || log.player_name || 'Player').trim(),
      offer_title: String(meta.offer_title || log.title || 'Win-Back Offer').trim(),
      offer_code: String(meta.offer_code || '').trim(),
      channel: String(log.channel || 'in_app').trim(),
      message: String(log.body || '').trim(),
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
 * Validate POST payload for recording a tracked churn win-back offer.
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
      channel,
      message,
    },
  };
}

export default {
  COMP_RATIO_THRESHOLDS,
  ALLOWED_OUTREACH_CHANNELS,
  computeCompToRevenueRatio,
  computeReturnAttribution,
  validateWinBackOutreachPayload,
};
