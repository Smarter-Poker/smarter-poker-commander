/**
 * The tournament clock as a player or a stream sees it (Tournament Clock
 * Builder, Phase 5, 2026-12-13): the phone view behind the clock QR and the
 * clock-tiles stream overlay.
 *
 * Built only from the public feeds a stranger may read:
 *  - GET /api/commander/tournaments/:id                     (event facts: buy-in, guarantee, start)
 *  - GET /api/commander/tournaments/:id/clock?include=...    (clock, blinds, payouts, the room's preset and layout,
 *                                                             extras for the tiles it places, chip counts by alias)
 * Both are read without any staff or TV credential, so every player name that
 * reaches this view is the public alias (first name and last initial) the feed
 * gives a stranger. Nothing here invents a value: a fact the feed did not send
 * hides its row, exactly as on the TV.
 *
 * Pure: no network, no storage.
 */
import {
  buildClockFacts,
  CLOCK_TILES,
  clockShowWhen,
  clockTile,
  clockTileOptions,
  formatClockChips,
  formatClockMoney,
  normalizeClockLayout,
  DEFAULT_CLOCK_LAYOUT,
} from './clockLayout';

// The tiles the clock feed fills from its `extras` block (the registry marks them). Read from the
// registry, not clockExtras.js, so this browser module never pulls the server readers into a page.
const CLOCK_EXTRA_TILES = Object.freeze(CLOCK_TILES.filter(tile => tile.feed === 'extras').map(tile => tile.id));

/** Tiles the phone and the overlay always draw themselves, so a chosen tile never repeats them. */
export const CORE_PUBLIC_TILES = Object.freeze(['players_remaining', 'average_stack', 'payouts', 'next_level', 'prize_pool']);
/** Forms a phone or a stream can draw from the public feed. Sponsor slides, images and announcements need a room credential. */
const PUBLIC_FORMS = new Set(['stat', 'break', 'prize', 'levels', 'list', 'text', 'leaders']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = v => (Array.isArray(v) ? v : []);
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export const isClockId = id => typeof id === 'string' && UUID_RE.test(id);

/** The tile ids a layout places, in reading order (left rail, right rail, bottom strip). */
export function layoutTileIds(layout) {
  const zones = obj((normalizeClockLayout(layout) || DEFAULT_CLOCK_LAYOUT).zones);
  return [...arr(zones.left), ...arr(zones.right), ...arr(zones.bottom)].filter((id, i, all) => all.indexOf(id) === i);
}

/** Tiles named in a `tiles=` list, limited to registry tiles a public view can draw. */
export function requestedPublicTiles(raw) {
  return String(raw || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    .filter((id, i, all) => all.indexOf(id) === i)
    .filter(id => PUBLIC_FORMS.has(clockTile(id)?.form))
    .slice(0, 12);
}

/** The clock GET query for a public view: payouts, the preset, chip counts only if placed, extras only for placed tiles. */
export function publicClockQuery(tileIds = [], { presetId = null } = {}) {
  const ids = arr(tileIds);
  const include = ['payouts', 'preset'];
  if (ids.includes('chip_leaders')) include.push('chips');
  const extras = ids.filter(id => CLOCK_EXTRA_TILES.includes(id));
  if (extras.length) include.push('extras');
  const params = [`include=${include.join(',')}`];
  if (extras.length) params.push(`tiles=${extras.join(',')}`);
  if (isClockId(presetId)) params.push(`preset_id=${presetId}`);
  return params.join('&');
}

/** "MM:SS", or "H:MM:SS" from an hour. */
export function formatPublicClock(totalSeconds) {
  const s = num(totalSeconds);
  if (s === null) return '--:--';
  const safe = Math.max(0, Math.floor(s));
  const h = Math.floor(safe / 3600), m = Math.floor((safe % 3600) / 60), sec = safe % 60;
  const pad = n => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

function blindsText(row) {
  if (!row) return null;
  if (row.isBreak || row.is_break) return row.label ? String(row.label) : 'Break';
  const sb = num(row.smallBlind ?? row.small_blind), bb = num(row.bigBlind ?? row.big_blind);
  if (sb === null && bb === null) return null;
  return `${formatClockChips(sb || 0)} / ${formatClockChips(bb || 0)}`;
}

function anteText(row, isBba) {
  const ante = num(row?.ante);
  if (!row || row.isBreak || row.is_break || !ante) return null;
  const bb = num(row.bigBlind ?? row.big_blind);
  return isBba || (bb && ante === bb) ? `BBA ${formatClockChips(ante)}` : `Ante ${formatClockChips(ante)}`;
}

function statusLabel(status, clock, onBreak) {
  if (onBreak) return 'Break';
  if (clock.isPaused || status === 'paused') return 'Paused';
  if (status === 'final_table') return 'Final Table';
  if (status === 'completed') return 'Completed';
  if (status === 'cancelled') return 'Cancelled';
  if (clock.isRunning || ['running', 'hand_for_hand'].includes(status)) return 'Live';
  if (['registration', 'registering'].includes(status)) return 'Registration Open';
  return 'Scheduled';
}

/**
 * Everything the phone view and the overlay draw, from the two public payloads.
 * `tileIds`: tiles to show beyond the core (default: the room's preset layout).
 */
export function publicClockView(eventData, clockData, { nowMs = Date.now(), tileIds = null } = {}) {
  const c = obj(clockData);
  const ev = obj(obj(eventData).tournament);
  const ct = obj(c.tournament);
  const t = { ...ev, ...ct };
  const clock = obj(c.clock);
  const cur = c.currentBlind || null, nxt = c.nextBlind || null;
  const payoutsBlock = obj(c.payouts);
  const ladder = arr(payoutsBlock.places)
    .map((p, i) => ({ place: num(p?.position) || i + 1, amount: num(p?.amount), isSeat: Boolean(p?.is_seat) }))
    .filter(p => p.amount !== null && p.amount > 0);
  const onBreak = Boolean(cur?.isBreak || clock.onBreak || t.status === 'break');
  const levelIndex = num(ct.current_level) ?? 0;
  const rows = arr(c.blindStructure).map(b => ({ small_blind: b.smallBlind, big_blind: b.bigBlind, ante: b.ante, duration: b.duration,
    is_break: Boolean(b.isBreak), label: b.label || null, color_up: b.colorUp || null }));
  const remaining = num(clock.timeRemaining);
  const started = !['scheduled', 'registration', 'registering'].includes(t.status);
  const playersRemaining = num(t.players_remaining);
  const totalEntries = num(t.current_entries);
  const totalChips = num(t.total_chips_in_play);
  const averageStack = num(t.average_stack) || (totalChips && playersRemaining ? Math.round(totalChips / playersRemaining) : null);
  const prizePool = num(payoutsBlock.prize_pool);
  const meta = obj(c.meta);

  const facts = buildClockFacts({
    tournament: t,
    stats: { total_rebuys: payoutsBlock.total_rebuys, total_addons: payoutsBlock.total_addons, players_eliminated: payoutsBlock.players_eliminated,
      tables_active: payoutsBlock.tables_active, overlay_amount: payoutsBlock.overlay_amount, bounty_pool: payoutsBlock.bounty_pool },
    blindStructure: rows, levelIndex, levelNumber: num(cur?.level), levelSeconds: remaining, nowMs,
    payouts: ladder.map(p => ({ place: p.place, amount: p.amount })), playersRemaining, bigBlind: num(cur?.bigBlind),
    gameType: null, started, extras: obj(c.extras), lateRegistration: clock.lateRegistration,
    alerts: { on_break: onBreak, final_table: t.status === 'final_table', hand_for_hand: Boolean(clock.handForHand) },
  });
  const leaders = arr(obj(c.chips).players).slice(0, 10).map(p => ({ name: String(p?.player_name || 'Player'), chips: num(p?.chips) || 0 }));
  // Time to the next scheduled break, as the TV board shows it (MM:SS); none ahead leaves it unset.
  let nextBreakSeconds = null;
  if (remaining !== null && !onBreak) {
    let total = Math.max(0, remaining);
    for (let i = levelIndex + 1; i < rows.length; i++) {
      if (rows[i].is_break) { nextBreakSeconds = total; break; }
      total += Math.max(0, Number(rows[i].duration) || 0) * 60;
    }
  }
  const data = {
    ...facts, totalEntries, nextBreak: nextBreakSeconds === null ? null : formatPublicClock(nextBreakSeconds), playersRemaining, averageStack, totalChips, prizePool, leaders, level: num(cur?.level),
    blindsText: blindsText(cur), nextBlindsText: blindsText(nxt), hasNextRound: Boolean(nxt),
    payouts: ladder.map(p => ({ place: p.place, amount: p.amount })),
  };

  const preset = c.preset && typeof c.preset === 'object' ? c.preset : null;
  const layout = normalizeClockLayout(preset?.display_options?.layout) || null;
  const chosen = Array.isArray(tileIds) ? tileIds : layoutTileIds(layout);
  const tiles = [];
  for (const id of chosen) {
    const tile = clockTile(id);
    if (!tile || CORE_PUBLIC_TILES.includes(id) || !PUBLIC_FORMS.has(tile.form)) continue;
    const options = clockTileOptions(layout, id);
    if (!clockShowWhen(options.when, data)) continue;
    const value = tile.select(data, options);
    if (value === null || value === undefined || (Array.isArray(value) && !value.length)) continue;
    // A placeholder the TV shows while it waits ('--:--', '--') is no answer on a phone or a stream.
    if (typeof value === 'string' && /^[-:\s]+$/.test(value)) continue;
    const label = options.label || (tile.form === 'list' && tile.heading ? tile.heading(data) : null) || tile.label;
    if (tile.form === 'leaders') {
      tiles.push({ id, label: options.label || 'Chip Leaders', form: 'list', rows: value.map((p, i) => ({ label: `${i + 1}. ${p.name}`, value: formatClockChips(p.chips) })) });
    } else if (tile.form === 'levels' || tile.form === 'list') {
      tiles.push({ id, label, form: 'list', rows: value.map(r => ({ label: String(r.label), value: String(r.value) })) });
    } else if (tile.form === 'text') {
      tiles.push({ id, label, form: 'text', lines: typeof value === 'string' ? [value] : arr(value.lines).map(String) });
    } else {
      tiles.push({ id, label, form: 'stat', value: String(value) });
    }
  }

  return {
    tournament: { id: t.id || null, name: t.name || 'Tournament', status: t.status || null, venueName: t.venue_name || null, venueLogo: t.venue_logo_url || null },
    status: statusLabel(t.status, clock, onBreak),
    running: Boolean(clock.isRunning) && !(clock.isPaused || t.status === 'paused'),
    paused: Boolean(clock.isPaused || t.status === 'paused'),
    pauseReason: (clock.isPaused || t.status === 'paused') ? (clock.pauseReason || null) : null,
    estimatedResumeAt: clock.estimatedResumeAt || null,
    estimatedResumeSecondsLeft: num(clock.estimatedResumeSecondsLeft),
    pauseEtaReady: Boolean(clock.pauseEtaReady),
    finalHands: clock.finalHands?.active ? clock.finalHands : null,
    handForHand: Boolean(clock.handForHand),
    onBreak,
    level: onBreak ? null : num(cur?.level),
    remainingSeconds: remaining,
    levelMinutes: num(cur?.duration),
    serverNowMs: num(c.server_now_ms),
    blinds: blindsText(cur),
    ante: anteText(cur, Boolean(c.is_bba)),
    nextLevel: nxt ? { title: nxt.isBreak ? 'Next: Break' : `Next: Level ${num(nxt.level) ?? ''}`.trim(), blinds: blindsText(nxt), ante: anteText(nxt, Boolean(c.is_bba)),
      minutes: num(nxt.duration) } : null,
    playersRemaining,
    totalEntries,
    averageStack,
    averageBigBlinds: averageStack && num(cur?.bigBlind) ? Math.round((averageStack / num(cur.bigBlind)) * 10) / 10 : null,
    prizePool,
    payouts: ladder.map(p => ({ place: p.place, amount: formatClockMoney(p.amount), seat: p.isSeat })),
    tiles,
    layout,
    theme: obj(preset?.theme),
    gameVariant: typeof meta.game_variant === 'string' ? meta.game_variant : null,
  };
}

/** The countdown now, from the confirmed remaining seconds and how long ago they were confirmed. */
export function liveRemaining(view, confirmedAtMs, nowMs = Date.now()) {
  const base = num(view?.remainingSeconds);
  if (base === null) return null;
  if (!view.running) return base;
  return Math.max(0, base - Math.floor(Math.max(0, nowMs - confirmedAtMs) / 1000));
}

/** The pause resume ETA countdown now, from the confirmed ETA seconds and when they were confirmed. */
export function livePauseEtaSeconds(view, confirmedAtMs, nowMs = Date.now()) {
  const base = num(view?.estimatedResumeSecondsLeft);
  if (base === null) return null;
  return Math.max(0, base - Math.floor(Math.max(0, nowMs - confirmedAtMs) / 1000));
}

// ---------------------------------------------------------------------------
// Stream overlay placement (1920 x 1080 OBS browser source)
// ---------------------------------------------------------------------------

export const OVERLAY_POSITIONS = Object.freeze([
  { id: 'lower_third', label: 'Lower Third' },
  { id: 'top_bar', label: 'Top Bar' },
  { id: 'corner', label: 'Corner' },
]);
export const OVERLAY_CORNERS = Object.freeze(['top_right', 'top_left', 'bottom_right', 'bottom_left']);
/** Title-safe margin of a 1920 x 1080 frame: 5 percent each side (96 x 54 px). */
export const OVERLAY_SAFE = Object.freeze({ x: 96, y: 54, width: 1920, height: 1080 });
const DEFAULT_STRIP_TILES = Object.freeze(['next_blinds', 'players_remaining', 'average_stack', 'prize_pool']);

/** Reads the overlay query: position, corner, tiles subset, preset. Unknown values fall back to the defaults. */
export function parseOverlayOptions(query = {}) {
  const pick = v => (Array.isArray(v) ? v[0] : v);
  const pos = String(pick(query.position) || '').toLowerCase();
  const position = OVERLAY_POSITIONS.some(p => p.id === pos) ? pos : 'lower_third';
  const cornerRaw = String(pick(query.corner) || '').toLowerCase();
  const corner = OVERLAY_CORNERS.includes(cornerRaw) ? cornerRaw : 'top_right';
  const tiles = requestedOverlayTiles(pick(query.tiles));
  const presetId = isClockId(String(pick(query.preset) || '')) ? String(pick(query.preset)) : null;
  return { position, corner, tiles, presetId };
}

/** Tiles named for an overlay: registry tiles a public view can draw, the core ones included. */
export function requestedOverlayTiles(raw) {
  return String(raw || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    .filter((id, i, all) => all.indexOf(id) === i)
    .filter(id => clockTile(id) && (PUBLIC_FORMS.has(clockTile(id).form) || CORE_PUBLIC_TILES.includes(id)))
    .slice(0, 8);
}

/** How many tiles fit beside the clock and blinds in each placement. */
export const OVERLAY_TILE_LIMIT = Object.freeze({ lower_third: 4, top_bar: 4, corner: 3 });

/**
 * The cards an overlay draws beside the clock and blinds: the named tiles, else
 * the preset's tiles, else the standard set; core tiles are drawn from the view.
 */
export function overlayCards(view, { tiles = [], position = 'lower_third', layout = null } = {}) {
  const limit = OVERLAY_TILE_LIMIT[position] || 5;
  const order = tiles.length ? tiles : layout ? layoutTileIds(layout).filter(id => clockTile(id)) : [...DEFAULT_STRIP_TILES];
  const extra = new Map(arr(view?.tiles).map(t => [t.id, t]));
  const cards = [];
  for (const id of order) {
    if (cards.length >= limit) break;
    if (id === 'players_remaining' && view?.playersRemaining !== null && view?.playersRemaining !== undefined) {
      cards.push({ id, label: 'Players Remaining', form: 'stat', value: view.totalEntries ? `${formatClockChips(view.playersRemaining)} / ${formatClockChips(view.totalEntries)}` : formatClockChips(view.playersRemaining) });
    } else if (id === 'average_stack' && view?.averageStack) {
      cards.push({ id, label: 'Average Stack', form: 'stat', value: formatClockChips(view.averageStack), detail: view.averageBigBlinds ? `${view.averageBigBlinds} BB` : null });
    } else if (id === 'prize_pool' && view?.prizePool) {
      cards.push({ id, label: 'Prize Pool', form: 'stat', value: formatClockMoney(view.prizePool) });
    } else if (id === 'payouts' && arr(view?.payouts).length) {
      cards.push({ id, label: 'Payouts', form: 'list', rows: view.payouts.slice(0, 3).map(p => ({ label: `${p.place}`, value: p.seat ? 'Seat' : p.amount })) });
    } else if (id === 'next_level' && view?.nextLevel) {
      cards.push({ id, label: view.nextLevel.title.replace(/^Next: /, 'Next '), form: 'stat', value: view.nextLevel.blinds || '--' });
    } else if (id === 'next_blinds' && view?.nextLevel?.blinds) {
      cards.push({ id, label: 'Next Blinds', form: 'stat', value: view.nextLevel.blinds });
    } else if (extra.has(id)) {
      const t = extra.get(id);
      cards.push(t.form === 'list' ? { ...t, rows: t.rows.slice(0, 3) } : t);
    }
  }
  return cards;
}

/** Tiles a room can pick for an overlay (each one the public feed can fill). */
export const OVERLAY_TILE_CHOICES = Object.freeze([
  'next_blinds', 'players_remaining', 'average_stack', 'prize_pool', 'payouts', 'next_level', 'average_big_blinds', 'places_paid',
  'first_place', 'next_payout', 'players_to_money', 'late_registration', 'next_break', 'elapsed_time', 'guarantee', 'bounty',
  'total_entries', 'chips_in_play', 'chip_leaders',
].map(id => Object.freeze({ id, label: clockTile(id)?.label || id })));

/** The overlay URL (path and query) the staff link builder copies. */
export function buildClockOverlayPath({ tournamentId = '', venueId = '', position = 'lower_third', corner = 'top_right', presetId = '', tiles = [], bg = 'transparent', delaySec = 0 } = {}) {
  const params = new URLSearchParams({ mode: 'clock' });
  if (String(tournamentId || '').trim()) params.set('tournamentId', String(tournamentId).trim());
  else if (String(venueId || '').trim()) params.set('venueId', String(venueId).trim());
  const pos = OVERLAY_POSITIONS.some(p => p.id === position) ? position : 'lower_third';
  params.set('position', pos);
  if (pos === 'corner') params.set('corner', OVERLAY_CORNERS.includes(corner) ? corner : 'top_right');
  const chosen = requestedOverlayTiles(arr(tiles).join(','));
  if (chosen.length) params.set('tiles', chosen.join(','));
  else if (isClockId(presetId)) params.set('preset', presetId);
  params.set('bg', bg === 'chroma' ? 'chroma' : 'transparent');
  if (Number(delaySec) > 0) {
    params.set('delay_sec', String(Math.min(3600, Math.max(0, Math.round(Number(delaySec))))));
  }
  return `/commander/displays/stream-overlay?${params.toString()}`;
}
