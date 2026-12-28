/**
 * Automated Waitlist No-Show Cascade Pager Engine (P4-21)
 *
 * Expires overdue `called` waitlist rows past `hold_minutes` for a venue (and
 * optional `game_type` / `stakes` pool), promotes the next eligible `waiting`
 * rows 1-for-1 to `called`, and dispatches SMS seat calls when configured.
 */
import { sendSMS, isTwilioConfigured } from './twilio';

const DEFAULT_HOLD_MINUTES = 10;

function normalizePoolKey(gameType, stakes) {
  const g = String(gameType || '').trim().toUpperCase();
  const s = String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
  return `${g}::${s}`;
}

export function isCalledRowOverdue(row, { holdMinutes = DEFAULT_HOLD_MINUTES, nowMs = Date.now() } = {}) {
  if (!row || String(row.status || '').trim().toLowerCase() !== 'called') return false;
  if (row.call_expires_at) {
    const expMs = Date.parse(String(row.call_expires_at));
    if (Number.isFinite(expMs)) return expMs <= nowMs;
  }
  const anchorRaw = row.last_called_at || row.last_called || row.called_at || row.updated_at || row.created_at;
  const anchorMs = anchorRaw ? Date.parse(String(anchorRaw)) : NaN;
  if (!Number.isFinite(anchorMs)) return false;
  const holdMs = Math.max(1, Number(holdMinutes) || DEFAULT_HOLD_MINUTES) * 60 * 1000;
  return (anchorMs + holdMs) <= nowMs;
}

/**
 * Pure deterministic cascade planner exported for direct unit testing.
 */
export function planWaitlistNoShowCascade(
  rows = [],
  {
    holdMinutes = DEFAULT_HOLD_MINUTES,
    nowMs = Date.now(),
    gameType = null,
    stakes = null,
  } = {}
) {
  const filterGame = gameType ? String(gameType).trim().toUpperCase() : null;
  const filterStakes = stakes ? String(stakes).replace(/\$/g, '').replace(/\s+/g, '').toLowerCase() : null;

  const matchingRows = (Array.isArray(rows) ? rows : []).filter((r) => {
    if (!r || typeof r !== 'object') return false;
    if (filterGame && String(r.game_type || '').trim().toUpperCase() !== filterGame) return false;
    if (filterStakes) {
      const rowStakes = String(r.stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
      if (rowStakes !== filterStakes) return false;
    }
    return true;
  });

  const expiredByPool = new Map();
  const expiredRows = [];

  for (const row of matchingRows) {
    if (!isCalledRowOverdue(row, { holdMinutes, nowMs })) continue;
    expiredRows.push(row);
    const poolKey = normalizePoolKey(row.game_type, row.stakes);
    expiredByPool.set(poolKey, (expiredByPool.get(poolKey) || 0) + 1);
  }

  const waitingRows = matchingRows
    .filter((r) => String(r.status || '').trim().toLowerCase() === 'waiting')
    .sort((a, b) => {
      const posA = Number.isFinite(Number(a.position)) ? Number(a.position) : Number.MAX_SAFE_INTEGER;
      const posB = Number.isFinite(Number(b.position)) ? Number(b.position) : Number.MAX_SAFE_INTEGER;
      if (posA !== posB) return posA - posB;
      const tsA = Date.parse(String(a.created_at || '')) || 0;
      const tsB = Date.parse(String(b.created_at || '')) || 0;
      return tsA - tsB;
    });

  const promotedRows = [];
  for (const candidate of waitingRows) {
    const poolKey = normalizePoolKey(candidate.game_type, candidate.stakes);
    const openSlots = expiredByPool.get(poolKey) || 0;
    if (openSlots <= 0) continue;
    expiredByPool.set(poolKey, openSlots - 1);
    promotedRows.push(candidate);
  }

  const cleanHoldMins = Math.max(1, Number(holdMinutes) || DEFAULT_HOLD_MINUTES);
  const callExpiresAt = new Date(nowMs + cleanHoldMins * 60 * 1000).toISOString();

  return {
    expiredRows,
    promotedRows,
    holdMinutes: cleanHoldMins,
    callExpiresAt,
  };
}

/**
 * Execute overdue waitlist cascade expiry + next-in-line seat call promotion against Supabase.
 */
export async function executeWaitlistCascade(
  sb,
  {
    venueId,
    gameType = null,
    stakes = null,
    holdMinutes = DEFAULT_HOLD_MINUTES,
    venueName = 'Poker Room',
    nowMs = Date.now(),
    sendSmsFn = sendSMS,
    smsConfigured = isTwilioConfigured(),
  } = {}
) {
  let query = sb
    .from('commander_waitlist')
    .select('*')
    .eq('venue_id', venueId)
    .in('status', ['called', 'waiting']);

  if (gameType) {
    query = query.eq('game_type', String(gameType).trim().toUpperCase());
  }

  const { data: rows, error } = await query;
  if (error) throw error;

  const plan = planWaitlistNoShowCascade(rows || [], {
    holdMinutes,
    nowMs,
    gameType,
    stakes,
  });

  const nowIso = new Date(nowMs).toISOString();
  const expiredEntries = [];
  const promotedEntries = [];
  let smsSentCount = 0;

  for (const expired of plan.expiredRows) {
    const { data: updatedExp, error: expErr } = await sb
      .from('commander_waitlist')
      .update({
        status: 'passed',
      })
      .eq('id', expired.id)
      .eq('venue_id', venueId)
      .eq('status', 'called')
      .select('*')
      .maybeSingle();

    if (!expErr && updatedExp) {
      expiredEntries.push(updatedExp);
    }
  }

  for (const nextRow of plan.promotedRows) {
    const nextCallCount = (Number(nextRow.call_count) || 0) + 1;
    const { data: promoted, error: promErr } = await sb
      .from('commander_waitlist')
      .update({
        status: 'called',
        call_count: nextCallCount,
        last_called_at: nowIso,
        call_expires_at: plan.callExpiresAt,
      })
      .eq('id', nextRow.id)
      .eq('venue_id', venueId)
      .eq('status', 'waiting')
      .select('*')
      .maybeSingle();

    if (!promErr && promoted) {
      promotedEntries.push(promoted);
      if (smsConfigured && promoted.player_phone && typeof sendSmsFn === 'function') {
        const gameLabel = [promoted.stakes, promoted.game_type].filter(Boolean).join(' ') || 'Cash Game';
        const smsBody = `${venueName}: Your Seat For ${gameLabel} Is Ready. Held For ${plan.holdMinutes} Minutes.`;
        try {
          const smsRes = await sendSmsFn(promoted.player_phone, smsBody);
          if (smsRes?.success !== false) smsSentCount += 1;
        } catch {
          // Non-fatal SMS transport failure
        }
      }
    }
  }

  return {
    expired_count: expiredEntries.length,
    promoted_count: promotedEntries.length,
    sms_sent_count: smsSentCount,
    hold_minutes: plan.holdMinutes,
    call_expires_at: plan.callExpiresAt,
    expired_entries: expiredEntries,
    promoted_entries: promotedEntries,
  };
}
