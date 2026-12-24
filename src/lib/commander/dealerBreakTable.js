/**
 * Dealer break tables (owner rule 2026-12-22).
 *
 * Not to be confused with src/lib/commander/breakTable.js, which breaks a
 * table UP (moves its players and closes the game). This file is about where
 * a DEALER goes when they are pushed out.
 *
 * A cash or tournament table can be marked a break table. When a new dealer
 * pushes in behind the dealer seated there, the dealer who was seated goes on
 * break for BREAK_TABLE_BREAK_MINUTES and comes back to the available list by
 * themselves when it ends. Signing into or being assigned to another table
 * ends the break early, because every seat-a-dealer write sets them to
 * dealing and clears `break_started_at`.
 *
 * Where it is stored, with no new columns:
 *  - the mark is `commander_tables.features.dealer_break_table === true`;
 *  - a timed break is the dealer row (`current_status = 'on_break'`,
 *    `break_started_at = T`) together with the rotation they were relieved
 *    from (`break_after = true`, `ended_at = T`). A break a floor person
 *    starts by hand has no such rotation and stays open until they end it.
 *
 * One owner for the mark, the write and the release, so the table tablet, the
 * staff scan, the string push and the tournament push cannot drift apart.
 */

export const BREAK_TABLE_BREAK_MINUTES = 30;
export const BREAK_TABLE_BREAK_MS = BREAK_TABLE_BREAK_MINUTES * 60 * 1000;
export const BREAK_TABLE_FEATURE = 'dealer_break_table';

function featureObject(features) {
  return features && typeof features === 'object' && !Array.isArray(features) ? features : null;
}

/** True when this `commander_tables` row is marked a break table. */
export function isBreakTable(table) {
  return featureObject(table?.features)?.[BREAK_TABLE_FEATURE] === true;
}

/**
 * The `features` value to save when the mark is turned on or off. Everything
 * else in `features` (rule tags, maintenance history) is kept. A legacy array
 * value is kept under `rule_tags` rather than thrown away.
 */
export function withBreakTableMark(features, on) {
  const base = featureObject(features)
    ? { ...features }
    : (Array.isArray(features) && features.length > 0 ? { rule_tags: features } : {});
  if (on) base[BREAK_TABLE_FEATURE] = true;
  else delete base[BREAK_TABLE_FEATURE];
  return base;
}

function ms(value) {
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : null;
}

/** When a break that started at `breakStartedAt` ends, as an ISO string. */
export function breakTableBreakEndsAt(breakStartedAt) {
  const started = ms(breakStartedAt);
  return started === null ? null : new Date(started + BREAK_TABLE_BREAK_MS).toISOString();
}

/** What the screens show for the relieved dealer's next stop. */
export function breakTableAssignment(breakEndsAt = null) {
  return {
    label: `Break (${BREAK_TABLE_BREAK_MINUTES} Min)`,
    tableNumber: null,
    break_minutes: BREAK_TABLE_BREAK_MINUTES,
    ...(breakEndsAt ? { break_ends_at: breakEndsAt } : {}),
  };
}

/**
 * Split an ordered dealer string at its break tables. Each part ends at a
 * break table (the dealer leaving it goes on break and a rested dealer opens
 * the next part); the last part ends at the last table as it always has.
 * With no break table before the end there is one part: the whole string.
 */
export function splitStringAtBreakTables(slots, isBreak) {
  const list = Array.isArray(slots) ? slots : [];
  const parts = [];
  let current = [];
  list.forEach((slot, index) => {
    current.push(slot);
    if (isBreak(slot, index) && index < list.length - 1) {
      parts.push(current);
      current = [];
    }
  });
  if (current.length > 0) parts.push(current);
  return parts;
}

/**
 * Put the dealer who was just relieved at a break table on their timed break.
 * Call it after their rotation on that table is closed and the new dealer's is
 * written. Does nothing when the dealer is already seated somewhere else.
 * Never throws: a break that could not be recorded must not undo the push.
 *
 * @returns {{ onBreak: boolean, break_ends_at: string|null }}
 */
export async function sendRelievedDealerToBreak(sb, { venueId, dealerId, rotationId }) {
  const none = { onBreak: false, break_ends_at: null };
  if (!sb || !venueId || !dealerId || !rotationId) return none;
  try {
    const { data: stillSeated, error: seatedErr } = await sb
      .from('commander_dealer_rotations')
      .select('id')
      .eq('venue_id', venueId)
      .eq('dealer_id', dealerId)
      .is('ended_at', null)
      .limit(1);
    if (seatedErr) throw seatedErr;
    if (Array.isArray(stillSeated) && stillSeated.length > 0) return none;

    // The closed rotation carries the break: its own ended_at is the start.
    const { data: marked, error: markErr } = await sb
      .from('commander_dealer_rotations')
      .update({ break_after: true })
      .eq('id', rotationId)
      .eq('venue_id', venueId)
      .eq('dealer_id', dealerId)
      .not('ended_at', 'is', null)
      .select('id, ended_at')
      .maybeSingle();
    if (markErr) throw markErr;
    if (!marked?.ended_at) return none;

    const { error: dealerErr } = await sb
      .from('commander_dealers')
      .update({ current_status: 'on_break', break_started_at: marked.ended_at })
      .eq('id', dealerId)
      .eq('venue_id', venueId)
      .neq('current_status', 'off_duty');
    if (dealerErr) throw dealerErr;
    return { onBreak: true, break_ends_at: breakTableBreakEndsAt(marked.ended_at) };
  } catch (err) {
    console.warn('[break-table] timed break not recorded:', err?.message || err);
    return none;
  }
}

/**
 * Bring back every dealer whose break-table break has run its
 * BREAK_TABLE_BREAK_MINUTES, and answer when the ones still out are due back.
 * The dealer screens call this before they read the roster, so nobody has to
 * press Return for a timed break. Each release names the exact break it ends
 * (`break_started_at`), so a dealer sent back out a second later is untouched.
 * Never throws; an unreadable roster releases nobody.
 *
 * @returns {Map<string, string>} dealer id -> break_ends_at for timed breaks still running
 */
export async function settleBreakTableBreaks(sb, venueId, nowMs = Date.now()) {
  const running = new Map();
  if (!sb || !venueId) return running;
  try {
    const { data: resting, error: restingErr } = await sb
      .from('commander_dealers')
      .select('id, break_started_at')
      .eq('venue_id', venueId)
      .eq('current_status', 'on_break')
      .not('break_started_at', 'is', null)
      .limit(500);
    if (restingErr) throw restingErr;
    const onBreak = (Array.isArray(resting) ? resting : []).filter((d) => ms(d.break_started_at) !== null);
    if (onBreak.length === 0) return running;

    const earliest = Math.min(...onBreak.map((d) => ms(d.break_started_at)));
    const { data: marks, error: marksErr } = await sb
      .from('commander_dealer_rotations')
      .select('dealer_id, ended_at')
      .eq('venue_id', venueId)
      .eq('break_after', true)
      .in('dealer_id', onBreak.map((d) => d.id))
      .gte('ended_at', new Date(earliest - 1000).toISOString())
      .limit(1000);
    if (marksErr) throw marksErr;
    const timed = new Set((Array.isArray(marks) ? marks : []).map((r) => `${r.dealer_id}:${ms(r.ended_at)}`));

    for (const dealer of onBreak) {
      const started = ms(dealer.break_started_at);
      if (!timed.has(`${dealer.id}:${started}`)) continue;
      if (nowMs - started < BREAK_TABLE_BREAK_MS) {
        running.set(String(dealer.id), breakTableBreakEndsAt(dealer.break_started_at));
        continue;
      }
      const { error: releaseErr } = await sb
        .from('commander_dealers')
        .update({ current_status: 'available', break_started_at: null })
        .eq('id', dealer.id)
        .eq('venue_id', venueId)
        .eq('current_status', 'on_break')
        .eq('break_started_at', dealer.break_started_at);
      if (releaseErr) console.warn('[break-table] break release failed:', releaseErr.message || releaseErr);
    }
  } catch (err) {
    console.warn('[break-table] break check failed:', err?.message || err);
  }
  return running;
}

/**
 * A screen that saves a table's whole `features` value from a copy it loaded
 * earlier must not wipe the mark by accident. The mark is carried over unless
 * the new value says something about it itself.
 */
export function carryBreakTableMark(nextFeatures, existingFeatures) {
  const next = featureObject(nextFeatures);
  if (!next || Object.hasOwn(next, BREAK_TABLE_FEATURE) || !isBreakTable({ features: existingFeatures })) {
    return nextFeatures;
  }
  return { ...next, [BREAK_TABLE_FEATURE]: true };
}

/**
 * For a push written by one SQL function (the string advance), which already
 * closed the rotation and put the leaving dealer on break in the same instant:
 * mark that rotation so the break is a timed one. It writes nothing about the
 * dealer, so replaying an old request can never send anyone back on break.
 * Never throws.
 *
 * @returns {string|null} break_ends_at, or null when nothing was marked
 */
export async function markBreakTableRotation(sb, { venueId, dealerId, rotationId }) {
  if (!sb || !venueId || !dealerId || !rotationId) return null;
  try {
    const { data: marked, error } = await sb
      .from('commander_dealer_rotations')
      .update({ break_after: true })
      .eq('id', rotationId)
      .eq('venue_id', venueId)
      .eq('dealer_id', dealerId)
      .not('ended_at', 'is', null)
      .select('id, ended_at')
      .maybeSingle();
    if (error) throw error;
    return marked?.ended_at ? breakTableBreakEndsAt(marked.ended_at) : null;
  } catch (err) {
    console.warn('[break-table] timed break not marked:', err?.message || err);
    return null;
  }
}
