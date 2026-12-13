import { useEffect, useRef, useState } from 'react';
import { Spade } from 'lucide-react';
import styles from '../../../../styles/TournamentClockBoard.module.css';

export const DEFAULT_CLOCK_THEME = { background: '#0D192E', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' };

export function clockThemeStyle(theme = {}) {
  return { '--clock-bg': theme.background || DEFAULT_CLOCK_THEME.background,
    '--clock-text': theme.text || DEFAULT_CLOCK_THEME.text,
    '--clock-accent': theme.accent || DEFAULT_CLOCK_THEME.accent,
    '--clock-blinds': theme.blinds || DEFAULT_CLOCK_THEME.blinds,
    '--clock-header': theme.headerBg || DEFAULT_CLOCK_THEME.headerBg };
}

export function ClockDisplayHeader({ venueName, title, logo, tr = (s) => s, bilingualBadge = '', bilingualMode = 'off' }) {
  return <header className={styles.header}>
    <div className={styles.identity}>{logo ? <img src={logo} alt="Venue Logo" /> : <Spade aria-hidden="true" />}<span>{venueName || 'Club Commander'}</span></div>
    <div role="heading" aria-level={2} className={styles.eventTitle}>{title || tr('Tournament')}</div>
    <span className={styles.screenLabel}>
      {tr('Tournament Clock')}
      {bilingualBadge ? <strong data-tv-bilingual-badge={bilingualMode} style={{ marginLeft: 10, padding: '2px 8px', borderRadius: 999, border: '1px solid #445E77', fontSize: '0.8em' }}>{bilingualBadge}</strong> : null}
    </span>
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
export default function TournamentClockBoard({ countdown, level, status, totalEntries, playersRemaining,
  averageStack, totalChips, blinds, ante, nextRound, registration, progress = 0,
  prizePool, payouts = [], nextBreak, colorUp, leaders = [], qr, onTimerClick,
  showPrizePool = true, showPayouts = true, denominations, payoutPage = 0, tr = (s) => s }) {
  const viewport = useRef(null), content = useRef(null);
  const [scrollPayouts, setScrollPayouts] = useState(false);
  useEffect(() => {
    const measure = () => setScrollPayouts(Boolean(viewport.current && content.current && content.current.scrollHeight > viewport.current.clientHeight + 1));
    measure();
    const observer = new ResizeObserver(measure);
    if (viewport.current) observer.observe(viewport.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [payouts, showPayouts]);
  useEffect(() => {
    if (!viewport.current || !content.current) return;
    const row = content.current.firstElementChild;
    viewport.current.scrollTop = payoutPage * 6 * (row?.offsetHeight || 0);
  }, [payoutPage]);
  const top10 = leaders.slice(0, 10);
  const payoutList = duplicate => <div className={styles.payoutList} ref={duplicate ? undefined : content} aria-hidden={duplicate || undefined}>
    {payouts.map((p, index) => <div className={styles.payoutRow} key={index}><span>{ordinal(p.place || index + 1)}</span><strong>{money(p.amount)}</strong></div>)}
  </div>;
  return <>
    <div className={styles.main} data-clock-board="premium">
      <aside className={styles.stats} aria-label="Tournament Statistics">
        {[['Total Entries', chips(totalEntries)], ['Players Remaining', chips(playersRemaining)], ['Average Stack', chips(averageStack)], ['Chips In Play', chips(totalChips)]].map(([label, value]) =>
          <div className={styles.stat} key={label}><span>{tr(label)}</span><strong style={value.length > 9 ? { fontSize: `${32 / value.length}cqw` } : undefined}>{value}</strong></div>)}
      </aside>
      <section className={styles.center} aria-label="Clock And Current Blinds">
        <div className={styles.timeFrame} data-clock-section="timer">
          <div className={styles.level}>{tr(`Level ${level}`)}</div>
          {status && <div className={styles.status}>{status}</div>}
          <div role="timer" aria-label="Tournament Countdown" className={styles.timer} style={String(countdown).length > 5 ? { fontSize: `${73 / String(countdown).length}cqw` } : undefined} onClick={onTimerClick}>{countdown}</div>
          {registration && <div className={styles.registration}>{registration}</div>}
          <div className={styles.progress} aria-label="Level Progress"><span style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} /></div>
        </div>
        <div className={styles.blindsFrame} data-clock-section="blinds">
          <h2>{tr('Current Blinds')}</h2><strong className={styles.blinds} style={String(blinds).length > 11 ? { fontSize: `${58 / String(blinds).length}cqw` } : undefined}>{blinds}</strong>
          {ante && <div className={styles.ante}>{ante}</div>}
          {nextRound && <div className={styles.nextRound}>{nextRound}</div>}
          {denominations}
        </div>
      </section>
      <aside className={styles.right} aria-label="Tournament Payouts And Break">
        {showPrizePool && <div className={styles.compact}><span>{tr('Prize Pool')}</span><strong>{money(prizePool)}</strong></div>}
        {showPayouts && <section className={styles.payouts} aria-label="Remaining Payouts"><h2>{tr('Payouts')}</h2>
          <div className={styles.payoutViewport} ref={viewport} tabIndex={0} aria-label="Payout List">
            <div className={scrollPayouts && !payoutPage ? styles.payoutScroll : undefined} data-scrolling={scrollPayouts && !payoutPage} style={{ '--payout-duration': `${Math.max(20, payouts.length * 3)}s` }}>
              {payouts.length ? payoutList(false) : <p className={styles.pending}>Payouts TBD</p>}
              {scrollPayouts && !payoutPage && payoutList(true)}
            </div>
          </div>
        </section>}
        <div className={styles.compact}><span>{tr('Next Break')}</span><strong>{nextBreak || '--:--'}</strong>{colorUp && <small>{colorUp}</small>}</div>
      </aside>
    </div>
    <div className={styles.bottom}>
      <section className={styles.leaders} aria-label="Top 10 Chip Leaders"><h2>{tr('Chip Leaders')} <small>Top 10</small></h2>
        <div className={styles.leaderViewport} tabIndex={0} aria-label="Chip Leader List">
          {top10.length ? <div className={styles.leaderScroll}>{[false, true].map(duplicate => <div className={styles.leaderGroup} key={String(duplicate)} aria-hidden={duplicate || undefined}>
            {top10.map((p, i) => <span className={styles.leader} key={i}><span>{i + 1}</span><strong>{p.name || 'Player'}</strong><b>{chips(p.chips)}</b></span>)}
          </div>)}</div> : <span className={styles.pending}>Awaiting Chip Counts</span>}
        </div>
      </section>
      {qr && <div className={styles.qr}>{qr}</div>}
    </div>
  </>;
}

export function ClockThemePreview({ theme, displayOptions = {}, venueName = 'Club Commander' }) {
  return <div className={styles.preview} style={{ ...clockThemeStyle(theme), ...(displayOptions.background_image_url ? { backgroundImage: `url(${displayOptions.background_image_url})`, backgroundSize: 'cover' } : {}) }} aria-label="Clock Theme Preview">
    <ClockDisplayHeader venueName={venueName} title="Tournament Preview" logo={displayOptions.logo_url} />
    <TournamentClockBoard countdown="15:00" level={1} registration="Registration Open" totalEntries={128} playersRemaining={64} averageStack={30000} totalChips={1920000}
      blinds="100 / 200" ante="BBA 200" nextRound={displayOptions.show_next_round === false ? null : 'Next Level 150 / 300 · BBA 300'} progress={25}
      prizePool={5000} payouts={[{place:1,amount:2500},{place:2,amount:1500},{place:3,amount:1000}]} nextBreak="60:00"
      showPrizePool={displayOptions.show_prize_pool !== false} showPayouts={displayOptions.show_payouts !== false}
      leaders={[{name:'Sample Player',chips:45000},{name:'Next Player',chips:40000}]} />
    <div className={styles.previewFooter}>Dealer Rotation <span>Powered By Smarter.Poker</span></div>
  </div>;
}
