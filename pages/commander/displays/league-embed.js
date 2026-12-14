/**
 * Embeddable Live League Standings Widget (2026-12-13, leagues phase 2)
 * /commander/displays/league-embed?league_id=<id>[&limit=25][&theme=light]
 *
 * The one-line iframe a card room or bar league drops on its own website.
 * Reads the public feed (shortened names, no ids, no money per player) and
 * refreshes every minute. Answers only for leagues whose owner left Public
 * Standings on.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import { apiData, apiFailed, readJson } from '../../../src/lib/commander/apiShape';

const POLL_MS = 60000;

export default function LeagueEmbedWidget() {
  const router = useRouter();
  const { league_id: leagueId, limit, theme } = router.query;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const light = theme === 'light';

  const load = useCallback(async () => {
    if (!leagueId) return;
    try {
      const res = await fetch(`/api/commander/public/league-standings?league_id=${encodeURIComponent(leagueId)}&limit=${encodeURIComponent(limit || 25)}`);
      const json = await readJson(res);
      if (apiFailed(res, json)) { setError('Standings Are Not Public For This League'); return; }
      setError('');
      setData(apiData(json));
    } catch {
      setError('Standings Unavailable');
    }
  }, [leagueId, limit]);

  useEffect(() => {
    if (!router.isReady) return undefined;
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [router.isReady, load]);

  const bg = light ? 'bg-white text-[#0B1B30]' : 'bg-[#0D192E] text-[#F2F7FF]';
  const sub = light ? 'text-[#36506E]' : 'text-[#9FB3C8]';
  return (
    <main className={`${bg} min-h-screen p-3 font-sans`}>
      <SEOHead title={data?.league?.name ? `${data.league.name} Standings` : 'League Standings'} />
      {error ? <p className={`text-sm ${sub}`}>{error}</p> : !data ? <p className={`text-sm ${sub}`}>Loading Standings...</p> : (
        <div className="space-y-2">
          <header>
            <h1 className="text-lg font-bold">{data.league.name}</h1>
            <p className={`text-xs ${sub}`}>
              {data.league.season ? `${data.league.season} · ` : ''}{data.summary.total_events} Of {data.summary.planned_events} Events · {data.summary.total_players} Players
              {data.summary.prize_pool > 0 ? ` · $${Number(data.summary.prize_pool).toLocaleString()} Pool` : ''}
            </p>
          </header>
          <ol className="space-y-1">
            {data.standings.map(s => (
              <li key={`${s.rank}-${s.name}`}>
                <div className={`flex items-center gap-2 px-2 py-1.5 rounded ${light ? 'bg-[#EEF3F9]' : 'bg-[#1B3753]'}`}>
                  <span className="w-7 font-bold">{s.rank}</span>
                  <span className={`w-8 text-xs font-bold ${s.rank_delta > 0 ? 'text-[#F2F7FF]' : s.rank_delta < 0 ? 'text-[#DC2626]' : sub}`}>
                    {s.rank_delta > 0 ? `+${s.rank_delta}` : s.rank_delta < 0 ? `${s.rank_delta}` : '-'}
                  </span>
                  <span className="flex-1 truncate">{s.name}{s.team_name ? <span className={`ml-1 text-xs ${sub}`}>({s.team_name})</span> : null}</span>
                  {s.clinched && <span className="text-[10px] font-bold uppercase text-[#F2F7FF]">Clinched</span>}
                  <span className="font-bold">{s.points} Pts</span>
                </div>
                {data.summary.cut_line_rank === s.rank && (
                  <div className="text-[10px] font-bold uppercase text-center text-[#F2F7FF] border-b-2 border-[#1054AE] my-1">{data.league.championship_name || 'Championship'} Cut Line</div>
                )}
              </li>
            ))}
          </ol>
          {data.league.sponsor && (
            <div className={`flex items-center gap-2 rounded px-2 py-1.5 ${light ? 'bg-[#EEF3F9]' : 'bg-[#1B3753]'}`}>
              {data.league.sponsor.logo_url && <img src={data.league.sponsor.logo_url} alt="" className="h-6 w-auto" />}
              <span className="text-xs">
                Presented By {data.league.sponsor.url
                  ? <a href={data.league.sponsor.url} target="_blank" rel="noopener noreferrer sponsored" className="font-semibold underline">{data.league.sponsor.name}</a>
                  : <strong>{data.league.sponsor.name}</strong>}
                {data.league.sponsor.tagline ? ` · ${data.league.sponsor.tagline}` : ''}
              </span>
            </div>
          )}
          <p className={`text-[10px] text-right ${sub}`}>Live Standings By Smarter.Poker</p>
        </div>
      )}
    </main>
  );
}
