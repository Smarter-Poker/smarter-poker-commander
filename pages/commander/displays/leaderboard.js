/**
 * Leaderboard TV Display
 * /commander/displays/leaderboard
 *
 * Full-field Top-N ranking (server-aggregated Hours Played + paginated full member roster),
 * Custom Leaderboards with Prize-Pool Payout Ladder right rail, League Standings,
 * Time-Period Selector, and crisp 10ft TV typography.
 */
import { Fragment, useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { Trophy, Crown, Award, Loader2, DollarSign } from 'lucide-react';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import CobaltDisplayPreviewTools from '../../../src/components/commander/displays/CobaltDisplayPreviewTools';
import portrait from '../../../src/components/commander/displays/CobaltDisplayPortrait.module.css';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import DealerTicker from '../../../src/components/commander/shared/DealerTicker';
import useWakeLock from '../../../src/hooks/useWakeLock';
import { busEmit } from '../../../src/engine/EventBus';
import SEOHead from '../../../src/components/seo/SEOHead';
import { getStaffData, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { getScoringLabel, parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { prizePlaceTitle, prizeTextOf } from '../../../src/lib/commander/leaderboardPrizes';
import { leagueTvFunding, leagueTvStandingsUrl } from '../../../src/lib/commander/seasonUi';
import { buildLeagueTvBoard, formatLeagueSecondaryAwardLeader } from '../../../src/lib/commander/leagueEscrow';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { useTvRealtime } from '../../../src/lib/commander/tvRealtime';
import { SatinChip, SatinButton } from '../../../src/components/commander/shared/Satin';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';
import { getCachedVenueMeta, setCachedVenueMeta } from '../../../src/lib/commander/tvSessionCache';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';

// Medal inks are the light end of the room palette so they hold 4.5:1 on the TV rows.
const MEDAL = ['#F2F7FF', '#DCE8F5', '#BDD0E2'];
const MEDAL_LABEL = ['1st', '2nd', '3rd'];

const PERIOD_OPTIONS = [
  { value: 'all', label: 'All Time' },
  { value: 'month', label: 'This Month' },
  { value: 'week', label: 'This Week' },
];

const TIERS = {
  platinum: { l: 'Platinum', c: '#F2F7FF' },
  gold: { l: 'Gold', c: '#F2F7FF' },
  vip: { l: 'VIP', c: '#F2F7FF' },
  silver: { l: 'Silver', c: '#BDD0E2' },
  annual: { l: 'Annual', c: '#F2F7FF' },
  monthly: { l: 'Monthly', c: '#DCE8F5' },
  weekly: { l: 'Weekly', c: '#BDD0E2' },
  daily: { l: 'Daily', c: '#BDD0E2' },
};

function ti(t) {
  return TIERS[(t || '').toLowerCase()] || { l: t || 'Member', c: '#7F97B0' };
}

function mName(m) {
  const f = m.first_name || '';
  const l = m.last_name || '';
  if (f && l) return `${f} ${l.charAt(0)}.`;
  return f || m.member_number || 'Member';
}

// Read at fetch time. It used to be a callback on the 1-second wall clock,
// which re-created fetchData every second and restarted the polling effect,
// so every leaderboard TV re-read every board once a second (2026-12-11).
function tAgo(d) {
  if (!d) return '-';
  const m = Math.floor((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return 'Just Now';
  if (m < 60) return `${m}m Ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h Ago`;
  return `${Math.floor(h / 24)}d Ago`;
}

function mSince(d) {
  return d ? new Date(d).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '-';
}

function fmtHours(h) {
  if (!h || h === 0) return '0h';
  if (h < 1) return `${Math.round(h * 60)}m`;
  return h >= 100 ? `${Math.round(h)}h` : `${Number(h).toFixed(1)}h`;
}

function normalizePrizes(prizes) {
  if (!Array.isArray(prizes)) return [];
  return prizes
    .map((p, idx) => {
      if (typeof p === 'number' || typeof p === 'string') {
        return { place: idx + 1, label: prizePlaceTitle(idx + 1), amount: Number(p) || 0, text: typeof p === 'string' && !Number(p) ? p : '' };
      }
      if (p && typeof p === 'object') {
        const amt = Number(p.amount ?? p.prize_amount ?? p.value ?? 0) || 0;
        const place = p.place ?? p.rank ?? p.position ?? idx + 1;
        const label = prizePlaceTitle(p.label || place, p.position ?? idx + 1);
        return {
          place,
          label,
          amount: amt,
          text: prizeTextOf(p, p.label || p.place) || p.description || '',
        };
      }
      return null;
    })
    .filter(Boolean);
}

export { buildLeagueTvBoard, formatLeagueSecondaryAwardLeader };

function sendTvSponsorBeacon(leagueId, eventType = 'impression') {
  if (!leagueId || typeof window === 'undefined') return;
  try {
    fetch('/api/commander/public/league-sponsor-track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        league_id: String(leagueId),
        event_type: eventType,
        surface: 'tv',
      }),
      keepalive: true,
    }).catch(() => {});
  } catch { /* fire-and-forget */ }
}

function enrichLeagueTvBoard(board, payload, fallbackLeague = null) {
  if (!board) return board;
  const rawStandings = asArray(payload?.standings);
  const scoringSource = payload?.league?.scoring_system ?? fallbackLeague?.scoring_system;
  const sponsor = parseLeagueConfig(scoringSource).sponsor || payload?.config?.sponsor || payload?.league?.sponsor || null;
  return {
    ...board,
    sponsor,
    liveProjected: payload?.live_projected || null,
    bubbleWatch: payload?.bubble_watch || null,
    entries: asArray(board.entries).map((entry, idx) => {
      const src = rawStandings[idx] || {};
      const rawDiv = String(src.division || '').trim().toLowerCase();
      const division = rawDiv === 'championship'
        ? 'Championship'
        : (rawDiv === 'silver' || src.silver_qualified)
          ? 'Silver'
          : (rawDiv === 'wildcard' || src.wildcard_qualified)
            ? 'Wildcard'
            : null;
      const streakBadges = [];
      const addBadge = (lbl) => { if (lbl && !streakBadges.includes(lbl)) streakBadges.push(lbl); };
      for (const b of asArray(src.streak_badges || src.badges)) addBadge(typeof b === 'string' ? b : b?.label);
      if (src.ironman || src.is_ironman) addBadge('Ironman');
      if (src.ft_machine || src.is_ft_machine) addBadge('FT Machine');
      if (src.bounty_hunter || src.is_bounty_hunter) addBadge('Bounty Hunter');
      if (src.defending_champion || src.is_defending_champion) addBadge('Defending Champ');
      return {
        ...entry,
        division,
        streakBadges,
      };
    }),
  };
}

export default function LeaderboardDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-displays-leaderboard'); }, []);
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const pinnedLeagueId = typeof router.query.league_id === 'string' && /^[0-9a-f-]{36}$/i.test(router.query.league_id.trim())
    ? router.query.league_id.trim()
    : '';

  const [boards, setBoards] = useState([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState('all');
  const [displayMode, setDisplayMode] = useState('standard');
  const [poyFormula, setPoyFormula] = useState('wsop_weighted');
  const [now, setNow] = useClientNow();
  const [venueName, setVenueName] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [totalMembers, setTotalMembers] = useState(0);
  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'leaderboard' });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');
  const boardLoadedRef = useRef(false);
  const rosterRefusedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;
  const lastGoodSectionsRef = useRef({ custom: [], leagues: [], hours: [], roster: [] });
  const trackedTvSponsorsRef = useRef(new Set());

  useEffect(() => {
    try {
      const s = getStaffData();
      const resolvedVid = router.query.venue_id || router.query.venue || s?.venue_id || getVenueId() || null;
      if (resolvedVid) {
        setVenueId(resolvedVid);
        const cached = getCachedVenueMeta(resolvedVid);
        if (cached?.venueName && !s?.venue_name) setVenueName(cached.venueName);
      }
      if (s?.venue_name) {
        setVenueName(s.venue_name);
        if (resolvedVid) setCachedVenueMeta(resolvedVid, { venueName: s.venue_name });
      }
    } catch { /* ignore */ }
    if (router.query.period && ['all', 'month', 'week'].includes(String(router.query.period))) {
      setPeriod(String(router.query.period));
    }
    if (router.query.mode === 'poy') {
      setDisplayMode('poy');
    } else if (router.query.mode === 'career') {
      setDisplayMode('career');
    } else if (router.query.mode === 'standard') {
      setDisplayMode('standard');
    }
    if (
      router.query.formula &&
      ['wsop_weighted', 'hendon_log', 'linear_top10'].includes(String(router.query.formula))
    ) {
      setPoyFormula(String(router.query.formula));
    }
  }, [router.query.venue_id, router.query.venue, router.query.period, router.query.mode, router.query.formula]);


  // Hydrate immediately from reboot-resilient offline snapshot during brief Wi-Fi drops.
  useEffect(() => {
    if (!venueId) return;
    const snapKey = displayMode === 'career'
      ? 'leaderboard_career'
      : pinnedLeagueId
        ? `leaderboard_league_${pinnedLeagueId}`
        : displayMode === 'poy'
          ? 'leaderboard_poy'
          : 'leaderboard';
    const cached = loadTvBoardSnapshot(venueId, snapKey);
    if (cached?.data && Array.isArray(cached.data.boards) && cached.data.boards.length > 0) {
      setBoards((prev) => (prev.length > 0 ? prev : cached.data.boards));
      if (Number.isFinite(Number(cached.data.totalMembers))) {
        setTotalMembers((prev) => (prev > 0 ? prev : Number(cached.data.totalMembers)));
      }
      setLoading(false);
    }
  }, [venueId, displayMode, pinnedLeagueId]);

  // Fetch full-field member roster (paginated beyond 200 so veteran regulars/VIPs are never dropped)
  const fetchFullRoster = async (vid, fetchOpts) => {
    const PAGE_SIZE = 500;
    const all = [];
    let offset = 0;
    let total = 0;
    let ok = true;
    // A paired TV is not staff: its visit boards come with the hours feed instead.
    if (rosterRefusedRef.current) return { ok: false, refused: true, members: [], total: 0 };
    for (let page = 0; page < 4; page++) {
      const mRes = await commanderFetch(`/api/commander/members?venue_id=${vid}&limit=${PAGE_SIZE}&offset=${offset}`, fetchOpts);
      if (!mRes.ok) { ok = false; rosterRefusedRef.current = mRes.status === 401 || mRes.status === 403; break; }
      const mJson = await mRes.json().catch(() => null);
      const d = apiData(mJson);
      const batch = asArray(d.members).length > 0 ? asArray(d.members) : asArray(mJson?.members);
      total = Number(d.total ?? mJson?.total ?? batch.length) || batch.length;
      all.push(...batch);
      if (batch.length < PAGE_SIZE || all.length >= total) break;
      offset += PAGE_SIZE;
    }
    return { ok, refused: rosterRefusedRef.current, members: all.filter(m => m.membership_status === 'active'), total: total || all.length };
  };

  const fetchData = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    const fetchOpts = signal ? { signal } : {};
    try {
      if (displayMode === 'career') {
        const cRes = await commanderFetch(
          `/api/commander/public/league-career?venue_id=${encodeURIComponent(venueId)}&limit=15`,
          fetchOpts
        );
        const cJson = cRes.ok ? await cRes.json().catch(() => null) : null;
        if (!cRes.ok || !cJson?.success) return;
        const cData = apiData(cJson);
        const leaders = asArray(cData.leaders);
        const maxPts = Math.max(...leaders.map((l) => Number(l.lifetime_points || 0)), 1);
        const seasonsCount = Number(cData.seasons_counted || 0);
        const careerBoard = {
          id: 'league-career',
          title: 'All-Time Career Leaders',
          subtitle: `${seasonsCount} ${seasonsCount === 1 ? 'Season' : 'Seasons'} · ${leaders.length} Career Leaders`,
          scoreHeader: 'LIFETIME PTS',
          source: 'career',
          entries: leaders.slice(0, 15).map((l, i) => {
            const pts = Number(l.lifetime_points || 0);
            const titles = Number(l.titles || 0);
            const wins = Number(l.career_wins || 0);
            const fts = Number(l.career_final_tables || 0);
            const best = Number(l.best_season_points || 0);
            return {
              rank: l.rank || i + 1,
              name: l.player_name || 'Player',
              score: pts,
              scoreDisplay: `${pts.toLocaleString()} Pts`,
              titles,
              wins,
              finalTables: fts,
              detail: [
                titles > 0 ? `${titles} ${titles === 1 ? 'Title' : 'Titles'}` : null,
                `${wins} ${wins === 1 ? 'Win' : 'Wins'}`,
                fts > 0 ? `${fts} Final ${fts === 1 ? 'Table' : 'Tables'}` : null,
                best > 0 ? `Best Season ${best.toLocaleString()} Pts` : null,
              ].filter(Boolean).join(' · '),
              barPct: Math.round((pts / maxPts) * 100),
            };
          }),
        };
        setBoards([careerBoard]);
        setActiveIdx(0);
        markGood();
        saveTvBoardSnapshot(venueId, 'leaderboard_career', {
          boards: [careerBoard],
          totalMembers: leaders.length,
        });
        return;
      }

      // Pinned Single-League TV Mode (?league_id=<uuid>): never rotates through visits/hours boards.
      if (pinnedLeagueId) {
        const stRes = await commanderFetch(leagueTvStandingsUrl(pinnedLeagueId, venueId), fetchOpts);
        if (!stRes.ok) return;
        const stJson = await stRes.json().catch(() => null);
        if (!stJson?.success) return;
        const payload = apiData(stJson);
        const pinnedBoard = enrichLeagueTvBoard(
          buildLeagueTvBoard(payload, payload?.league || null, { pinned: true }),
          payload,
          payload?.league || null
        );
        setBoards([pinnedBoard]);
        setActiveIdx(0);
        markGood();
        saveTvBoardSnapshot(venueId, `leaderboard_league_${pinnedLeagueId}`, {
          boards: [pinnedBoard],
          totalMembers: Number(payload?.summary?.total_players || pinnedBoard.entries.length) || 0,
        });
        return;
      }

      if (displayMode === 'poy') {
        const poyRes = await commanderFetch(
          `/api/commander/tournaments/series-poy?venue_id=${encodeURIComponent(venueId)}&formula=${encodeURIComponent(poyFormula)}&limit=12`,
          fetchOpts
        );
        const poyJson = poyRes.ok ? await poyRes.json().catch(() => null) : null;
        const poyData = apiData(poyJson);
        const standings = asArray(poyData.standings);
        const maxPts = Math.max(...standings.map(s => Number(s.total_points || 0)), 1);
        const poyBoard = {
          id: 'series-poy',
          title: `${poyData.year ? `${poyData.year} ` : ''}Player Of The Year Standings`,
          subtitle: `${poyData.formula_label || 'WSOP Field-Weighted'} · ${Number(poyData.total_events || 0).toLocaleString()} ${Number(poyData.total_events || 0) === 1 ? 'Event' : 'Events'} · ${Number(poyData.total_players || standings.length).toLocaleString()} Ranked Players`,
          scoreHeader: 'POY POINTS',
          source: 'poy',
          entries: standings.slice(0, 12).map((s, i) => {
            const pts = Number(s.total_points || 0);
            const wins = Number(s.wins || 0);
            const finalTables = Number(s.final_tables || 0);
            const cashes = Number(s.cashes || 0);
            const totalPrizes = Number(s.total_prizes || 0);
            return {
              rank: s.rank || i + 1,
              name: s.player_name || 'Player',
              score: pts,
              scoreDisplay: `${pts.toLocaleString()} Pts`,
              wins,
              finalTables,
              cashes,
              totalPrizes,
              detail: [
                `${Number(s.events_played || 0)} ${Number(s.events_played || 0) === 1 ? 'Event' : 'Events'}`,
                cashes > 0 ? `${cashes} ${cashes === 1 ? 'Cash' : 'Cashes'}` : null,
                totalPrizes > 0 ? `$${totalPrizes.toLocaleString()} Prizes` : null,
              ].filter(Boolean).join(' · '),
              barPct: Math.round((pts / maxPts) * 100),
            };
          }),
        };
        if (!poyRes.ok || !poyJson?.success) return;
        setBoards([poyBoard]);
        setActiveIdx(0);
        markGood();
        saveTvBoardSnapshot(venueId, 'leaderboard_poy', {
          boards: [poyBoard],
          totalMembers: Number(poyData.total_players || standings.length) || standings.length,
        });
        return;
      }

      const roster = await fetchFullRoster(venueId, fetchOpts);
      let { members, total } = roster;
      // Track section-level health so fresh custom boards keep updating even if
      // an optional feed (leagues, hours, or member roster) temporarily fails.
      let customOk = false;
      let leaguesOk = false;
      let hoursOk = false;
      let nextTotalMembers = null;
      let rosterOk = Boolean(roster.ok);
      let activeMembers = members.length;

      const customBuilt = [];
      const leagueBuilt = [];
      const hoursBuilt = [];
      const rosterBuilt = [];

      // SECTION A: CUSTOM LEADERBOARDS (staff-created, first priority)
      try {
        const lbRes = await commanderFetch(`/api/commander/leaderboards?venue_id=${venueId}&status=active`, fetchOpts);
        if (lbRes.ok) {
          const lbJson = await lbRes.json().catch(() => null);
          const customs = asArray(lbJson?.leaderboards).length > 0
            ? asArray(lbJson.leaderboards)
            : asArray(apiData(lbJson).leaderboards).length > 0
              ? asArray(apiData(lbJson).leaderboards)
              : asArray(lbJson?.data);
          const activeBoards = customs.slice(0, 4);
          let customEntryFailed = false;
          const entryResults = await Promise.all(
            activeBoards.map(async (lb) => {
              try {
                const r = await commanderFetch(`/api/commander/leaderboards/${lb.id}/entries`, fetchOpts);
                if (!r.ok) customEntryFailed = true;
                if (!r.ok) return {};
                return await r.json().catch(() => ({}));
              } catch {
                customEntryFailed = true;
                return {};
              }
            })
          );
          if (!customEntryFailed) {
            customOk = true;
          }
          activeBoards.forEach((lb, idx) => {
            const raw = asArray(entryResults[idx]?.entries).length > 0
              ? asArray(entryResults[idx].entries)
              : asArray(entryResults[idx]?.data);
            const entries = [...raw].sort((a, b) => (Number(b.score ?? b.points_earned ?? 0) - Number(a.score ?? a.points_earned ?? 0)));
            if (entries.length > 0) {
              const maxScore = Math.max(...entries.map(e => Number(e.score ?? e.points_earned ?? 0)), 1);
              const typeLabel = lb.leaderboard_type === 'hours_played' ? 'HOURS'
                : lb.leaderboard_type === 'sessions' ? 'SESSIONS'
                  : lb.leaderboard_type === 'high_hand' ? 'HIGH HAND'
                    : lb.leaderboard_type === 'referrals' ? 'REFERRALS' : 'POINTS';
              const prizeLadder = normalizePrizes(lb.prizes);
              customBuilt.push({
                id: `custom-${lb.id}`,
                title: lb.name,
                subtitle: lb.description || `${entries.length} Players · Staff-Managed Board`,
                scoreHeader: typeLabel,
                source: 'custom',
                prizes: prizeLadder,
                entries: entries.slice(0, 12).map((e, i) => {
                  const scoreVal = Number(e.score ?? e.points_earned ?? 0) || 0;
                  return {
                    rank: e.rank || i + 1,
                    name: e.player_name || e.profiles?.display_name || 'Player',
                    avatar: e.photo_url || e.profiles?.avatar_url,
                    score: scoreVal,
                    scoreDisplay: lb.leaderboard_type === 'hours_played' ? fmtHours(e.hours_played || scoreVal) : scoreVal.toLocaleString(),
                    detail: [e.hours_played ? `${fmtHours(e.hours_played)} Played` : null, e.sessions_count ? `${e.sessions_count} Sessions` : null].filter(Boolean).join(' · '),
                    barPct: Math.round((scoreVal / maxScore) * 100),
                  };
                }),
              });
            }
          });
          if (customOk || customBuilt.length > 0) {
            lastGoodSectionsRef.current.custom = customBuilt;
          }
        }
      } catch (e) { console.warn('[leaderboard.js]', e); }

      // SECTION B: LEAGUE STANDINGS
      try {
        const lgRes = await commanderFetch(`/api/commander/leagues?venue_id=${venueId}&status=active`, fetchOpts);
        if (lgRes.ok) {
          const lgJson = await lgRes.json().catch(() => null);
          const leagues = asArray(apiData(lgJson).leagues).length > 0
            ? asArray(apiData(lgJson).leagues)
            : asArray(lgJson?.leagues);
          let standingsFailed = false;
          for (const lg of leagues.filter(l => !parseLeagueConfig(l.scoring_system).practice).slice(0, 3)) {
            try {
              const stRes = await commanderFetch(leagueTvStandingsUrl(lg.id, venueId), fetchOpts);
              if (!stRes.ok) { standingsFailed = true; continue; }
              const stJson = await stRes.json().catch(() => null);
              const stData = apiData(stJson) || stJson || {};
              const standings = asArray(stData.standings);
              if (standings.length > 0) {
                const funding = leagueTvFunding(stData, lg);
                leagueBuilt.push({
                  ...enrichLeagueTvBoard(buildLeagueTvBoard(stData, lg, { pinned: false }), stData, lg),
                  prizePoolTotal: funding.pool,
                });
              }
            } catch (e) { standingsFailed = true; console.warn('[leaderboard.js]', e); }
          }
          if (!standingsFailed) {
            leaguesOk = true;
            lastGoodSectionsRef.current.leagues = leagueBuilt;
          } else if (leagueBuilt.length > 0) {
            lastGoodSectionsRef.current.leagues = leagueBuilt;
          }
        }
      } catch (e) { console.warn('[leaderboard.js]', e); }

      // SECTION C1: Server-Aggregated Full-Field Hours Played
      try {
        const hRes = await commanderFetch(`/api/commander/members/hours?venue_id=${venueId}&period=${period}&limit=15`, fetchOpts);
        if (hRes.ok) {
          hoursOk = true;
          const hJson = await hRes.json().catch(() => null);
          const hd = apiData(hJson);
          const players = asArray(hd.players);
          if (roster.refused && Array.isArray(hd.roster)) {
            members = hd.roster;
            activeMembers = Number(hd.roster_total) || members.length;
            total = activeMembers;
            rosterOk = true;
          }
          if (players.length > 0 && players.some(p => Number(p.total_hours || 0) > 0)) {
            const maxH = Math.max(...players.map(p => Number(p.total_hours || 0)), 1);
            const periodLabel = PERIOD_OPTIONS.find(o => o.value === period)?.label || 'All Time';
            hoursBuilt.push({
              id: 'hours',
              title: `Hours Played - ${periodLabel}`,
              subtitle: `Full-Field Top ${players.length} By Play Time${!hd.has_session_data ? ' (Estimated From Visits)' : ''}`,
              scoreHeader: 'HOURS',
              source: 'auto',
              entries: players.slice(0, 12).map((p, i) => ({
                rank: p.rank || i + 1,
                name: mName(p),
                avatar: p.photo_url,
                score: Number(p.total_hours || 0),
                scoreDisplay: fmtHours(p.total_hours),
                detail: `${p.session_count || 0} Sessions · ${p.visit_count || 0} Visits · ${ti(p.membership_tier).l}`,
                barPct: Math.round((Number(p.total_hours || 0) / maxH) * 100),
                tier: p.membership_tier,
              })),
            });
          }
          lastGoodSectionsRef.current.hours = hoursBuilt;
        }
      } catch (e) { console.warn('[leaderboard.js]', e); }

      // SECTION C2-C4: Member Roster Boards (Visits, Today, VIP)
      if (rosterOk) {
        const byVisits = [...members]
          .filter(m => (m.total_visits || 0) > 0)
          .sort((a, b) => (b.total_visits || 0) - (a.total_visits || 0))
          .slice(0, 12);
        if (byVisits.length > 0) {
          const topV = byVisits[0].total_visits || 1;
          rosterBuilt.push({
            id: 'visits',
            title: 'Most Visits - All Time',
            subtitle: `Top ${byVisits.length} By Total Check-Ins · ${activeMembers} Active Members`,
            scoreHeader: 'VISITS',
            source: 'auto',
            entries: byVisits.map((m, i) => ({
              rank: i + 1,
              name: mName(m),
              avatar: m.photo_url,
              score: m.total_visits || 0,
              scoreDisplay: String(m.total_visits),
              detail: m.last_visit ? `Last Seen ${tAgo(m.last_visit)}` : 'Never Checked In',
              barPct: Math.round(((m.total_visits || 0) / topV) * 100),
              tier: m.membership_tier,
            })),
          });
        }

        const tStart = new Date();
        tStart.setHours(0, 0, 0, 0);
        const todayIn = [...members]
          .filter(m => m.last_visit && new Date(m.last_visit) >= tStart)
          .sort((a, b) => new Date(b.last_visit) - new Date(a.last_visit))
          .slice(0, 12);
        if (todayIn.length > 0) {
          rosterBuilt.push({
            id: 'today',
            title: "Today's Check-Ins",
            subtitle: `${todayIn.length} ${todayIn.length === 1 ? 'Player' : 'Players'} Today`,
            scoreHeader: 'CHECKED IN',
            source: 'auto',
            entries: todayIn.map((m, i) => ({
              rank: i + 1,
              name: mName(m),
              avatar: m.photo_url,
              score: m.total_visits || 0,
              scoreDisplay: tAgo(m.last_visit),
              detail: `${m.total_visits || 0} Lifetime Visits · ${ti(m.membership_tier).l}`,
              barPct: 0,
              tier: m.membership_tier,
            })),
          });
        }

        const tierOrder = { platinum: 0, gold: 1, vip: 2, silver: 3, annual: 4, monthly: 5, weekly: 6 };
        const vips = [...members]
          .filter(m => m.membership_tier && m.membership_tier !== 'daily')
          .sort((a, b) => (tierOrder[(a.membership_tier || '').toLowerCase()] ?? 99) - (tierOrder[(b.membership_tier || '').toLowerCase()] ?? 99) || (b.total_visits || 0) - (a.total_visits || 0))
          .slice(0, 12);
        if (vips.length > 0 && vips.some(m => (m.total_visits || 0) > 0)) {
          rosterBuilt.push({
            id: 'vip',
            title: 'VIP Hall Of Fame',
            subtitle: `${vips.length} Premium Members · Ranked By Tier And Activity`,
            scoreHeader: 'VISITS',
            source: 'auto',
            entries: vips.map((m, i) => ({
              rank: i + 1,
              name: mName(m),
              avatar: m.photo_url,
              score: m.total_visits || 0,
              scoreDisplay: String(m.total_visits || 0),
              detail: `${ti(m.membership_tier).l} · Member Since ${mSince(m.created_at)}`,
              barPct: 0,
              tier: m.membership_tier,
              tierBadge: true,
            })),
          });
        }
        lastGoodSectionsRef.current.roster = rosterBuilt;
        nextTotalMembers = total || members.length;
        setTotalMembers(nextTotalMembers);
      }

      const anySectionOk = customOk || leaguesOk || hoursOk || rosterOk;
      const allSectionsOk = customOk && leaguesOk && hoursOk && rosterOk;
      const built = [
        ...lastGoodSectionsRef.current.custom,
        ...lastGoodSectionsRef.current.leagues,
        ...lastGoodSectionsRef.current.hours,
        ...lastGoodSectionsRef.current.roster,
      ];

      if (built.length === 0) {
        built.push({
          id: 'setup',
          title: 'Leaderboard Setup',
          subtitle: 'Check In Members Or Create Custom Boards',
          scoreHeader: '',
          source: 'none',
          entries: [],
        });
      }

      if (fetchOpts.signal?.aborted) return;
      if (!anySectionOk) {
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(venueId, 'leaderboard');
          if (snap?.data && Array.isArray(snap.data.boards) && snap.data.boards.length > 0) {
            setBoards(snap.data.boards);
            if (Number.isFinite(snap.data.totalMembers)) setTotalMembers(snap.data.totalMembers);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
            return;
          }
        }
        setBoards(previous => (previous.length > 0 ? previous : built));
        return;
      }
      setBoards(built);
      setOfflineSnapLabel('');
      if (allSectionsOk) {
        markGood();
        saveTvBoardSnapshot(venueId, 'leaderboard', { boards: built, totalMembers: total || members.length });
      }
    } catch (err) {
      if (err?.name !== 'AbortError') console.warn('[LeaderboardDisplay]', err);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, period, displayMode, poyFormula, pinnedLeagueId, markGood]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const p = setInterval(() => fetchData(controller.signal), 30000);
    const c = setInterval(() => setNow(new Date()), 1000);
    return () => { controller.abort(); clearInterval(p); clearInterval(c); };
  }, [venueId, fetchData, setNow]);

  useEffect(() => {
    if (boards.length <= 1) {
      setActiveIdx(0);
      return;
    }
    const r = setInterval(() => setActiveIdx(p => (p + 1) % boards.length), 12000);
    return () => clearInterval(r);
  }, [boards.length]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['members', 'leaderboards', 'leagues'] });
  useCommanderSync(venueId, () => fetchData(), { entities: ['tournaments'] });
  useTvRealtime(venueId, () => fetchData(), {
    events: ['config', 'takeover', 'emergency'],
    enabled: Boolean(venueId),
  });

  const goFS = () => {
    requestElementFullscreen(document.documentElement);
  };

  const board = boards[activeIdx] || boards[0];
  const hasPrizeLadder = Boolean(board && ((board.prizes && board.prizes.length > 0) || board.prizePoolTotal));
  const activeLeagueId = board?.source === 'league' ? (board.leagueId || pinnedLeagueId || null) : (pinnedLeagueId || null);

  // Fire-and-forget sponsor impression beacon when a sponsored league board is shown on TV
  useEffect(() => {
    if (!activeLeagueId || !board?.sponsor?.name) return;
    const key = String(activeLeagueId);
    if (trackedTvSponsorsRef.current.has(key)) return;
    trackedTvSponsorsRef.current.add(key);
    sendTvSponsorBeacon(key, 'impression');
  }, [activeLeagueId, board?.sponsor?.name]);

  // Optional Supabase Realtime broadcast listener via dynamic import ONLY after mount
  useEffect(() => {
    if (!activeLeagueId) return undefined;
    let active = true;
    let channel = null;
    let client = null;
    import('../../../src/lib/supabase')
      .then((mod) => {
        if (!active) return;
        client = mod?.supabase || mod?.default || null;
        if (!client || typeof client.channel !== 'function') return;
        channel = client
          .channel(`league:${activeLeagueId}:updated`)
          .on('broadcast', { event: 'updated' }, () => { if (active) fetchData(); })
          .on('broadcast', { event: '*' }, () => { if (active) fetchData(); })
          .subscribe();
      })
      .catch(() => {});
    return () => {
      active = false;
      if (channel && client && typeof client.removeChannel === 'function') {
        try { client.removeChannel(channel); } catch { /* ignore */ }
      }
    };
  }, [activeLeagueId, fetchData]);

  const content = (
    <>
      <SEOHead
        title="Commander - Leaderboard Display"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <InlineStyle css={`
        @keyframes slideIn { from { opacity: 0; transform: translateX(-24px); } to { opacity: 1; transform: translateX(0); } }
        @keyframes barGrow { from { width: 0; } }
        .lb-row { animation: slideIn 0.35s ease-out forwards; opacity: 0; }
        .bar-fill { animation: barGrow 0.6s ease-out forwards; }
      `} />

      <TvDisplayShell
        screenName="Leaderboard"
        venueId={venueId}
        venueName={venueName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={tr(staleLabel) || offlineSnapLabel}
        isPreview={isPreview}
      >
      <div
        onClick={goFS}
        className={`bg-black text-white font-sans select-none flex flex-col ${portrait.preview}`}
        style={{ height: 'var(--commander-public-viewport, 100vh)' }}
      >
        {/* HEADER */}
        <div className={`cmd-device-band bg-[#0C55C0] px-4 sm:px-8 cmd-tv-desktop-px-8 py-4 flex flex-wrap items-center justify-between flex-shrink-0 gap-4 ${portrait.header} ${portrait.leaderboardHeader}`}>
          <div className={`min-w-[min(100%,12rem)] flex-1 ${portrait.identity}`}>
            <div className={`flex items-center gap-3 ${portrait.heading}`}>
              {isPreview && (
              <CobaltDisplayPreviewTools title="Leaderboard Display" manageHref="/commander/leaderboard-builder" manageLabel="Build Leaderboards">
                <DisplayPreviewBackButton />
              </CobaltDisplayPreviewTools>
            )}
              <Trophy className="w-8 h-8 text-[#F2F7FF] shrink-0" />
              <h1 className={`text-3xl font-extrabold truncate ${portrait.title}`}>{board?.title ? tr(board.title) : tr('Leaderboard')}</h1>
              {bilingual.badgeLabel && (
                <span data-tv-bilingual-badge={bilingual.mode} className="text-lg bg-[#040D18]/60 border border-white/30 px-2.5 py-0.5 rounded-full font-bold">
                  {bilingual.badgeLabel}
                </span>
              )}
              {board?.source === 'custom' && <span className="text-lg bg-[#040D18]/60 border border-white/30 px-2.5 py-0.5 rounded-full font-bold">{tr('CUSTOM')}</span>}
              {board?.source === 'league' && <span className="text-lg bg-[#1054AE]/30 text-[#F2F7FF] px-2.5 py-0.5 rounded-full font-bold">{board.pinned ? tr('PINNED LEAGUE') : tr('LEAGUE')}</span>}
              {board?.liveProjected?.active && (
                <span
                  data-testid="tv-league-live-projected-pill"
                  className="text-lg bg-[#0D192E] text-[#F2F7FF] border border-[#F2F7FF]/50 px-2.5 py-0.5 rounded-full font-extrabold uppercase"
                >
                  {tr('Live · As-It-Stands')}
                </span>
              )}
              {board?.source === 'poy' && <span className="text-lg bg-[#040D18]/45 text-[#F2F7FF] border border-[#1054AE]/50 px-2.5 py-0.5 rounded-full font-bold">{tr('POY STANDINGS')}</span>}
              {board?.source === 'career' && <span className="text-lg bg-[#040D18]/45 text-[#F2F7FF] border border-[#1054AE]/50 px-2.5 py-0.5 rounded-full font-bold">{tr('CAREER LEADERS')}</span>}
            </div>
            <p className={`text-lg text-[#DCE8F5] mt-0.5 truncate ${portrait.subtitle}`}>
              {venueName ? `${venueName} · ` : ''}{board?.subtitle}
            </p>
            {(board?.cutLineLabel || board?.secondaryAwardLabel || (board?.source === 'league' && asArray(board?.bubbleWatch?.top_climbers).length > 0)) && (
              <div className="flex flex-wrap items-center gap-2 mt-1.5" data-testid="tv-league-header-highlights">
                {board.cutLineLabel && (
                  <span className="px-2.5 py-0.5 rounded-full text-sm font-bold bg-[#040D18]/50 border border-white/25 text-[#F2F7FF]">
                    {board.cutLineLabel}
                  </span>
                )}
                {board.secondaryAwardLabel && (
                  <span className="px-2.5 py-0.5 rounded-full text-sm font-bold bg-[#040D18]/50 border border-white/25 text-[#DCE8F5]">
                    {board.secondaryAwardLabel}
                  </span>
                )}
                {board?.source === 'league' && asArray(board?.bubbleWatch?.top_climbers).length > 0 && (
                  <span
                    data-testid="tv-league-bubble-watch-pill"
                    className="px-2.5 py-0.5 rounded-full text-sm font-bold bg-[#0D192E] border border-[#1054AE]/60 text-[#F2F7FF]"
                  >
                    {tr('Bubble Watch')}: {asArray(board.bubbleWatch.top_climbers).slice(0, 2).map((c) => `${c.player_name} (+${c.rank_delta})`).join(' · ')}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className={`flex flex-wrap items-center gap-4 min-w-0 ${portrait.actions}`}>
            {isPreview && (
              <div className={`flex items-center gap-1.5 bg-[#040D18]/35 p-1 rounded-full border border-white/15 ${portrait.selector}`} onClick={e => e.stopPropagation()}>
                <SatinChip
                  selected={displayMode === 'standard'}
                  onClick={() => setDisplayMode('standard')}
                  className="px-3 py-1 text-lg font-bold"
                >
                  {tr('Room Boards')}
                </SatinChip>
                <SatinChip
                  selected={displayMode === 'poy'}
                  onClick={() => setDisplayMode('poy')}
                  className="px-3 py-1 text-lg font-bold"
                >
                  {tr('POY Standings')}
                </SatinChip>
                <SatinChip
                  selected={displayMode === 'career'}
                  onClick={() => setDisplayMode('career')}
                  data-testid="tv-career-leaders-toggle"
                  className="px-3 py-1 text-lg font-bold"
                >
                  {tr('All-Time Career Leaders')}
                </SatinChip>
              </div>
            )}
            {!isPreview && (board?.source === 'league' || displayMode === 'career') && (
              <div className={`flex items-center ${portrait.selector}`} onClick={e => e.stopPropagation()}>
                <SatinButton
                  size="sm"
                  variant="secondary"
                  data-testid="tv-career-leaders-toggle"
                  onClick={() => setDisplayMode(m => (m === 'career' ? 'standard' : 'career'))}
                >
                  {displayMode === 'career' ? tr('Season Standings') : tr('All-Time Career Leaders')}
                </SatinButton>
              </div>
            )}
            {isPreview && displayMode === 'standard' && (
              <div className={`flex items-center gap-1.5 bg-black/25 p-1 rounded-full ${portrait.selector}`} onClick={e => e.stopPropagation()}>
                {PERIOD_OPTIONS.map(opt => (
                  <SatinChip
                    key={opt.value}
                    selected={period === opt.value}
                    onClick={() => setPeriod(opt.value)}
                    className="px-3 py-1 text-lg font-bold"
                  >
                    {opt.label}
                  </SatinChip>
                ))}
              </div>
            )}
            <div className={`text-right ${portrait.leaderboardTime}`}>
              <p className="text-xl sm:text-3xl cmd-tv-desktop-text-3xl font-mono font-bold tabular-nums whitespace-nowrap">
                {formatClientTime(now, { hour: 'numeric', minute: '2-digit' })}
              </p>
              {boards.length > 1 && (
                <div className={`flex gap-2 justify-end mt-1.5 ${portrait.boardNavigation}`}>
                  {boards.map((b, i) => (
                    <SatinButton variant="secondary"
                      key={b.id || i}
                      onClick={e => { e.stopPropagation(); setActiveIdx(i); }}
                      aria-label={b.title}
                      className={`h-2.5 rounded-full transition-all duration-300 cursor-pointer border-0 ${i === activeIdx ? 'w-7' : 'w-2.5 hover:bg-white/60'}`}
                      title={b.title}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* CONTENT */}
        <div className={`cmd-tv-split-row flex-1 overflow-hidden min-h-0 flex ${portrait.body}`}>
          {loading ? (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin" />
            </div>
          ) : !board || board.entries.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-6 px-8">
              <Trophy className="w-20 h-20 text-[#9FB3C8]" />
              <div className="text-center max-w-lg">
                <p className="text-3xl font-bold text-[#9FB3C8] mb-4">{tr('No Leaderboard Data Yet')}</p>
                <div className="cmd-device-sheet text-left rounded-xl p-6 border border-white/10 space-y-3">
                  <p className="text-lg text-[#9FB3C8] font-semibold uppercase tracking-wider mb-3">How To Get Started:</p>
                  <div className="flex items-start gap-3 text-lg text-[#9FB3C8]"><span className="font-bold text-[#F2F7FF]">1.</span><p><strong className="text-white">Add Members</strong> - Register Players In Members</p></div>
                  <div className="flex items-start gap-3 text-lg text-[#9FB3C8]"><span className="font-bold text-[#F2F7FF]">2.</span><p><strong className="text-white">Check In Players</strong> - Track Visits Via Kiosk Or Manual Check-In</p></div>
                  <div className="flex items-start gap-3 text-lg text-[#9FB3C8]"><span className="font-bold text-[#F2F7FF]">3.</span><p><strong className="text-white">Create Custom Boards</strong> - Use Leaderboard Builder For Custom Boards</p></div>
                  <div className="flex items-start gap-3 text-lg text-[#9FB3C8]"><span className="font-bold text-[#F2F7FF]">4.</span><p><strong className="text-white">Create A League</strong> - Set Up A Poker League With Custom Points</p></div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Rankings Column - 10ft Readable TV Typography */}
              <div className={`flex-1 overflow-y-auto px-8 py-4 ${portrait.rankings}`}>
                <div className={`flex items-center px-4 py-2 text-lg text-[#9FB3C8] uppercase tracking-widest font-bold border-b border-white/10 mb-2 ${portrait.columns}`}>
                  <span className="w-20 text-center">{tr('Rank')}</span>
                  <span className="flex-1 pl-3">{tr('Player')}</span>
                  <span className="w-44 text-right">{tr(board.scoreHeader)}</span>
                </div>

                {board.entries.map((entry, i) => {
                  const rank = entry.rank || i + 1;
                  const isTop3 = rank <= 3;
                  const mc = isTop3 ? MEDAL[rank - 1] : null;
                  const t = ti(entry.tier);

                  return (
                    <Fragment key={`${board.id}-${i}`}>
                    <div
                      className={`lb-row cmd-tv-row flex items-center px-4 py-3 rounded-xl mb-1.5 ${portrait.row}`}
                      data-rank={rank}
                      style={{
                        animationDelay: `${i * 45}ms`,
                      }}
                    >
                      {/* Rank */}
                      <div className={`w-20 flex items-center justify-center flex-shrink-0 gap-1 ${portrait.rank}`}>
                        {rank === 1 ? (
                          <span className="inline-flex items-center gap-1 text-2xl font-black text-[#F2F7FF]">
                            <Crown className="w-6 h-6" /> 1st
                          </span>
                        ) : isTop3 ? (
                          <span className="text-2xl font-extrabold" style={{ color: mc }}>{MEDAL_LABEL[rank - 1]}</span>
                        ) : (
                          <span className="text-xl font-bold text-[#9FB3C8] font-mono">{rank}</span>
                        )}
                      </div>

                      {/* Player */}
                      <div className={`flex-1 flex items-center gap-4 min-w-0 pl-2 ${portrait.player}`}>
                        <div
                          className={`w-12 h-12 rounded-full flex-shrink-0 flex items-center justify-center overflow-hidden ${portrait.avatar}`}
                          style={{ background: mc ? `${mc}24` : 'rgba(255,255,255,0.08)', border: mc ? `2px solid ${mc}70` : '2px solid rgba(255,255,255,0.1)' }}
                        >
                          {entry.avatar
                            ? <img src={entry.avatar} alt={entry.name} className="w-full h-full object-cover" loading="lazy" />
                            : <span className="text-lg font-extrabold" style={{ color: mc || '#BDD0E2' }}>{entry.name?.charAt(0)?.toUpperCase()}</span>}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-3 flex-wrap">
                            <span className={`font-bold truncate ${isTop3 ? 'text-white text-3xl' : 'text-[#DCE8F5] text-2xl'} ${portrait.playerName}`}>
                              {entry.name}
                            </span>
                            {entry.tierBadge && (
                              <span className="text-lg font-bold px-2.5 py-0.5 rounded-full flex-shrink-0" style={{ background: `${t.c}22`, color: t.c, border: `1px solid ${t.c}44` }}>
                                {t.l}
                              </span>
                            )}
                            {entry.clinched && (
                              <span className="text-lg font-extrabold px-2.5 py-0.5 rounded-full flex-shrink-0 bg-[#1054AE]/30 text-[#F2F7FF] border border-[#1054AE]/50">{tr('Clinched')}</span>
                            )}
                            {entry.division && (
                              <span className="text-lg font-bold px-2.5 py-0.5 rounded-full flex-shrink-0 bg-[#1B3753] text-[#BDD0E2] border border-[#445E77]">{entry.division}</span>
                            )}
                            {asArray(entry.streakBadges).map((badge) => (
                              <span key={badge} className="text-lg font-bold px-2.5 py-0.5 rounded-full flex-shrink-0 bg-[#0A1829] text-[#F2F7FF] border border-[#1054AE]/60">
                                {badge}
                              </span>
                            ))}
                            {entry.rankDelta !== 0 && board?.source === 'league' && (
                              <span className="text-lg font-bold text-[#BDD0E2] flex-shrink-0">{entry.rankDelta > 0 ? `${tr('Up')} ${entry.rankDelta}` : `${tr('Down')} ${Math.abs(entry.rankDelta)}`}</span>
                            )}
                            {board?.source === 'poy' && entry.wins > 0 && (
                              <span className="inline-flex items-center gap-1 text-lg font-extrabold px-2.5 py-0.5 rounded-full flex-shrink-0 bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/45">
                                <Trophy className="w-3.5 h-3.5" />
                                {entry.wins} {entry.wins === 1 ? 'Win' : 'Wins'}
                              </span>
                            )}
                            {board?.source === 'poy' && entry.finalTables > 0 && (
                              <span className="inline-flex items-center gap-1 text-lg font-bold px-2.5 py-0.5 rounded-full flex-shrink-0 bg-[#0C55C0]/25 text-[#F2F7FF] border border-[#1054AE]/40">
                                <Award className="w-3.5 h-3.5" />
                                {entry.finalTables} Final {entry.finalTables === 1 ? 'Table' : 'Tables'}
                              </span>
                            )}
                            {board?.source === 'career' && entry.titles > 0 && (
                              <span className="inline-flex items-center gap-1 text-lg font-extrabold px-2.5 py-0.5 rounded-full flex-shrink-0 bg-[#1054AE]/30 text-[#F2F7FF] border border-[#1054AE]/50">
                                <Crown className="w-3.5 h-3.5" />
                                {entry.titles} {entry.titles === 1 ? tr('Title') : tr('Titles')}
                              </span>
                            )}
                            {board?.source === 'career' && entry.wins > 0 && (
                              <span className="inline-flex items-center gap-1 text-lg font-bold px-2.5 py-0.5 rounded-full flex-shrink-0 bg-[#0C55C0]/25 text-[#F2F7FF] border border-[#1054AE]/40">
                                <Trophy className="w-3.5 h-3.5" />
                                {entry.wins} {entry.wins === 1 ? tr('Win') : tr('Wins')}
                              </span>
                            )}
                          </div>
                          {entry.detail && <p className={`text-lg text-[#9FB3C8] truncate mt-0.5 ${portrait.playerDetail}`}>{entry.detail}</p>}
                          {entry.barPct > 0 && (
                            <div className="h-1.5 bg-white/10 rounded-full mt-1.5 overflow-hidden" style={{ maxWidth: '280px' }}>
                              <div
                                className="bar-fill h-full rounded-full"
                                style={{
                                  width: `${entry.barPct}%`,
                                  animationDelay: `${i * 45 + 150}ms`,
                                  background: mc ? `linear-gradient(90deg, ${mc}, ${mc}88)` : 'linear-gradient(90deg, #1054AE, #1054AE)',
                                }}
                              />
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Score */}
                      <div className={`w-44 text-right flex-shrink-0 pl-3 ${portrait.score}`}>
                        <div className={`font-mono font-extrabold ${isTop3 ? 'text-3xl' : 'text-2xl text-[#DCE8F5]'}`} style={mc ? { color: mc } : {}}>
                          {entry.scoreDisplay}
                        </div>
                      </div>
                    </div>
                    {entry.cutAfter && (
                      <div className="flex items-center gap-3 px-4 my-2" role="separator" aria-label={tr('Championship Cut Line')}>
                        <div className="flex-1 border-t-2 border-dashed border-[#1054AE]" />
                        <span className="text-lg font-extrabold uppercase tracking-widest text-[#F2F7FF]">{tr('Championship Cut Line')}</span>
                        <div className="flex-1 border-t-2 border-dashed border-[#1054AE]" />
                      </div>
                    )}
                    </Fragment>
                  );
                })}
              </div>

              {/* Right-Rail Prize Pool Payout Ladder */}
              {hasPrizeLadder && (
                <div className={`cmd-tv-side-rail w-80 cmd-tv-panel m-3 p-6 flex flex-col flex-shrink-0 ${portrait.prizes}`}>
                  <div className="flex items-center gap-2 mb-4">
                    <Award className="w-6 h-6 text-[#F2F7FF]" />
                    <h2 className="text-xl font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                      {tr('Prize Ladder')}
                    </h2>
                  </div>

                  {board.prizePoolTotal > 0 && (
                    <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-xl p-4 mb-4 text-center">
                      <p className="text-lg uppercase tracking-widest text-[#BDD0E2] font-bold">{tr('Total Prize Pool')}</p>
                      <p className="text-4xl font-black text-[#F2F7FF] mt-1">
                        ${Number(board.prizePoolTotal).toLocaleString()}
                      </p>
                    </div>
                  )}

                  <div className={`space-y-2 overflow-y-auto flex-1 ${portrait.prizeList}`}>
                    {asArray(board.prizes).map((p, idx) => (
                      <div key={idx} className={`bg-[#0A1829] border border-[#445E77]/60 rounded-xl px-4 py-3 flex items-center justify-between ${portrait.prize}`}>
                        <span className="text-lg font-bold text-[#BDD0E2]">{p.label}</span>
                        <span className="text-xl font-black text-[#F2F7FF] font-mono inline-flex items-center gap-0.5">
                          {p.amount > 0 ? <><DollarSign className="w-4 h-4" />{p.amount.toLocaleString()}</> : (p.text || 'Prize')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* TICKER */}
        <div className="flex-shrink-0">
          <DealerTicker accentColor="#1054AE" bgColor="#000" fontSize={22} borderColor="rgba(255,255,255,0.1)" speed={50} showBorder={true} />
        </div>

        {/* FOOTER */}
        <div className={`border-t border-white/10 px-6 py-2 flex items-center justify-between flex-shrink-0 ${portrait.footer}`}>
          <p className="text-[#9FB3C8] text-lg">
            {boards.length > 1 ? `Board ${activeIdx + 1}/${boards.length} · ` : ''}
            {totalMembers > 0 ? `${totalMembers} Members · ` : ''}
            {tr('Auto-Refreshes')}
          </p>
          <p className="text-[#9FB3C8] text-lg tracking-wider">{tr('Powered By Smarter.Poker')}</p>
        </div>
      </div>
      </TvDisplayShell>
    </>
  );

  return content;
}
