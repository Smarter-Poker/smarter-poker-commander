/**
 * Cross-Room Regional Rankings Tab & Leaderboard Panel
 * Phase 4 Lane C - Item P4-20
 *
 * Mounted via `next/dynamic(..., { ssr: false })` on `pages/commander/leagues.js`.
 * Fetches `GET /api/commander/public/league-rankings` and renders field-weighted
 * cross-room player ratings across public leagues.
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { useState, useEffect, useCallback } from 'react';
import { Trophy, Globe, RefreshCw, Loader2 } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import LoadError from '../shared/LoadError';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, readJson } from '../../../lib/commander/apiShape';

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export default function CrossRoomRegionalRankingsPanel({
  route = '/api/commander/public/league-rankings',
  activeTab = 'room',
  onTabChange,
}) {
  const [rankings, setRankings] = useState([]);
  const [meta, setMeta] = useState({ leagues_counted: 0, players_ranked: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchRankings = useCallback(async (signal = undefined) => {
    setLoading(true);
    setError(null);
    try {
      const sep = route.includes('?') ? '&' : '?';
      const res = await commanderFetch(`${route}${sep}limit=50`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setError(extractError(json, 'Could Not Load Cross-Room Regional Rankings'));
        return;
      }
      const d = apiData(json);
      setRankings(asArray(d.rankings));
      setMeta({
        leagues_counted: Number(d.leagues_counted) || 0,
        players_ranked: Number(d.players_ranked) || 0,
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError('Could Not Load Cross-Room Regional Rankings');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [route]);

  useEffect(() => {
    if (activeTab !== 'regional') return undefined;
    const ctrl = new AbortController();
    fetchRankings(ctrl.signal);
    return () => ctrl.abort();
  }, [activeTab, fetchRankings]);

  const setTab = (next) => {
    if (typeof onTabChange === 'function') onTabChange(next);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap" role="tablist" aria-label="League Views">
        <SatinChip
          active={activeTab === 'room'}
          onClick={() => setTab('room')}
          className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5"
        >
          <Trophy className="w-3.5 h-3.5" /> Room Leagues
        </SatinChip>
        <SatinChip
          active={activeTab === 'regional'}
          onClick={() => setTab('regional')}
          data-testid="cross-room-regional-rankings-tab"
          className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5"
        >
          <Globe className="w-3.5 h-3.5" /> Cross-Room Regional Rankings
        </SatinChip>
      </div>

      {activeTab === 'regional' && (
        <SatinPanel className="p-4 space-y-4" data-testid="cross-room-regional-rankings-panel">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#1054AE]/20 border border-[#1054AE]/40 flex items-center justify-center shrink-0">
                <Globe className="w-4 h-4 text-[#F2F7FF]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-[#F2F7FF]">Cross-Room Regional Rankings</h2>
                <p className="text-xs text-[#9FB3C8]">
                  Field-Weighted Rating Across {meta.leagues_counted.toLocaleString()} Public Leagues ({meta.players_ranked.toLocaleString()} Ranked Players)
                </p>
              </div>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fetchRankings()}
              disabled={loading}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh Rankings
            </SatinButton>
          </div>

          {error ? (
            <LoadError message={error} onRetry={() => fetchRankings()} />
          ) : loading ? (
            <div className="py-10 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
            </div>
          ) : rankings.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-center text-sm text-[#9FB3C8]">
              No Cross-Room Regional Rankings Available Yet. Enable Public Standings On Active Leagues To Contribute To The Regional Board.
            </div>
          ) : (
            <div className="space-y-1.5">
              {rankings.map((row) => (
                <div
                  key={`${row.rank}-${row.name}`}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-sm flex-wrap ${
                    row.rank <= 3
                      ? 'bg-[#0C55C0]/15 border border-[#1054AE]/40'
                      : 'bg-[#0D192E] border border-[#1E3A5F]/70'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-[#132240] border border-[#2A4560] flex items-center justify-center text-xs font-bold text-[#F2F7FF] shrink-0">
                      #{row.rank}
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-[#F2F7FF] truncate">{row.name || 'Player'}</p>
                      <p className="text-xs text-[#9FB3C8]">
                        {Number(row.leagues || 0)} {Number(row.leagues || 0) === 1 ? 'League' : 'Leagues'} · {Number(row.events || 0)} {Number(row.events || 0) === 1 ? 'Event' : 'Events'} · {Number(row.wins || 0)} {Number(row.wins || 0) === 1 ? 'Win' : 'Wins'}
                        {row.best_finish?.rank ? ` · Best #${row.best_finish.rank}/${row.best_finish.field} (${row.best_finish.league || 'League'})` : ''}
                      </p>
                    </div>
                  </div>
                  <span className="px-3 py-1 rounded-lg bg-[#1054AE]/20 border border-[#1054AE]/40 text-xs font-bold text-[#F2F7FF] shrink-0">
                    {Number(row.rating || 0).toLocaleString()} Rating
                  </span>
                </div>
              ))}
            </div>
          )}
        </SatinPanel>
      )}
    </div>
  );
}
