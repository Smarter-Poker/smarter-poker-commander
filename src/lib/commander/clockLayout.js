/**
 * TOURNAMENT CLOCK LAYOUT (Clock Builder Phase 1, 2026-12-13)
 *
 * One module owns what a tournament clock can show and where:
 *  - CLOCK_ZONES: the four places a tile can sit, each with a cap.
 *  - CLOCK_TILES: the registry. Every tile has an id, a Title Case label, a
 *    category for the picker, the zones it may sit in, a `form` the board
 *    knows how to draw, a `select(facts)` data selector and a `sample`.
 *  - normalizeClockLayout: the one validator, used by the clock-presets API
 *    on write and by every reader. Unknown ids, duplicates, tiles in a zone
 *    they do not belong in and anything over a cap are dropped. A layout that
 *    is missing, malformed or equal to the default resolves to null, and null
 *    means "draw the approved default board exactly as before".
 *  - buildClockFacts: turns the live clock feed into the values tiles read.
 *    It never invents a number: a value the feed did not send stays null and
 *    its tile is hidden.
 *
 * The layout is stored in commander_clock_presets.display_options.layout
 * (jsonb, no migration): { version: 1, zones: { left, center, right, bottom } }.
 *
 * select() returns null to hide the tile, a string to show it (CLOCK_TILE_PENDING
 * is the neutral placeholder for a value that is not known yet), or an array
 * of { label, value } rows for a list tile.
 */
import {
  normalizeClockPreset as normalizePresetColors,
  normalizeClockDisplayOptions as normalizeDisplayColors,
} from './sdPalette';

export const CLOCK_LAYOUT_VERSION = 1;
export const CLOCK_TILE_PENDING = '--';

export const CLOCK_ZONES = Object.freeze([
  Object.freeze({ id: 'left', label: 'Left Rail', max: 6 }),
  Object.freeze({ id: 'center', label: 'Blinds Panel', max: 2 }),
  Object.freeze({ id: 'right', label: 'Right Rail', max: 6 }),
  Object.freeze({ id: 'bottom', label: 'Bottom Strip', max: 1 }),
]);

export const CLOCK_TILE_CATEGORIES = Object.freeze(['Time', 'Blinds', 'Players', 'Chips', 'Prizes', 'Room']);

const RAILS = Object.freeze(['left', 'right']);
const present = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const positive = value => present(value) && Number(value) > 0;

export const formatClockChips = value => Number(value || 0).toLocaleString('en-US');
export const formatClockMoney = value => '$' + Number(value || 0).toLocaleString('en-US', {
  minimumFractionDigits: Number(value) % 1 ? 2 : 0, maximumFractionDigits: 2,
});
export function formatClockDuration(totalSeconds) {
  if (!present(totalSeconds) || Number(totalSeconds) < 0) return null;
  const s = Math.floor(Number(totalSeconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

const count = key => d => (present(d[key]) ? formatClockChips(d[key]) : null);
const cash = key => d => (positive(d[key]) ? formatClockMoney(d[key]) : null);

// `flag` names the long-standing Display Options switch that also hides the tile.
export const CLOCK_TILES = Object.freeze([
  // Players
  { id: 'total_entries', label: 'Total Entries', category: 'Players', zones: RAILS, form: 'stat',
    select: count('totalEntries'), sample: { totalEntries: 128 } },
  { id: 'players_remaining', label: 'Players Remaining', category: 'Players', zones: RAILS, form: 'stat',
    select: count('playersRemaining'), sample: { playersRemaining: 64 } },
  { id: 'players_eliminated', label: 'Players Eliminated', category: 'Players', zones: RAILS, form: 'stat',
    select: count('playersEliminated'), sample: { playersEliminated: 64 } },
  { id: 'rebuys', label: 'Rebuys', category: 'Players', zones: RAILS, form: 'stat',
    select: count('rebuys'), sample: { rebuys: 12 } },
  { id: 'add_ons', label: 'Add-Ons', category: 'Players', zones: RAILS, form: 'stat',
    select: count('addOns'), sample: { addOns: 8 } },
  { id: 'players_to_money', label: 'Players To The Money', category: 'Players', zones: RAILS, form: 'stat',
    select: d => (!positive(d.placesPaid) || !positive(d.playersRemaining) ? null
      : Number(d.playersRemaining) > Number(d.placesPaid) ? formatClockChips(d.playersRemaining - d.placesPaid) : 'In The Money'),
    sample: {} },
  // Chips
  { id: 'average_stack', label: 'Average Stack', category: 'Chips', zones: RAILS, form: 'stat',
    select: count('averageStack'), sample: { averageStack: 30000 } },
  { id: 'chips_in_play', label: 'Chips In Play', category: 'Chips', zones: RAILS, form: 'stat',
    select: count('totalChips'), sample: { totalChips: 1920000 } },
  { id: 'average_big_blinds', label: 'Average Big Blinds', category: 'Chips', zones: RAILS, form: 'stat',
    select: d => {
      if (!positive(d.averageStack) || !positive(d.bigBlind)) return null;
      const bb = d.averageStack / d.bigBlind;
      return bb < 20 ? String(Math.round(bb * 10) / 10) : formatClockChips(Math.round(bb));
    }, sample: { bigBlind: 200 } },
  { id: 'starting_stack', label: 'Starting Stack', category: 'Chips', zones: RAILS, form: 'stat',
    select: d => (positive(d.startingStack) ? formatClockChips(d.startingStack) : null), sample: { startingStack: 15000 } },
  { id: 'chip_leaders', label: 'Chip Leaders', category: 'Chips', zones: ['bottom'], form: 'leaders',
    select: d => (Array.isArray(d.leaders) ? d.leaders : []),
    sample: { leaders: [{ name: 'Sample Player', chips: 45000 }, { name: 'Next Player', chips: 40000 }] } },
  { id: 'chip_denominations', label: 'Chip Denominations', category: 'Chips', zones: ['center'], form: 'denominations',
    flag: 'show_chip_colors', select: d => (d.hasDenominations ? 'shown' : null), sample: { hasDenominations: true } },
  { id: 'time_to_color_up', label: 'Time To Color Up', category: 'Chips', zones: RAILS, form: 'stat',
    select: d => formatClockDuration(d.colorUpSeconds), sample: { colorUpSeconds: 2700 } },
  // Blinds
  { id: 'next_level', label: 'Next Level', category: 'Blinds', zones: ['center'], form: 'next', flag: 'show_next_round',
    select: d => (d.hasNextRound ? 'shown' : null), sample: { hasNextRound: true } },
  { id: 'next_blinds', label: 'Next Blinds', category: 'Blinds', zones: RAILS, form: 'stat',
    select: d => d.nextBlindsText || null, sample: { nextBlindsText: '150 / 300' } },
  { id: 'upcoming_levels', label: 'Upcoming Levels', category: 'Blinds', zones: RAILS, form: 'levels',
    select: d => (Array.isArray(d.upcomingLevels) && d.upcomingLevels.length ? d.upcomingLevels.slice(0, 3) : null),
    sample: { upcomingLevels: [{ label: 'Level 2', value: '150 / 300' }, { label: 'Level 3', value: '200 / 400' }, { label: 'Break', value: '10 Min' }] } },
  // Time
  { id: 'next_break', label: 'Next Break', category: 'Time', zones: RAILS, form: 'break',
    select: d => d.nextBreak || '--:--', sample: { nextBreak: '60:00' } },
  { id: 'elapsed_time', label: 'Elapsed Time', category: 'Time', zones: RAILS, form: 'stat',
    select: d => (d.elapsedSeconds === undefined ? null : formatClockDuration(d.elapsedSeconds) || '--:--'),
    sample: { elapsedSeconds: 2700 } },
  { id: 'current_time', label: 'Current Time', category: 'Time', zones: RAILS, form: 'stat',
    select: d => d.currentTime || null, sample: { currentTime: '7:30 PM' } },
  { id: 'late_registration', label: 'Late Registration', category: 'Time', zones: RAILS, form: 'stat',
    select: d => (!positive(d.lateRegLevel) ? null : d.lateRegOpen === false ? 'Closed'
      : formatClockDuration(d.lateRegSeconds) || `Through Level ${Number(d.lateRegLevel)}`),
    sample: { lateRegLevel: 8, lateRegOpen: true, lateRegSeconds: 5400 } },
  // Prizes
  { id: 'prize_pool', label: 'Prize Pool', category: 'Prizes', zones: RAILS, form: 'prize', flag: 'show_prize_pool',
    select: d => formatClockMoney(d.prizePool), sample: { prizePool: 5000 } },
  { id: 'payouts', label: 'Payouts', category: 'Prizes', zones: RAILS, form: 'payouts', flag: 'show_payouts',
    select: d => (Array.isArray(d.payouts) ? d.payouts : []),
    sample: { payouts: [{ place: 1, amount: 2500 }, { place: 2, amount: 1500 }, { place: 3, amount: 1000 }], placesPaid: 3, firstPlace: 2500 } },
  { id: 'places_paid', label: 'Places Paid', category: 'Prizes', zones: RAILS, form: 'stat',
    select: d => (positive(d.placesPaid) ? formatClockChips(d.placesPaid) : null), sample: {} },
  { id: 'first_place', label: 'First Place', category: 'Prizes', zones: RAILS, form: 'stat',
    select: cash('firstPlace'), sample: {} },
  { id: 'next_payout', label: 'Next Payout', category: 'Prizes', zones: RAILS, form: 'stat',
    select: d => (!positive(d.placesPaid) ? null : positive(d.nextPayout) ? formatClockMoney(d.nextPayout) : CLOCK_TILE_PENDING),
    sample: { nextPayout: 1000 } },
  { id: 'buy_in', label: 'Buy-In', category: 'Prizes', zones: RAILS, form: 'stat',
    select: d => (!positive(d.buyIn) ? null
      : formatClockMoney(d.buyIn) + (positive(d.buyInFee) ? ` + ${formatClockMoney(d.buyInFee)}` : '')),
    sample: { buyIn: 100, buyInFee: 20 } },
  { id: 'guarantee', label: 'Guarantee', category: 'Prizes', zones: RAILS, form: 'stat',
    select: cash('guarantee'), sample: { guarantee: 5000 } },
  { id: 'overlay', label: 'Overlay', category: 'Prizes', zones: RAILS, form: 'stat',
    select: d => (positive(d.guarantee) && present(d.overlay) ? formatClockMoney(d.overlay) : null), sample: { overlay: 0 } },
  { id: 'bounty', label: 'Bounty', category: 'Prizes', zones: RAILS, form: 'stat',
    select: cash('bountyValue'), sample: { bountyValue: 25 } },
  { id: 'bounty_pool', label: 'Bounty Pool', category: 'Prizes', zones: RAILS, form: 'stat',
    select: d => (positive(d.bountyValue) && present(d.bountyPool) ? formatClockMoney(d.bountyPool) : null),
    sample: { bountyPool: 3200 } },
  // Room
  { id: 'tables_remaining', label: 'Tables Remaining', category: 'Room', zones: RAILS, form: 'stat',
    select: d => (positive(d.tablesRemaining) ? formatClockChips(d.tablesRemaining) : null), sample: { tablesRemaining: 8 } },
  { id: 'game_type', label: 'Game Type', category: 'Room', zones: RAILS, form: 'stat',
    select: d => d.gameType || null, sample: { gameType: "No Limit Hold'em" } },
].map(tile => Object.freeze({ ...tile, zones: Object.freeze([...tile.zones]) })));

const TILE_BY_ID = new Map(CLOCK_TILES.map(tile => [tile.id, tile]));
export const clockTile = id => TILE_BY_ID.get(id) || null;

export const DEFAULT_CLOCK_LAYOUT = Object.freeze({
  version: CLOCK_LAYOUT_VERSION,
  zones: Object.freeze({
    left: Object.freeze(['total_entries', 'players_remaining', 'average_stack', 'chips_in_play']),
    center: Object.freeze(['next_level', 'chip_denominations']),
    right: Object.freeze(['prize_pool', 'payouts', 'next_break']),
    bottom: Object.freeze(['chip_leaders']),
  }),
});

export function cloneClockLayout(layout = DEFAULT_CLOCK_LAYOUT) {
  return { version: CLOCK_LAYOUT_VERSION, zones: Object.fromEntries(CLOCK_ZONES.map(zone => [zone.id, [...layout.zones[zone.id]]])) };
}

export function isDefaultClockLayout(layout) {
  return Boolean(layout?.zones) && CLOCK_ZONES.every(zone => {
    const a = layout.zones[zone.id], b = DEFAULT_CLOCK_LAYOUT.zones[zone.id];
    return Array.isArray(a) && a.length === b.length && a.every((id, i) => id === b[i]);
  });
}

// Validates shape, ids, zones, duplicates and caps. null = malformed.
function cleanClockLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const zones = raw.zones;
  if (!zones || typeof zones !== 'object' || Array.isArray(zones)) return null;
  if (CLOCK_ZONES.some(zone => !Array.isArray(zones[zone.id]))) return null;
  const used = new Set();
  const clean = {};
  for (const zone of CLOCK_ZONES) {
    clean[zone.id] = [];
    for (const id of zones[zone.id]) {
      if (clean[zone.id].length >= zone.max) break;
      const tile = typeof id === 'string' ? TILE_BY_ID.get(id) : null;
      if (!tile || used.has(id) || !tile.zones.includes(zone.id)) continue;
      used.add(id);
      clean[zone.id].push(id);
    }
  }
  return { version: CLOCK_LAYOUT_VERSION, zones: clean };
}

/**
 * The one validator. Returns a clean custom layout, or null when the input is
 * absent, malformed or the default (null always means the default board).
 */
export function normalizeClockLayout(raw) {
  const layout = cleanClockLayout(raw);
  return !layout || isDefaultClockLayout(layout) ? null : layout;
}

/** Display options with a validated layout; the key is removed when it resolves to the default. */
export function withNormalizedClockLayout(options) {
  if (!options || typeof options !== 'object' || !('layout' in options)) return options;
  const { layout: raw, ...rest } = options;
  const layout = normalizeClockLayout(raw);
  return layout ? { ...rest, layout } : rest;
}

// Same names as the colour normalisers they wrap, so every existing reader and
// the API pick up layout validation at the call sites the colour law already pins.
export function normalizeClockDisplayOptions(options) {
  return withNormalizedClockLayout(normalizeDisplayColors(options));
}
export function normalizeClockPreset(preset) {
  const next = normalizePresetColors(preset);
  if (!next || typeof next !== 'object' || !next.display_options) return next;
  return { ...next, display_options: withNormalizedClockLayout(next.display_options) };
}

// Four tiles also have a long-standing Display Options switch. The switch and
// the layout must both allow a tile; chip denominations start switched off.
const flagOn = (options, flag) => (flag === 'show_chip_colors' ? options?.[flag] === true : options?.[flag] !== false);

/** What the board will actually show: the saved (or default) layout without switched-off tiles. */
export function effectiveClockLayout(displayOptions = {}) {
  const layout = cloneClockLayout(normalizeClockLayout(displayOptions?.layout) || DEFAULT_CLOCK_LAYOUT);
  for (const zone of CLOCK_ZONES) {
    layout.zones[zone.id] = layout.zones[zone.id].filter(id => {
      const flag = TILE_BY_ID.get(id).flag;
      return !flag || flagOn(displayOptions, flag);
    });
  }
  return layout;
}

/** The out-of-box board: the default layout with chip denominations switched off. */
export function factoryClockLayout() {
  const layout = cloneClockLayout();
  layout.zones.center = layout.zones.center.filter(id => id !== 'chip_denominations');
  return layout;
}

/**
 * Store an edited layout (as effectiveClockLayout shows it) on display options.
 * A tile with a switch has its switch set to whether it is placed. When the
 * result is the default board with only switched tiles missing, no layout is
 * stored at all, which is exactly how presets were saved before the builder.
 */
export function applyClockLayout(displayOptions, edited) {
  const { layout: _previous, ...rest } = displayOptions || {};
  const clean = cleanClockLayout(edited) || factoryClockLayout();
  const placed = new Set(CLOCK_ZONES.flatMap(zone => clean.zones[zone.id]));
  const next = { ...rest };
  for (const tile of CLOCK_TILES) if (tile.flag) next[tile.flag] = placed.has(tile.id);
  const onlySwitchesDiffer = CLOCK_ZONES.every(zone => {
    const expected = DEFAULT_CLOCK_LAYOUT.zones[zone.id].filter(id => placed.has(id));
    return expected.length === clean.zones[zone.id].length && expected.every((id, i) => id === clean.zones[zone.id][i]);
  });
  return onlySwitchesDiffer ? next : { ...next, layout: clean };
}

/** A Display Options switch changed: a saved custom layout that dropped the tile gets it back. */
export function applyClockLayoutFlag(displayOptions, flag, checked) {
  const next = { ...(displayOptions || {}), [flag]: Boolean(checked) };
  const saved = normalizeClockLayout(next.layout);
  const tile = CLOCK_TILES.find(item => item.flag === flag);
  if (!checked || !saved || !tile || CLOCK_ZONES.some(zone => saved.zones[zone.id].includes(tile.id))) return next;
  const home = CLOCK_ZONES.find(zone => DEFAULT_CLOCK_LAYOUT.zones[zone.id].includes(tile.id));
  if (saved.zones[home.id].length >= home.max) return { ...next, [flag]: false };
  const layout = cloneClockLayout(saved);
  layout.zones[home.id].push(tile.id);
  return { ...next, layout };
}

/** Sample facts for previews: every tile's own sample, merged. */
export function clockSampleFacts() {
  return Object.assign({}, ...CLOCK_TILES.map(tile => tile.sample));
}

const rowBlinds = row => (Number(row?.big_bet) > 0
  ? `${formatClockChips(row.small_bet || row.big_blind)} / ${formatClockChips(row.big_bet)}`
  : `${formatClockChips(row?.small_blind)} / ${formatClockChips(row?.big_blind)}`);
const rowSeconds = row => (Number(row?.duration ?? row?.duration_minutes) || 0) * 60;

/**
 * Values for the tiles, from the live feed only. Every field is optional:
 * what the feed did not send stays null/undefined and the tile hides.
 *
 * tournament/stats: the feed's own objects. blindStructure: parsed rows.
 * levelIndex: index of the current row. levelNumber: current playing level.
 * levelSeconds: confirmed seconds left in the current row. nowMs: server-synced now.
 * payouts: the full ladder as [{ place, amount }] with resolved amounts.
 */
export function buildClockFacts({ tournament = {}, stats = {}, blindStructure = [], levelIndex = 0, levelNumber = null,
  levelSeconds = null, nowMs = null, payouts = [], playersRemaining = null, bigBlind = null, gameType = null, started = false } = {}) {
  const t = tournament || {}, s = stats || {};
  const rows = Array.isArray(blindStructure) ? blindStructure : [];
  const index = Math.max(0, Number(levelIndex) || 0);
  const ladder = Array.isArray(payouts) ? payouts : [];
  const placesPaid = ladder.length > 0 ? ladder.length : positive(t.paying_places) ? Number(t.paying_places) : null;
  const remaining = present(playersRemaining) ? Number(playersRemaining) : null;
  const facts = {
    bigBlind: positive(bigBlind) ? Number(bigBlind) : null,
    startingStack: positive(t.starting_chips) ? Number(t.starting_chips) : null,
    playersEliminated: present(s.players_eliminated) ? Number(s.players_eliminated) : null,
    rebuys: t.allows_rebuys && present(s.total_rebuys) ? Number(s.total_rebuys) : null,
    addOns: t.allows_addon && present(s.total_addons) ? Number(s.total_addons) : null,
    tablesRemaining: positive(s.tables_active) ? Number(s.tables_active) : null,
    placesPaid,
    firstPlace: positive(ladder[0]?.amount) ? Number(ladder[0].amount) : null,
    nextPayout: placesPaid && remaining > 0 && remaining <= ladder.length && positive(ladder[remaining - 1]?.amount)
      ? Number(ladder[remaining - 1].amount) : null,
    buyIn: positive(t.buyin_amount) ? Number(t.buyin_amount) : null,
    buyInFee: positive(t.buyin_fee) ? Number(t.buyin_fee) : null,
    guarantee: positive(t.guaranteed_pool) ? Number(t.guaranteed_pool) : null,
    overlay: present(s.overlay_amount) ? Number(s.overlay_amount) : null,
    bountyValue: positive(t.bounty_amount) ? Number(t.bounty_amount) : null,
    bountyPool: present(s.bounty_pool) ? Number(s.bounty_pool) : null,
    gameType: typeof gameType === 'string' && gameType.trim() ? gameType.trim() : null,
    lateRegLevel: positive(t.late_registration_levels) ? Number(t.late_registration_levels) : null,
  };

  // Level numbers count playing levels only; break rows share the array.
  const numberAt = i => rows.slice(0, i + 1).filter(row => !row?.is_break).length;
  const upcoming = [];
  for (let i = index + 1; i < rows.length && upcoming.length < 3; i++) {
    const row = rows[i];
    if (!row) continue;
    upcoming.push(row.is_break
      ? { label: 'Break', value: `${Number(row.duration ?? row.duration_minutes) || 0} Min` }
      : { label: `Level ${numberAt(i)}`, value: rowBlinds(row) });
  }
  facts.upcomingLevels = upcoming;

  // Seconds of scheduled clock from now to the start of row `target`.
  const secondsUntilRow = target => {
    if (!present(levelSeconds) || target <= index || target > rows.length) return null;
    let total = Math.max(0, Number(levelSeconds));
    for (let i = index + 1; i < target; i++) total += rowSeconds(rows[i]);
    return total;
  };

  if (rows.length) {
    const colorUpAt = rows.findIndex((row, i) => i > index && row?.is_break
      && (positive(row.color_up) || /color[\s-]*up/i.test(String(row.label || ''))));
    facts.colorUpSeconds = colorUpAt > 0 ? secondsUntilRow(colorUpAt) : null;
  }

  if (facts.lateRegLevel) {
    const current = present(levelNumber) ? Number(levelNumber) : rows.length ? numberAt(index) : null;
    // By playing level, not the feed's late_reg_open flag: that flag is also
    // false while the clock is merely paused, which is not a closed registration.
    facts.lateRegOpen = !started ? true : current === null ? null : current <= facts.lateRegLevel;
    // Late registration closes when the row after its last playing level begins.
    let lastRow = -1;
    for (let i = 0, n = 0; i < rows.length; i++) {
      if (!rows[i]?.is_break) n++;
      if (n === facts.lateRegLevel && !rows[i]?.is_break) { lastRow = i; break; }
    }
    facts.lateRegSeconds = facts.lateRegOpen && started && lastRow >= index ? secondsUntilRow(lastRow + 1) : null;
  }

  const startMs = Date.parse(t.actual_start || t.started_at || '');
  if (present(nowMs) && Number(nowMs) > 0) {
    const running = Number.isFinite(startMs) && Number(nowMs) >= startMs && !['completed', 'cancelled'].includes(t.status);
    facts.elapsedSeconds = running ? Math.floor((Number(nowMs) - startMs) / 1000) : null;
    facts.currentTime = new Date(Number(nowMs)).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  return facts;
}
