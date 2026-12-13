import { useEffect, useLayoutEffect, useRef } from 'react';
import ContinuousClockTicker from './ContinuousClockTicker';
import VenueBrandMark from './VenueBrandMark';
import styles from '../../../../styles/TournamentClockBoard.module.css';
import { DEFAULT_CLOCK_THEME } from '../../../lib/commander/clockDisplayDefaults';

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

// Presentation only: the owning clock supplies its confirmed time and amounts.
// Identical markup is used by the real TV and the saved-theme preview.
export default function TournamentClockBoard({ countdown, level, status, statusDetail, totalEntries, playersRemaining,
  averageStack, totalChips, blinds, ante, nextRound, nextRoundTitle, registration, progress = 0,
  prizePool, payouts = [], nextBreak, colorUp, leaders = [], qr, onTimerClick,
  showPrizePool = true, showPayouts = true, denominations, payoutPage = 0, tr = (s) => s }) {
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
  return <>
    <div className={styles.main} data-clock-board="premium">
      <aside className={styles.stats} aria-label="Tournament Statistics">
        {[['Total Entries', chips(totalEntries)], ['Players Remaining', chips(playersRemaining)], ['Average Stack', chips(averageStack)], ['Chips In Play', chips(totalChips)]].map(([label, value]) =>
          <div className={styles.stat} key={label}><span>{tr(label)}</span><strong style={value.length > 9 ? { fontSize: `min(${32 / value.length}em, calc((100cqh - 2.28em) / 1.02))` } : undefined}>{value}</strong></div>)}
      </aside>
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
          {nextRound && <div className={styles.nextRound}>{nextRoundTitle && <h3>{nextRoundTitle}</h3>}{nextRound}</div>}
          {denominations}
        </div>
      </section>
      <aside className={styles.right} aria-label="Tournament Payouts And Break">
        {showPrizePool && <div className={`${styles.compact} ${styles.prizePool}`}>
          <span>{tr('Prize Pool')}</span>
          <strong style={prizeAmount.length > 12 ? { fontSize: `min(2.45cqw, ${36 / prizeAmount.length}cqw)` } : undefined}>{prizeAmount}</strong>
        </div>}
        {showPayouts && <section className={styles.payouts} aria-label="Remaining Payouts"><h2>{tr('Payouts')}</h2>
          <ContinuousClockTicker axis="y" count={payouts.length} manual={payoutPage} viewportClass={styles.payoutViewport} label="Payout List">
            {payouts.length ? payouts.map((p, index) => <div className={styles.payoutRow} key={p.place || index}>
              <span>{ordinal(p.place || index + 1)}</span><strong>{money(p.amount)}</strong>
            </div>) : <p className={styles.pending}>Payouts TBD</p>}
          </ContinuousClockTicker>
        </section>}
        <div className={styles.compact}><span>{tr('Next Break')}</span><strong>{nextBreak || '--:--'}</strong>{colorUp && <small>{colorUp}</small>}</div>
      </aside>
    </div>
    <div className={styles.bottom}>
      <section className={styles.leaders} aria-label="Top 10 Chip Leaders"><h2><small>Top 10</small><span>{tr('Chip Leaders')}</span></h2>
        <ContinuousClockTicker axis="x" count={top10.length} viewportClass={styles.leaderViewport} label="Chip Leader List">
          {top10.length ? top10.map((p, i) => <span className={styles.leader} key={i}>
            <span>{i + 1}</span><strong>{p.name || 'Player'}</strong><b>{chips(p.chips)}</b>
          </span>) : <span className={styles.pending}>Awaiting Chip Counts</span>}
        </ContinuousClockTicker>
      </section>
      {qr && <div className={styles.qr} ref={qrPanel} data-clock-qr-panel>{qr}</div>}
    </div>
  </>;
}

export function ClockThemePreview({ theme, displayOptions = {}, venueName = 'Club Commander', venueLogo, venueFallbackLogo }) {
  return <div className={styles.preview} style={{ ...clockThemeStyle(theme), ...(displayOptions.background_image_url ? { backgroundImage: `url(${displayOptions.background_image_url})`, backgroundSize: 'cover' } : {}) }} role="group" aria-label="Clock Theme Preview">
    <ClockDisplayHeader venueName={venueName} title="Tournament Preview" logo={venueLogo} fallbackLogo={venueFallbackLogo} />
    <TournamentClockBoard countdown="15:00" level={1} registration="Registration Open" totalEntries={128} playersRemaining={64} averageStack={30000} totalChips={1920000}
      blinds="100 / 200" ante="BBA 200" nextRound={displayOptions.show_next_round === false ? null : '150 / 300 · BBA 300'} nextRoundTitle="Next Level" progress={25}
      prizePool={5000} payouts={[{place:1,amount:2500},{place:2,amount:1500},{place:3,amount:1000}]} nextBreak="60:00"
      showPrizePool={displayOptions.show_prize_pool !== false} showPayouts={displayOptions.show_payouts !== false}
      leaders={[{name:'Sample Player',chips:45000},{name:'Next Player',chips:40000}]} />
    <div className={styles.previewFooter}>Dealer Rotation <span>Powered By Smarter Poker</span></div>
  </div>;
}
