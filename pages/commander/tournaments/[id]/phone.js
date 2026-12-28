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
import { Bell, BellRing, X } from 'lucide-react';
import SEOHead from '../../../../src/components/seo/SEOHead';
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import { SatinButton } from '../../../../src/components/commander/shared/Satin';
import { apiData } from '../../../../src/lib/commander/apiShape';
import soundEngine from '../../../../src/lib/commander/soundEngine';
import { tvTranslate } from '../../../../src/lib/commander/tvBilingual';
import {
  formatPublicClock,
  layoutTileIds,
  livePauseEtaSeconds,
  liveRemaining,
  publicClockQuery,
  publicClockView,
} from '../../../../src/lib/commander/clockPublicView';
import { registerBreakAlert } from '../../../../src/lib/commander/breakAlertClient';
import { browserPushSubscription } from '../../../../src/lib/commander/webPushClient';
import { formatClockChips, formatClockMoney } from '../../../../src/lib/commander/clockLayout';
import styles from '../../../../styles/ClockPhone.module.css';

export const PHONE_POLL_MS = 10000;
const EVENT_POLL_MS = 60000;
const PAYOUTS_SHOWN = 9;
const PAGE_CSS = 'html, body { background: radial-gradient(ellipse at 50% -10%, #0b2a55 0%, #03070d 58%) fixed, #03070d !important; }';

const DINNER_BREAK_PRESET_ITEMS = Object.freeze([
  Object.freeze({ id: 'chicken_plate', name: 'Grilled Chicken Plate', price_cents: 1400 }),
  Object.freeze({ id: 'club_burger', name: 'Club Burger & Fries', price_cents: 1300 }),
  Object.freeze({ id: 'caesar_wrap', name: 'Caesar Salad Wrap', price_cents: 1100 }),
  Object.freeze({ id: 'snack_pack', name: 'Protein Box & Water', price_cents: 800 }),
]);

function readStoredPlayerJwt() {
  if (typeof window === 'undefined' || !window.localStorage) return '';
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && /^sb-.*-auth-token$/i.test(key)) {
        const parsed = JSON.parse(window.localStorage.getItem(key) || 'null');
        const token = parsed?.access_token || parsed?.currentSession?.access_token || '';
        if (typeof token === 'string' && token.length > 40) return token;
      }
    }
  } catch {
    /* storage blocked */
  }
  return '';
}

const PHONE_ES_OVERRIDES = Object.freeze({
  'blinds': 'Ciegas',
  'ante': 'Ante',
  'resume alert': 'Alerta De Reanudacion',
  'alert me before resume': 'Avisarme Antes De Reanudar',
  'alerts on': 'Alertas Activas',
  'this phone could not be registered for alerts': 'No Se Pudo Registrar Este Telefono Para Las Alertas',
  'this phone will get the alert even if you close this page': 'Este Telefono Recibira La Alerta Aunque Cierre Esta Pagina',
  'keep this page open to get the alert': 'Mantenga Esta Pagina Abierta Para Recibir La Alerta',
  'resumes in': 'Reanuda En',
  'awaiting td resume': 'Esperando Al Director',
  'dismiss': 'Cerrar',
  'play has resumed': 'El Juego Se Ha Reanudado',
  'one minute until play resumes': 'Un Minuto Para Reanudar',
  'two minutes until play resumes': 'Dos Minutos Para Reanudar',
  'please return to your seat': 'Por Favor Regrese A Su Asiento',
  'play resumes soon': 'El Juego Reanuda Pronto',
});

function translatePhoneLabel(text, locale) {
  if (locale !== 'es' || !text) return text;
  const translated = tvTranslate(text, 'es');
  if (translated && translated !== text) return translated;
  const key = String(text).trim().toLowerCase();
  if (PHONE_ES_OVERRIDES[key]) return PHONE_ES_OVERRIDES[key];
  if (/^level\s+\d+$/i.test(key)) return text.replace(/^level/i, 'Nivel');
  return text;
}

function playPhoneGentleChime() {
  if (typeof window === 'undefined') return;
  try {
    soundEngine?.playToneSequence?.([
      { freq: 587.33, duration: 0.18, volume: 0.14, type: 'sine', delay: 0 },
      { freq: 880, duration: 0.28, volume: 0.14, type: 'sine', delay: 0.16 },
    ]);
  } catch { /* audio unavailable */ }
}

export default function TournamentClockPhone() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const [view, setView] = useState(null);
  const [confirmedAt, setConfirmedAt] = useState(0);
  const [endTimestampMs, setEndTimestampMs] = useState(null);
  const [etaEndTimestampMs, setEtaEndTimestampMs] = useState(null);
  const [state, setState] = useState('loading');
  const [now, setNow] = useState(0);
  const [allPayouts, setAllPayouts] = useState(false);
  const [locale, setLocale] = useState('en');
  const [alertsOn, setAlertsOn] = useState(false);
  const [pushOn, setPushOn] = useState(false); // the server sends it, so the page may be closed
  const [resumeBanner, setResumeBanner] = useState(null);
  const [registerFailed, setRegisterFailed] = useState(false);
  const [colorUpDetails, setColorUpDetails] = useState(null);
  const [dinnerOpen, setDinnerOpen] = useState(false);
  const [dinnerItemId, setDinnerItemId] = useState(DINNER_BREAK_PRESET_ITEMS[0].id);
  const [dinnerTable, setDinnerTable] = useState('');
  const [dinnerSeat, setDinnerSeat] = useState('');
  const [dinnerPayMethod, setDinnerPayMethod] = useState('comps');
  const [dinnerBusy, setDinnerBusy] = useState(false);
  const [dinnerReceipt, setDinnerReceipt] = useState(null);
  const [dinnerError, setDinnerError] = useState('');
  const eventRef = useRef(null);
  const tilesRef = useRef(null);
  const eventAtRef = useRef(0);
  const firedAlertsRef = useRef(new Set());
  const prevCycleRef = useRef({ held: false, key: '' });

  useEffect(() => {
    if (!id || typeof window === 'undefined') return;
    let saved = false;
    try { saved = window.localStorage.getItem(`commander_phone_alert_${id}`) === '1'; } catch { /* storage blocked */ }
    setAlertsOn(saved);
    // Permission was given last time: say whether the page may be closed, without asking again.
    if (saved) browserPushSubscription().then((subscription) => setPushOn(Boolean(subscription))).catch(() => {});
  }, [id]);

  useEffect(() => {
    const q = String(router.query.lang || '').toLowerCase();
    if (q === 'es' || q === 'en') { setLocale(q); return; }
    if (typeof navigator !== 'undefined' && /^es\b/i.test(navigator.language || '')) setLocale('es');
  }, [router.query.lang]);
  const tr = useCallback(text => translatePhoneLabel(text, locale), [locale]);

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
      setColorUpDetails(data?.colorUpDetails || data?.color_up_details || data?.clock?.colorUpDetails || null);
      const next = publicClockView(eventRef.current, data, { nowMs: Number(data.server_now_ms) || Date.now() });
      // The room's tiles decide which extra records the next read asks for.
      const ids = layoutTileIds(next.layout);
      const firstLayout = tilesRef.current === null;
      tilesRef.current = ids;
      const confirmedNowMs = Date.now();
      const baseSec = Number(next?.seconds ?? next?.remainingSeconds ?? next?.timeRemaining);
      const isTicking = Boolean(next?.running ?? next?.isRunning) && !next?.paused && !next?.isPaused;
      setView(next);
      setConfirmedAt(confirmedNowMs);
      setNow(confirmedNowMs);
      setEndTimestampMs(
        isTicking && Number.isFinite(baseSec) && baseSec >= 0
          ? confirmedNowMs + Math.round(baseSec * 1000)
          : null
      );
      const baseEtaSec = Number(next?.pauseEtaSeconds ?? next?.estimatedResumeSecondsLeft);
      setEtaEndTimestampMs(
        Number.isFinite(baseEtaSec) && baseEtaSec >= 0
          ? confirmedNowMs + Math.round(baseEtaSec * 1000)
          : null
      );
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
    const syncWallClock = () => setNow(Date.now());
    const timer = setInterval(syncWallClock, 1000);
    const onResume = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        syncWallClock();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onResume);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', syncWallClock);
      window.addEventListener('pageshow', syncWallClock);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onResume);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', syncWallClock);
        window.removeEventListener('pageshow', syncWallClock);
      }
    };
  }, []);

  // L-06: Derive live countdown directly from wall-clock endTimestampMs - Date.now() so backgrounded mobile tabs NEVER drift
  const wallClockNow = now || Date.now();
  const remaining = view
    ? (endTimestampMs !== null
        ? Math.max(0, Math.floor((endTimestampMs - wallClockNow) / 1000))
        : liveRemaining(view, confirmedAt, wallClockNow))
    : null;
  const etaRemaining = view
    ? (etaEndTimestampMs !== null
        ? Math.max(0, Math.floor((etaEndTimestampMs - wallClockNow) / 1000))
        : livePauseEtaSeconds(view, confirmedAt, wallClockNow))
    : null;
  const progress = useMemo(() => {
    const minutes = Number(view?.levelMinutes);
    if (!view || !minutes || remaining === null) return null;
    return Math.max(0, Math.min(100, 100 - (remaining / (minutes * 60)) * 100));
  }, [view, remaining]);

  const toggleResumeAlerts = useCallback(async () => {
    const next = !alertsOn;
    setAlertsOn(next);
    if (typeof window !== 'undefined' && id) {
      try {
        if (next) window.localStorage.setItem(`commander_phone_alert_${id}`, '1');
        else window.localStorage.removeItem(`commander_phone_alert_${id}`);
      } catch { /* storage blocked */ }
    }
    setRegisterFailed(false);
    setPushOn(false);
    if (next) {
      if (typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function' && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch { /* ignore */ }
      }
      playPhoneGentleChime();
      if (id) {
        const subscription = await browserPushSubscription().catch(() => null);
        const registered = await registerBreakAlert({ tournamentId: id, subscription, locale });
        setRegisterFailed(!registered);
        setPushOn(Boolean(subscription && registered));
      }
    } else {
      setResumeBanner(null);
      if (id) {
        const subscription = await browserPushSubscription().catch(() => null);
        if (subscription) await registerBreakAlert({ tournamentId: id, subscription, locale, enabled: false });
      }
    }
  }, [alertsOn, id, locale]);

  const triggerResumeAlert = useCallback((headline, detail) => {
    setResumeBanner({ headline, detail });
    playPhoneGentleChime();
    try { navigator.vibrate?.([220, 100, 220]); } catch { /* ignore */ }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        // eslint-disable-next-line no-new
        new Notification(headline, { body: detail, tag: `commander-resume-${id}` });
      } catch { /* Notification constructor blocked in some mobile contexts */ }
    }
  }, [id]);

  useEffect(() => {
    if (!view) return;
    const isHeld = Boolean(view.onBreak || view.paused);
    const cycleKey = isHeld
      ? `${view.onBreak ? 'break' : 'paused'}:${view.level ?? 'brk'}:${view.estimatedResumeAt || ''}`
      : 'live';
    const prev = prevCycleRef.current;

    if (prev.held && !isHeld && view.status === 'Live') {
      const resumeKey = `${prev.key}:resumed`;
      if (alertsOn && !firedAlertsRef.current.has(resumeKey)) {
        firedAlertsRef.current.add(resumeKey);
        triggerResumeAlert(
          tr('Play Has Resumed'),
          `${view.tournament?.name || tr('Tournament')} · ${view.level ? tr(`Level ${view.level}`) : tr('Live')}`
        );
      }
      firedAlertsRef.current.clear();
    } else if (isHeld && alertsOn) {
      const countdownSec = view.onBreak ? remaining : etaRemaining;
      if (countdownSec !== null && countdownSec > 0) {
        const key60 = `${cycleKey}:60`;
        const key120 = `${cycleKey}:120`;
        if (countdownSec <= 60 && !firedAlertsRef.current.has(key60)) {
          firedAlertsRef.current.add(key60);
          firedAlertsRef.current.add(key120);
          triggerResumeAlert(
            tr('One Minute Until Play Resumes'),
            `${view.tournament?.name || tr('Tournament')} · ${tr('Please Return To Your Seat')}`
          );
        } else if (countdownSec <= 120 && countdownSec > 60 && !firedAlertsRef.current.has(key120)) {
          firedAlertsRef.current.add(key120);
          triggerResumeAlert(
            tr('Two Minutes Until Play Resumes'),
            `${view.tournament?.name || tr('Tournament')} · ${tr('Play Resumes Soon')}`
          );
        }
      }
    }

    prevCycleRef.current = { held: isHeld, key: cycleKey };
  }, [view, remaining, etaRemaining, alertsOn, triggerResumeAlert, tr]);

  const title = view?.tournament?.name || tr('Tournament');
  const payouts = view?.payouts || [];
  const shownPayouts = allPayouts ? payouts : payouts.slice(0, PAYOUTS_SHOWN);
  const placesPaid = payouts.length;

  const submitDinnerPreorder = useCallback(async () => {
    if (!id || dinnerBusy) return;
    const chosen = DINNER_BREAK_PRESET_ITEMS.find((x) => x.id === dinnerItemId) || DINNER_BREAK_PRESET_ITEMS[0];
    const token = readStoredPlayerJwt();
    if (!token) {
      setDinnerError('Sign In On Smarter.Poker To Reserve A Staggered Dinner-Break Pickup Wave.');
      return;
    }
    setDinnerBusy(true);
    setDinnerError('');
    try {
      const res = await fetch(`/api/commander/tournaments/${encodeURIComponent(id)}/dinner-preorders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          items: [{ name: chosen.name, quantity: 1, price_cents: chosen.price_cents }],
          amount_cents: chosen.price_cents,
          payment_method: dinnerPayMethod,
          ...(dinnerTable ? { table_number: Number(dinnerTable) } : {}),
          ...(dinnerSeat ? { seat_number: Number(dinnerSeat) } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setDinnerError(json?.error?.message || json?.error || 'Could Not Submit Dinner Pre-Order');
        return;
      }
      const order = apiData(json)?.order || json.data?.order || null;
      setDinnerReceipt(order);
    } catch {
      setDinnerError('Network Error Submitting Dinner Pre-Order');
    } finally {
      setDinnerBusy(false);
    }
  }, [id, dinnerBusy, dinnerItemId, dinnerPayMethod, dinnerTable, dinnerSeat]);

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
                {view.paused && view.pauseReason && (
                  <span className={styles.flag} data-testid="phone-pause-reason">{view.pauseReason}</span>
                )}
                {view.handForHand && <span className={styles.flag}>{tr('Hand For Hand')}</span>}
                {view.finalHands?.active && (
                  <span className={styles.flag} data-testid="phone-final-hands">
                    {`Final ${view.finalHands.total} Hands · Hand ${view.finalHands.current} Of ${view.finalHands.total}`}
                  </span>
                )}
                <span className={styles.live} data-stale={state === 'stale' ? 'true' : 'false'}>
                  <i aria-hidden="true" />{state === 'stale' ? tr('Reconnecting') : tr('Live Updates')}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                <SatinButton
                  variant={alertsOn ? 'primary' : 'secondary'}
                  size="sm"
                  pressed={alertsOn}
                  onClick={toggleResumeAlerts}
                  data-testid="phone-resume-alert-toggle"
                  className="min-h-[44px] sm:min-h-[40px]"
                  style={{ padding: '6px 12px', fontSize: 12, fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  {alertsOn ? <BellRing size={14} aria-hidden="true" /> : <Bell size={14} aria-hidden="true" />}
                  {alertsOn ? tr('Alerts On') : tr('Alert Me Before Resume')}
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  data-testid="phone-lang-toggle"
                  aria-label="Toggle Language Between English And Spanish"
                  onClick={() => setLocale((prev) => (prev === 'es' ? 'en' : 'es'))}
                  className="min-h-[44px] sm:min-h-[40px]"
                  style={{ padding: '6px 12px', fontSize: 12, fontWeight: 800 }}
                >
                  {locale === 'es' ? 'ES / EN' : 'EN / ES'}
                </SatinButton>
              </div>
              {colorUpDetails?.label && (
                <div
                  data-testid="phone-color-up-badge"
                  style={{
                    marginTop: 8,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 12px',
                    borderRadius: 999,
                    background: 'rgba(10, 24, 41, 0.9)',
                    border: '1px solid #1054AE',
                    color: '#F2F7FF',
                    fontSize: 12,
                    fontWeight: 800,
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: '50%',
                      background: colorUpDetails.hex || colorUpDetails.color || '#1054AE',
                      border: '1.5px solid rgba(255,255,255,0.7)',
                      flexShrink: 0,
                    }}
                  />
                  <span>{colorUpDetails.label}</span>
                </div>
              )}
            </header>

            {alertsOn && (
              // Without a push subscription only this page can raise the alert.
              <p role="status" className={styles.flag} style={{ margin: 0 }} data-testid="phone-alert-note">
                {registerFailed ? `${tr('This Phone Could Not Be Registered For Alerts')}. ` : ''}{pushOn ? tr('This Phone Will Get The Alert Even If You Close This Page') : tr('Keep This Page Open To Get The Alert')}
              </p>
            )}
            {resumeBanner && (
              <section
                role="alert"
                data-testid="phone-resume-alert-banner"
                className={styles.frame}
                style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{ display: 'block', fontSize: 15, fontWeight: 850 }}>{resumeBanner.headline}</strong>
                  {resumeBanner.detail && <span style={{ fontSize: 13, color: '#dce8f5' }}>{resumeBanner.detail}</span>}
                </div>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  aria-label="Dismiss Resume Alert"
                  onClick={() => setResumeBanner(null)}
                  className="min-h-[44px] sm:min-h-[38px]"
                  style={{ padding: '6px 10px', flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  <X size={14} aria-hidden="true" />
                  {tr('Dismiss')}
                </SatinButton>
              </section>
            )}

            <section className={`${styles.frame} ${styles.hero}`} aria-label="Tournament Clock">
              <div className={styles.level}>{view.onBreak ? tr('Break') : view.level ? tr(`Level ${view.level}`) : tr('Tournament')}</div>
              {view.paused && <div className={styles.paused}>{tr('Clock Paused')}{view.pauseReason ? ` · ${view.pauseReason}` : ''}</div>}
              {view.paused && !view.onBreak && (
                <div className={styles.paused} data-testid="phone-pause-eta">
                  {etaRemaining !== null && etaRemaining > 0
                    ? `${tr('Resumes In')} ${formatPublicClock(etaRemaining)}`
                    : tr('Awaiting TD Resume')}
                </div>
              )}
              {view.finalHands?.active && (
                <div className={styles.paused} data-testid="phone-hero-final-hands">
                  {`Final ${view.finalHands.total} Hands · Hand ${view.finalHands.current} Of ${view.finalHands.total}`}
                </div>
              )}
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

            <section
              className={styles.frame}
              aria-label="Dinner Break Pre-Order"
              data-testid="phone-dinner-preorder-card"
              style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>
                    Dinner Break Pre-Order
                  </h2>
                  <span style={{ fontSize: 11, color: '#BDD0E2' }}>
                    Reserve Staggered Pickup Wave (Waves 1 To 3) To Skip Break Lines
                  </span>
                </div>
                <SatinButton
                  variant={dinnerOpen ? 'secondary' : 'primary'}
                  size="sm"
                  data-testid="phone-toggle-dinner-preorder"
                  onClick={() => setDinnerOpen((prev) => !prev)}
                  className="min-h-[44px]"
                  style={{ padding: '6px 12px', fontSize: 12, fontWeight: 800 }}
                >
                  {dinnerOpen ? 'Hide Menu' : 'Order Meal'}
                </SatinButton>
              </div>

              {dinnerReceipt && (
                <div
                  role="status"
                  data-testid="phone-dinner-preorder-receipt"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'rgba(16, 84, 174, 0.2)',
                    border: '1px solid #1054AE',
                    fontSize: 12,
                    color: '#F2F7FF',
                    fontWeight: 700,
                  }}
                >
                  Pickup Wave {dinnerReceipt.pickup_wave} Reserved · Status: {String(dinnerReceipt.status || 'ordered').toUpperCase()}
                </div>
              )}

              {dinnerOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(130px, 100%), 1fr))', gap: 6 }}>
                    {DINNER_BREAK_PRESET_ITEMS.map((item) => (
                      <SatinButton
                        key={item.id}
                        variant={dinnerItemId === item.id ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={() => setDinnerItemId(item.id)}
                        className="min-h-[44px]"
                        style={{ padding: '8px', fontSize: 11, fontWeight: 700, justifyContent: 'space-between', minWidth: 0, width: '100%', minHeight: 44 }}
                      >
                        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.name}</span>
                        <span>${(item.price_cents / 100).toFixed(0)}</span>
                      </SatinButton>
                    ))}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(120px, 100%), 1fr))', gap: 6 }}>
                    <input
                      type="number"
                      min="1"
                      placeholder="Table #"
                      aria-label="Table Number"
                      value={dinnerTable}
                      onChange={(e) => setDinnerTable(e.target.value)}
                      style={{
                        background: '#0A1829',
                        border: '1px solid #445E77',
                        borderRadius: 8,
                        padding: '8px 10px',
                        color: '#F2F7FF',
                        fontSize: 12,
                        minWidth: 0,
                        width: '100%',
                        minHeight: 44,
                        boxSizing: 'border-box',
                      }}
                    />
                    <input
                      type="number"
                      min="1"
                      max="10"
                      placeholder="Seat #"
                      aria-label="Seat Number"
                      value={dinnerSeat}
                      onChange={(e) => setDinnerSeat(e.target.value)}
                      style={{
                        background: '#0A1829',
                        border: '1px solid #445E77',
                        borderRadius: 8,
                        padding: '8px 10px',
                        color: '#F2F7FF',
                        fontSize: 12,
                        minWidth: 0,
                        width: '100%',
                        minHeight: 44,
                        boxSizing: 'border-box',
                      }}
                    />
                    <select
                      aria-label="Dinner Payment Method"
                      value={dinnerPayMethod}
                      onChange={(e) => setDinnerPayMethod(e.target.value)}
                      style={{
                        background: '#0A1829',
                        border: '1px solid #445E77',
                        borderRadius: 8,
                        padding: '8px 10px',
                        color: '#F2F7FF',
                        fontSize: 12,
                        minWidth: 0,
                        width: '100%',
                        minHeight: 44,
                        boxSizing: 'border-box',
                      }}
                    >
                      <option value="comps">Pay With Comps</option>
                      <option value="cash_at_counter">Cash At Counter</option>
                      <option value="prepaid">Prepaid</option>
                    </select>
                  </div>

                  {dinnerError && (
                    <p role="alert" style={{ margin: 0, fontSize: 12, color: '#FCA5A5', fontWeight: 600 }}>
                      {dinnerError}
                    </p>
                  )}

                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={dinnerBusy}
                    data-testid="phone-submit-dinner-preorder"
                    onClick={submitDinnerPreorder}
                    className="min-h-[44px]"
                    style={{ width: '100%', justifyContent: 'center', fontSize: 12, fontWeight: 800 }}
                  >
                    {dinnerBusy ? 'Reserving Pickup Wave...' : 'Reserve Staggered Pickup Wave'}
                  </SatinButton>
                </div>
              )}
            </section>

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
