import { useSyncExternalStore, Component, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ContinuousClockTicker from './ContinuousClockTicker';
import VenueBrandMark from './VenueBrandMark';
import { announceSponsorShown } from '../../../lib/commander/sponsorAirtime';
import styles from '../../../../styles/TournamentClockBoard.module.css';
import { DEFAULT_CLOCK_THEME } from '../../../lib/commander/clockDisplayDefaults';
import {
  CLOCK_GRID_COLS, CLOCK_GRID_ROWS, CLOCK_LOGO_POSITIONS, CLOCK_TILE_SIZES, DEFAULT_CLOCK_LAYOUT, clockLook, clockSampleFacts, clockShowWhen, clockTile,
  clockTileOptions, isClockGridLayout, normalizeClockLayout,
} from '../../../lib/commander/clockLayout';
// Phase 6 accessibility: High Contrast, Larger Text, shape cues and the room's own Spanish words.
import {
  CLOCK_HIGH_CONTRAST, CLOCK_LARGE_TEXT, CLOCK_STATE_CUES, clockRegistrationCue, clockStatusCue, formatRoomBilingualText,
} from '../../../lib/commander/clockAccessibility';

export { DEFAULT_CLOCK_THEME };
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

// High Contrast (Phase 6): pure black fields, white numerals, black steel bands. The accent glow is
// switched off (black) so no field is lifted off black; the silver frames come from the stylesheet.
const HIGH_CONTRAST_BAND = `linear-gradient(180deg, ${CLOCK_HIGH_CONTRAST.band.join(', ')})`;
const HIGH_CONTRAST_STYLE = Object.freeze({
  '--clock-bg': CLOCK_HIGH_CONTRAST.field, '--clock-text': CLOCK_HIGH_CONTRAST.text, '--clock-accent': CLOCK_HIGH_CONTRAST.field,
  '--clock-blinds': CLOCK_HIGH_CONTRAST.text, '--clock-header': CLOCK_HIGH_CONTRAST.field, '--clock-header-face': HIGH_CONTRAST_BAND,
  '--clock-band-face': HIGH_CONTRAST_BAND, '--clock-level-face': HIGH_CONTRAST_BAND, '--clock-registration-face': HIGH_CONTRAST_BAND,
  '--clock-progress-face': `linear-gradient(180deg, ${CLOCK_HIGH_CONTRAST.text}, ${CLOCK_HIGH_CONTRAST.frame[1]})`,
});

/** The theme a board is drawn with: a High Contrast look replaces the room's colours with black and white. */
export function clockAccessibleTheme(theme = {}, layout = null) {
  const look = clockLook(normalizeClockLayout(layout));
  if (look.contrast !== 'high') return theme;
  return { ...theme, background: CLOCK_HIGH_CONTRAST.field, text: CLOCK_HIGH_CONTRAST.text, blinds: CLOCK_HIGH_CONTRAST.text,
    headerBg: CLOCK_HIGH_CONTRAST.field, contrast: 'high' };
}

export function clockThemeStyle(theme = {}) {
  if (theme.contrast === 'high') return { ...HIGH_CONTRAST_STYLE };
  const accent = theme.accent || DEFAULT_CLOCK_THEME.accent;
  const standardCobalt = String(accent).toUpperCase() === DEFAULT_CLOCK_THEME.accent;
  return { '--clock-bg': theme.background || DEFAULT_CLOCK_THEME.background,
    '--clock-text': theme.text || DEFAULT_CLOCK_THEME.text,
    '--clock-accent': accent,
    // The standard swatch is also stored in existing presets. Shade it with
    // the display material so saved clocks and their previews receive it together.
    ...(standardCobalt ? {
      '--clock-band-face': 'linear-gradient(180deg, #0143b9, #013595 38%, #002469 94%)',
      '--clock-level-face': 'linear-gradient(180deg, #0043b8, #001c5a 23%, #001339 83%, #03285d)',
      '--clock-registration-face': 'linear-gradient(180deg, #0351f0, #003ad5 43%, #0126a8 90%)',
      '--clock-progress-face': 'linear-gradient(180deg, #085efb, #0057fd 42%, #0043f9 82%, #002471)',
    } : {}),
    '--clock-blinds': theme.blinds || DEFAULT_CLOCK_THEME.blinds,
    '--clock-header': theme.headerBg || DEFAULT_CLOCK_THEME.headerBg };
}

const LOGO_POSITIONS = new Set(CLOCK_LOGO_POSITIONS.map(item => item.id));

// `logoPosition` is the room's choice from the clock look: left (the default), center, right or off.
export function ClockDisplayHeader({ venueName, title, logo, fallbackLogo, tr = (s) => s, bilingualBadge = '', bilingualMode = 'off', controls = null, logoPosition = 'left' }) {
  const where = LOGO_POSITIONS.has(logoPosition) ? logoPosition : 'left';
  const mark = <VenueBrandMark logo={logo} fallbackLogo={fallbackLogo} name={venueName || 'Club Commander'} />;
  const moved = where === 'center' || where === 'right' ? <span className={styles.movedLogo} aria-hidden="true" data-clock-logo={where}>{mark}</span> : null;
  return <header className={styles.header}>
    <div className={styles.identity}>{where === 'left' && mark}<span className={where === 'left' ? undefined : styles.identityPlain}>{venueName || 'Club Commander'}</span></div>
    <div role="heading" aria-level={2} className={styles.eventTitle}>{where === 'center' && moved}{title || tr('Tournament')}</div>
    <div className={styles.headerRight}>
      {where === 'right' && moved}
      <span className={styles.screenLabel}>
        {tr('Tournament Clock')}
        {bilingualBadge ? <strong data-tv-bilingual-badge={bilingualMode} style={{ marginLeft: 10, padding: '2px 8px', borderRadius: 999, border: '1px solid #445E77', fontSize: '0.8em' }}>{bilingualBadge}</strong> : null}
      </span>
      {controls}
    </div>
  </header>;
}

const chips = value => Number(value || 0).toLocaleString('en-US');
const money = value => '$' + Number(value || 0).toLocaleString('en-US', { minimumFractionDigits: Number(value) % 1 ? 2 : 0, maximumFractionDigits: 2 });
function ordinal(value) {
  const n = Number(value), v = n % 100;
  return n + (['th', 'st', 'nd', 'rd'][(v - 20) % 10] || ['th', 'st', 'nd', 'rd'][v] || 'th');
}

// Shapes that carry a state without colour (CLOCK_STATE_CUES). Drawn in the text colour, 1em square.
const CUE_PATHS = {
  circle_check: <><circle cx="12" cy="12" r="9" /><path d="M7.5 12.5l3 3 6-6.5" /></>,
  circle_slash: <><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></>,
  cup: <><path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z" /><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16" /><path d="M8 3v3M12 3v3" /></>,
  pause_bars: <><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></>,
  hand: <><path d="M8 13V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-.5a6 6 0 0 1-5-2.7L3.8 14a1.5 1.5 0 0 1 2.4-1.8L8 14" /></>,
  trophy: <><path d="M8 4h8v5a4 4 0 0 1-8 0z" /><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  crown: <path d="M4 18h16M4 15l2-9 4 5 2-6 2 6 4-5 2 9z" />,
  layers: <><path d="M12 4l8 4-8 4-8-4z" /><path d="M4 12l8 4 8-4M4 16l8 4 8-4" /></>,
  triangle_alert: <><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></>,
};
export function ClockStateIcon({ cue, className }) {
  const shape = CLOCK_STATE_CUES[cue]?.shape;
  if (!shape) return null;
  return <svg className={className || styles.cueIcon} viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="2.4"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" data-clock-cue={cue} data-cue-shape={shape}>{CUE_PATHS[shape]}</svg>;
}

// Width of a bold label or value in em: digits are tabular, punctuation is narrow.
const textUnits = text => [...String(text)].reduce((width, char) =>
  width + (/[0-9$]/.test(char) ? .66 : /[A-Z]/.test(char) ? .72 : /[a-z]/.test(char) ? .6 : .34), 0);
// A rail is about 21em wide inside its frame (1em is one percent of the board).
// In a short tile the label gives height back to the value: about a third of the
// tile for the label, the rest for the number, so six tiles stay number-first.
const RAIL_EM = 20.5;
const fitEm = (text, cap, railEm = RAIL_EM) => Math.min(cap, railEm / Math.max(1, textUnits(text))).toFixed(2);
// The usable width, in board em, of a grid cell `w` columns wide: the board's 98em less the
// eleven column gaps, shared by twelve columns, less the frame and padding (a 3-wide cell is a rail).
const cellEm = w => ((w * (98 - 11 * .735)) / CLOCK_GRID_COLS + (w - 1) * .735) * .86;
const LIST_FORMS = ['payouts', 'levels', 'list'];
// Payouts are read from across the room: seven large rows, and the rest scroll into view.
const PAYOUT_ROWS = 7;
// One size for the whole list, set by its widest row, with room between the place and the money.
const payoutEm = (payouts, railEm, scale = 1) => payouts.reduce((size, p, index) => Math.min(size,
  Number(fitEm(`${ordinal(p.place || index + 1)}000${money(p.amount)}`, 2.9 * scale, railEm))), 2.9 * scale);
// Wrapped text: the first line may wrap onto up to four lines; later lines are single, smaller detail lines.
// For each wrap count the type is limited by the rail's width and the tile's height, and the largest wins.
function fitLines(lines, cap, reserve = '0em', railEm = RAIL_EM) {
  const [first, ...rest] = lines.map(String);
  const words = Math.max(1, ...first.split(' ').map(textUnits));
  const detail = Math.max(0, ...rest.map(line => textUnits(line) * .72));
  const choices = [1, 2, 3, 4].map(count => {
    const widest = Math.max(count === 1 ? textUnits(first) : (textUnits(first) / count) * 1.2, words, detail);
    return `min(${(railEm / widest).toFixed(2)}em, calc((100cqh - ${reserve}) / ${((count + rest.length * .8) * 1.2).toFixed(2)}))`;
  });
  return `min(${Number(cap.toFixed(2))}em, max(${choices.join(', ')}))`;
}

// One sponsor at a time, each for its own saved duration. A single sponsor stays put.
function ClockSponsors({ sponsors, label, showLabel = true, scale = 1 }) {
  const [turn, setTurn] = useState(0);
  const count = sponsors.length;
  const seconds = Math.max(5, Number(sponsors[turn % count]?.seconds) || 10);
  useEffect(() => {
    if (count < 2) return undefined;
    const timer = setTimeout(() => setTurn(value => (value + 1) % count), seconds * 1000);
    return () => clearTimeout(timer);
  }, [count, seconds, turn]);
  const sponsor = sponsors[turn % count];
  // Phase 5 screen time: the page's meter (paired room TVs only) hears which sponsor is on screen.
  const shownId = typeof sponsor?.id === 'string' ? sponsor.id : null;
  useEffect(() => {
    announceSponsorShown('clock', shownId);
    return () => announceSponsorShown('clock', null);
  }, [shownId]);
  return <div className={styles.mediaBody} data-clock-sponsor={turn % count}>
    {showLabel && <small>{label}</small>}
    {sponsor.image ? <img src={sponsor.image} alt={sponsor.name || label} /> : <strong style={{ fontSize: fitLines([String(sponsor.name || label)], 3.4 * scale, showLabel ? '2.2em' : '0em') }}>{sponsor.name || label}</strong>}
  </div>;
}

/**
 * A custom layout must never blank a TV. If any tile throws while rendering,
 * the room sees the approved default board until the layout changes.
 */
class ClockLayoutFallback extends Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.warn('[TournamentClockBoard] Custom Layout Failed, Showing Default Board:', error?.message || error); }
  // A changed layout gets a fresh attempt; the same broken layout stays on the default.
  componentDidUpdate(previous) { if (this.state.failed && previous.layoutKey !== this.props.layoutKey) this.setState({ failed: false }); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

// Presentation only: the owning clock supplies its confirmed time and amounts.
// Identical markup is used by the real TV and the saved-theme preview.
// `layout` is a saved display_options.layout; absent, malformed or default
// layouts draw the approved default board. `facts` feeds the added tiles.
export default function TournamentClockBoard({ layout, ...props }) {
  const custom = normalizeClockLayout(layout);
  if (!custom) return <ClockBoard {...props} layout={null} />;
  return <ClockLayoutFallback layoutKey={JSON.stringify(custom)} fallback={<ClockBoard {...props} layout={null} />}>
    <ClockBoard {...props} layout={custom} />
  </ClockLayoutFallback>;
}

// Only the numeric leaves subscribe to the running clock. In particular a
// second boundary must never rebuild either conveyor or the QR artwork.
const noPulse = { subscribe: () => () => {}, read: () => null };
function useClockSeconds(pulse) {
  const source = pulse?.source || noPulse;
  return useSyncExternalStore(source.subscribe, source.read, noPulse.read);
}

function BreakTime({ pulse, fallback }) {
  const seconds = useClockSeconds(pulse);
  return seconds == null || pulse.breakOffset == null ? fallback
    : pulse.format(seconds + pulse.breakOffset);
}

// Paint the large changing seconds once. Move the pre-rendered numerals on
// the compositor, keeping the accessible timer text and deadline authoritative.
function SecondsReel({ deadline, tens }) {
  const strip = useRef(null);
  useIsomorphicLayoutEffect(() => {
    const node = strip.current;
    if (!node?.animate) return;
    const count = tens ? 6 : 10;
    const period = tens ? 10000 : 1000;
    const cycle = period * count;
    // At the deadline the digit is zero. Immediately before that it is
    // one for units, zero for tens. The page rounds seconds upward.
    const remaining = Math.max(0, deadline - Date.now());
    const offset = (cycle - (remaining % cycle) + (tens ? 9000 : 0)) % cycle;
    const animation = node.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }], {
      duration: cycle, iterations: Infinity, easing: 'steps(' + count + ', end)',
    });
    animation.currentTime = offset;
    return () => animation.cancel();
  }, [deadline, tens]);
  return <span className={styles.digitWindow}><span ref={strip} className={tens ? styles.sixDigits : styles.tenDigits} /></span>;
}

function LevelSweep({ deadline, duration, fraction }) {
  const bar = useRef(null);
  useIsomorphicLayoutEffect(() => {
    const node = bar.current;
    if (!node?.animate || !Number.isFinite(deadline) || !(duration > 0) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    const start = Math.max(0, 1 - remaining / (duration * 1000));
    const animation = node.animate([{ transform: 'scaleX(' + start + ')' }, { transform: 'scaleX(1)' }],
      { duration: remaining, easing: 'linear', fill: 'forwards' });
    return () => animation.cancel();
  }, [deadline, duration]);
  return <span ref={bar} style={{ transform: 'scaleX(' + fraction + ')' }} />;
}

function ClockDigits({ pulse, countdown, progress, onTimerClick, registration, breakActive, breakInline, nextBreak, tr }) {
  const seconds = useClockSeconds(pulse);
  if (seconds != null) {
    countdown = pulse.format(seconds);
    if (pulse.duration > 0) progress = 100 * (1 - seconds / pulse.duration);
  }
  const levelProgress = Math.max(0, Math.min(100, progress));
  const timerText = String(countdown);
  // Allocate room for the wide tabular digits and colons in longer times.
  const timerWidth = [...timerText].reduce((width, char) => width + (char === ':' ? 0.35 : 0.62), 0);
  const longTimer = timerText.length >= 5;
  const reels = seconds > 0 && Number.isFinite(pulse?.deadline) && /^\d+:\d\d$/.test(timerText)
    && typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
  return <>
    <div className={styles.timerWindow} style={longTimer ? { fontSize: `${87.5 / timerText.length}cqw` } : undefined}>
      <div role="timer" aria-label="Tournament Countdown" className={styles.timer} style={longTimer ? { '--countdown-fit': `${100 / timerWidth}cqw` } : undefined} onClick={onTimerClick}>{reels ? <>
        {timerText.slice(0, -2)}<span className={styles.spokenSeconds}>{timerText.slice(-2)}</span>
        <span aria-hidden="true" className={styles.seconds}><SecondsReel deadline={pulse.deadline} tens /><SecondsReel deadline={pulse.deadline} tens={false} /></span>
      </> : countdown}</div>
    </div>
    {(registration || breakActive || breakInline) && <div className={styles.registration} style={breakInline ? { fontSize: '1.52cqw' } : undefined}>
      {breakActive ? tr('Play Resumes In') + ' ' + countdown : <>
        {registration && <><ClockStateIcon cue={clockRegistrationCue(registration)} />{registration}</>}
        {breakInline && <span>{registration ? ' · ' : ''}{tr('Next Break')} <BreakTime pulse={pulse} fallback={nextBreak} /></span>}
      </>}
    </div>}
    <div className={styles.progress} role="progressbar" aria-label="Level Progress" aria-valuenow={levelProgress}>
      <LevelSweep deadline={pulse?.deadline} duration={pulse?.duration} fraction={levelProgress / 100} />
    </div>
  </>;
}

function ClockBoard({ pulse, countdown, level, status, statusDetail, totalEntries, playersRemaining,
  averageStack, totalChips, blinds, blindsTitle = 'Current Blinds', ante, nextRound, nextRoundTitle, registration, progress = 0,
  prizePool, payouts = [], mysteryRows = [], nextBreak, breakActive = false, colorUp, leaders = [], eliminationName, qr, onTimerClick,
  showPrizePool = true, showPayouts = true, denominations, payoutPage = 0, tr = (s) => s, layout, facts, screen, bilingual = null }) {
  const custom = Boolean(layout);
  // Phase 6: the board look can switch on High Contrast and Larger Text.
  const boardLook = custom ? clockLook(layout) : {};
  const highContrast = boardLook.contrast === 'high', largeText = boardLook.largeText === true;
  const textBoost = largeText ? CLOCK_LARGE_TEXT.scale : 1;
  const access = { ...(highContrast ? { 'data-clock-contrast': 'high' } : null), ...(largeText ? { 'data-clock-large-text': 'on' } : null) };
  // The room's own words with the Spanish it typed, as the TV's bilingual mode shows them.
  const roomWords = (en, es) => (bilingual && es ? formatRoomBilingualText(en, es, bilingual.mode, bilingual.locale) : en);
  const zones = (layout || DEFAULT_CLOCK_LAYOUT).zones;
  const grid = custom && isClockGridLayout(layout) ? layout.grid : null;
  // Placement belongs to the current screen, including its Show When rule.
  // A hidden, separately placed tile must not leak back into payouts.
  const separateMystery = zones.left.includes('mystery_bounties') || zones.right.includes('mystery_bounties');
  const appendMystery = !separateMystery && mysteryRows.length > 0;
  const bountyRows = rows => rows.map(({ label, value }) => (
    <div key={label} className={styles.payoutRow} data-clock-mystery-prize="">
      <span>{label}</span><strong>{value}</strong>
    </div>
  ));
  const top10 = leaders.slice(0, 10);
  const qrPanel = useRef(null);
  const hasQr = Boolean(qr);
  useIsomorphicLayoutEffect(() => {
    const panel = qrPanel.current;
    const frame = panel?.closest(`.${styles.frame}`);
    if (!frame) return;
    // The QR snaps to physical pixels and can grow at lower TV resolutions.
    // Share its fitted layout width with the footer without constraining it.
    const syncWidth = () => frame.style.setProperty('--clock-qr-width', getComputedStyle(panel).width);
    const resize = new ResizeObserver(syncWidth);
    resize.observe(panel);
    // WaitlistQr snaps svg.style.width and flips data-qr-grid-ready in a child effect;
    // sync in the same microtask so the footer aligns before paint instead of a frame late.
    const mutations = typeof MutationObserver === 'function' ? new MutationObserver(syncWidth) : null;
    mutations?.observe(panel, { subtree: true, attributes: true, attributeFilter: ['style', 'data-qr-grid-ready'] });
    syncWidth();
    return () => {
      resize.disconnect();
      mutations?.disconnect();
      frame.style.removeProperty('--clock-qr-width');
    };
  }, [hasQr]);
  const prizeAmount = money(prizePool);
  const anteLabel = typeof ante === 'string' ? (/^BBA\s+/.test(ante) ? <><span>{tr('Big Blind Ante')}</span> {ante.replace(/^BBA\s+/, '')}</> : ante) : ante;

  // Everything a tile can read. The board's own props win over `facts`, and the
  // default board never reads `facts`, so it stays a safe fallback.
  const data = { ...(custom ? facts : null), totalEntries, playersRemaining, averageStack, totalChips, prizePool, payouts, nextBreak,
    ...(mysteryRows.length ? { mysteryRows } : null),
    leaders: top10, hasNextRound: Boolean(nextRound), hasDenominations: Boolean(denominations),
    ...(custom ? { level, blindsText: typeof blinds === 'string' ? blinds : undefined } : null) };
  const tag = id => (custom ? { 'data-clock-tile': id } : null);
  // A tile's own settings, and its "Show When" rule read from the same facts.
  const options = id => clockTileOptions(layout, id);
  const allowed = id => !custom || clockShowWhen(options(id).when, data);

  // Per-tile styling a room chose: label, size emphasis and frame finish.
  // Larger Text: nothing below the Standard size, and every size a step larger.
  const looks = id => {
    const o = options(id);
    const size = CLOCK_TILE_SIZES.find(item => item.id === o.size) || CLOCK_TILE_SIZES[0];
    const scale = largeText ? Math.max(1, size.scale) * textBoost : size.scale, grow = largeText ? Math.max(1, size.grow) : size.grow;
    const label = o.label || (o.labelEs ? clockTile(id)?.label : null);
    return { scale, grow, finish: o.finish || null, hideLabel: o.hideLabel === true, label: label ? roomWords(label, o.labelEs) : null };
  };
  const entry = id => {
    const tile = clockTile(id);
    if (!tile) return null;
    if ((id === 'prize_pool' && !showPrizePool) || (id === 'payouts' && !showPayouts) || !allowed(id)) return null;
    const o = options(id);
    let value = tile.select(data, o);
    // Custom text with a Spanish version: the bilingual TV shows it as the room wrote it.
    if (typeof value === 'string' && o.textEs && bilingual) value = roomWords(value, tile.select(data, { ...o, text: o.textEs }));
    return value === null || value === undefined ? null : { id, tile, value, look: looks(id) };
  };

  // One tile. `at` says where it sits: in a rail (slim, grow, listRows) or in a grid cell (place, railEm).
  const drawTile = (item, at = {}) => {
    const { id, tile, value, look } = item;
    const label = look.label || tr(tile.label), showLabel = !look.hideLabel;
    const finish = look.finish ? ` ${styles.finish}` : '';
    const frame = custom ? { 'data-clock-tile': id, ...(look.finish ? { 'data-clock-finish': look.finish } : null) } : null;
    const place = at.place || null, railEm = at.railEm || RAIL_EM;
    const sized = extra => (place || extra ? { ...extra, ...place } : undefined);
    if (at.slim && tile.form === 'prize') return <div className={`${styles.compact} ${styles.prizePool}${finish}`} key={id} {...frame}>
      {showLabel && <span>{label}</span>}
      <strong style={prizeAmount.length > 12 ? { fontSize: `min(2.45cqw, ${36 / prizeAmount.length}cqw)` } : undefined}>{prizeAmount}</strong>
    </div>;
    const displayValue = id === 'next_break' ? <BreakTime pulse={pulse} fallback={value} /> : value;
    if (at.slim) return <div className={styles.compact + finish} key={id} {...frame}>{showLabel && <span>{label}</span>}<strong>{displayValue}</strong>{colorUp && <small>{colorUp}</small>}</div>;
    if (tile.form === 'payouts') {
      const combined = appendMystery && !look.label ? `${label} · ${tr('Mystery Bounties')}` : null;
      const headingStyle = combined ? { fontSize: `${fitEm(combined.toUpperCase(), 1.8, railEm)}cqw` } : undefined;
      const rowSize = `${payoutEm(payouts, railEm, textBoost)}em`;
      return <section className={styles.payouts + finish} aria-label="Remaining Payouts" key={id} {...frame}
        style={custom ? sized({ flexGrow: at.grow, '--clock-list-rows': at.listRows, '--clock-row-size': rowSize }) : { '--clock-list-rows': PAYOUT_ROWS, '--clock-row-size': rowSize }}>
        {showLabel && <h2 style={headingStyle}>{combined || label}</h2>}
        <ContinuousClockTicker axis="y" repeatShort count={payouts.length + (appendMystery ? 1 + mysteryRows.length : 0)} manual={payoutPage} viewportClass={styles.payoutViewport} label="Payout List">
          {payouts.length ? payouts.map((p, index) => <div className={styles.payoutRow} key={p.place || index}>
            <span>{ordinal(p.place || index + 1)}</span><strong>{money(p.amount)}</strong>
          </div>) : <p className={styles.pending}>Payouts TBD</p>}
          {appendMystery && <>
            <div className={styles.mysteryDivider}>{tr('Mystery Bounties')}</div>
            {bountyRows(mysteryRows)}
          </>}
        </ContinuousClockTicker>
      </section>;
    }
    if (id === 'mystery_bounties') return <section className={`${styles.payouts} ${styles.mysteryList}${finish}`} aria-label={label} key={id} {...frame}
      style={sized({ flexGrow: at.grow, '--clock-list-rows': at.listRows })}>{showLabel && <h2>{label}</h2>}
      <ContinuousClockTicker axis="y" count={value.length} viewportClass={styles.payoutViewport} label="Remaining Mystery Bounties">
        {bountyRows(value)}
      </ContinuousClockTicker>
    </section>;
    if (tile.form === 'levels' || tile.form === 'list') {
      const heading = tile.form === 'list' && tile.heading ? tile.heading(data) : null;
      const rows = Math.max(3, Math.round(value.length / look.scale));
      return <section className={styles.payouts + finish} aria-label={tile.label} key={id} {...frame}
        style={sized({ flexGrow: at.grow, '--clock-list-rows': rows })}>{showLabel && <h2>{look.label || heading || label}</h2>}
        <div className={styles.payoutViewport}>
          {value.map((row, index) => <div className={styles.payoutRow} key={index}>
            <span>{tr(row.label)}</span><strong>{row.value}</strong>
          </div>)}
        </div>
      </section>;
    }
    if (tile.form === 'text') {
      const lines = typeof value === 'string' ? [value] : value.lines;
      const titled = typeof value !== 'string' && showLabel;
      return <section className={styles.note + finish} aria-label={tile.label} key={id} {...frame} style={sized({ flexGrow: at.grow })}>
        {titled && <h2>{label}</h2>}
        <div className={styles.noteBody}>
          <div style={{ fontSize: fitLines(lines, (titled ? 3 : 3.6) * look.scale, '0em', railEm) }}>
            {lines.map((line, index) => (index === 0 ? <strong key={index}>{line}</strong> : <span key={index}>{line}</span>))}
          </div>
        </div>
      </section>;
    }
    if (tile.form === 'image') return <section className={styles.media + finish} aria-label={tile.label} key={id} {...frame} style={sized({ flexGrow: at.grow })}>
      <div className={styles.mediaBody}>{value.src ? <img src={value.src} alt={label} /> : <small>{label}</small>}</div>
    </section>;
    if (tile.form === 'sponsors') return <section className={styles.media + finish} aria-label={tile.label} key={id} {...frame} style={sized({ flexGrow: at.grow })}>
      <ClockSponsors sponsors={value} label={look.label || tr('Sponsored By')} showLabel={showLabel} scale={look.scale} />
    </section>;
    if (tile.form === 'leaders' || tile.form === 'ticker') return drawStrip(item, place);
    const text = String(value);
    if (!custom) return <div className={styles.stat} key={id}><span>{label}</span><strong style={text.length > 9 ? { fontSize: `min(${32 / text.length}em, calc((100cqh - 2.28em) / 1.02))` } : undefined}>{id === 'next_break' ? displayValue : text}</strong></div>;
    return <div className={styles.stat + finish} key={id} {...frame} style={place || undefined}>
      {showLabel && <span style={{ fontSize: `min(${fitEm(label, 1.9 * textBoost, railEm)}em, ${Math.round(28 * textBoost)}cqh)`, whiteSpace: 'nowrap' }}>{label}</span>}
      <strong style={{ fontSize: `min(${fitEm(text, 5.65 * look.scale, railEm)}em, calc((100cqh - ${showLabel ? 'min(2.28em, 33.6cqh)' : '0em'}) / 1.02))`, whiteSpace: 'nowrap' }}>{id === 'next_break' ? displayValue : text}</strong>
    </div>;
  };

  const rail = zone => {
    const shown = zones[zone].map(entry).filter(Boolean);
    // Prize Pool and Next Break keep their slim band beside a list; alone they stand as full tiles.
    const hasList = shown.some(item => LIST_FORMS.includes(item.tile.form));
    const slim = item => ['prize', 'break'].includes(item.tile.form) && (!custom || hasList);
    const grow = item => (slim(item) ? 0 : !custom ? 1 : (item.tile.form === 'payouts' ? (shown.length > 3 ? 2.5 : 2)
      : ['levels', 'list'].includes(item.tile.form) || (item.tile.form === 'text' && typeof item.value !== 'string') ? 2
      : ['image', 'sponsors'].includes(item.tile.form) ? 1.5 : 1) * item.look.grow);
    const total = shown.reduce((sum, item) => sum + grow(item), 0) || 1;
    const slimShare = shown.filter(slim).length * .1;
    // A payout list that owns less of the rail shows fewer, larger rows and scrolls the rest.
    const mostRows = item => (item.tile.form === 'payouts' ? PAYOUT_ROWS : 10);
    const listRows = item => Math.max(3, Math.min(mostRows(item), Math.round(mostRows(item) * (1 - slimShare) * grow(item) / total / item.look.scale)));
    return shown.map(item => drawTile(item, { slim: slim(item), grow: grow(item), listRows: listRows(item) }));
  };

  // A strip tile: the chip leaders or the room's announcements scrolling sideways.
  function drawStrip(item, place = null) {
    const { id, tile, value, look } = item;
    const finish = look.finish ? ` ${styles.finish}` : '';
    const frame = { 'data-clock-tile': id, ...(look.finish ? { 'data-clock-finish': look.finish } : null) };
    if (id === 'chip_leaders') return <section className={styles.leaders + finish} aria-label="Top 10 Chip Leaders" key={id} {...frame} style={place || undefined}>
      {!look.hideLabel && <h2>{look.label ? <span>{look.label}</span> : <><small>Top 10</small><span>{tr('Chip Leaders')}</span></>}</h2>}
      <ContinuousClockTicker axis="x" count={top10.length} viewportClass={styles.leaderViewport} label="Chip Leader List" notice={eliminationName && `${eliminationName} ${tr('Was Just Eliminated')}`}>
        {top10.length ? top10.map((p, i) => <span className={styles.leader} key={i}>
          <span>{i + 1}</span><strong>{p.name || 'Player'}</strong><b>{chips(p.chips)}</b>
        </span>) : <span className={styles.pending}>Awaiting Chip Counts</span>}
      </ContinuousClockTicker>
    </section>;
    const items = Array.isArray(value) ? value.map(String) : [String(value)];
    return <section className={styles.leaders + finish} aria-label={tile.label} key={id} {...frame} style={place || undefined}>
      {tile.form === 'ticker' && !look.hideLabel && <h2><span>{look.label || tr('Announcements')}</span></h2>}
      <ContinuousClockTicker axis="x" count={items.length} viewportClass={`${styles.leaderViewport} ${tile.form === 'ticker' ? '' : styles.stripText}`} label={tile.label}>
        {items.map((line, i) => <span className={styles.leader} key={i}><strong>{line}</strong></span>)}
      </ContinuousClockTicker>
    </section>;
  }

  const breakInline = nextBreak && !['--:--', 'None'].includes(nextBreak) && !breakActive &&
    (!allowed('next_break') ? false : grid ? !grid.cells.next_break : ![...zones.left, ...zones.right].includes('next_break'));
  const timerFrame = place => <div className={styles.timeFrame} data-clock-section="timer" style={place || undefined}>
    <div className={styles.level}>{tr(`Level ${level}`)}</div>
    {status && <div className={styles.status}><ClockStateIcon cue={clockStatusCue(status)} />{status}</div>}
    {statusDetail && <div data-clock-pause-reason="1" style={{ fontSize: '1.35cqw', fontWeight: 700, color: '#F2F7FF', letterSpacing: '0.04em', opacity: 0.92, marginTop: '0.15em', textAlign: 'center' }}>{statusDetail}</div>}
    <ClockDigits {...{ pulse, countdown, progress, onTimerClick, registration, breakActive, breakInline, nextBreak, tr }} />
  </div>;
  // On the grid the blinds may sit in a narrower cell than the default panel: their width is also capped by the cell.
  const blindsText = String(blinds);
  const blindsFit = grid ? { fontSize: `min(${blindsText.length > 11 ? 68 / blindsText.length : 6.6}em, 38cqh, ${(92 / Math.max(1, textUnits(blindsText) * 1.08)).toFixed(2)}cqw)` } : null;
  const blindsFrame = place => <div className={styles.blindsFrame} data-clock-section="blinds" style={place || undefined}>
    <h2 data-clock-blinds-title={blindsTitle !== 'Current Blinds' ? blindsTitle : undefined}>{tr(blindsTitle)}</h2><strong className={styles.blinds} style={blindsFit || (blindsText.length > 11 ? { fontSize: `min(${68 / blindsText.length}em, 38cqh)` } : undefined)}>{blinds}</strong>
    {anteLabel && <div className={styles.ante}>{anteLabel}</div>}
    {zones.center.filter(allowed).map(id => (id === 'next_level'
      ? nextRound && <div className={styles.nextRound} key={id} {...tag(id)}>{nextRoundTitle && <h3>{nextRoundTitle}</h3>}{nextRound}</div>
      : id === 'chip_denominations' && denominations ? <Fragment key={id}>{denominations}</Fragment> : null))}
  </div>;

  if (grid) {
    // Snap grid: every frame takes its own cell; the board is one grid of fixed columns and rows.
    const cell = id => {
      const [x, y, w, h] = grid.cells[id];
      return { gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}`, minWidth: 0, minHeight: 0 };
    };
    const tiles = ['left', 'right', 'bottom'].flatMap(zone => zones[zone]).filter(id => grid.cells[id]).map(entry).filter(Boolean);
    return <div className={`${styles.main} ${styles.gridBoard}`} data-clock-board="premium" data-clock-layout="grid" data-clock-screen={screen || undefined} {...access}
      style={{ gridTemplateColumns: `repeat(${CLOCK_GRID_COLS}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${CLOCK_GRID_ROWS}, minmax(0, 1fr))` }}>
      {timerFrame(cell('timer'))}
      {blindsFrame(cell('blinds'))}
      {tiles.map(item => {
        const [, , w, h] = grid.cells[item.id];
        return drawTile(item, { place: cell(item.id), railEm: cellEm(w), listRows: Math.max(3, Math.min(item.tile.form === 'payouts' ? PAYOUT_ROWS : 10, Math.round((h * (item.tile.form === 'payouts' ? 1.02 : 1.45)) / item.look.scale))) });
      })}
      {qr && grid.cells.qr && <div className={`${styles.qr} ${styles.qrCell}`} data-clock-qr-cell style={cell('qr')}>{qr}</div>}
    </div>;
  }

  const left = rail('left'), right = rail('right');
  const leadersItem = zones.bottom.includes('chip_leaders') && allowed('chip_leaders') ? { id: 'chip_leaders', tile: clockTile('chip_leaders'), value: top10, look: looks('chip_leaders') } : null;
  // The bottom strip can hold the room's notices or its own line instead of the chip leaders.
  const strip = !custom ? null : zones.bottom.map(id => (id === 'chip_leaders' ? null : entry(id))).filter(Boolean).map(item => drawStrip(item))[0] || null;
  // A rail with nothing to show gives its column back to the timer.
  const hasLeft = !custom || left.length > 0, hasRight = !custom || right.length > 0;
  const columns = custom ? { gridTemplateColumns: `${hasLeft ? '24.5% ' : ''}minmax(0, 1fr)${hasRight ? ' 26%' : ''}` } : undefined;
  return <>
    <div className={styles.main} data-clock-board="premium" data-clock-layout={custom ? 'custom' : undefined} data-clock-screen={screen || undefined} style={columns} {...access}>
      {hasLeft && <aside className={styles.stats} aria-label="Tournament Statistics">
        {left}
      </aside>}
      <section className={styles.center} aria-label="Clock And Current Blinds">
        {timerFrame(null)}
        {blindsFrame(null)}
      </section>
      {hasRight && <aside className={styles.right} aria-label="Tournament Payouts And Break">
        {right}
      </aside>}
    </div>
    {(leadersItem || strip || qr) && <div className={styles.bottom} {...access}>
      {leadersItem ? (custom ? drawStrip(leadersItem) : <section className={styles.leaders} aria-label="Top 10 Chip Leaders"><h2><small>Top 10</small><span>{tr('Chip Leaders')}</span></h2>
        <ContinuousClockTicker axis="x" count={top10.length} viewportClass={styles.leaderViewport} label="Chip Leader List" notice={eliminationName && `${eliminationName} ${tr('Was Just Eliminated')}`}>
          {top10.length ? top10.map((p, i) => <span className={styles.leader} key={i}>
            <span>{i + 1}</span><strong>{p.name || 'Player'}</strong><b>{chips(p.chips)}</b>
          </span>) : <span className={styles.pending}>Awaiting Chip Counts</span>}
        </ContinuousClockTicker>
      </section>) : strip || <span style={{ flex: 1 }} />}
      {qr && <div className={styles.qr} ref={qrPanel} data-clock-qr-panel>{qr}</div>}
    </div>}
  </>;
}

// One place for the sample board both editors and the gallery show.
// `scene` is a sample moment (CLOCK_SAMPLE_MOMENTS); `facts` adds what the room already has (its chosen image).
export function ClockSampleBoard({ displayOptions = {}, scene = 'level', facts, screen, bilingual = null }) {
  const sample = { ...clockSampleFacts(scene), ...facts };
  const onBreak = scene === 'break';
  const plain = scene === 'level' || onBreak;
  return <TournamentClockBoard countdown={onBreak ? '7:00' : '15:00'} status={onBreak ? 'BREAK' : undefined} level={sample.level}
    registration={sample.registrationOpen && !onBreak ? 'Registration Open' : undefined} totalEntries={sample.totalEntries} playersRemaining={sample.playersRemaining}
    averageStack={sample.averageStack} totalChips={sample.totalChips}
    blinds={sample.blindsText} ante={plain ? 'BBA 200' : undefined} nextRound={displayOptions.show_next_round === false ? null : '150 / 300 · BBA 300'} nextRoundTitle="Next Level" progress={onBreak ? 0 : 25}
    prizePool={sample.prizePool} payouts={sample.payouts} nextBreak={sample.nextBreak}
    showPrizePool={displayOptions.show_prize_pool !== false} showPayouts={displayOptions.show_payouts !== false}
    leaders={sample.leaders} layout={displayOptions.layout} facts={sample} screen={screen} bilingual={bilingual}
    denominations={displayOptions.show_chip_colors === true && Array.isArray(displayOptions.chip_denominations) && displayOptions.chip_denominations.length > 0
      ? <ClockChipDenominations chips={displayOptions.chip_denominations} /> : null} />;
}

// The chip key under the blinds. `label` falls back to the formatted value.
export function ClockChipDenominations({ chips: list, color = value => value }) {
  return <div style={{ display: 'flex', gap: 8, fontSize: '1cqw' }}>{list.map((ch, i) => <span key={i}><i style={{ display: 'inline-block', width: '.7em', height: '.7em', borderRadius: '50%', marginRight: 4, background: color(ch.color) }} />{ch.label || chips(ch.value)}</span>)}</div>;
}

/**
 * The room's background picture from its display image library, darkened by its
 * dim so the frames and words stay readable, or null when none is chosen or the
 * picture is not available. Tiles let a little of it through their face.
 */
export function clockBackdropStyle(layout, slideImages) {
  const look = clockLook(normalizeClockLayout(layout));
  const src = look.background && slideImages && typeof slideImages[look.background] === 'string' ? slideImages[look.background] : null;
  if (!src) return null;
  const shade = `rgba(0, 0, 0, ${(look.dim || 0) / 100})`;
  return { backgroundImage: `linear-gradient(${shade}, ${shade}), url(${JSON.stringify(src)})`, backgroundSize: 'cover', backgroundPosition: 'center',
    '--clock-tile-base': 'color-mix(in srgb, var(--clock-bg) 82%, transparent)' };
}

/** Where the room logo sits in the clock header ('left' unless the room moved or hid it). */
export const clockLogoPosition = layout => clockLook(normalizeClockLayout(layout)).logo || 'left';

// `bilingual` ({ mode, locale }) previews the room's own Spanish words the way a bilingual TV shows them.
export function ClockThemePreview({ theme, displayOptions = {}, venueName = 'Club Commander', venueLogo, venueFallbackLogo, scene = 'level', facts, screen, bilingual = null,
  label = 'Clock Theme Preview' }) {
  const backdrop = clockBackdropStyle(displayOptions.layout, facts?.slideImages);
  return <div className={styles.preview} style={{ ...clockThemeStyle(clockAccessibleTheme(theme, displayOptions.layout)), ...(backdrop || (displayOptions.background_image_url ? { backgroundImage: `url(${displayOptions.background_image_url})`, backgroundSize: 'cover' } : {})) }} role="group" aria-label={label}>
    <ClockDisplayHeader venueName={venueName} title="Tournament Preview" logo={venueLogo} fallbackLogo={venueFallbackLogo} logoPosition={clockLogoPosition(displayOptions.layout)} />
    <ClockSampleBoard displayOptions={displayOptions} scene={scene} facts={facts} screen={screen} bilingual={bilingual} />
    <div className={styles.previewFooter}>Dealer Rotation <span>Powered By Smarter Poker</span></div>
  </div>;
}
