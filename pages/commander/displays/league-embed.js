/**
 * Embeddable Live League Standings Widget (2026-12-13, leagues phase 2; enhanced phase 3)
 * /commander/displays/league-embed?league_id=<id>[&limit=25][&theme=light][&lang=es]
 *
 * The one-line iframe a card room or bar league drops on its own website.
 * Reads the public feed (shortened names, no ids, no money per player),
 * supports bilingual English/Spanish (?lang=es or venue bilingual setting),
 * renders the Sponsor Banner when configured, and includes an interactive
 * "Points Available Tonight" mini-calculator pill.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Trophy, Calculator } from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { SatinChip } from '../../../src/components/commander/shared/Satin';
import { apiData, apiFailed, readJson } from '../../../src/lib/commander/apiShape';
import { computePointsAvailableTonight } from '../../../src/lib/commander/leagueEscrow';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';

export { computePointsAvailableTonight };

const POLL_MS = 60000;
const FIELD_PRESETS = [18, 27, 45];

function sendSponsorBeacon(leagueId, eventType, surface) {
  if (!leagueId || typeof window === 'undefined') return;
  try {
    const payload = JSON.stringify({
      league_id: String(leagueId),
      event_type: eventType,
      surface,
    });
    if (eventType === 'click' && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      navigator.sendBeacon('/api/commander/public/league-sponsor-track', blob);
      return;
    }
    fetch('/api/commander/public/league-sponsor-track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch { /* fire-and-forget */ }
}

function getRowDivision(s) {
  const raw = String(s?.division || '').trim().toLowerCase();
  if (raw === 'championship') return 'Championship';
  if (raw === 'silver' || s?.silver_qualified) return 'Silver';
  if (raw === 'wildcard' || s?.wildcard_qualified) return 'Wildcard';
  return null;
}

function getRowStreakBadges(s) {
  const out = [];
  const add = (label) => {
    if (label && !out.includes(label)) out.push(label);
  };
  if (Array.isArray(s?.streak_badges)) {
    for (const b of s.streak_badges) add(typeof b === 'string' ? b : b?.label);
  }
  if (Array.isArray(s?.badges)) {
    for (const b of s.badges) add(typeof b === 'string' ? b : b?.label);
  }
  if (s?.ironman || s?.is_ironman) add('Ironman');
  if (s?.ft_machine || s?.is_ft_machine) add('FT Machine');
  if (s?.bounty_hunter || s?.is_bounty_hunter) add('Bounty Hunter');
  if (s?.defending_champion || s?.is_defending_champion) add('Defending Champ');
  return out;
}

export default function LeagueEmbedWidget() {
  const router = useRouter();
  const { league_id: leagueId, limit, theme, lang: queryLang, bilingual: queryBilingual, venue_id: queryVenueId } = router.query;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tonightField, setTonightField] = useState(27);
  const [showCalcDetail, setShowCalcDetail] = useState(false);
  const [langOverride, setLangOverride] = useState('');
  const trackedImpressionsRef = useRef(new Set());

  const resolvedVenueId = queryVenueId || data?.league?.venue_id || null;
  const bilingual = useVenueBilingualMode(resolvedVenueId, queryLang || queryBilingual);
  const effectiveLang = useMemo(() => {
    if (langOverride === 'es' || langOverride === 'en') return langOverride;
    const rawQ = String(queryLang || queryBilingual || '').trim().toLowerCase();
    if (rawQ === 'es' || rawQ === 'es_only' || rawQ === 'spanish') return 'es';
    if (rawQ === 'en') return 'en';
    if (bilingual.mode === 'es_only' || bilingual.activeLang === 'es') return 'es';
    return 'en';
  }, [langOverride, queryLang, queryBilingual, bilingual.mode, bilingual.activeLang]);

  const es = effectiveLang === 'es';
  const light = theme === 'light';

  const load = useCallback(async () => {
    if (!leagueId) return;
    try {
      const res = await fetch(
        `/api/commander/public/league-standings?league_id=${encodeURIComponent(leagueId)}&limit=${encodeURIComponent(limit || 25)}`
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError('Standings Are Not Public For This League');
        return;
      }
      setError('');
      setData(apiData(json));
    } catch {
      setError('Standings Unavailable');
    }
  }, [leagueId, limit]);

  useEffect(() => {
    if (!router.isReady) return undefined;
    load();
    return undefined;
  }, [router.isReady, load]);

  useVisibilityPolling(() => {
    load();
  }, POLL_MS, { enabled: Boolean(router.isReady && leagueId) });

  // Fire-and-forget sponsor impression beacon once per league load
  useEffect(() => {
    if (!leagueId || !data?.league?.sponsor?.name) return;
    const key = String(leagueId);
    if (trackedImpressionsRef.current.has(key)) return;
    trackedImpressionsRef.current.add(key);
    sendSponsorBeacon(key, 'impression', 'embed');
  }, [leagueId, data?.league?.sponsor?.name]);

  // Optional Supabase Realtime broadcast listener via dynamic import ONLY after mount
  useEffect(() => {
    if (!router.isReady || !leagueId) return undefined;
    let active = true;
    let channel = null;
    let client = null;
    import('../../../src/lib/supabase')
      .then((mod) => {
        if (!active) return;
        client = mod?.supabase || mod?.default || null;
        if (!client || typeof client.channel !== 'function') return;
        channel = client
          .channel(`league:${leagueId}:updated`)
          .on('broadcast', { event: 'league_updated' }, () => { if (active) load(); })
          .on('broadcast', { event: '*' }, () => { if (active) load(); })
          .subscribe();
      })
      .catch(() => {});
    return () => {
      active = false;
      if (channel && client && typeof client.removeChannel === 'function') {
        try { client.removeChannel(channel); } catch { /* ignore */ }
      }
    };
  }, [router.isReady, leagueId, load]);

  const tonightPoints = useMemo(
    () => computePointsAvailableTonight(data?.league?.scoring_rules, { fieldSize: tonightField }),
    [data?.league?.scoring_rules, tonightField]
  );

  const bg = light ? 'bg-white text-[#0B1B30]' : 'bg-[#0D192E] text-[#F2F7FF]';
  const sub = light ? 'text-[#36506E]' : 'text-[#9FB3C8]';
  const cardBg = light ? 'bg-[#EEF3F9]' : 'bg-[#1B3753]';
  const ptsUnit = es ? 'Ptos' : 'Pts';

  return (
    <main className={`${bg} min-h-screen p-3 font-sans`} data-embed-lang={effectiveLang}>
      <SEOHead
        title={
          data?.league?.name
            ? `${data.league.name} ${es ? 'Posiciones' : 'Standings'}`
            : es ? 'Posiciones De La Liga' : 'League Standings'
        }
      />
      {error ? (
        <p className={`text-sm ${sub}`}>
          {es && error === 'Standings Are Not Public For This League'
            ? 'Las Posiciones No Son Públicas Para Esta Liga'
            : es && error === 'Standings Unavailable'
              ? 'Posiciones No Disponibles'
              : error}
        </p>
      ) : !data ? (
        <p className={`text-sm ${sub}`}>{es ? 'Cargando Posiciones...' : 'Loading Standings...'}</p>
      ) : (
        <div className="space-y-2.5">
          {/* Header + Bilingual Toggle */}
          <header className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-lg font-bold flex items-center gap-1.5 flex-wrap">
                <Trophy className="w-4 h-4 shrink-0 text-[#1054AE]" aria-hidden="true" />
                <span className="truncate">{data.league.name}</span>
                {data.live_projected?.active && (
                  <span
                    data-testid="league-embed-live-projected-pill"
                    className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[#1054AE] text-[#F2F7FF]"
                  >
                    {es ? 'En Vivo · Proyección Actual' : 'Live · As-It-Stands'}
                  </span>
                )}
              </h1>
              <p className={`text-xs ${sub}`}>
                {data.league.season ? `${data.league.season} · ` : ''}
                {data.summary.total_events} {es ? 'De' : 'Of'} {data.summary.planned_events} {es ? 'Eventos' : 'Events'}
                {' · '}
                {data.summary.total_players} {es ? 'Jugadores' : 'Players'}
                {data.summary.prize_pool > 0
                  ? ` · $${Number(data.summary.prize_pool).toLocaleString()} ${es ? 'Bolsa' : 'Pool'}`
                  : ''}
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <SatinChip
                selected={!es}
                onClick={() => setLangOverride('en')}
                className="px-2.5 py-1 text-[11px] font-bold"
              >
                EN
              </SatinChip>
              <SatinChip
                selected={es}
                onClick={() => setLangOverride('es')}
                className="px-2.5 py-1 text-[11px] font-bold"
              >
                ES
              </SatinChip>
            </div>
          </header>

          {/* Sponsor Banner (when configured on the league) */}
          {data.league.sponsor?.name && (
            <div
              data-testid="league-embed-sponsor-banner"
              className={`flex items-center gap-2.5 rounded-lg px-3 py-2 border border-[#1054AE]/40 ${cardBg}`}
            >
              {data.league.sponsor.logo_url && (
                <img
                  src={data.league.sponsor.logo_url}
                  alt={data.league.sponsor.name}
                  className="h-7 w-auto rounded object-contain shrink-0"
                />
              )}
              <span className="text-xs leading-snug">
                {es ? 'Presentado Por ' : 'Presented By '}
                {data.league.sponsor.url ? (
                  <a
                    href={data.league.sponsor.url}
                    target="_blank"
                    rel="noopener noreferrer sponsored"
                    onClick={() => sendSponsorBeacon(leagueId, 'click', 'embed')}
                    className="font-bold underline"
                  >
                    {data.league.sponsor.name}
                  </a>
                ) : (
                  <strong>{data.league.sponsor.name}</strong>
                )}
                {data.league.sponsor.tagline ? ` · ${data.league.sponsor.tagline}` : ''}
              </span>
            </div>
          )}

          {/* Points Available Tonight Mini-Calculator Pill */}
          <div
            data-testid="league-embed-points-tonight-pill"
            className={`rounded-lg px-3 py-2 border border-[#1054AE]/50 ${cardBg} space-y-2`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold">
                <Calculator className="w-3.5 h-3.5 text-[#1054AE]" aria-hidden="true" />
                <span>{es ? 'Puntos Disponibles Esta Noche' : 'Points Available Tonight'}</span>
                <span className="px-2 py-0.5 rounded-full bg-[#1054AE] text-white font-mono text-[11px]">
                  {es ? 'Hasta' : 'Up To'} {tonightPoints.first_place_points} {ptsUnit}
                </span>
              </div>
              <SatinChip
                selected={showCalcDetail}
                onClick={() => setShowCalcDetail((prev) => !prev)}
                className="px-2.5 py-0.5 text-[11px] font-semibold"
              >
                {showCalcDetail
                  ? (es ? 'Ocultar' : 'Hide')
                  : (es ? 'Calcular Por Campo' : 'Field Calculator')}
              </SatinChip>
            </div>

            {showCalcDetail && (
              <div className="pt-1 border-t border-[#445E77]/40 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1">
                  <span className={sub}>{es ? 'Campo:' : 'Entrants:'}</span>
                  {FIELD_PRESETS.map((sz) => (
                    <SatinChip
                      key={sz}
                      selected={tonightField === sz}
                      onClick={() => setTonightField(sz)}
                      className="px-2 py-0.5 text-[11px] font-bold"
                    >
                      {sz}
                    </SatinChip>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                  <span>
                    1st: <strong>{tonightPoints.first_place_points} {ptsUnit}</strong>
                  </span>
                  <span>
                    {es ? 'Mesa Final' : 'Final Table'}: <strong>{tonightPoints.final_table_points} {ptsUnit}</strong>
                  </span>
                  <span>
                    {es ? 'Asistencia' : 'Show-Up'}: <strong>{tonightPoints.show_up_points} {ptsUnit}</strong>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Standings List */}
          <ol className="space-y-1">
            {data.standings.map((s) => {
              const divisionLabel = getRowDivision(s);
              const streakBadges = getRowStreakBadges(s);
              return (
              <li key={`${s.rank}-${s.name}`}>
                <div className={`flex items-center gap-2 px-2.5 py-1.5 rounded ${cardBg}`}>
                  <span className="w-7 font-bold">{s.rank}</span>
                  <span
                    className={`w-8 text-xs font-bold ${
                      s.rank_delta > 0 ? 'text-[#F2F7FF]' : s.rank_delta < 0 ? 'text-[#DC2626]' : sub
                    }`}
                  >
                    {s.rank_delta > 0 ? `+${s.rank_delta}` : s.rank_delta < 0 ? `${s.rank_delta}` : '-'}
                  </span>
                  <span className="flex-1 min-w-0 truncate">
                    {s.name}
                    {s.team_name ? <span className={`ml-1 text-xs ${sub}`}>({s.team_name})</span> : null}
                  </span>
                  {divisionLabel && (
                    <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#445E77] text-[#BDD0E2] shrink-0">
                      {divisionLabel}
                    </span>
                  )}
                  {streakBadges.map((b) => (
                    <span
                      key={b}
                      className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#0A1829] border border-[#1054AE]/60 text-[#F2F7FF] shrink-0"
                    >
                      {b}
                    </span>
                  ))}
                  {s.clinched && (
                    <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#1054AE] text-white shrink-0">
                      {es ? 'Asegurado' : 'Clinched'}
                    </span>
                  )}
                  <span className="font-bold font-mono shrink-0">
                    {s.points} {ptsUnit}
                  </span>
                </div>
                {data.summary.cut_line_rank === s.rank && (
                  <div className="text-[10px] font-bold uppercase text-center border-b-2 border-[#1054AE] my-1 py-0.5">
                    {data.league.championship_name || (es ? 'Campeonato' : 'Championship')}{' '}
                    {es ? 'Línea De Corte' : 'Cut Line'}
                    {data.summary.cut_line_points != null ? ` (${data.summary.cut_line_points} ${ptsUnit})` : ''}
                  </div>
                )}
              </li>
              );
            })}
          </ol>

          <p className={`text-[10px] text-right ${sub}`}>
            {es ? 'Posiciones En Vivo Por Smarter.Poker' : 'Live Standings By Smarter.Poker'}
          </p>
        </div>
      )}
    </main>
  );
}
