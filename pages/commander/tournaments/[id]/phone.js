/**
 * Tournament Clock Phone View (Tournament Clock Builder, Phase 5, 2026-12-13)
 * /commander/tournaments/[id]/phone
 *
 * What the clock QR opens on a player's phone: level, time, blinds, next
 * level, players remaining, average stack, payouts and the room's own clock
 * tiles, in one column, updating live. No sign-in. Everything comes from the
 * public feeds read with no credential, so player names are the public alias.
 * Spanish follows the phone's language (or ?lang=es).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import { apiData } from '../../../../src/lib/commander/apiShape';
import { tvTranslate } from '../../../../src/lib/commander/tvBilingual';
import {
  formatPublicClock,
  layoutTileIds,
  liveRemaining,
  publicClockQuery,
  publicClockView,
} from '../../../../src/lib/commander/clockPublicView';
import { formatClockChips, formatClockMoney } from '../../../../src/lib/commander/clockLayout';
import styles from '../../../../styles/ClockPhone.module.css';

export const PHONE_POLL_MS = 10000;
const EVENT_POLL_MS = 60000;
const PAYOUTS_SHOWN = 9;
const PAGE_CSS = 'html, body { background: radial-gradient(ellipse at 50% -10%, #0b2a55 0%, #03070d 58%) fixed, #03070d !important; }';

export default function TournamentClockPhone() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const [view, setView] = useState(null);
  const [confirmedAt, setConfirmedAt] = useState(0);
  const [state, setState] = useState('loading');
  const [now, setNow] = useState(0);
  const [allPayouts, setAllPayouts] = useState(false);
  const [locale, setLocale] = useState('en');
  const eventRef = useRef(null);
  const tilesRef = useRef(null);
  const eventAtRef = useRef(0);

  useEffect(() => {
    const q = String(router.query.lang || '').toLowerCase();
    if (q === 'es' || q === 'en') { setLocale(q); return; }
    if (typeof navigator !== 'undefined' && /^es\b/i.test(navigator.language || '')) setLocale('es');
  }, [router.query.lang]);
  const tr = useCallback(text => tvTranslate(text, locale), [locale]);

  const load = useCallback(async (signal) => {
    if (!id) return;
    try {
      if (!eventRef.current || Date.now() - eventAtRef.current > EVENT_POLL_MS) {
        const evRes = await fetch(`/api/commander/tournaments/${encodeURIComponent(id)}`, { signal, credentials: 'omit' }).catch(() => null);
        const evJson = evRes ? await evRes.json().catch(() => null) : null;
        if (evJson?.success) { eventRef.current = apiData(evJson); eventAtRef.current = Date.now(); }
      }
      const query = publicClockQuery(tilesRef.current || []);
      const res = await fetch(`/api/commander/tournaments/${encodeURIComponent(id)}/clock?${query}`, { signal, credentials: 'omit', cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (signal?.aborted) return;
      if (res.status === 404) { setState('missing'); return; }
      if (!res.ok || !json?.success) { setState(s => (s === 'ready' ? 'stale' : 'error')); return; }
      const data = apiData(json);
      const next = publicClockView(eventRef.current, data, { nowMs: Number(data.server_now_ms) || Date.now() });
      // The room's tiles decide which extra records the next read asks for.
      const ids = layoutTileIds(next.layout);
      const firstLayout = tilesRef.current === null;
      tilesRef.current = ids;
      setView(next);
      setConfirmedAt(Date.now());
      setState('ready');
      if (firstLayout && publicClockQuery(ids) !== query) load(signal);
    } catch (err) {
      if (err?.name !== 'AbortError') setState(s => (s === 'ready' || s === 'stale' ? 'stale' : 'error'));
    }
  }, [id]);

  useEffect(() => {
    if (!id) return undefined;
    const controller = new AbortController();
    load(controller.signal);
    const timer = setInterval(() => load(controller.signal), PHONE_POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') load(controller.signal); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [id, load]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const remaining = view ? liveRemaining(view, confirmedAt, now) : null;
  const progress = useMemo(() => {
    const minutes = Number(view?.levelMinutes);
    if (!view || !minutes || remaining === null) return null;
    return Math.max(0, Math.min(100, 100 - (remaining / (minutes * 60)) * 100));
  }, [view, remaining]);

  const title = view?.tournament?.name || tr('Tournament');
  const payouts = view?.payouts || [];
  const shownPayouts = allPayouts ? payouts : payouts.slice(0, PAYOUTS_SHOWN);
  const placesPaid = payouts.length;

  return (
    <>
      <SEOHead title={`${title} - Live Clock`} description="Live Tournament Clock." noindex={true} />
      <InlineStyle css={PAGE_CSS} />
      <main className={styles.page} data-clock-phone lang={locale}>
        {state === 'loading' && !view && <p className={styles.notice} role="status">{tr('Loading Tournament')}</p>}
        {(state === 'missing' || (state === 'error' && !view)) && (
          <p className={styles.notice} role="alert">{state === 'missing' ? tr('Tournament Not Found') : tr('Reconnecting')}</p>
        )}
        {view && (
          <>
            <header className={styles.top}>
              <div className={styles.room}>
                {view.tournament.venueLogo ? <img src={view.tournament.venueLogo} alt="" className={styles.logo} /> : null}
                <span>{view.tournament.venueName || 'Club Commander'}</span>
              </div>
              <h1 className={styles.title}>{title}</h1>
              <div className={styles.statusRow}>
                <span className={styles.status} data-status={view.status}>{tr(view.status)}</span>
                {view.handForHand && <span className={styles.flag}>{tr('Hand For Hand')}</span>}
                <span className={styles.live} data-stale={state === 'stale' ? 'true' : 'false'}>
                  <i aria-hidden="true" />{state === 'stale' ? tr('Reconnecting') : tr('Live Updates')}
                </span>
              </div>
            </header>

            <section className={`${styles.frame} ${styles.hero}`} aria-label="Tournament Clock">
              <div className={styles.level}>{view.onBreak ? tr('Break') : view.level ? tr(`Level ${view.level}`) : tr('Tournament')}</div>
              {view.paused && <div className={styles.paused}>{tr('Clock Paused')}{view.pauseReason ? ` · ${view.pauseReason}` : ''}</div>}
              <div role="timer" aria-label="Time Remaining" className={styles.timer} data-phone-timer>{formatPublicClock(remaining)}</div>
              {progress !== null && <div className={styles.progress} aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>}
              {view.blinds && (
                <div className={styles.blindsBlock}>
                  <h2>{view.onBreak ? tr('Break') : tr('Current Blinds')}</h2>
                  {!view.onBreak && <strong data-phone-blinds>{view.blinds}</strong>}
                  {view.ante && <span>{view.ante.replace(/^BBA /, `${tr('Big Blind Ante')} `)}</span>}
                </div>
              )}
            </section>

            {view.nextLevel && (
              <section className={`${styles.frame} ${styles.next}`} aria-label="Next Level" data-phone-next>
                <h2>{tr('Next Level')}</h2>
                <strong>{view.nextLevel.title.startsWith('Next: Break') ? tr('Break') : view.nextLevel.blinds}</strong>
                {view.nextLevel.ante && <span>{view.nextLevel.ante}</span>}
                {view.nextLevel.minutes ? <small>{view.nextLevel.minutes} Min</small> : null}
              </section>
            )}

            <div className={styles.stats}>
              {view.playersRemaining !== null && (
                <section className={`${styles.frame} ${styles.stat}`} data-phone-stat="players_remaining">
                  <h2>{tr('Players Remaining')}</h2>
                  <strong>{formatClockChips(view.playersRemaining)}</strong>
                  {view.totalEntries ? <span>{formatClockChips(view.totalEntries)} {tr('Total Entries')}</span> : null}
                </section>
              )}
              {view.averageStack ? (
                <section className={`${styles.frame} ${styles.stat}`} data-phone-stat="average_stack">
                  <h2>{tr('Average Stack')}</h2>
                  <strong>{formatClockChips(view.averageStack)}</strong>
                  {view.averageBigBlinds ? <span>{view.averageBigBlinds} BB</span> : null}
                </section>
              ) : null}
              {view.prizePool ? (
                <section className={`${styles.frame} ${styles.stat}`} data-phone-stat="prize_pool">
                  <h2>{tr('Prize Pool')}</h2>
                  <strong>{formatClockMoney(view.prizePool)}</strong>
                </section>
              ) : null}
              {placesPaid ? (
                <section className={`${styles.frame} ${styles.stat}`} data-phone-stat="places_paid">
                  <h2>{tr('Places Paid')}</h2>
                  <strong>{formatClockChips(placesPaid)}</strong>
                </section>
              ) : null}
            </div>

            {payouts.length > 0 && (
              <section className={`${styles.frame} ${styles.list}`} aria-label="Payouts" data-phone-payouts>
                <h2>{tr('Payouts')}</h2>
                <ol>
                  {shownPayouts.map(p => (
                    <li key={p.place} data-next-payout={view.playersRemaining === p.place ? 'true' : undefined}>
                      <span>{ordinal(p.place)}</span><strong>{p.seat ? tr('Seat') : p.amount}</strong>
                    </li>
                  ))}
                </ol>
                {payouts.length > PAYOUTS_SHOWN && (
                  <button type="button" className={styles.more} onClick={() => setAllPayouts(v => !v)} aria-expanded={allPayouts}>
                    {allPayouts ? tr('Show Fewer Payouts') : `${tr('Show All Payouts')} (${payouts.length})`}
                  </button>
                )}
              </section>
            )}

            {view.tiles.map(tile => (
              <section key={tile.id} className={`${styles.frame} ${tile.form === 'stat' ? styles.row : styles.list}`} data-phone-tile={tile.id}>
                <h2>{tr(tile.label)}</h2>
                {tile.form === 'stat' && <strong>{tile.value}</strong>}
                {tile.form === 'text' && <div className={styles.text}>{tile.lines.map((line, i) => (i === 0 ? <strong key={i}>{line}</strong> : <span key={i}>{line}</span>))}</div>}
                {tile.form === 'list' && (
                  <ol>{tile.rows.map((row, i) => <li key={i}><span>{tr(row.label)}</span><strong>{row.value}</strong></li>)}</ol>
                )}
              </section>
            ))}

            <footer className={styles.footer}>Powered By Smarter.Poker</footer>
          </>
        )}
      </main>
    </>
  );
}

function ordinal(n) {
  const v = n % 100;
  return n + (['th', 'st', 'nd', 'rd'][(v - 20) % 10] || ['th', 'st', 'nd', 'rd'][v] || 'th');
}
