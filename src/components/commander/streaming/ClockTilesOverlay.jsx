/**
 * Clock tiles stream overlay (Tournament Clock Builder, Phase 5, 2026-12-13).
 * /commander/displays/stream-overlay?mode=clock&tournamentId=...&position=lower_third|top_bar|corner
 *   &corner=top_right|top_left|bottom_right|bottom_left&preset=<preset id>&tiles=a,b,c&bg=transparent|chroma&lang=es
 *
 * The clock's level, time and blinds plus the room's chosen tiles, drawn with
 * the clock's bevelled frames on a transparent (or chroma) 1920 x 1080 stage
 * for an OBS or vMix browser source. The stage scales to whatever size the
 * source is. Data comes only from the public feeds, read with no credential,
 * so player names are the public alias.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../seo/SEOHead';
import InlineStyle from '../shared/InlineStyle';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { tvTranslate } from '../../../lib/commander/tvBilingual';
import { pickOverlayTournament } from '../../../lib/commander/streamSettings';
import { clampStreamDelaySeconds, createStreamDelayBuffer } from '../../../lib/commander/streamDelayBuffer';
import {
  OVERLAY_SAFE,
  formatPublicClock,
  layoutTileIds,
  liveRemaining,
  overlayCards,
  parseOverlayOptions,
  publicClockQuery,
  publicClockView,
} from '../../../lib/commander/clockPublicView';
import styles from '../../../../styles/ClockOverlay.module.css';

export const OVERLAY_POLL_MS = 5000;
// The largest type that fits the card's width: a card is a size container, and a bold
// tabular character is about 0.62em wide (0.7em for upper-case labels with tracking).
const fitText = (text, maxPx, perChar = 0.62) => ({ fontSize: `min(${maxPx}px, ${(100 / Math.max(1, String(text || '').length * perChar)).toFixed(2)}cqw)` });
const first = v => (Array.isArray(v) ? v[0] : v) || '';

// In a corner row the label sits beside the value: the value gets what the label leaves (an 18px tracked capital is about 14px).
const cornerFit = (label, value) => ({ fontSize: `max(20px, min(44px, calc((100cqw - ${String(label || '').length * 14 + 64}px) / ${(Math.max(1, String(value || '').length) * 0.62).toFixed(2)})))` });

export default function ClockTilesOverlay() {
  const router = useRouter();
  const options = useMemo(() => parseOverlayOptions(router.query), [router.query]);
  const queryTournament = String(first(router.query.tournamentId || router.query.tournament_id)).trim();
  const queryVenue = String(first(router.query.venueId || router.query.venue_id || router.query.venue)).trim();
  const chroma = String(first(router.query.bg)).toLowerCase() === 'chroma';
  const locale = String(first(router.query.lang)).toLowerCase() === 'es' ? 'es' : 'en';
  const delaySec = clampStreamDelaySeconds(first(router.query.delay_sec || router.query.delaySec));
  const tr = useCallback(text => tvTranslate(text, locale), [locale]);

  const [tournamentId, setTournamentId] = useState('');
  const [view, setView] = useState(null);
  const [confirmedAt, setConfirmedAt] = useState(0);
  const [bufferingSecondsLeft, setBufferingSecondsLeft] = useState(0);
  const [now, setNow] = useState(0);
  const [scale, setScale] = useState(1);
  const [error, setError] = useState('');
  const eventRef = useRef(null);
  const tilesRef = useRef(null);
  const delayBufferRef = useRef(createStreamDelayBuffer(0));
  const appliedAnchorRef = useRef(0);

  useEffect(() => {
    delayBufferRef.current = createStreamDelayBuffer(delaySec);
    appliedAnchorRef.current = 0;
    setView(null);
    setConfirmedAt(0);
    setBufferingSecondsLeft(delaySec);
  }, [delaySec, tournamentId]);

  // The tournament named in the URL, else the room's live one.
  useEffect(() => {
    if (!router.isReady) return undefined;
    if (queryTournament) { setTournamentId(queryTournament); return undefined; }
    if (!queryVenue) { setError('Add A Tournament ID To The Overlay URL'); return undefined; }
    const controller = new AbortController();
    fetch(`/api/commander/public/embed-feed?venue_id=${encodeURIComponent(queryVenue)}`, { signal: controller.signal, credentials: 'omit' })
      .then(r => r.json().catch(() => null))
      .then(json => {
        const active = pickOverlayTournament(asArray(apiData(json).tournaments));
        if (active?.id) setTournamentId(String(active.id)); else setError('No Live Tournament');
      })
      .catch(err => { if (err?.name !== 'AbortError') setError('Reconnecting'); });
    return () => controller.abort();
  }, [router.isReady, queryTournament, queryVenue]);

  const load = useCallback(async (signal) => {
    if (!tournamentId) return;
    try {
      if (!eventRef.current) {
        const ev = await fetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}`, { signal, credentials: 'omit' }).then(r => r.json()).catch(() => null);
        if (ev?.success) eventRef.current = apiData(ev);
      }
      const wanted = options.tiles.length ? options.tiles : (tilesRef.current || []);
      const query = publicClockQuery(wanted, { presetId: options.presetId });
      const res = await fetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/clock?${query}`, { signal, credentials: 'omit', cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (signal?.aborted) return;
      if (!res.ok || !json?.success) { setError(res.status === 404 ? 'Tournament Not Found' : 'Reconnecting'); return; }
      const data = apiData(json);
      const next = publicClockView(eventRef.current, data, { nowMs: Number(data.server_now_ms) || Date.now(), tileIds: options.tiles.length ? options.tiles : null });
      const placed = layoutTileIds(next.layout);
      const firstRead = tilesRef.current === null;
      tilesRef.current = placed;
      const capturedAt = Date.now();
      delayBufferRef.current.push({ view: next, confirmedAt: capturedAt }, capturedAt);
      if (delaySec <= 0) {
        appliedAnchorRef.current = capturedAt;
        setView(next);
        setConfirmedAt(capturedAt);
        setBufferingSecondsLeft(0);
      } else {
        const delayed = delayBufferRef.current.readState(capturedAt);
        setBufferingSecondsLeft(delayed.bufferingSecondsLeft || 0);
        if (delayed.snapshot && delayed.snapshot.confirmedAt !== appliedAnchorRef.current) {
          appliedAnchorRef.current = delayed.snapshot.confirmedAt;
          setView(delayed.snapshot.view);
          setConfirmedAt(delayed.snapshot.confirmedAt);
        }
      }
      setError('');
      if (firstRead && !options.tiles.length && publicClockQuery(placed, { presetId: options.presetId }) !== query) load(signal);
    } catch (err) {
      if (err?.name !== 'AbortError') setError('Reconnecting');
    }
  }, [tournamentId, options.tiles, options.presetId, delaySec]);

  useEffect(() => {
    if (!tournamentId) return undefined;
    const controller = new AbortController();
    load(controller.signal);
    const timer = setInterval(() => load(controller.signal), OVERLAY_POLL_MS);
    return () => { controller.abort(); clearInterval(timer); };
  }, [tournamentId, load]);

  useEffect(() => {
    const timer = setInterval(() => {
      const tickNow = Date.now();
      setNow(tickNow);
      if (delaySec > 0) {
        const delayed = delayBufferRef.current.readState(tickNow);
        setBufferingSecondsLeft(delayed.bufferingSecondsLeft || 0);
        if (delayed.snapshot && delayed.snapshot.confirmedAt !== appliedAnchorRef.current) {
          appliedAnchorRef.current = delayed.snapshot.confirmedAt;
          setView(delayed.snapshot.view);
          setConfirmedAt(delayed.snapshot.confirmedAt);
        }
      }
    }, 250);
    return () => clearInterval(timer);
  }, [delaySec]);

  // One 1920 x 1080 stage, scaled to the browser source.
  useEffect(() => {
    const fit = () => setScale(Math.min(window.innerWidth / OVERLAY_SAFE.width, window.innerHeight / OVERLAY_SAFE.height) || 1);
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const virtualNow = delaySec > 0 ? Math.max(0, now - delaySec * 1000) : now;
  const remaining = view ? liveRemaining(view, confirmedAt, virtualNow) : null;
  const cards = view ? overlayCards(view, { tiles: options.tiles, position: options.position, layout: options.tiles.length ? null : view.layout }) : [];
  const accent = /^#[0-9a-f]{6}$/i.test(String(view?.theme?.accent || '')) ? view.theme.accent : '#1054AE';
  const css = `html, body, #__next { background: ${chroma ? '#0000FF' : 'transparent'} !important; margin: 0 !important; padding: 0 !important; overflow: hidden !important; }
body.cmd-sd::before, body.cmd-sd::after { display: none !important; }`;

  const clockCard = view && (
    <div className={`${styles.card} ${styles.clock}`} data-overlay-card="clock">
      <span className={styles.level}>{view.onBreak ? tr('Break') : view.level ? tr(`Level ${view.level}`) : tr('Tournament')}</span>
      <strong className={styles.timer} role="timer" aria-label="Tournament Countdown">{formatPublicClock(remaining)}</strong>
      {view.paused && <span className={styles.paused}>{tr('Clock Paused')}{view.pauseReason ? ` · ${view.pauseReason}` : ''}</span>}
    </div>
  );
  const blindsCard = view && (
    <div className={`${styles.card} ${styles.blinds}`} data-overlay-card="blinds">
      <span className={styles.label} style={fitText(view.onBreak ? tr('Break') : tr('Current Blinds'), 18, 0.74)}>{view.onBreak ? tr('Break') : tr('Current Blinds')}</span>
      <strong className={styles.value} style={fitText(view.onBreak ? (view.nextLevel?.blinds || '--') : (view.blinds || '--'), 56)}>{view.onBreak ? (view.nextLevel?.blinds || '--') : (view.blinds || '--')}</strong>
      {!view.onBreak && view.ante && <span className={styles.detail}>{view.ante}</span>}
    </div>
  );

  return (
    <>
      <SEOHead title="Commander - Clock Stream Overlay" description="Transparent Tournament Clock Overlay For OBS And vMix." noindex={true} />
      <InlineStyle css={css} />
      <main aria-label="Tournament Clock Stream Overlay" className={styles.viewport} style={{ background: chroma ? '#0000FF' : 'transparent' }}>
        <div
          className={styles.stage}
          data-clock-overlay
          data-overlay-position={options.position}
          data-overlay-corner={options.position === 'corner' ? options.corner : undefined}
          style={{ transform: `scale(${scale})`, '--overlay-accent': accent }}
        >
          {view ? (
            <section className={`${styles.group} ${styles[options.position]} ${options.position === 'corner' ? styles[options.corner] : ''}`} aria-label="Tournament Clock Overlay">
              <header className={styles.event}>
                <span className={styles.eventName}>{view.tournament.name}</span>
                <span className={styles.badge} data-status={view.status}>{tr(view.status)}</span>
                {view.paused && view.pauseReason && <span className={styles.badge} data-testid="overlay-pause-reason">{view.pauseReason}</span>}
                {view.handForHand && <span className={`${styles.badge} ${styles.h4h}`}>{tr('Hand For Hand')}</span>}
                {view.finalHands?.active && (
                  <span className={`${styles.badge} ${styles.h4h}`} data-testid="overlay-final-hands">
                    {`Final ${view.finalHands.total} Hands · Hand ${view.finalHands.current} Of ${view.finalHands.total}`}
                  </span>
                )}
                {delaySec > 0 && (
                  <span className={styles.badge} data-testid="overlay-delay-badge">
                    {delaySec >= 60 && delaySec % 60 === 0 ? `${delaySec / 60}m Delay` : `${delaySec}s Delay`}
                  </span>
                )}
                {error && <span className={`${styles.badge} ${styles.stale}`}>{tr(error)}</span>}
              </header>
              <div className={styles.row}>
                {clockCard}
                {blindsCard}
                {cards.map(card => (
                  <div key={card.id} className={`${styles.card} ${card.form === 'list' ? styles.listCard : ''}`} data-overlay-card={card.id}>
                    <span className={styles.label} style={options.position === 'corner' && card.form !== 'list' ? undefined : fitText(tr(card.label), 18, 0.74)}>{tr(card.label)}</span>
                    {card.form === 'stat' && <strong className={styles.value} style={options.position === 'corner' ? cornerFit(tr(card.label), card.value) : fitText(card.value, 48)}>{card.value}</strong>}
                    {card.form === 'stat' && card.detail && <span className={styles.detail}>{card.detail}</span>}
                    {card.form === 'text' && <strong className={styles.text}>{card.lines.join(' · ')}</strong>}
                    {card.form === 'list' && (
                      <ol className={styles.rows}>{card.rows.map((row, i) => <li key={i}><span>{tr(row.label)}</span><b>{row.value}</b></li>)}</ol>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ) : (
            error
              ? <p className={styles.waiting} role="status">{tr(error)}</p>
              : (delaySec > 0 && bufferingSecondsLeft > 0
                ? <p className={styles.waiting} role="status" data-testid="overlay-delay-buffering">{`${tr('Buffering Stream Delay')} (${formatPublicClock(bufferingSecondsLeft)})`}</p>
                : null)
          )}
        </div>
      </main>
    </>
  );
}
