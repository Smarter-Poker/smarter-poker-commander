import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../seo/SEOHead';
import TvDisplayShell from './TvDisplayShell';
import CompactClock from './CompactClock';
import { SatinButton } from '../shared/Satin';
import useDisplayHeartbeat from '../../../hooks/useDisplayHeartbeat';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { useVenueBilingualMode } from '../../../lib/commander/tvBilingual';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffData, getVenueId } from '../../../lib/commander/clientAuth';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import {
  compactClockFromFeed, compactEtaSecondsAt, compactSecondsAt, compactStatusText, formatCompactCountdown, pickSplitTournaments,
} from '../../../lib/commander/compactClock';
import { formatCountdown } from '../../../lib/commander/tvClockHandoff';
import sc from '../../../../styles/ClockCompact.module.css';

const POLL_MS = 5000;
const SPLIT_STAFF_ROLES = new Set(['owner', 'manager', 'td', 'floor']);
const SPLIT_PAUSE_REASONS = Object.freeze(['Floor Ruling', 'Table Redraw', 'Chip Color-Up']);

async function readFeed(url, signal) {
  const opts = signal ? { signal } : {};
  const res = await commanderFetch(url, opts).catch(() => fetch(url, opts));
  if (!res?.ok) throw new Error(`Clock Feed ${res?.status || 'Unavailable'}`);
  return res.json();
}

/**
 * Split Clock (2026-12-13): two running tournaments side by side, stacked on a
 * portrait screen, each a compact board in its own preset (its tournament
 * setting, the room schedule or the room default). A mode of the combined
 * display: /commander/displays/combined?layout=split&tournaments=<a>,<b>.
 * Without ids it shows the room's two most recent live events. Each side is
 * read, kept and counted down on its own; one side failing never blanks the other.
 */
export default function SplitClockDisplay() {
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const requested = typeof router.query.tournaments === 'string' ? router.query.tournaments
    : typeof router.query.tournament === 'string' ? router.query.tournament : '';
  const [venueId, setVenueId] = useState(null);
  const [ids, setIds] = useState([]);
  const [clocks, setClocks] = useState({});
  const [failed, setFailed] = useState({});
  const [now, setNow] = useState(0);
  const [canControlStaff, setCanControlStaff] = useState(false);
  const [busyClockId, setBusyClockId] = useState('');
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'combined', tournamentId: ids[0] || null });
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const idsRef = useRef(ids);
  idsRef.current = ids;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem('commander_staff');
      const parsed = raw ? JSON.parse(raw) : getStaffData();
      const role = String(parsed?.role || '').trim().toLowerCase();
      setCanControlStaff(SPLIT_STAFF_ROLES.has(role));
    } catch {
      setCanControlStaff(false);
    }
  }, []);

  useEffect(() => {
    if (!router.isReady) return;
    try {
      const vid = router.query.venue_id || router.query.venue || getStaffData()?.venue_id || getVenueId() || null;
      if (vid) setVenueId(String(vid));
    } catch { /* No staff session on a paired TV. */ }
  }, [router.isReady, router.query.venue_id, router.query.venue]);

  const fetchAll = useCallback(async (signal) => {
    let wanted = pickSplitTournaments(requested, []);
    if (wanted.length < 2 && venueId) {
      try {
        const json = await readFeed(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}`, signal);
        wanted = pickSplitTournaments(requested, asArray(apiData(json).tournaments).length ? asArray(apiData(json).tournaments) : asArray(json?.data));
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    if (signal?.aborted) return;
    setIds(prev => (prev.join(',') === wanted.join(',') ? prev : wanted));
    await Promise.all(wanted.map(async id => {
      try {
        const json = await readFeed(`/api/commander/tournaments/${encodeURIComponent(id)}/clock?include=preset,payouts`, signal);
        const clock = compactClockFromFeed(json, Date.now());
        if (signal?.aborted) return;
        // A feed must describe the tournament it was asked for.
        if (!clock || clock.id !== id) throw new Error('Clock Feed Unusable');
        setClocks(prev => ({ ...prev, [id]: clock }));
        setFailed(prev => (prev[id] ? { ...prev, [id]: false } : prev));
      } catch (err) {
        if (err?.name === 'AbortError') return;
        setFailed(prev => ({ ...prev, [id]: true }));
      }
    }));
  }, [requested, venueId]);

  useEffect(() => {
    if (!router.isReady) return undefined;
    const controller = new AbortController();
    fetchAll(controller.signal);
    const poll = setInterval(() => fetchAll(), POLL_MS);
    return () => { controller.abort(); clearInterval(poll); };
  }, [router.isReady, fetchAll]);

  useCommanderSync(venueId, () => fetchAll(), { entities: ['tournaments'] });

  // Each side switches preset the moment its schedule window starts or ends.
  const nextChange = useMemo(() => ids.map(id => clocks[id]?.nextChangeMs).filter(Boolean).sort((a, b) => a - b)[0] || null, [ids, clocks]);
  useEffect(() => {
    if (!nextChange) return undefined;
    const wait = nextChange - Date.now() + 750;
    if (wait > 2 ** 31 - 1) return undefined;
    const timer = setTimeout(() => fetchAll(), Math.max(250, wait));
    return () => clearTimeout(timer);
  }, [nextChange, fetchAll]);

  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  const runSplitAction = useCallback(async (id, action, reason = null) => {
    if (!id || busyClockId) return;
    setBusyClockId(id);
    try {
      const idempotencyKey = `split-${id}-${action}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(id)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(reason ? { reason, pause_reason: reason } : {}),
          client_paused_at: new Date().toISOString(),
          idempotency_key: idempotencyKey,
        }),
      });
      await fetchAll();
    } catch { /* next poll reconciles */ }
    finally { setBusyClockId(''); }
  }, [busyClockId, fetchAll]);

  const showControls = Boolean(canControlStaff && !isPreview);

  return <>
    <SEOHead title="Commander - Split Clock" description="Club Commander Poker Room Management Tool." noindex={true} />
    <TvDisplayShell screenName="Split Clock" venueId={venueId} deviceId={deviceId} deviceConfig={deviceConfig}
      queryOrientation={router.query.orientation} isPreview={isPreview}>
      <main className={`${sc.split} h-screen`} data-split-clock={ids.length} data-orientation={router.query.orientation === 'portrait' ? 'portrait' : undefined}>
        {ids.length === 0 && <p className={sc.empty} role="status">{tr('No Active Tournament')}</p>}
        {ids.map(id => {
          const clock = clocks[id];
          if (!clock) return <section key={id} className={sc.waiting} role="status">
            {failed[id] ? tr('Clock Unavailable') : tr('Loading Tournament Clock')}
          </section>;
          const seconds = compactSecondsAt(clock, now);
          const etaSeconds = clock.paused ? compactEtaSecondsAt(clock, now) : null;
          const busy = busyClockId === id;
          const controls = showControls ? (
            <>
              {clock.isBreak ? (
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  data-testid={`split-end-break-${id}`}
                  onClick={() => runSplitAction(id, 'end_break')}
                  style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                >
                  {tr('End Break')}
                </SatinButton>
              ) : clock.paused ? (
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  data-testid={`split-resume-${id}`}
                  onClick={() => runSplitAction(id, 'resume')}
                  style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                >
                  {tr('Resume')}
                </SatinButton>
              ) : (
                <>
                  <SatinButton
                    variant="danger"
                    size="sm"
                    disabled={busy}
                    data-testid={`split-pause-${id}`}
                    onClick={() => runSplitAction(id, 'pause')}
                    style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                  >
                    {tr('Pause')}
                  </SatinButton>
                  {SPLIT_PAUSE_REASONS.map(reason => (
                    <SatinButton
                      key={reason}
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      data-testid={`split-pause-${id}-${reason.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                      onClick={() => runSplitAction(id, 'pause', reason)}
                      style={{ minHeight: 34, padding: '4px 8px', fontSize: 11, fontWeight: 700 }}
                    >
                      {tr(reason)}
                    </SatinButton>
                  ))}
                </>
              )}
            </>
          ) : null;
          return <CompactClock key={id} variant="split" testId={`split-clock-${id}`} theme={clock.theme} title={clock.title}
            level={clock.level} countdown={clock.startsAt ? formatCountdown(clock.startsAt, now) : formatCompactCountdown(seconds)} status={compactStatusText(clock)}
            pauseReason={clock.pauseReason} etaSecondsLeft={etaSeconds} finalHands={clock.finalHands} controls={controls}
            blinds={clock.blinds} ante={clock.ante} next={clock.next} nextTitle={clock.nextIsBreak ? 'Next Round' : 'Next Level'}
            progress={!clock.startsAt && clock.levelSeconds > 0 ? 100 * (1 - seconds / clock.levelSeconds) : 0} stats={clock.stats} tr={tr} />;
        })}
      </main>
    </TvDisplayShell>
  </>;
}
