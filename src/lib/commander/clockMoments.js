/**
 * TOURNAMENT CLOCK MOMENTS (Clock Builder, 2026-12-14)
 *
 * Short animations a clock TV plays when something happens in the room: level
 * up, break start and end, the bubble (hand for hand), the bubble bursting (in
 * the money), the final table and a player knocked out. Pure and client-safe,
 * so the TV, Rehearsal Mode, the editor and the tests share one set of rules:
 *
 *  - settings: `display_options.moments` = { intensity?, off? } (cleanClockMoments).
 *    Absent means every moment on at Full intensity; defaults are never stored.
 *  - facts: clockMomentSnapshot() reduces the clock feed to the few facts a
 *    moment reads. Nothing is assumed: an unknown count stays null.
 *  - detection: detectClockMoments(prev, next) compares two snapshots. Only a
 *    change between two readings fires, never the first reading, and never a
 *    pair further apart than CLOCK_MOMENT_STALE_MS (a long disconnect or an old
 *    saved reading would otherwise replay something that happened long ago).
 *  - de-duplication: every moment has a key (level index, break, eliminated
 *    count...). A ledger remembers the keys already shown, kept in the TV's
 *    own storage, so a reconnect or a reload never plays one again.
 */

export const CLOCK_MOMENT_KINDS = Object.freeze([
  Object.freeze({ id: 'level_up', label: 'Level Up' }),
  Object.freeze({ id: 'break_start', label: 'Break Start' }),
  Object.freeze({ id: 'break_end', label: 'Break End' }),
  Object.freeze({ id: 'bubble', label: 'Bubble' }),
  Object.freeze({ id: 'in_money', label: 'In The Money' }),
  Object.freeze({ id: 'final_table', label: 'Final Table' }),
  Object.freeze({ id: 'knockout', label: 'Player Knocked Out' }),
]);
export const CLOCK_MOMENT_INTENSITIES = Object.freeze([
  Object.freeze({ id: 'subtle', label: 'Subtle' }),
  Object.freeze({ id: 'full', label: 'Full' }),
]);
const KIND_IDS = CLOCK_MOMENT_KINDS.map(kind => kind.id);
// Highest first: when several happen in one reading, the bigger one plays first.
const PRIORITY = ['final_table', 'in_money', 'bubble', 'break_start', 'break_end', 'level_up', 'knockout'];

// Timing (milliseconds). The Full centre band leaves the timer by HERO_MS; the
// whole moment is over by TOTAL_MS. Both are well inside the owner's limits
// (under 4 seconds in all, never over the timer for more than 1.5 seconds).
export const CLOCK_MOMENT_TIMING = Object.freeze({
  full: Object.freeze({ totalMs: 3600, heroMs: 1250 }),
  subtle: Object.freeze({ totalMs: 2800, heroMs: 0 }),
  reduced: Object.freeze({ totalMs: 2400, heroMs: 0 }),
});
export const CLOCK_MOMENT_STALE_MS = 120000;
export const CLOCK_MOMENT_QUEUE_MAX = 2;
const LEDGER_MAX = 80;

const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const num = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

/**
 * The stored settings: { intensity: 'subtle' } and/or { off: [kind ids] }, in
 * the fixed kind order. Null when the room keeps the defaults (all on, Full).
 */
export function cleanClockMoments(raw) {
  if (!plain(raw)) return null;
  const clean = {};
  if (raw.intensity === 'subtle') clean.intensity = 'subtle';
  if (raw.eliminationTicker === false) clean.eliminationTicker = false;
  const off = Array.isArray(raw.off) ? KIND_IDS.filter(id => raw.off.includes(id)) : [];
  if (off.length) clean.off = off;
  return Object.keys(clean).length ? clean : null;
}

/** The settings a screen plays with: { intensity, on: Set } with defaults filled. */
export function clockMomentSettings(displayOptions) {
  const clean = cleanClockMoments(displayOptions?.moments) || {};
  const off = new Set(clean.off || []);
  return { eliminationTicker: clean.eliminationTicker !== false, intensity: clean.intensity || 'full', on: new Set(KIND_IDS.filter(id => !off.has(id))) };
}

/** Write one change back into display options (switch a kind, or pick the intensity). */
export function setClockMoments(displayOptions, patch = {}) {
  const current = cleanClockMoments(displayOptions?.moments) || {};
  const off = new Set(current.off || []);
  if (patch.kind && typeof patch.on === 'boolean') {
    if (patch.on) off.delete(patch.kind); else off.add(patch.kind);
  }
  const next = cleanClockMoments({ eliminationTicker: patch.eliminationTicker ?? current.eliminationTicker, intensity: patch.intensity || current.intensity, off: [...off] });
  const { moments: _old, ...rest } = displayOptions || {};
  return next ? { ...rest, moments: next } : rest;
}

/**
 * The few facts a moment reads, from the same values the TV already shows.
 * `atMs` is when the reading was taken (server-synced where known).
 */
export function clockMomentSnapshot({
  levelIndex = 0, levelNumber = null, blindsText = null, onBreak = false, breakStamp = null, breakMinutes = null,
  colorUp = null, handForHand = false, finalTable = false, finalTableSize = 9, playersRemaining = null,
  placesPaid = null, playersEliminated = null, lastEliminated = null, started = true, atMs = 0,
} = {}) {
  const players = num(playersRemaining);
  const paid = num(placesPaid) > 0 ? Math.floor(num(placesPaid)) : null;
  const tableSize = num(finalTableSize) > 0 ? Math.floor(num(finalTableSize)) : 9;
  const live = started !== false;
  return {
    levelIndex: Math.max(0, Math.floor(num(levelIndex) || 0)),
    levelNumber: num(levelNumber),
    blindsText: typeof blindsText === 'string' && blindsText.trim() ? blindsText.trim() : null,
    onBreak: onBreak === true,
    breakStamp: breakStamp ? String(breakStamp) : null,
    breakMinutes: num(breakMinutes) > 0 ? Math.round(num(breakMinutes)) : null,
    colorUp: typeof colorUp === 'string' && colorUp.trim() ? colorUp.trim() : null,
    started: live,
    players: players !== null && players >= 0 ? players : null,
    paid,
    eliminated: num(playersEliminated) !== null && num(playersEliminated) >= 0 ? num(playersEliminated) : null,
    lastEliminated: typeof lastEliminated === 'string' && lastEliminated.trim() ? lastEliminated.trim().slice(0, 40) : null,
    // The bubble: staff switched hand for hand on, or one player from the money.
    bubble: live && (handForHand === true || (paid !== null && players !== null && players === paid + 1)),
    inMoney: live && paid !== null && players !== null && players > 0 && players <= paid,
    // The final table: staff called it, or the players left fit one table.
    finalTable: live && (finalTable === true || (players !== null && players > 0 && players <= tableSize)),
    atMs: num(atMs) || 0,
  };
}

/**
 * Moments between two readings, highest priority first, each with its
 * de-duplication key and the facts its card shows. `prev` null (first reading)
 * or stale gives none.
 */
export function detectClockMoments(prev, next) {
  if (!prev || !next || !next.started || !prev.started) return [];
  if (Math.abs((next.atMs || 0) - (prev.atMs || 0)) > CLOCK_MOMENT_STALE_MS) return [];
  const found = [];
  const add = (kind, key, data = {}) => found.push({ kind, key, ...data });
  const level = { levelNumber: next.levelNumber, blindsText: next.blindsText };
  if (!prev.onBreak && next.onBreak) {
    add('break_start', `break_start:${next.levelIndex}:${next.breakStamp || ''}`, { breakMinutes: next.breakMinutes, colorUp: next.colorUp });
  } else if (prev.onBreak && !next.onBreak) {
    add('break_end', `break_end:${prev.levelIndex}:${prev.breakStamp || ''}`, level);
  } else if (!next.onBreak && next.levelIndex > prev.levelIndex) {
    add('level_up', `level:${next.levelIndex}`, level);
  }
  if (next.bubble && !prev.bubble && !next.inMoney) add('bubble', 'bubble', { players: next.players, paid: next.paid });
  if (next.inMoney && !prev.inMoney && prev.players !== null && prev.paid !== null && prev.players > prev.paid) {
    add('in_money', 'in_money', { players: next.players, paid: next.paid });
  }
  if (next.finalTable && !prev.finalTable) add('final_table', 'final_table', { players: next.players });
  // Knocked out: fewer players than the last reading (late entries only ever add players).
  if (prev.players !== null && next.players !== null && next.players < prev.players && next.players > 0) {
    const count = prev.players - next.players;
    const mark = next.eliminated !== null ? `e${next.eliminated}` : `p${next.players}`;
    add('knockout', `ko:${mark}`, { count, players: next.players, name: count === 1 ? next.lastEliminated : null });
  }
  return found.sort((a, b) => PRIORITY.indexOf(a.kind) - PRIORITY.indexOf(b.kind));
}

/**
 * The moments to play, after the room's settings and the ledger: switched-off
 * kinds and keys already shown are dropped, a knockout plays only when nothing
 * bigger happened in the same reading, and at most CLOCK_MOMENT_QUEUE_MAX play.
 */
export function pickClockMoments(found, settings, seen = () => false) {
  const on = settings?.on || new Set(KIND_IDS);
  const fresh = (found || []).filter(m => on.has(m.kind) && !seen(m.key));
  const big = fresh.filter(m => m.kind !== 'knockout');
  return (big.length ? big : fresh).slice(0, CLOCK_MOMENT_QUEUE_MAX);
}

/**
 * The keys already shown for one tournament, with the last reading. `storage`
 * is window.localStorage on a TV (null in Rehearsal Mode: memory only). A
 * storage failure never stops a moment; it only loses the memory.
 */
export function createClockMomentLedger(storage, scope) {
  const key = `commander_clock_moments_v1:${scope}`;
  let state = { seen: [], snap: null };
  try {
    const raw = storage ? JSON.parse(storage.getItem(key) || 'null') : null;
    if (plain(raw)) state = { seen: Array.isArray(raw.seen) ? raw.seen.filter(k => typeof k === 'string').slice(-LEDGER_MAX) : [], snap: plain(raw.snap) ? raw.snap : null };
  } catch { /* Unreadable storage: start empty. */ }
  const save = () => {
    try { storage?.setItem(key, JSON.stringify(state)); } catch { /* Storage full or blocked. */ }
  };
  return {
    has: k => state.seen.includes(k),
    mark(keys) {
      const add = keys.filter(k => !state.seen.includes(k));
      if (!add.length) return;
      state.seen = [...state.seen, ...add].slice(-LEDGER_MAX);
      save();
    },
    lastSnapshot: () => state.snap,
    remember(snap) { state.snap = snap; save(); },
  };
}

/**
 * One reading through the ledger: the moments to play now (already marked as
 * shown) and the reading kept for the next one.
 */
export function stepClockMoments(ledger, prevSnap, nextSnap, settings) {
  const prev = prevSnap || ledger.lastSnapshot();
  const found = detectClockMoments(prev, nextSnap);
  // Every key seen is recorded, played or not, so a switched-off moment never plays later.
  const play = pickClockMoments(found, settings, ledger.has);
  ledger.mark(found.map(m => m.key));
  ledger.remember(nextSnap);
  return play;
}

const fmt = n => Number(n).toLocaleString('en-US');

/**
 * What a moment's card says: { eyebrow, title, detail }. `tr` translates the
 * fixed words for a bilingual TV (tvBilingual.js); numbers and names pass through.
 */
export function clockMomentContent(moment, tr = s => s) {
  const m = moment || {};
  const players = m.players !== null && m.players !== undefined ? `${fmt(m.players)} ${tr(m.players === 1 ? 'Player Remains' : 'Players Remain')}` : '';
  switch (m.kind) {
    case 'level_up': return { eyebrow: tr('Level Up'), title: m.levelNumber ? `${tr('Level')} ${m.levelNumber}` : tr('Next Level'), detail: m.blindsText || '' };
    case 'break_start': return {
      eyebrow: tr('Break'), title: m.breakMinutes ? `${m.breakMinutes} ${tr('Minute Break')}` : tr('Break Time'), detail: m.colorUp || '',
    };
    case 'break_end': return { eyebrow: tr('Play Resumes'), title: m.levelNumber ? `${tr('Level')} ${m.levelNumber}` : tr('Back In Action'), detail: m.blindsText || '' };
    case 'bubble': return { eyebrow: tr('Hand For Hand'), title: tr('The Bubble'), detail: m.paid ? `${fmt(m.players)} ${tr('Players')} · ${fmt(m.paid)} ${tr('Paid')}` : '' };
    case 'in_money': return { eyebrow: tr('Bubble Burst'), title: tr('In The Money'), detail: m.paid ? `${fmt(m.paid)} ${tr('Places Paid')}` : '' };
    case 'final_table': return { eyebrow: tr('Down To One Table'), title: tr('Final Table'), detail: players };
    case 'knockout': return {
      eyebrow: tr('Player Eliminated'),
      title: m.name ? m.name : m.count > 1 ? `${fmt(m.count)} ${tr('Players Eliminated')}` : tr('Player Eliminated'),
      detail: players,
    };
    default: return { eyebrow: '', title: '', detail: '' };
  }
}

/** A sample of each kind, for the editor's preview key and the tests. */
export function clockMomentSample(kind) {
  const samples = {
    level_up: { levelNumber: 8, blindsText: '600 / 1,200' },
    break_start: { breakMinutes: 15, colorUp: 'Color Up The 25 Chips' },
    break_end: { levelNumber: 5, blindsText: '200 / 400' },
    bubble: { players: 16, paid: 15 },
    in_money: { players: 15, paid: 15 },
    final_table: { players: 9 },
    knockout: { count: 1, players: 47, name: 'Sample P.' },
  };
  return { kind, key: `sample:${kind}`, ...(samples[kind] || {}) };
}
