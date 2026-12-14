import { Component, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ContinuousClockTicker from './ContinuousClockTicker';
import VenueBrandMark from './VenueBrandMark';
import styles from '../../../../styles/TournamentClockBoard.module.css';
import { DEFAULT_CLOCK_THEME } from '../../../lib/commander/clockDisplayDefaults';
import { DEFAULT_CLOCK_LAYOUT, clockSampleFacts, clockShowWhen, clockTile, clockTileOptions, normalizeClockLayout } from '../../../lib/commander/clockLayout';

export { DEFAULT_CLOCK_THEME };
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function clockThemeStyle(theme = {}) {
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

export function ClockDisplayHeader({ venueName, title, logo, fallbackLogo, tr = (s) => s, bilingualBadge = '', bilingualMode = 'off', controls = null }) {
  return <header className={styles.header}>
    <div className={styles.identity}><VenueBrandMark logo={logo} fallbackLogo={fallbackLogo} name={venueName || 'Club Commander'} /><span>{venueName || 'Club Commander'}</span></div>
    <div role="heading" aria-level={2} className={styles.eventTitle}>{title || tr('Tournament')}</div>
    <div className={styles.headerRight}>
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

// Width of a bold label or value in em: digits are tabular, punctuation is narrow.
const textUnits = text => [...String(text)].reduce((width, char) =>
  width + (/[0-9$]/.test(char) ? .66 : /[A-Z]/.test(char) ? .72 : /[a-z]/.test(char) ? .6 : .34), 0);
// A rail is about 21em wide inside its frame (1em is one percent of the board).
// In a short tile the label gives height back to the value: about a third of the
// tile for the label, the rest for the number, so six tiles stay number-first.
const RAIL_EM = 20.5;
const fitEm = (text, cap) => Math.min(cap, RAIL_EM / Math.max(1, textUnits(text))).toFixed(2);
const LIST_FORMS = ['payouts', 'levels', 'list'];
// Wrapped text: the first line may wrap onto up to four lines; later lines are single, smaller detail lines.
// For each wrap count the type is limited by the rail's width and the tile's height, and the largest wins.
function fitLines(lines, cap, reserve = '0em') {
  const [first, ...rest] = lines.map(String);
  const words = Math.max(1, ...first.split(' ').map(textUnits));
  const detail = Math.max(0, ...rest.map(line => textUnits(line) * .72));
  const choices = [1, 2, 3, 4].map(count => {
    const widest = Math.max(count === 1 ? textUnits(first) : (textUnits(first) / count) * 1.2, words, detail);
    return `min(${(RAIL_EM / widest).toFixed(2)}em, calc((100cqh - ${reserve}) / ${((count + rest.length * .8) * 1.2).toFixed(2)}))`;
  });
  return `min(${cap}em, max(${choices.join(', ')}))`;
}

// One sponsor at a time, each for its own saved duration. A single sponsor stays put.
function ClockSponsors({ sponsors, label }) {
  const [turn, setTurn] = useState(0);
  const count = sponsors.length;
  const seconds = Math.max(5, Number(sponsors[turn % count]?.seconds) || 10);
  useEffect(() => {
    if (count < 2) return undefined;
    const timer = setTimeout(() => setTurn(value => (value + 1) % count), seconds * 1000);
    return () => clearTimeout(timer);
  }, [count, seconds, turn]);
  const sponsor = sponsors[turn % count];
  return <div className={styles.mediaBody} data-clock-sponsor={turn % count}>
    <small>{label}</small>
    {sponsor.image ? <img src={sponsor.image} alt={sponsor.name || label} /> : <strong style={{ fontSize: fitLines([String(sponsor.name || label)], 3.4, '2.2em') }}>{sponsor.name || label}</strong>}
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

function ClockBoard({ countdown, level, status, statusDetail, totalEntries, playersRemaining,
  averageStack, totalChips, blinds, ante, nextRound, nextRoundTitle, registration, progress = 0,
  prizePool, payouts = [], nextBreak, colorUp, leaders = [], qr, onTimerClick,
  showPrizePool = true, showPayouts = true, denominations, payoutPage = 0, tr = (s) => s, layout, facts }) {
  const custom = Boolean(layout);
  const zones = (layout || DEFAULT_CLOCK_LAYOUT).zones;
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
  const levelProgress = Math.max(0, Math.min(100, progress));
  const timerText = String(countdown);
  // Allocate room for the wide tabular digits and colons in longer times.
  const timerWidth = [...timerText].reduce((width, char) => width + (char === ':' ? 0.35 : 0.62), 0);
  const longTimer = timerText.length >= 5;
  const anteLabel = typeof ante === 'string' ? (/^BBA\s+/.test(ante) ? <><span>{tr('Big Blind Ante')}</span> {ante.replace(/^BBA\s+/, '')}</> : ante) : ante;

  // Everything a tile can read. The board's own props win over `facts`, and the
  // default board never reads `facts`, so it stays a safe fallback.
  const data = { ...(custom ? facts : null), totalEntries, playersRemaining, averageStack, totalChips, prizePool, payouts, nextBreak,
    leaders: top10, hasNextRound: Boolean(nextRound), hasDenominations: Boolean(denominations),
    ...(custom ? { level, blindsText: typeof blinds === 'string' ? blinds : undefined } : null) };
  const tag = id => (custom ? { 'data-clock-tile': id } : null);
  // A tile's own settings, and its "Show When" rule read from the same facts.
  const options = id => clockTileOptions(layout, id);
  const allowed = id => !custom || clockShowWhen(options(id).when, data);

  const rail = zone => {
    const shown = zones[zone].map(id => {
      const tile = clockTile(id);
      if (!tile) return null;
      if ((id === 'prize_pool' && !showPrizePool) || (id === 'payouts' && !showPayouts) || !allowed(id)) return null;
      const value = tile.select(data, options(id));
      return value === null || value === undefined ? null : { id, tile, value };
    }).filter(Boolean);
    // Prize Pool and Next Break keep their slim band beside a list; alone they stand as full tiles.
    const hasList = shown.some(item => LIST_FORMS.includes(item.tile.form));
    const slim = item => ['prize', 'break'].includes(item.tile.form) && (!custom || hasList);
    const grow = item => (slim(item) ? 0 : !custom ? 1 : item.tile.form === 'payouts' ? (shown.length > 3 ? 2.5 : 2)
      : ['levels', 'list'].includes(item.tile.form) || (item.tile.form === 'text' && typeof item.value !== 'string') ? 2
      : ['image', 'sponsors'].includes(item.tile.form) ? 1.5 : 1);
    const total = shown.reduce((sum, item) => sum + grow(item), 0) || 1;
    const slimShare = shown.filter(slim).length * .1;
    // A payout list that owns less of the rail shows fewer, larger rows and scrolls the rest.
    const listRows = item => Math.max(3, Math.min(10, Math.round(10 * (1 - slimShare) * grow(item) / total)));
    return shown.map(item => {
      const { id, tile, value } = item, label = tr(tile.label);
      if (slim(item) && tile.form === 'prize') return <div className={`${styles.compact} ${styles.prizePool}`} key={id} {...tag(id)}>
        <span>{label}</span>
        <strong style={prizeAmount.length > 12 ? { fontSize: `min(2.45cqw, ${36 / prizeAmount.length}cqw)` } : undefined}>{prizeAmount}</strong>
      </div>;
      if (slim(item)) return <div className={styles.compact} key={id} {...tag(id)}><span>{label}</span><strong>{value}</strong>{colorUp && <small>{colorUp}</small>}</div>;
      if (tile.form === 'payouts') return <section className={styles.payouts} aria-label="Remaining Payouts" key={id} {...tag(id)}
        style={custom ? { flexGrow: grow(item), '--clock-list-rows': listRows(item) } : undefined}><h2>{label}</h2>
        <ContinuousClockTicker axis="y" count={payouts.length} manual={payoutPage} viewportClass={styles.payoutViewport} label="Payout List">
          {payouts.length ? payouts.map((p, index) => <div className={styles.payoutRow} key={p.place || index}>
            <span>{ordinal(p.place || index + 1)}</span><strong>{money(p.amount)}</strong>
          </div>) : <p className={styles.pending}>Payouts TBD</p>}
        </ContinuousClockTicker>
      </section>;
      if (tile.form === 'levels' || tile.form === 'list') {
        const heading = tile.form === 'list' && tile.heading ? tile.heading(data) : null;
        return <section className={styles.payouts} aria-label={tile.label} key={id} {...tag(id)}
          style={{ flexGrow: grow(item), '--clock-list-rows': Math.max(3, value.length) }}><h2>{heading || label}</h2>
          <div className={styles.payoutViewport}>
            {value.map((row, index) => <div className={styles.payoutRow} key={index}>
              <span>{tr(row.label)}</span><strong>{row.value}</strong>
            </div>)}
          </div>
        </section>;
      }
      if (tile.form === 'text') {
        const lines = typeof value === 'string' ? [value] : value.lines;
        const titled = typeof value !== 'string';
        return <section className={styles.note} aria-label={tile.label} key={id} {...tag(id)} style={{ flexGrow: grow(item) }}>
          {titled && <h2>{label}</h2>}
          <div className={styles.noteBody}>
            <div style={{ fontSize: fitLines(lines, titled ? 3 : 3.6) }}>
              {lines.map((line, index) => (index === 0 ? <strong key={index}>{line}</strong> : <span key={index}>{line}</span>))}
            </div>
          </div>
        </section>;
      }
      if (tile.form === 'image') return <section className={styles.media} aria-label={tile.label} key={id} {...tag(id)} style={{ flexGrow: grow(item) }}>
        <div className={styles.mediaBody}>{value.src ? <img src={value.src} alt={label} /> : <small>{label}</small>}</div>
      </section>;
      if (tile.form === 'sponsors') return <section className={styles.media} aria-label={tile.label} key={id} {...tag(id)} style={{ flexGrow: grow(item) }}>
        <ClockSponsors sponsors={value} label={tr('Sponsored By')} />
      </section>;
      const text = String(value);
      if (!custom) return <div className={styles.stat} key={id}><span>{label}</span><strong style={text.length > 9 ? { fontSize: `min(${32 / text.length}em, calc((100cqh - 2.28em) / 1.02))` } : undefined}>{text}</strong></div>;
      return <div className={styles.stat} key={id} {...tag(id)}>
        <span style={{ fontSize: `min(${fitEm(label, 1.9)}em, 28cqh)`, whiteSpace: 'nowrap' }}>{label}</span>
        <strong style={{ fontSize: `min(${fitEm(text, 5.65)}em, calc((100cqh - min(2.28em, 33.6cqh)) / 1.02))`, whiteSpace: 'nowrap' }}>{text}</strong>
      </div>;
    });
  };

  const left = rail('left'), right = rail('right');
  const showLeaders = zones.bottom.includes('chip_leaders') && allowed('chip_leaders');
  // The bottom strip can hold the room's notices or its own line instead of the chip leaders.
  const strip = !custom ? null : zones.bottom.map(id => {
    const tile = clockTile(id);
    if (!tile || id === 'chip_leaders' || !allowed(id)) return null;
    const value = tile.select(data, options(id));
    if (value === null || value === undefined) return null;
    const items = Array.isArray(value) ? value.map(String) : [String(value)];
    return <section className={styles.leaders} aria-label={tile.label} key={id} {...tag(id)}>
      {tile.form === 'ticker' && <h2><span>{tr('Announcements')}</span></h2>}
      <ContinuousClockTicker axis="x" count={items.length} viewportClass={`${styles.leaderViewport} ${tile.form === 'ticker' ? '' : styles.stripText}`} label={tile.label}>
        {items.map((item, i) => <span className={styles.leader} key={i}><strong>{item}</strong></span>)}
      </ContinuousClockTicker>
    </section>;
  }).filter(Boolean)[0] || null;
  // A rail with nothing to show gives its column back to the timer.
  const hasLeft = !custom || left.length > 0, hasRight = !custom || right.length > 0;
  const columns = custom ? { gridTemplateColumns: `${hasLeft ? '24.5% ' : ''}minmax(0, 1fr)${hasRight ? ' 26%' : ''}` } : undefined;
  return <>
    <div className={styles.main} data-clock-board="premium" data-clock-layout={custom ? 'custom' : undefined} style={columns}>
      {hasLeft && <aside className={styles.stats} aria-label="Tournament Statistics">
        {left}
      </aside>}
      <section className={styles.center} aria-label="Clock And Current Blinds">
        <div className={styles.timeFrame} data-clock-section="timer">
          <div className={styles.level}>{tr(`Level ${level}`)}</div>
          {status && <div className={styles.status}>{status}</div>}
          {statusDetail && <div data-clock-pause-reason="1" style={{ fontSize: '1.35cqw', fontWeight: 700, color: '#F2F7FF', letterSpacing: '0.04em', opacity: 0.92, marginTop: '0.15em', textAlign: 'center' }}>{statusDetail}</div>}
          <div className={styles.timerWindow} style={longTimer ? { fontSize: `${87.5 / timerText.length}cqw` } : undefined}>
            <div role="timer" aria-label="Tournament Countdown" className={styles.timer} style={longTimer ? { '--countdown-fit': `${100 / timerWidth}cqw` } : undefined} onClick={onTimerClick}>{countdown}</div>
          </div>
          {registration && <div className={styles.registration}>{registration}</div>}
          <div className={styles.progress} role="progressbar" aria-label="Level Progress" aria-valuenow={levelProgress}>
            <span style={{ width: `${levelProgress}%` }} />
          </div>
        </div>
        <div className={styles.blindsFrame} data-clock-section="blinds">
          <h2>{tr('Current Blinds')}</h2><strong className={styles.blinds} style={String(blinds).length > 11 ? { fontSize: `min(${68 / String(blinds).length}em, 38cqh)` } : undefined}>{blinds}</strong>
          {anteLabel && <div className={styles.ante}>{anteLabel}</div>}
          {zones.center.filter(allowed).map(id => (id === 'next_level'
            ? nextRound && <div className={styles.nextRound} key={id} {...tag(id)}>{nextRoundTitle && <h3>{nextRoundTitle}</h3>}{nextRound}</div>
            : id === 'chip_denominations' && denominations ? <Fragment key={id}>{denominations}</Fragment> : null))}
        </div>
      </section>
      {hasRight && <aside className={styles.right} aria-label="Tournament Payouts And Break">
        {right}
      </aside>}
    </div>
    {(showLeaders || strip || qr) && <div className={styles.bottom}>
      {showLeaders ? <section className={styles.leaders} aria-label="Top 10 Chip Leaders" {...tag('chip_leaders')}><h2><small>Top 10</small><span>{tr('Chip Leaders')}</span></h2>
        <ContinuousClockTicker axis="x" count={top10.length} viewportClass={styles.leaderViewport} label="Chip Leader List">
          {top10.length ? top10.map((p, i) => <span className={styles.leader} key={i}>
            <span>{i + 1}</span><strong>{p.name || 'Player'}</strong><b>{chips(p.chips)}</b>
          </span>) : <span className={styles.pending}>Awaiting Chip Counts</span>}
        </ContinuousClockTicker>
      </section> : strip || <span style={{ flex: 1 }} />}
      {qr && <div className={styles.qr} ref={qrPanel} data-clock-qr-panel>{qr}</div>}
    </div>}
  </>;
}

// One place for the sample board both editors and the gallery show.
// `scene` is a sample moment (CLOCK_SAMPLE_MOMENTS); `facts` adds what the room already has (its chosen image).
export function ClockSampleBoard({ displayOptions = {}, scene = 'level', facts }) {
  const sample = { ...clockSampleFacts(scene), ...facts };
  const onBreak = scene === 'break';
  const plain = scene === 'level' || onBreak;
  return <TournamentClockBoard countdown={onBreak ? '7:00' : '15:00'} status={onBreak ? 'BREAK' : undefined} level={sample.level}
    registration={sample.registrationOpen && !onBreak ? 'Registration Open' : undefined} totalEntries={sample.totalEntries} playersRemaining={sample.playersRemaining}
    averageStack={sample.averageStack} totalChips={sample.totalChips}
    blinds={sample.blindsText} ante={plain ? 'BBA 200' : undefined} nextRound={displayOptions.show_next_round === false ? null : '150 / 300 · BBA 300'} nextRoundTitle="Next Level" progress={onBreak ? 0 : 25}
    prizePool={sample.prizePool} payouts={sample.payouts} nextBreak={sample.nextBreak}
    showPrizePool={displayOptions.show_prize_pool !== false} showPayouts={displayOptions.show_payouts !== false}
    leaders={sample.leaders} layout={displayOptions.layout} facts={sample}
    denominations={displayOptions.show_chip_colors === true && Array.isArray(displayOptions.chip_denominations) && displayOptions.chip_denominations.length > 0
      ? <ClockChipDenominations chips={displayOptions.chip_denominations} /> : null} />;
}

// The chip key under the blinds. `label` falls back to the formatted value.
export function ClockChipDenominations({ chips: list, color = value => value }) {
  return <div style={{ display: 'flex', gap: 8, fontSize: '1cqw' }}>{list.map((ch, i) => <span key={i}><i style={{ display: 'inline-block', width: '.7em', height: '.7em', borderRadius: '50%', marginRight: 4, background: color(ch.color) }} />{ch.label || chips(ch.value)}</span>)}</div>;
}

export function ClockThemePreview({ theme, displayOptions = {}, venueName = 'Club Commander', venueLogo, venueFallbackLogo, scene = 'level', facts }) {
  return <div className={styles.preview} style={{ ...clockThemeStyle(theme), ...(displayOptions.background_image_url ? { backgroundImage: `url(${displayOptions.background_image_url})`, backgroundSize: 'cover' } : {}) }} role="group" aria-label="Clock Theme Preview">
    <ClockDisplayHeader venueName={venueName} title="Tournament Preview" logo={venueLogo} fallbackLogo={venueFallbackLogo} />
    <ClockSampleBoard displayOptions={displayOptions} scene={scene} facts={facts} />
    <div className={styles.previewFooter}>Dealer Rotation <span>Powered By Smarter Poker</span></div>
  </div>;
}
