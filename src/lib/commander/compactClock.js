/**
 * The compact tournament clock (2026-12-13): the Split Clock display shows two
 * of these side by side, and the Dealer And Floor View shows one with only
 * level, time, current and next blinds, and ante. Pure: the screens pass each
 * tournament's own feed, and nothing from one tournament can reach the other.
 */
import { apiData } from './apiShape';
import { clockStartsInSeconds } from './clockCountdown';
import { normalizeClockPreset } from './clockLayout';

const n = value => Number(value) || 0;
const chips = value => n(value).toLocaleString('en-US');
const money = value => '$' + n(value).toLocaleString('en-US', { maximumFractionDigits: 0 });

export function formatCompactCountdown(seconds) {
  const s = Math.max(0, Math.floor(n(seconds)));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = v => String(v).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** Blinds text for a feed row in either shape (smallBlind or small_blind). Limit games show their bets. */
export function compactBlindsText(row) {
  if (!row) return '';
  const bigBet = n(row.bigBet ?? row.big_bet);
  if (bigBet > 0) return `${chips(row.smallBet ?? row.small_bet ?? row.bigBlind ?? row.big_blind)} / ${chips(bigBet)} Limits`;
  return `${chips(row.smallBlind ?? row.small_blind)} / ${chips(row.bigBlind ?? row.big_blind)}`;
}

/** "Big Blind Ante 400", "Ante 50", "" when the level has none. */
export function compactAnteText(row) {
  if (!row) return '';
  const ante = n(row.ante), bb = n(row.bigBlind ?? row.big_blind);
  const bringIn = n(row.bringIn ?? row.bring_in);
  const antePart = ante > 0 ? (bb > 0 && ante === bb ? `Big Blind Ante ${chips(ante)}` : `Ante ${chips(ante)}`) : '';
  return [antePart, bringIn > 0 ? `Bring-In ${chips(bringIn)}` : ''].filter(Boolean).join(' · ');
}

export function compactNextText(row) {
  if (!row) return '';
  const isBreak = Boolean(row.isBreak ?? row.is_break);
  if (isBreak) return `Break · ${n(row.duration ?? row.duration_minutes)} Min`;
  const ante = compactAnteText(row);
  return ante ? `${compactBlindsText(row)} · ${ante}` : compactBlindsText(row);
}

/**
 * One tournament's public clock feed (`/clock?include=preset`) as a compact
 * clock. `receivedAt` anchors the countdown. Null when the feed is unusable.
 */
export function compactClockFromFeed(json, receivedAt = Date.now()) {
  if (!json?.success) return null;
  const d = apiData(json);
  const t = d.tournament;
  const clock = d.clock || {};
  if (!t?.id) return null;
  const current = d.currentBlind || null;
  const next = d.nextBlind || null;
  const isBreak = Boolean(current?.isBreak || clock.onBreak || t.status === 'break');
  const paused = Boolean(clock.isPaused || t.status === 'paused');
  const running = Boolean(clock.isRunning) && !paused;
  const breakLeft = clock.onBreak && Number.isFinite(Number(clock.breakSecondsLeft)) ? Number(clock.breakSecondsLeft) : null;
  const seconds = Math.max(0, Math.floor(breakLeft ?? n(clock.timeRemaining)));
  const preset = d.preset ? normalizeClockPreset(d.preset) : null;
  const levelMinutes = n(clock.levelDuration || current?.duration);
  const stats = [];
  if (t.players_remaining != null) stats.push({ id: 'players_remaining', label: 'Players', value: chips(t.players_remaining) + (n(t.current_entries) ? ` / ${chips(t.current_entries)}` : '') });
  if (n(t.average_stack) > 0) stats.push({ id: 'average_stack', label: 'Average Stack', value: chips(t.average_stack) });
  const pool = d.payouts?.prize_pool;
  if (n(pool) > 0) stats.push({ id: 'prize_pool', label: 'Prize Pool', value: money(pool) });
  const rawEta = clock.estimatedResumeSecondsLeft;
  const estimatedResumeSecondsLeft = (rawEta !== null && rawEta !== undefined && rawEta !== '' && Number.isFinite(Number(rawEta)))
    ? Number(rawEta)
    : null;
  const startsAt = clockStartsInSeconds(t, clock, receivedAt) === null ? null : t.scheduled_start;
  return {
    id: String(t.id),
    startsAt,
    title: t.name || 'Tournament',
    status: t.status || null,
    presetId: preset?.id || null,
    theme: preset?.theme || null,
    level: n(current?.level) || n(t.current_level) + 1,
    isBreak,
    paused,
    pauseReason: paused ? (clock.pauseReason || null) : null,
    estimatedResumeSecondsLeft,
    finalHands: clock.finalHands?.active ? clock.finalHands : null,
    running,
    handForHand: Boolean(clock.handForHand),
    seconds,
    levelSeconds: levelMinutes * 60,
    anchorAt: receivedAt,
    blinds: isBreak ? (current?.label || 'Break') : compactBlindsText(current),
    ante: isBreak ? '' : compactAnteText(current),
    next: compactNextText(next),
    nextIsBreak: Boolean(next?.isBreak),
    stats,
    nextChangeMs: Number(d.preset_rule?.next_change_ms) || null,
  };
}

/** Seconds left on a compact clock at `nowMs`: counting only while running. */
export function compactSecondsAt(clock, nowMs = Date.now()) {
  if (!clock) return 0;
  // Before the start: the time to it, held at 0 until staff press Start.
  if (clock.startsAt) return Math.max(0, Math.ceil((Date.parse(clock.startsAt) - nowMs) / 1000));
  if (!clock.running) return clock.seconds;
  return Math.max(0, clock.seconds - Math.floor(Math.max(0, nowMs - clock.anchorAt) / 1000));
}

/** Pause resume ETA seconds left on a compact clock at `nowMs`, or null when unset. */
export function compactEtaSecondsAt(clock, nowMs = Date.now()) {
  if (!clock || clock.estimatedResumeSecondsLeft === null || clock.estimatedResumeSecondsLeft === undefined) return null;
  return Math.max(0, Math.floor(clock.estimatedResumeSecondsLeft) - Math.floor(Math.max(0, nowMs - clock.anchorAt) / 1000));
}

/** "Break", "Paused", "Hand For Hand" or null: the one status line under the level. */
export function compactStatusText(clock) {
  if (!clock) return null;
  if (clock.startsAt) return 'Starts In';
  if (clock.isBreak) return 'Break';
  if (clock.paused) return clock.handForHand ? 'Paused · Hand For Hand' : 'Paused';
  if (clock.handForHand) return 'Hand For Hand';
  return null;
}

/** The two tournaments a Split Clock shows: the ones it was given, else the room's live events, most recent first. */
export function pickSplitTournaments(requested, list) {
  const ids = (Array.isArray(requested) ? requested : String(requested || '').split(/[\s,+]+/))
    .map(id => String(id).trim()).filter(id => /^[A-Za-z0-9-]{1,64}$/.test(id));
  const unique = [...new Set(ids)];
  if (unique.length >= 2) return unique.slice(0, 2);
  const live = (Array.isArray(list) ? list : [])
    .filter(t => t?.id && ['running', 'paused', 'final_table', 'break'].includes(t.status) && !unique.includes(String(t.id)))
    .sort((a, b) => (Date.parse(b.actual_start || b.scheduled_start || '') || 0) - (Date.parse(a.actual_start || a.scheduled_start || '') || 0));
  return [...unique, ...live.map(t => String(t.id))].slice(0, 2);
}
