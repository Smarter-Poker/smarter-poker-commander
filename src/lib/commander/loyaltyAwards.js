/**
 * Phase 3 loyalty awards (2026-12-14). Every award is a database function that
 * writes an `auto:` adjustment once (unique key), so calling these again is
 * always safe. Failures never block the sale, check-in or session stop that
 * triggered them; they are logged and the Close Day sweep catches up sessions.
 *
 * Phase 5 event stream: when an award pays, its adjustment row is read back and
 * a reward.adjustment_created member event is written, keyed by the adjustment
 * id, so the stream carries automatic awards as well as manager grants.
 */
import { emitMemberEvents } from './memberEvents';

const AWARD_EVENT_MAX = 10;

/** Read the auto adjustments matching these exact sources or prefixes and emit their events. */
export async function emitAwardEvents(db, venueId, { exact = [], memberId = null, prefixes = [] } = {}) {
  if (!db?.from || !venueId) return 0;
  try {
    const reads = [];
    if (exact.length) {
      reads.push(db.from('commander_reward_point_adjustments')
        .select('id, member_id, points_delta, source')
        .eq('venue_id', Number(venueId)).in('source', exact).limit(AWARD_EVENT_MAX));
    }
    for (const prefix of prefixes) {
      if (!memberId) break;
      reads.push(db.from('commander_reward_point_adjustments')
        .select('id, member_id, points_delta, source')
        .eq('venue_id', Number(venueId)).eq('member_id', memberId)
        .like('source', `${prefix.replace(/[%_\\]/g, '\\$&')}%`)
        .order('created_at', { ascending: false }).limit(1));
    }
    const rows = [];
    for (const { data, error } of await Promise.all(reads)) {
      if (error) { console.warn('[loyalty] award event read failed:', error.code || error.message); continue; }
      rows.push(...(data || []));
    }
    const written = await emitMemberEvents(db, rows.map((row) => ({
      venueId: Number(venueId),
      type: 'reward.adjustment_created',
      memberId: row.member_id,
      subjectId: row.id,
      dedupeKey: `reward.adjustment_created:${row.id}`,
      payload: { source: row.source, points_delta: row.points_delta, automatic: true },
    })));
    return written.length;
  } catch (e) {
    console.warn('[loyalty] award events skipped:', e?.message || e);
    return 0;
  }
}

function paidKinds(result) {
  const awarded = Array.isArray(result?.awarded) ? result.awarded : [];
  return new Set(awarded.map((a) => a?.kind).filter(Boolean));
}

/** Window multiplier, game multiplier and streak bonus for one ended session. */
export async function awardSessionBonus(db, venueId, sessionId) {
  if (!db?.rpc || !venueId || !sessionId) return null;
  try {
    const { data, error } = await db.rpc('commander_reward_session_bonus', { p_venue: Number(venueId), p_session: sessionId });
    if (error) { console.warn('[loyalty] session bonus failed:', error.code || error.message); return null; }
    const kinds = paidKinds(data);
    if (kinds.size) {
      let memberId = null;
      if (kinds.has('streak')) {
        const { data: row, error: rowErr } = await db.from('commander_table_sessions').select('member_id')
          .eq('venue_id', Number(venueId)).eq('id', sessionId).maybeSingle();
        if (rowErr) console.warn('[loyalty] streak event member read failed:', rowErr.code || rowErr.message);
        memberId = row?.member_id || null;
      }
      await emitAwardEvents(db, venueId, {
        exact: kinds.has('session') ? [`auto:session:${sessionId}`] : [],
        memberId,
        prefixes: kinds.has('streak') && memberId ? [`auto:streak:${memberId}:`] : [],
      });
    }
    return data;
  } catch (e) {
    console.warn('[loyalty] session bonus failed:', e?.message || e);
    return null;
  }
}

/** Sweep the day's ended member sessions (Close Day). Returns sessions checked. */
export async function sweepSessionBonuses(db, venueId, { sinceIso, untilIso }) {
  if (!db?.from || !venueId) return 0;
  const { data, error } = await db.from('commander_table_sessions')
    .select('id')
    .eq('venue_id', venueId)
    .in('status', ['ended', 'expired'])
    .not('member_id', 'is', null)
    .gte('ended_at', sinceIso)
    .lt('ended_at', untilIso)
    .order('ended_at', { ascending: true })
    .limit(1000);
  if (error) { console.warn('[loyalty] sweep read failed:', error.code || error.message); return 0; }
  for (const row of data || []) await awardSessionBonus(db, venueId, row.id);
  return (data || []).length;
}

/** Referrer bonus once the referred member has bought a membership. */
export async function awardReferral(db, venueId, memberId) {
  if (!db?.rpc || !venueId || !memberId) return null;
  try {
    const { data, error } = await db.rpc('commander_reward_award_referral', { p_venue: Number(venueId), p_member: memberId });
    if (error) { console.warn('[loyalty] referral failed:', error.code || error.message); return null; }
    if (data?.awarded === true) await emitAwardEvents(db, venueId, { exact: [`auto:referral:${memberId}`] });
    return data;
  } catch (e) {
    console.warn('[loyalty] referral failed:', e?.message || e);
    return null;
  }
}

/** Birthday week flag, plus the once-a-year bonus when the club offers one. */
export async function checkBirthday(db, venueId, memberId) {
  if (!db?.rpc || !venueId || !memberId) return null;
  try {
    const { data, error } = await db.rpc('commander_reward_award_birthday', { p_venue: Number(venueId), p_member: memberId });
    if (error) { console.warn('[loyalty] birthday check failed:', error.code || error.message); return null; }
    if (data?.awarded === true) await emitAwardEvents(db, venueId, { memberId, prefixes: [`auto:birthday:${memberId}:`] });
    return data;
  } catch (e) {
    console.warn('[loyalty] birthday check failed:', e?.message || e);
    return null;
  }
}

/** Next season reset for a cadence, in the club's time zone (null for lifetime). */
export function nextSeasonReset(cadence, timeZone = 'America/Chicago', nowMs = Date.now()) {
  const c = String(cadence || 'lifetime').toLowerCase();
  if (!['monthly', 'quarterly', 'annual', 'yearly'].includes(c)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(nowMs)).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
  let y = parts.year;
  let m = parts.month; // 1-12, local
  if (c === 'monthly') m += 1;
  else if (c === 'quarterly') m = Math.floor((m - 1) / 3) * 3 + 4;
  else { y += 1; m = 1; }
  if (m > 12) { y += 1; m -= 12; }
  // Local midnight on the 1st: find the UTC instant whose local date-time is y-m-01 00:00.
  const guess = Date.UTC(y, m - 1, 1);
  const offset = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  const at = guess - offset(guess - offset(guess));
  return { at: new Date(at).toISOString(), days_left: Math.max(0, Math.ceil((at - nowMs) / 86400000)) };
}
