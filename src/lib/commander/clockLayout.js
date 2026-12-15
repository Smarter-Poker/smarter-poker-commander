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
 * Phase 2: a tile can carry settings. They live in an `options` map keyed by
 * tile id, { when, text, image }, and a layout that has any is written as
 * version 2. A layout with no settings is still written exactly as version 1,
 * so every preset saved before Phase 2 is read and stored unchanged.
 * Phase 3: a layout can also carry a snap `grid` ({ cols, rows, cells }, see
 * clockGrid.js), per-tile styling in `options` ({ label, hideLabel, size,
 * finish }) and a board `look` ({ background, dim, logo, screen, distance }).
 * A layout with any of these is written as version 3; one without is written
 * exactly as version 1 or 2, so earlier presets are read and stored unchanged.
 * `display_options.layout_history` keeps the last ten saved layouts.
 *
 * select() returns null to hide the tile, a string to show it (CLOCK_TILE_PENDING
 * is the neutral placeholder for a value that is not known yet), or an array
 * of { label, value } rows for a list tile.
 */
import {
  CLOCK_GRID_COLS, CLOCK_GRID_ROWS, CLOCK_GRID_SYSTEM, cleanClockGrid, clockGridMin, findGridSpace, gridFromZones, moveGridCell, resizeGridCell,
} from './clockGrid';
import { mysteryClockExtras } from './clockMysteryInventory';
import { evaluateTvViewingLegibility } from './tvLegibility';
import { CLOCK_LARGE_TEXT } from './clockAccessibility';
import { cleanClockMoments } from './clockMoments';
import {
  normalizeClockPreset as normalizePresetColors,
  normalizeClockDisplayOptions as normalizeDisplayColors,
} from './sdPalette';

export const CLOCK_LAYOUT_VERSION = 1;
export const CLOCK_LAYOUT_OPTIONS_VERSION = 2;
export const CLOCK_LAYOUT_GRID_VERSION = 3;
export const CLOCK_LABEL_MAX = 40;
export const CLOCK_HISTORY_MAX = 10;

// Per-tile styling. The first entry of each list is the default and is never stored.
export const CLOCK_TILE_SIZES = Object.freeze([
  Object.freeze({ id: 'standard', label: 'Standard', scale: 1, grow: 1 }),
  Object.freeze({ id: 'compact', label: 'Compact', scale: 0.78, grow: 0.7 }),
  Object.freeze({ id: 'large', label: 'Large', scale: 1.22, grow: 1.5 }),
]);
// Frame finishes from the approved brand set: black, blue, teal, silver and white only.
export const CLOCK_TILE_FINISHES = Object.freeze([
  Object.freeze({ id: 'steel', label: 'Steel' }),
  Object.freeze({ id: 'black_chrome', label: 'Black Chrome' }),
  Object.freeze({ id: 'teal_edge', label: 'Teal Edge' }),
  Object.freeze({ id: 'cobalt', label: 'Cobalt' }),
  // Phase 6: pure black field, white words, silver frame with stronger edges.
  Object.freeze({ id: 'high_contrast', label: 'High Contrast' }),
]);
// How much the background picture is darkened so the frames and words stay readable.
export const CLOCK_BACKDROP_DIMS = Object.freeze([
  Object.freeze({ id: 20, label: 'Light' }),
  Object.freeze({ id: 40, label: 'Medium' }),
  Object.freeze({ id: 60, label: 'Strong' }),
  Object.freeze({ id: 80, label: 'Heavy' }),
]);
export const CLOCK_BACKDROP_DIM_DEFAULT = 60;
export const CLOCK_LOGO_POSITIONS = Object.freeze([
  Object.freeze({ id: 'left', label: 'Left Side' }),
  Object.freeze({ id: 'center', label: 'Center' }),
  Object.freeze({ id: 'right', label: 'Right Side' }),
  Object.freeze({ id: 'off', label: 'Off' }),
]);
// The TV the readability check judges against (sizes and distances of the TV distance simulator).
export const CLOCK_CHECK_SCREENS = Object.freeze([65, 55, 75, 85]);
export const CLOCK_CHECK_DISTANCES = Object.freeze([20, 30, 50]);
const SIZE_IDS = new Set(CLOCK_TILE_SIZES.slice(1).map(item => item.id));
const FINISH_IDS = new Set(CLOCK_TILE_FINISHES.slice(1).map(item => item.id));
const DIM_IDS = new Set(CLOCK_BACKDROP_DIMS.map(item => item.id));
const LOGO_IDS = new Set(CLOCK_LOGO_POSITIONS.slice(1).map(item => item.id));
const STYLE_KEYS = ['label', 'labelEs', 'hideLabel', 'size', 'finish'];
// Phase 6: a board look can switch on High Contrast and Larger Text.
export const CLOCK_CONTRAST_HIGH = 'high';
export const CLOCK_TILE_PENDING = '--';
export const CLOCK_TEXT_MAX = 120;

// "Show When": the fixed list a tile's rule is chosen from. `always` is never stored.
export const CLOCK_SHOW_WHEN = Object.freeze([
  Object.freeze({ id: 'always', label: 'Always' }),
  Object.freeze({ id: 'registration_open', label: 'Registration Open' }),
  Object.freeze({ id: 'near_bubble', label: 'Near The Bubble' }),
  Object.freeze({ id: 'in_money', label: 'In The Money' }),
  Object.freeze({ id: 'on_break', label: 'On Break' }),
  Object.freeze({ id: 'final_table', label: 'Final Table' }),
  Object.freeze({ id: 'before_color_up', label: 'Level Before Color Up' }),
]);
const SHOW_WHEN_IDS = new Set(CLOCK_SHOW_WHEN.map(rule => rule.id));

// Sample moments the editor preview can switch between.
export const CLOCK_SAMPLE_MOMENTS = Object.freeze([
  Object.freeze({ id: 'before_start', label: 'Before Start' }),
  Object.freeze({ id: 'level', label: 'Level 1' }),
  Object.freeze({ id: 'bubble', label: 'Bubble' }),
  Object.freeze({ id: 'break', label: 'Break' }),
  Object.freeze({ id: 'final_table', label: 'Final Table' }),
  Object.freeze({ id: 'large', label: 'Large Numbers' }),
]);

export const CLOCK_ZONES = Object.freeze([
  Object.freeze({ id: 'left', label: 'Left Rail', max: 6 }),
  Object.freeze({ id: 'center', label: 'Blinds Panel', max: 2 }),
  Object.freeze({ id: 'right', label: 'Right Rail', max: 6 }),
  Object.freeze({ id: 'bottom', label: 'Bottom Strip', max: 1 }),
]);

export const CLOCK_TILE_CATEGORIES = Object.freeze(['Time', 'Blinds', 'Players', 'Chips', 'Prizes', 'Room']);

const RAILS = Object.freeze(['left', 'right']);
const RAILS_AND_BOTTOM = Object.freeze(['left', 'right', 'bottom']);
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
const rows = key => d => (Array.isArray(d[key]) && d[key].length ? d[key] : null);

/** A room's own line: control characters and markup brackets removed, one line, capped. */
export function sanitizeClockText(raw) {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001F\u007F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CLOCK_TEXT_MAX);
}
const IMAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Where the clock is right now, from real facts only. A moment whose facts the
 * feed did not send is simply not happening, so its tiles stay hidden.
 */
export function clockShowWhen(rule, d = {}) {
  if (!rule || rule === 'always') return true;
  const paid = positive(d.placesPaid) ? Number(d.placesPaid) : 0;
  const left = positive(d.playersRemaining) ? Number(d.playersRemaining) : 0;
  switch (rule) {
    case 'registration_open': return d.registrationOpen === true;
    // Within a tenth of the paid places of the money, and never fewer than three players away.
    case 'near_bubble': return paid > 0 && left > paid && left - paid <= Math.max(3, Math.ceil(paid / 10));
    case 'in_money': return paid > 0 && left > 0 && left <= paid;
    case 'on_break': return d.onBreak === true;
    case 'final_table': return d.finalTable === true;
    case 'before_color_up': return d.levelBeforeColorUp === true;
    default: return false;
  }
}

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
  { id: 're_entries', label: 'Re-Entries', category: 'Players', zones: RAILS, form: 'stat', feed: 'extras',
    select: count('reEntries'), sample: { reEntries: 9 } },
  { id: 'last_eliminated', label: 'Last Player Eliminated', category: 'Players', zones: RAILS, form: 'stat', feed: 'extras',
    select: d => d.lastEliminated || null, sample: { lastEliminated: 'Sample P.' } },
  { id: 'hand_for_hand', label: 'Hand For Hand', category: 'Players', zones: RAILS, form: 'stat',
    select: d => (d.handForHand === true ? 'In Progress' : null), sample: { handForHand: true } },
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
  // Phase 4: the color-up happening on this break, and a chip count list for a rail.
  { id: 'color_up_notice', label: 'Color Up', category: 'Chips', zones: RAILS, form: 'stat',
    select: d => (d.colorUpNow !== true ? null : positive(d.colorUpChip) ? `${formatClockChips(d.colorUpChip)} Chips` : 'This Break'),
    sample: { colorUpNow: true, colorUpChip: 25 } },
  { id: 'chip_counts', label: 'Chip Counts', category: 'Chips', zones: RAILS, form: 'list',
    select: d => (Array.isArray(d.leaders) && d.leaders.length
      ? d.leaders.slice(0, 6).map((p, i) => ({ label: `${i + 1}. ${p?.name || 'Player'}`, value: formatClockChips(p?.chips) })) : null),
    sample: {} },
  // Blinds
  { id: 'next_level', label: 'Next Level', category: 'Blinds', zones: ['center'], form: 'next', flag: 'show_next_round',
    select: d => (d.hasNextRound ? 'shown' : null), sample: { hasNextRound: true } },
  { id: 'next_blinds', label: 'Next Blinds', category: 'Blinds', zones: RAILS, form: 'stat',
    select: d => d.nextBlindsText || null, sample: { nextBlindsText: '150 / 300' } },
  { id: 'upcoming_levels', label: 'Upcoming Levels', category: 'Blinds', zones: RAILS, form: 'levels',
    select: d => (Array.isArray(d.upcomingLevels) && d.upcomingLevels.length ? d.upcomingLevels.slice(0, 3) : null),
    sample: { upcomingLevels: [{ label: 'Level 2', value: '150 / 300' }, { label: 'Level 3', value: '200 / 400' }, { label: 'Break', value: '10 Min' }] } },
  { id: 'blind_schedule', label: 'Blind Schedule', category: 'Blinds', zones: RAILS, form: 'levels',
    select: d => (Array.isArray(d.scheduleRows) && d.scheduleRows.length ? d.scheduleRows.slice(0, 8) : null),
    sample: { scheduleRows: [{ label: 'Level 1', value: '100 / 200' }, { label: 'Level 2', value: '150 / 300' }, { label: 'Level 3', value: '200 / 400' },
      { label: 'Break', value: '10 Min' }, { label: 'Level 4', value: '300 / 600' }, { label: 'Level 5', value: '400 / 800' }] } },
  // Time
  { id: 'next_break', label: 'Next Break', category: 'Time', zones: RAILS, form: 'break',
    select: d => d.nextBreak || '--:--', sample: { nextBreak: '60:00' } },
  { id: 'elapsed_time', label: 'Elapsed Time', category: 'Time', zones: RAILS, form: 'stat',
    select: d => (d.elapsedSeconds === undefined ? null : formatClockDuration(d.elapsedSeconds) || '--:--'),
    sample: { elapsedSeconds: 2700 } },
  // Phase 4: the scheduled start and a countdown to it, for a pre-start screen.
  { id: 'start_time', label: 'Start Time', category: 'Time', zones: RAILS, form: 'stat',
    select: d => d.startTime || null, sample: { startTime: '7:00 PM' } },
  { id: 'starts_in', label: 'Starts In', category: 'Time', zones: RAILS, form: 'stat',
    select: d => (!present(d.startsInSeconds) ? null : Number(d.startsInSeconds) > 0 ? formatClockDuration(d.startsInSeconds) : 'Starting Soon'),
    sample: { startsInSeconds: 1500 } },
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
  { id: 'mystery_bounties', label: 'Mystery Bounties', category: 'Prizes', zones: RAILS, form: 'list', feed: 'extras',
    select: rows('mysteryRows'),
    sample: { mysteryRows: [{ label: '$10,000', value: '1 Left' }, { label: '$2,500', value: '2 Left' }, { label: '$500', value: '6 Left' }] } },
  // Room
  // Phase 4: seats from the real seating records (one table: seat by seat with chips; more: players per table).
  { id: 'seat_map', label: 'Seat Map', category: 'Room', zones: RAILS, form: 'list',
    select: rows('seatRows'),
    sample: { seatRows: [{ label: '1. Sample P.', value: '45,000' }, { label: '2. Next P.', value: '40,000' }, { label: '3. Third P.', value: '38,000' }] } },
  { id: 'tables_remaining', label: 'Tables Remaining', category: 'Room', zones: RAILS, form: 'stat',
    select: d => (positive(d.tablesRemaining) ? formatClockChips(d.tablesRemaining) : null), sample: { tablesRemaining: 8 } },
  { id: 'game_type', label: 'Game Type', category: 'Room', zones: RAILS, form: 'stat',
    select: d => d.gameType || null, sample: { gameType: "No Limit Hold'em" } },
  { id: 'seating', label: 'Seating', category: 'Room', zones: RAILS, form: 'list', feed: 'extras',
    select: rows('seatingRows'),
    sample: { seatingRows: [{ label: 'Tables', value: '8' }, { label: 'Seats Filled', value: '64' }, { label: 'Open Seats', value: '8' }] } },
  { id: 'league_standings', label: 'League Standings', category: 'Room', zones: RAILS, form: 'list', feed: 'extras',
    heading: d => d.leagueName || null, select: rows('leagueRows'),
    sample: { leagueName: 'Sample League', leagueRows: [{ label: '1. Sample P.', value: '1,250' }, { label: '2. Next P.', value: '1,100' }, { label: '3. Third P.', value: '975' }] } },
  { id: 'next_tournament', label: 'Next Tournament', category: 'Room', zones: RAILS, form: 'text', feed: 'extras',
    select: d => (d.nextTournament?.name ? { lines: [d.nextTournament.name, d.nextTournament.detail].filter(Boolean) } : null),
    sample: { nextTournament: { name: 'Sample Deepstack', detail: 'Sat 7:00 PM · $100 + $20' } } },
  { id: 'sponsor_logos', label: 'Sponsor Logos', category: 'Room', zones: RAILS, form: 'sponsors', feed: 'slides',
    select: rows('sponsors'), sample: { sponsors: [{ name: 'Sample Sponsor' }, { name: 'Second Sponsor' }] } },
  { id: 'announcements_ticker', label: 'Announcements Ticker', category: 'Room', zones: ['bottom'], form: 'ticker', feed: 'announcements',
    select: rows('announcements'), sample: { announcements: ['Sample Announcement', 'Second Sample Announcement'] } },
  { id: 'custom_text', label: 'Custom Text', category: 'Room', zones: RAILS_AND_BOTTOM, form: 'text', options: ['text'],
    select: (d, o) => renderClockText(o?.text || (d.sampleMode ? 'Your Text Here' : ''), d) || null, sample: {} },
  { id: 'custom_image', label: 'Custom Image', category: 'Room', zones: RAILS, form: 'image', options: ['image'], feed: 'slides',
    select: (d, o) => {
      const src = o?.image && d.slideImages && typeof d.slideImages[o.image] === 'string' ? d.slideImages[o.image] : null;
      return src ? { src } : d.sampleMode ? { src: null } : null;
    }, sample: {} },
].map(tile => Object.freeze({ ...tile, zones: Object.freeze([...tile.zones]), options: Object.freeze([...(tile.options || [])]) })));

const TILE_BY_ID = new Map(CLOCK_TILES.map(tile => [tile.id, tile]));
export const clockTile = id => TILE_BY_ID.get(id) || null;

// Live tokens a room can type into Custom Text: every single-value tile, by its id,
// plus the level and blinds the board already shows.
const TOKEN_FORMS = ['stat', 'prize', 'break'];
export const CLOCK_TEXT_TOKENS = Object.freeze([
  ...CLOCK_TILES.filter(tile => TOKEN_FORMS.includes(tile.form) && tile.options.length === 0).map(tile => Object.freeze({ id: tile.id, label: tile.label })),
  Object.freeze({ id: 'level', label: 'Level' }), Object.freeze({ id: 'blinds', label: 'Blinds' }),
]);
const TOKEN_IDS = new Set(CLOCK_TEXT_TOKENS.map(token => token.id));

/** Custom Text with its {tokens} filled from the same facts the tiles read. An unknown value shows the neutral placeholder. */
export function renderClockText(text, d = {}) {
  const clean = sanitizeClockText(text);
  if (!clean) return '';
  return clean.replace(/\{([a-z_]+)\}/g, (typed, id) => {
    if (!TOKEN_IDS.has(id)) return typed;
    const value = id === 'level' ? (present(d.level) ? String(d.level) : null)
      : id === 'blinds' ? (typeof d.blindsText === 'string' && d.blindsText ? d.blindsText : null)
      : TILE_BY_ID.get(id).select(d);
    return value === null || value === undefined || value === '' ? CLOCK_TILE_PENDING : String(value);
  });
}

/** Settings for one placed tile, or null when it has none. Unknown keys and values are dropped. */
function cleanTileOptions(tile, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = {};
  if (typeof raw.when === 'string' && raw.when !== 'always' && SHOW_WHEN_IDS.has(raw.when)) clean.when = raw.when;
  if (tile.options.includes('text')) {
    const text = sanitizeClockText(raw.text); if (text) clean.text = text;
    // The second-language version a bilingual TV shows (Phase 6). Kept only beside its English text.
    const textEs = sanitizeClockText(raw.textEs); if (text && textEs) clean.textEs = textEs;
  }
  if (tile.options.includes('image') && typeof raw.image === 'string' && IMAGE_ID.test(raw.image)) clean.image = raw.image;
  // Styling applies to tiles that draw their own frame; the blinds panel extras have none.
  if (tile.zones.some(zone => zone !== 'center')) {
    const label = sanitizeClockText(raw.label).slice(0, CLOCK_LABEL_MAX).trim();
    const labelEs = sanitizeClockText(raw.labelEs).slice(0, CLOCK_LABEL_MAX).trim();
    if (raw.hideLabel === true) clean.hideLabel = true;
    else {
      if (label) clean.label = label;
      if (labelEs) clean.labelEs = labelEs;
    }
    if (SIZE_IDS.has(raw.size)) clean.size = raw.size;
    if (FINISH_IDS.has(raw.finish)) clean.finish = raw.finish;
  }
  return Object.keys(clean).length ? clean : null;
}

export const DEFAULT_CLOCK_LAYOUT = Object.freeze({
  version: CLOCK_LAYOUT_VERSION,
  zones: Object.freeze({
    left: Object.freeze(['total_entries', 'players_remaining', 'average_stack', 'chips_in_play']),
    center: Object.freeze(['next_level', 'chip_denominations']),
    right: Object.freeze(['prize_pool', 'payouts', 'next_break']),
    bottom: Object.freeze(['chip_leaders']),
  }),
});

const hasOptions = layout => Boolean(layout?.options) && Object.keys(layout.options).length > 0;
const hasLook = layout => Boolean(layout?.look) && Object.keys(layout.look).length > 0;
const usesPhase3 = layout => Boolean(layout?.grid) || hasLook(layout)
  || Object.values(layout?.options || {}).some(value => STYLE_KEYS.some(key => key in value));
const layoutVersion = layout => (usesPhase3(layout) ? CLOCK_LAYOUT_GRID_VERSION : hasOptions(layout) ? CLOCK_LAYOUT_OPTIONS_VERSION : CLOCK_LAYOUT_VERSION);

export function cloneClockLayout(layout = DEFAULT_CLOCK_LAYOUT) {
  const zones = Object.fromEntries(CLOCK_ZONES.map(zone => [zone.id, [...layout.zones[zone.id]]]));
  const next = { version: CLOCK_LAYOUT_VERSION, zones };
  if (hasOptions(layout)) next.options = Object.fromEntries(Object.entries(layout.options).map(([id, value]) => [id, { ...value }]));
  if (layout.grid) next.grid = { ...layout.grid, cells: Object.fromEntries(Object.entries(layout.grid.cells).map(([id, cell]) => [id, [...cell]])) };
  if (hasLook(layout)) next.look = { ...layout.look };
  next.version = layoutVersion(next);
  return next;
}

/** Is this layout placed on the snap grid? */
export const isClockGridLayout = layout => Boolean(layout?.grid?.cells);
/** The board look ({} when the room has not changed it). */
export const clockLook = layout => layout?.look || {};

/** The saved settings of one placed tile ({} when it has none). */
export const clockTileOptions = (layout, id) => layout?.options?.[id] || {};

export function isDefaultClockLayout(layout) {
  return Boolean(layout?.zones) && !hasOptions(layout) && !layout.grid && !hasLook(layout) && CLOCK_ZONES.every(zone => {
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
  // Settings are kept only for tiles that are placed, in placement order.
  const source = raw.options && typeof raw.options === 'object' && !Array.isArray(raw.options) ? raw.options : null;
  const options = {};
  if (source) for (const id of used) {
    const value = cleanTileOptions(TILE_BY_ID.get(id), source[id]);
    if (value) options[id] = value;
  }
  const layout = { version: CLOCK_LAYOUT_VERSION, zones: clean };
  if (Object.keys(options).length) layout.options = options;
  // Grid placement: every placed frame needs a cell; one with no room left is taken off the board.
  if (raw.grid !== undefined && raw.grid !== null) {
    const placed = cleanClockGrid(raw.grid, clockGridItems(layout));
    if (placed) {
      layout.grid = placed.grid;
      for (const id of placed.dropped) {
        for (const zone of CLOCK_ZONES) clean[zone.id] = clean[zone.id].filter(item => item !== id);
        if (layout.options) delete layout.options[id];
      }
      if (layout.options && !Object.keys(layout.options).length) delete layout.options;
    }
  }
  const look = cleanClockLook(raw.look);
  if (look) layout.look = look;
  layout.version = layoutVersion(layout);
  return layout;
}

/** Board look: a background from the room's image library, its dim, the logo position and the TV the readability check uses. */
function cleanClockLook(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const look = {};
  if (typeof raw.background === 'string' && IMAGE_ID.test(raw.background)) {
    look.background = raw.background;
    look.dim = DIM_IDS.has(raw.dim) ? raw.dim : CLOCK_BACKDROP_DIM_DEFAULT;
  }
  if (LOGO_IDS.has(raw.logo)) look.logo = raw.logo;
  if (CLOCK_CHECK_SCREENS.includes(raw.screen) && raw.screen !== CLOCK_CHECK_SCREENS[0]) look.screen = raw.screen;
  if (CLOCK_CHECK_DISTANCES.includes(raw.distance) && raw.distance !== CLOCK_CHECK_DISTANCES[0]) look.distance = raw.distance;
  if (raw.contrast === CLOCK_CONTRAST_HIGH) look.contrast = CLOCK_CONTRAST_HIGH;
  if (raw.largeText === true) look.largeText = true;
  return Object.keys(look).length ? look : null;
}

// Frames on the grid: the timer, blinds and QR first, then the placed rail and strip tiles.
function clockGridItems(layout) {
  const tiles = ['left', 'right', 'bottom'].flatMap(zone => layout.zones[zone]);
  return [...CLOCK_GRID_SYSTEM.map(id => ({ id, min: clockGridMin(id) })),
    ...tiles.map(id => ({ id, min: clockGridMin(id, TILE_BY_ID.get(id).form) }))];
}

/** Ids that take a cell on the grid for this layout, in priority order. */
export const clockGridIds = layout => clockGridItems(layout).map(item => item.id);
/** The smallest cell a grid item may take. */
export const clockGridItemMin = id => clockGridMin(id, TILE_BY_ID.get(id)?.form);

/** Height a tile takes in a rail: lists more than one number, and Large more than Compact. */
export function clockTileWeight(layout, id) {
  const tile = TILE_BY_ID.get(id);
  const form = tile?.form;
  const base = form === 'payouts' ? 2.5 : ['levels', 'list'].includes(form) ? 2 : ['image', 'sponsors'].includes(form) ? 1.5 : 1;
  const size = CLOCK_TILE_SIZES.find(item => item.id === layout?.options?.[id]?.size) || CLOCK_TILE_SIZES[0];
  return base * size.grow;
}

/** The four-zone layout placed on the snap grid in one step. Tiles, settings and look are kept. */
export function convertClockLayoutToGrid(layout) {
  const next = cloneClockLayout(layout);
  next.grid = gridFromZones(next.zones, id => clockTileWeight(next, id));
  return cleanClockLayout(next);
}

/** Back to the four zones: the grid is dropped, tiles, settings and look are kept. */
export function clockLayoutWithoutGrid(layout) {
  const { grid: _grid, ...rest } = cloneClockLayout(layout);
  return cleanClockLayout(rest);
}

const gridResult = (layout, result) => (result.ok ? { layout: { ...cloneClockLayout(layout), grid: result.grid }, ok: true } : { layout, ok: false, reason: result.reason });
/** Move one frame by whole cells; refused off the board or onto another frame. */
export const moveClockGridItem = (layout, id, dx, dy) => gridResult(layout, moveGridCell(layout.grid, id, dx, dy));
/** Resize one frame by whole cells; refused below its minimum, off the board or onto another frame. */
export const resizeClockGridItem = (layout, id, dw, dh) => gridResult(layout, resizeGridCell(layout.grid, id, dw, dh, clockGridItemMin(id)));

/** Place a newly added tile on a grid layout. Returns null when the board has no room for it. */
export function placeClockGridTile(layout, zoneId, id) {
  const next = cloneClockLayout(layout);
  const min = clockGridItemMin(id);
  const cell = findGridSpace(next.grid.cells, min.w, min.h);
  if (!cell) return null;
  next.zones[zoneId] = [...next.zones[zoneId], id];
  next.grid.cells[id] = cell;
  return next;
}

/** Change the board look on an edited layout. Empty values clear the key. */
export function setClockLook(layout, patch) {
  const next = cloneClockLayout(layout);
  const look = { ...(next.look || {}), ...patch };
  for (const key of Object.keys(look)) if (look[key] === '' || look[key] === null || look[key] === undefined) delete look[key];
  if (!look.background) delete look.dim;
  if (Object.keys(look).length) next.look = look; else delete next.look;
  next.version = layoutVersion(next);
  return next;
}

export { CLOCK_GRID_COLS, CLOCK_GRID_ROWS };

/** Change one placed tile's settings on an edited layout. Empty values clear the key. */
export function setClockTileOptions(layout, id, patch) {
  const next = cloneClockLayout(layout);
  const merged = { ...(next.options?.[id] || {}), ...patch };
  for (const key of Object.keys(merged)) if (merged[key] === '' || merged[key] === null || merged[key] === undefined || merged[key] === 'always') delete merged[key];
  const options = { ...(next.options || {}) };
  if (Object.keys(merged).length) options[id] = merged; else delete options[id];
  const result = { ...next, options };
  result.version = layoutVersion(result);
  return result;
}

/**
 * The one validator. Returns a clean custom layout, or null when the input is
 * absent, malformed or the default (null always means the default board).
 */
export function normalizeClockLayout(raw) {
  const layout = cleanClockLayout(raw);
  return !layout || isDefaultClockLayout(layout) ? null : layout;
}

/*
 * MULTIPLE SCREENS (Clock Builder Phase 4, 2026-12-13)
 *
 * A preset can hold an ordered set of screens in `display_options.screens`:
 *   { version: 1, list: [{ id, kind, name, trigger, seconds?, layout? }] }
 * Exactly one screen is the Main Clock (id 'main', kind 'main'); its layout is
 * the preset's own `display_options.layout`, so every reader that predates
 * screens keeps drawing exactly what it drew before. Every other screen carries
 * its own layout, validated by the same normalizeClockLayout (null or absent
 * means the default board). A preset whose list is only an unchanged Main Clock
 * stores no `screens` key at all, so older presets are read and saved unchanged.
 * Switching rules live in clockScreens.js (resolveClockScreen).
 */
export const CLOCK_SCREENS_VERSION = 1;
export const CLOCK_SCREEN_MAX = 8;
export const CLOCK_SCREEN_NAME_MAX = 40;
export const CLOCK_SCREEN_SECONDS_MIN = 5;
export const CLOCK_SCREEN_SECONDS_MAX = 600;
export const CLOCK_SCREEN_SECONDS_DEFAULT = 20;
export const CLOCK_SCREEN_MAIN_ID = 'main';
// Built-in screen kinds a room can add. `trigger` is the kind's starting trigger.
export const CLOCK_SCREEN_KINDS = Object.freeze([
  Object.freeze({ id: 'main', label: 'Main Clock', trigger: 'rotation' }),
  Object.freeze({ id: 'pre_start', label: 'Pre-Start Countdown', trigger: 'before_start' }),
  Object.freeze({ id: 'break', label: 'Break', trigger: 'on_break' }),
  Object.freeze({ id: 'final_table', label: 'Final Table', trigger: 'final_table' }),
  Object.freeze({ id: 'payouts', label: 'Payouts', trigger: 'rotation' }),
  Object.freeze({ id: 'seating', label: 'Seating', trigger: 'rotation' }),
  Object.freeze({ id: 'schedule', label: 'Upcoming Schedule', trigger: 'rotation' }),
  Object.freeze({ id: 'custom', label: 'Custom', trigger: 'rotation' }),
]);
// When each screen shows. The order of CLOCK_SCREEN_PRECEDENCE (clockScreens.js) decides between them.
export const CLOCK_SCREEN_TRIGGERS = Object.freeze([
  Object.freeze({ id: 'rotation', label: 'Always In Rotation' }),
  Object.freeze({ id: 'before_start', label: 'Before Start' }),
  Object.freeze({ id: 'on_break', label: 'On Break' }),
  Object.freeze({ id: 'final_table', label: 'Final Table' }),
  Object.freeze({ id: 'in_money', label: 'In The Money' }),
  Object.freeze({ id: 'manual', label: 'Manual' }),
]);
const SCREEN_KIND_BY_ID = new Map(CLOCK_SCREEN_KINDS.map(kind => [kind.id, kind]));
const SCREEN_TRIGGER_IDS = new Set(CLOCK_SCREEN_TRIGGERS.map(trigger => trigger.id));
const SCREEN_ID = /^[a-z0-9_-]{1,24}$/;
export const clockScreenKind = id => SCREEN_KIND_BY_ID.get(id) || null;

/** One screen as stored: defaults filled, unknown keys dropped. Null when it cannot be read. */
function cleanClockScreen(raw, seen) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = SCREEN_KIND_BY_ID.get(raw.kind);
  if (!kind) return null;
  const id = kind.id === 'main' ? CLOCK_SCREEN_MAIN_ID : typeof raw.id === 'string' && SCREEN_ID.test(raw.id) && raw.id !== CLOCK_SCREEN_MAIN_ID ? raw.id : null;
  if (!id || seen.has(id)) return null;
  const name = sanitizeClockText(raw.name).slice(0, CLOCK_SCREEN_NAME_MAX).trim() || kind.label;
  const trigger = SCREEN_TRIGGER_IDS.has(raw.trigger) ? raw.trigger : kind.trigger;
  const screen = { id, kind: kind.id, name, trigger };
  if (trigger === 'rotation') {
    const seconds = Math.round(Number(raw.seconds));
    screen.seconds = Number.isFinite(seconds) ? Math.min(CLOCK_SCREEN_SECONDS_MAX, Math.max(CLOCK_SCREEN_SECONDS_MIN, seconds)) : CLOCK_SCREEN_SECONDS_DEFAULT;
  }
  if (kind.id !== 'main') {
    const layout = normalizeClockLayout(raw.layout);
    if (layout) screen.layout = layout;
  }
  return screen;
}

/** A plain Main Clock that changes nothing: a preset with only this stores no screens. */
const isPlainMain = screen => screen.kind === 'main' && screen.name === 'Main Clock' && screen.trigger === 'rotation'
  && screen.seconds === CLOCK_SCREEN_SECONDS_DEFAULT;

/**
 * The screens validator, used on write (clock-presets API, import and copy) and
 * by every reader. Returns { version: 1, list } or null when the preset has
 * only its Main Clock (null means one screen, drawn exactly as before).
 */
export function cleanClockScreens(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.list) ? raw.list : null;
  if (!source) return null;
  const list = [];
  const seen = new Set();
  for (const item of source) {
    if (list.length >= CLOCK_SCREEN_MAX) break;
    const screen = cleanClockScreen(item, seen);
    if (!screen) continue;
    seen.add(screen.id);
    list.push(screen);
  }
  if (!seen.has(CLOCK_SCREEN_MAIN_ID)) {
    if (list.length >= CLOCK_SCREEN_MAX) list.pop();
    list.unshift({ id: CLOCK_SCREEN_MAIN_ID, kind: 'main', name: 'Main Clock', trigger: 'rotation', seconds: CLOCK_SCREEN_SECONDS_DEFAULT });
  }
  if (list.length === 1 && isPlainMain(list[0])) return null;
  return { version: CLOCK_SCREENS_VERSION, list };
}

/**
 * Portrait versions a room edited (2026-12-14, clockTvView.js):
 * { version: 1, layouts: { <screen id>: layout } }. Only screens in `screenIds`
 * and layouts that pass normalizeClockLayout are kept. Null when there are none
 * (every screen then uses its generated portrait version).
 */
export function cleanClockPortraits(raw, screenIds = [CLOCK_SCREEN_MAIN_ID]) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) && raw.layouts && typeof raw.layouts === 'object' && !Array.isArray(raw.layouts) ? raw.layouts : null;
  if (!source) return null;
  const layouts = {};
  for (const id of screenIds) {
    if (!Object.prototype.hasOwnProperty.call(source, id)) continue;
    const layout = normalizeClockLayout(source[id]);
    if (layout) layouts[id] = layout;
  }
  return Object.keys(layouts).length ? { version: 1, layouts } : null;
}

/*
 * LAYOUTS BY TOURNAMENT TYPE (Phase 4): the tournament types a preset is used
 * for when no tournament override or schedule applies, stored as
 * `display_options.tournament_types` (a list of ids below; absent when none).
 */
export const CLOCK_TOURNAMENT_TYPES = Object.freeze([
  Object.freeze({ id: 'bounty', label: 'Bounty' }),
  Object.freeze({ id: 'rebuy', label: 'Rebuy' }),
  Object.freeze({ id: 'turbo', label: 'Turbo' }),
  Object.freeze({ id: 'deepstack', label: 'Deepstack' }),
  Object.freeze({ id: 'freezeout', label: 'Freezeout' }),
  Object.freeze({ id: 'satellite', label: 'Satellite' }),
]);
const TOURNAMENT_TYPE_IDS = CLOCK_TOURNAMENT_TYPES.map(type => type.id);
/** The stored type list: known ids, in the fixed order, no duplicates. Null when empty. */
export function cleanClockTournamentTypes(raw) {
  if (!Array.isArray(raw)) return null;
  const picked = TOURNAMENT_TYPE_IDS.filter(id => raw.includes(id));
  return picked.length ? picked : null;
}

/** Display options with a validated layout; the key is removed when it resolves to the default. */
export function withNormalizedClockLayout(options) {
  if (!options || typeof options !== 'object') return options;
  let next = options;
  if ('screens' in next) {
    const { screens: rawScreens, ...rest } = next;
    const screens = cleanClockScreens(rawScreens);
    next = screens ? { ...rest, screens } : rest;
  }
  if ('tournament_types' in next) {
    const { tournament_types: rawTypes, ...rest } = next;
    const types = cleanClockTournamentTypes(rawTypes);
    next = types ? { ...rest, tournament_types: types } : rest;
  }
  // Moments (2026-12-14): which animations play and how strongly. Defaults are never stored.
  if ('moments' in next) {
    const { moments: rawMoments, ...rest } = next;
    const moments = cleanClockMoments(rawMoments);
    next = moments ? { ...rest, moments } : rest;
  }
  // Portrait versions the room edited, only for screens the preset still has.
  if ('portraits' in next) {
    const { portraits: rawPortraits, ...rest } = next;
    const ids = [CLOCK_SCREEN_MAIN_ID, ...(cleanClockScreens(next.screens)?.list || []).map(screen => screen.id)];
    const portraits = cleanClockPortraits(rawPortraits, ids);
    next = portraits ? { ...rest, portraits } : rest;
  }
  if ('layout_history' in next) {
    const { layout_history: rawHistory, ...rest } = next;
    const history = cleanClockLayoutHistory(rawHistory);
    next = history.length ? { ...rest, layout_history: history } : rest;
  }
  if (!('layout' in next)) return next;
  const { layout: raw, ...rest } = next;
  const layout = normalizeClockLayout(raw);
  return layout ? { ...rest, layout } : rest;
}

/**
 * Saved versions, newest first, at most CLOCK_HISTORY_MAX. Each entry is
 * { at, layout }: when it was saved (null when not known) and the layout,
 * null meaning the default board. Anything malformed is dropped.
 */
export function cleanClockLayoutHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry)).map(entry => {
    const clean = {
      at: typeof entry.at === 'string' && Number.isFinite(Date.parse(entry.at)) ? new Date(Date.parse(entry.at)).toISOString() : null,
      layout: normalizeClockLayout(entry.layout),
    };
    // Phase 4: a version of a multi-screen preset also keeps its screens.
    const screens = cleanClockScreens(entry.screens);
    if (screens) clean.screens = screens;
    return clean;
  }).slice(0, CLOCK_HISTORY_MAX);
}

const sameStoredLayout = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
// What one saved version holds: the main layout and, for a multi-screen preset, its screens.
const versionOf = options => {
  const version = { layout: normalizeClockLayout(options?.layout) };
  const screens = cleanClockScreens(options?.screens);
  if (screens) version.screens = screens;
  return version;
};

/**
 * The history to store when a preset is saved: the new layout first, then the
 * earlier versions. A preset that has no history yet keeps the layout it had
 * before this save as its oldest version. A save that does not change the
 * layout leaves the history as it was.
 */
export function recordClockLayoutHistory(previous, next, at = new Date().toISOString()) {
  const before = versionOf(previous), after = versionOf(next);
  const list = cleanClockLayoutHistory(previous?.layout_history);
  if (sameStoredLayout(before, after)) return list;
  const earlier = list.length ? list : [{ at: null, ...before }];
  return cleanClockLayoutHistory([{ at, ...after }, ...earlier]);
}

/**
 * Display options with one saved version restored as the layout being edited.
 * Restoring the default board removes the layout; the Display Options switches are kept.
 */
export function restoreClockLayoutVersion(displayOptions, entry) {
  const layout = normalizeClockLayout(entry?.layout);
  const { layout: _current, screens: _screens, ...rest } = displayOptions || {};
  // The whole preset comes back: its screens too (a version saved with one screen restores one screen).
  const screens = cleanClockScreens(entry?.screens);
  const base = screens ? { ...rest, screens } : rest;
  return layout ? applyClockLayout(base, layout) : base;
}

/**
 * Readability on the room's TV: text drawn at `fontPx` on a board `boardWidthPx`
 * wide is scaled to a 1920 by 1080 TV and judged with the TV distance
 * simulator's own rule (tvLegibility). `look.screen` and `look.distance` pick
 * the TV size and the viewing distance; the defaults are 65 inches at 20 feet.
 */
export function clockTextReadability(fontPx, boardWidthPx, look = {}) {
  const screenInches = look.screen || CLOCK_CHECK_SCREENS[0], distanceFeet = look.distance || CLOCK_CHECK_DISTANCES[0];
  const tvPx = (Number(fontPx) * 1920) / Math.max(1, Number(boardWidthPx));
  const result = evaluateTvViewingLegibility({ screenInches, distanceFeet, fontPx: tvPx, stageHeightPx: 1080 });
  // Larger Text (Phase 6) asks for more than the usual minimum, for older eyes.
  if (look.largeText === true) {
    const needPx = Math.ceil(result.recommendedMinFontPx * CLOCK_LARGE_TEXT.need);
    return { tvPx: Math.round(tvPx), needPx, readable: tvPx >= needPx, screenInches, distanceFeet, largeText: true };
  }
  return { tvPx: Math.round(tvPx), needPx: result.recommendedMinFontPx, readable: result.rating !== 'too_small', screenInches, distanceFeet };
}

/**
 * Tiles whose words would be below readable size on the room's TV: { id: { tvPx, needPx } }.
 * `textPx` is the size of the words a player reads in the tile (its value or list rows,
 * not its heading band). Blinds panel extras belong to the approved blinds frame and are not judged.
 */
export function clockReadabilityWarnings(measures, boardWidthPx, look = {}) {
  const warnings = {};
  for (const { id, textPx } of Array.isArray(measures) ? measures : []) {
    const tile = TILE_BY_ID.get(id);
    if (!tile || !tile.zones.some(zone => zone !== 'center') || !(Number(textPx) > 0)) continue;
    const check = clockTextReadability(textPx, boardWidthPx, look);
    if (!check.readable) warnings[id] = { tvPx: check.tvPx, needPx: check.needPx };
  }
  return warnings;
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
  // A switched-off tile leaves the grid too, so its cell is free for the room to use.
  if (layout.grid) {
    const ids = new Set(clockGridIds(layout));
    layout.grid.cells = Object.fromEntries(Object.entries(layout.grid.cells).filter(([id]) => ids.has(id)));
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
  return onlySwitchesDiffer && !hasOptions(clean) && !clean.grid && !hasLook(clean) ? next : { ...next, layout: clean };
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

// What each sample moment changes. Every other value is the tiles' own sample.
const SAMPLE_MOMENTS = Object.freeze({
  before_start: { beforeStart: true, registrationOpen: true, level: 1, blindsText: '100 / 200', playersRemaining: 128, playersEliminated: 0 },
  level: { registrationOpen: true, level: 1, blindsText: '100 / 200' },
  bubble: { playersRemaining: 4, playersEliminated: 124, lateRegOpen: false, registrationOpen: false, level: 9, blindsText: '1,000 / 2,000' },
  break: { onBreak: true, registrationOpen: true, level: 1, blindsText: '100 / 200' },
  final_table: { playersRemaining: 3, playersEliminated: 125, finalTable: true, atFinalTable: true, lateRegOpen: false, registrationOpen: false,
    tablesRemaining: 1, level: 14, blindsText: '5,000 / 10,000' },
  large: { registrationOpen: true, level: 1, blindsText: '100,000 / 200,000', totalEntries: 12480, playersRemaining: 6240, playersEliminated: 6240,
    averageStack: 1250000, totalChips: 7800000000, startingStack: 625000, bigBlind: 200000, prizePool: 12500000, guarantee: 10000000,
    firstPlace: 2500000, nextPayout: 1250000, rebuys: 1248, addOns: 1024, reEntries: 2496, bountyPool: 1250000, tablesRemaining: 694,
    payouts: [{ place: 1, amount: 2500000 }, { place: 2, amount: 1500000 }, { place: 3, amount: 1000000 }] },
});

/** Sample facts for previews: every tile's own sample, merged, at the chosen sample moment. */
export function clockSampleFacts(moment = 'level') {
  return Object.assign({ sampleMode: true }, ...CLOCK_TILES.map(tile => tile.sample), SAMPLE_MOMENTS[moment] || SAMPLE_MOMENTS.level);
}

/** The feeds a layout's placed tiles need: which of `extras`, `slides`, `announcements`, and the tile ids per feed. */
export function clockLayoutFeeds(layout) {
  const feeds = { extras: [], slides: [], announcements: [] };
  const clean = normalizeClockLayout(layout);
  if (clean) for (const zone of CLOCK_ZONES) for (const id of clean.zones[zone.id]) {
    const feed = TILE_BY_ID.get(id).feed;
    if (feed) feeds[feed].push(id);
  }
  if (clean?.look?.background) feeds.slides.push('background');
  return feeds;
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
 * extras: the clock feed's `extras` block (re-entries, last elimination, seating,
 * league, mystery bounties, next tournament). lateRegistration: the feed's own
 * late registration report. alerts: { on_break, final_table, hand_for_hand }.
 * feeds: { sponsors, announcements, slideImages } read from the room's existing records.
 */
export function buildClockFacts({ tournament = {}, stats = {}, blindStructure = [], levelIndex = 0, levelNumber = null,
  levelSeconds = null, nowMs = null, payouts = [], playersRemaining = null, bigBlind = null, gameType = null, started = false,
  mysteryVault, extras = null, lateRegistration = null, alerts = null, feeds = null, tables = null, finalTableSize = null } = {}) {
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
    // The clock feed's own report wins: it follows unscheduled breaks, which the schedule cannot.
    const report = lateRegistration && typeof lateRegistration === 'object' && typeof lateRegistration.open === 'boolean' ? lateRegistration : null;
    if (report) {
      facts.lateRegOpen = report.open;
      const since = report.counting && present(nowMs) && present(report.at_ms) ? Math.max(0, (Number(nowMs) - Number(report.at_ms)) / 1000) : 0;
      facts.lateRegSeconds = report.open && present(report.seconds_left) ? Math.max(0, Math.floor(Number(report.seconds_left) - since)) : null;
    }
  }

  // Phase 4: the next levels from the current one, for the Blind Schedule tile.
  facts.scheduleRows = [];
  for (let i = index; i < rows.length && facts.scheduleRows.length < 8; i++) {
    const row = rows[i];
    if (!row) continue;
    const label = row.is_break ? 'Break' : `Level ${numberAt(i)}`;
    facts.scheduleRows.push({ label: i === index ? 'Now' : label,
      value: row.is_break ? `${Number(row.duration ?? row.duration_minutes) || 0} Min` : rowBlinds(row) });
  }

  // Moments the "Show When" rules read.
  const a = alerts && typeof alerts === 'object' ? alerts : {};
  facts.onBreak = a.on_break === true || rows[index]?.is_break === true;
  facts.finalTable = a.final_table === true;
  // Phase 4 screen moments. Before Start: the event has not started. At Final Table: the
  // staff called it, or the players left fit one table of the room's final table size.
  facts.beforeStart = !started;
  // The screen triggers read the players left from the facts (the board's own prop still wins on the board).
  facts.playersRemaining = remaining;
  const tableSize = positive(finalTableSize) ? Math.floor(Number(finalTableSize)) : 9;
  facts.finalTableSize = tableSize;
  facts.atFinalTable = facts.finalTable || (started && remaining > 0 && remaining <= tableSize);
  const breakRow = rows[index]?.is_break ? rows[index] : null;
  facts.colorUpNow = Boolean(breakRow) && (positive(breakRow.color_up) || /color[\s-]*up/i.test(String(breakRow.label || '')));
  facts.colorUpChip = facts.colorUpNow && positive(breakRow.color_up) ? Number(breakRow.color_up) : null;
  facts.handForHand = a.hand_for_hand === true;
  facts.registrationOpen = !started ? true : facts.lateRegOpen === true;
  facts.levelBeforeColorUp = Boolean(rows.length) && !rows[index]?.is_break && rows[index + 1]?.is_break === true
    && (positive(rows[index + 1].color_up) || /color[\s-]*up/i.test(String(rows[index + 1].label || '')));

  // Tournament and room records the clock feed reports on request. Absent stays absent.
  const x = extras && typeof extras === 'object' ? extras : {};
  const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
  facts.reEntries = present(x.reentries) ? Number(x.reentries) : null;
  facts.lastEliminated = text(x.last_eliminated?.name);
  if (positive(x.seating?.tables)) facts.seatingRows = [
    { label: 'Tables', value: formatClockChips(x.seating.tables) },
    ...(present(x.seating.seated) ? [{ label: 'Seats Filled', value: formatClockChips(x.seating.seated) }] : []),
    ...(present(x.seating.open_seats) ? [{ label: 'Open Seats', value: formatClockChips(x.seating.open_seats) }] : []),
  ];
  const standings = Array.isArray(x.league?.standings) ? x.league.standings.filter(row => text(row?.name) && present(row?.points)) : [];
  if (standings.length) {
    facts.leagueName = text(x.league.name);
    facts.leagueRows = standings.slice(0, 5).map((row, i) => ({ label: `${i + 1}. ${row.name.trim()}`, value: formatClockChips(row.points) }));
  }
  // TV polls carry a newer snapshot than the optional room tile feed.
  // Null or empty on that snapshot means no bounties, never reuse stale prizes.
  const vault = mysteryVault === undefined ? x.mystery_bounty : mysteryVault;
  const remainingPrizes = mysteryClockExtras(vault);
  if (remainingPrizes) facts.mysteryRows = remainingPrizes.tiers
    .map(({ amount, remaining }) => ({ label: formatClockMoney(amount), value: `${formatClockChips(remaining)} Left` }));

  if (text(x.next_tournament?.name)) {
    const starts = Date.parse(x.next_tournament.scheduled_start || '');
    let when = null;
    if (Number.isFinite(starts)) {
      const format = { weekday: 'short', hour: 'numeric', minute: '2-digit' };
      try { when = new Date(starts).toLocaleString('en-US', { ...format, ...(text(x.next_tournament.time_zone) ? { timeZone: x.next_tournament.time_zone } : {}) }); }
      catch { when = new Date(starts).toLocaleString('en-US', format); }
    }
    const buyIn = positive(x.next_tournament.buyin_amount)
      ? formatClockMoney(x.next_tournament.buyin_amount) + (positive(x.next_tournament.buyin_fee) ? ` + ${formatClockMoney(x.next_tournament.buyin_fee)}` : '') : null;
    facts.nextTournament = { name: text(x.next_tournament.name), detail: [when, buyIn].filter(Boolean).join(' · ') || null };
  }
  const f = feeds && typeof feeds === 'object' ? feeds : {};
  if (Array.isArray(f.sponsors) && f.sponsors.length) facts.sponsors = f.sponsors;
  if (Array.isArray(f.announcements) && f.announcements.length) facts.announcements = f.announcements;
  if (f.slideImages && typeof f.slideImages === 'object') facts.slideImages = f.slideImages;

  // Phase 4: seats from the room's real seating records, never invented.
  const seated = (Array.isArray(tables) ? tables : []).filter(table => table && Array.isArray(table.players) && table.players.length > 0);
  if (seated.length === 1) {
    facts.seatRows = [...seated[0].players].filter(p => present(p?.seat_number)).sort((x, y) => Number(x.seat_number) - Number(y.seat_number)).slice(0, 10)
      .map(p => ({ label: `${Number(p.seat_number)}. ${text(p.player_name) || 'Player'}`, value: positive(p.current_chips) ? formatClockChips(p.current_chips) : '' }));
    if (!facts.seatRows.length) delete facts.seatRows;
  } else if (seated.length > 1) {
    facts.seatRows = [...seated].sort((x, y) => Number(x.table_number) - Number(y.table_number)).slice(0, 10)
      .map(table => ({ label: `Table ${table.table_number}`, value: `${table.players.length} Players` }));
  }

  // Phase 4: the scheduled start, and a countdown to it until the event starts.
  const scheduledMs = Date.parse(t.scheduled_start || '');
  if (Number.isFinite(scheduledMs)) {
    facts.startTime = new Date(scheduledMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    facts.startsInSeconds = !started && present(nowMs) && Number(nowMs) > 0 ? Math.max(0, Math.floor((scheduledMs - Number(nowMs)) / 1000)) : null;
  }

  const startMs = Date.parse(t.actual_start || t.started_at || '');
  if (present(nowMs) && Number(nowMs) > 0) {
    const running = Number.isFinite(startMs) && Number(nowMs) >= startMs && !['completed', 'cancelled'].includes(t.status);
    facts.elapsedSeconds = running ? Math.floor((Number(nowMs) - startMs) / 1000) : null;
    facts.currentTime = new Date(Number(nowMs)).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  return facts;
}
