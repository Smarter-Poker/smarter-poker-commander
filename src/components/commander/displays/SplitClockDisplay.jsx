import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../seo/SEOHead';
import TvDisplayShell from './TvDisplayShell';
import CompactClock from './CompactClock';
import useDisplayHeartbeat from '../../../hooks/useDisplayHeartbeat';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { useVenueBilingualMode } from '../../../lib/commander/tvBilingual';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffData, getVenueId } from '../../../lib/commander/clientAuth';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import {
  compactClockFromFeed, compactSecondsAt, compactStatusText, formatCompactCountdown, pickSplitTournaments,
} from '../../../lib/commander/compactClock';
import sc from '../../../../styles/ClockCompact.module.css';

const POLL_MS = 5000;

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
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'combined', tournamentId: ids[0] || null });
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const idsRef = useRef(ids);
  idsRef.current = ids;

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
          return <CompactClock key={id} variant="split" testId={`split-clock-${id}`} theme={clock.theme} title={clock.title}
            level={clock.level} countdown={formatCompactCountdown(seconds)} status={compactStatusText(clock)}
            blinds={clock.blinds} ante={clock.ante} next={clock.next} nextTitle={clock.nextIsBreak ? 'Next Round' : 'Next Level'}
            progress={clock.levelSeconds > 0 ? 100 * (1 - seconds / clock.levelSeconds) : 0} stats={clock.stats} tr={tr} />;
        })}
      </main>
    </TvDisplayShell>
  </>;
}
