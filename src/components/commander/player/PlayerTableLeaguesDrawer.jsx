/**
 * Table-Mounted Player Tablet: Read-Only Poker Leagues Drawer
 *
 * Uses plain public `fetch` (zero staff session headers) against:
 *   - GET /api/commander/leagues/active?venue_id=<vid>
 *   - GET /api/commander/leagues/<id>/public-standings
 * so seated cash and tournament players can inspect live league standings,
 * championship cut lines, and hybrid cash-game hours / high-hand point rates
 * right from their seat with zero staff credentials.
 */
import { useState, useEffect, useCallback } from 'react';
import { Trophy, Loader2, X, RefreshCw, Clock, Sparkles } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { apiData, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { getScoringLabel, parseLeagueConfig } from '../../../lib/commander/leagueConfig';

export default function PlayerTableLeaguesDrawer({ venueId, lang = 'en', onClose }) {
  const es = lang === 'es';
  const [leagues, setLeagues] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [board, setBoard] = useState(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingBoard, setLoadingBoard] = useState(false);
  const [error, setError] = useState('');

  const loadLeagues = useCallback(async (signal) => {
    if (!venueId) {
      setLoadingList(false);
      return;
    }
    setLoadingList(true);
    setError('');
    try {
      const res = await fetch(
        `/api/commander/leagues/active?venue_id=${encodeURIComponent(venueId)}`,
        { cache: 'no-store', ...(signal ? { signal } : {}) }
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLeagues([]);
        setError(es ? 'Ligas No Disponibles' : 'Could Not Load Poker Leagues');
        return;
      }
      const list = asArray(apiData(json).leagues);
      setLeagues(list);
      setSelectedId((prev) => {
        if (prev && list.some((l) => String(l.id) === String(prev))) return prev;
        const firstActive = list.find((l) => String(l.status || '').toLowerCase() === 'active');
        return firstActive?.id || list[0]?.id || '';
      });
    } catch (err) {
      if (err?.name !== 'AbortError' && !signal?.aborted) {
        setError(es ? 'Error De Red Al Cargar Ligas' : 'Network Error Loading Poker Leagues');
      }
    } finally {
      if (!signal?.aborted) setLoadingList(false);
    }
  }, [venueId, es]);

  const loadStandings = useCallback(async (leagueId, signal) => {
    if (!leagueId) {
      setBoard(null);
      return;
    }
    setLoadingBoard(true);
    try {
      const res = await fetch(
        `/api/commander/leagues/${encodeURIComponent(leagueId)}/public-standings`,
        { cache: 'no-store', ...(signal ? { signal } : {}) }
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setBoard(null);
        return;
      }
      setBoard(apiData(json));
    } catch (err) {
      if (err?.name !== 'AbortError' && !signal?.aborted) {
        setBoard(null);
      }
    } finally {
      if (!signal?.aborted) setLoadingBoard(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadLeagues(controller.signal);
    return () => controller.abort();
  }, [loadLeagues]);

  useEffect(() => {
    if (!selectedId) {
      setBoard(null);
      return undefined;
    }
    const controller = new AbortController();
    loadStandings(selectedId, controller.signal);
    return () => controller.abort();
  }, [selectedId, loadStandings]);

  const selectedLeague = leagues.find((l) => String(l.id) === String(selectedId)) || null;
  const cfg = parseLeagueConfig(selectedLeague?.scoring_system);
  const summary = asObject(board?.summary);
  const standings = asArray(board?.standings);
  const cashRate = asNumber(cfg.cash_points_per_hour, 0);
  const highHandPts = asNumber(cfg.high_hand_points, 0);
  const cutRank = asNumber(summary.cut_line_rank, 0);
  const cutPts = summary.cut_line_points;
  const poolAmount = asNumber(summary.prize_pool ?? selectedLeague?.prize_pool, 0);

  return (
    <section
      data-testid="player-tablet-leagues-drawer"
      aria-label={es ? 'Ligas De Póker' : 'Poker Leagues'}
      onClick={(e) => e.stopPropagation()}
      className="fixed inset-0 z-50 bg-[#040D18]/85 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-3xl max-h-[88vh] bg-[#0A1829] border-2 border-[#1054AE]/70 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#0C55C0] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Trophy className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            <h2 className="text-lg font-extrabold text-white truncate">
              {es ? 'Ligas De Póker En Vivo' : 'Poker Leagues'}
            </h2>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => {
                loadLeagues();
                if (selectedId) loadStandings(selectedId);
              }}
              aria-label={es ? 'Actualizar Ligas' : 'Refresh Leagues'}
              className="min-h-[44px] sm:min-h-[40px] min-w-[40px] p-2 flex items-center justify-center"
            >
              <RefreshCw
                className={`w-4 h-4 text-[#F2F7FF] ${loadingList || loadingBoard ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={onClose}
              aria-label={es ? 'Cerrar Ligas' : 'Close Poker Leagues'}
              className="min-h-[44px] sm:min-h-[40px] min-w-[40px] p-2 flex items-center justify-center"
            >
              <X className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            </SatinButton>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto space-y-3 flex-1">
          {loadingList ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-[#BDD0E2]">
              <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" aria-hidden="true" />
              <span>{es ? 'Cargando Ligas De La Sala...' : 'Loading Room Poker Leagues...'}</span>
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-center text-sm font-semibold text-[#FCA5A5]">
              {error}
            </div>
          ) : leagues.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#BDD0E2]">
              {es
                ? 'No Hay Ligas De Póker Activas En Esta Sala.'
                : 'No Active Poker Leagues Published For This Room Yet.'}
            </div>
          ) : (
            <>
              {/* League Picker Tabs */}
              {leagues.length > 1 && (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {leagues.map((lg) => (
                    <SatinChip
                      key={lg.id}
                      selected={String(lg.id) === String(selectedId)}
                      onClick={() => setSelectedId(lg.id)}
                      className="min-h-[44px] sm:min-h-[40px] px-3.5 py-1.5 text-xs font-bold whitespace-nowrap"
                    >
                      {lg.name}
                    </SatinChip>
                  ))}
                </div>
              )}

              {/* Selected League Overview + Hybrid Cash Rates + Cut Line */}
              {selectedLeague && (
                <div className="p-3.5 rounded-xl bg-[#040D18] border border-[#445E77] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-base font-extrabold text-white">
                        {selectedLeague.name}
                        {selectedLeague.season ? ` (${selectedLeague.season})` : ''}
                      </h3>
                      <p className="text-xs text-[#BDD0E2] mt-0.5">
                        {summary.scoring_label || getScoringLabel(selectedLeague.scoring_system)}
                        {' · '}
                        {asNumber(summary.total_events ?? selectedLeague.events_count, 0)}{' '}
                        {es ? 'De' : 'Of'} {asNumber(summary.planned_events ?? cfg.planned_events, 12)}{' '}
                        {es ? 'Eventos' : 'Events'}
                        {' · '}
                        {asNumber(summary.total_players ?? selectedLeague.player_count, 0)}{' '}
                        {es ? 'Jugadores' : 'Players'}
                      </p>
                    </div>
                    {poolAmount > 0 && (
                      <div className="px-3 py-1.5 rounded-xl bg-[#1054AE]/25 border border-[#1054AE]/60 text-right">
                        <span className="block text-[10px] font-bold uppercase text-[#BDD0E2]">
                          {es ? 'Bolsa De Premios' : 'Season Pool'}
                        </span>
                        <strong className="text-sm font-mono font-black text-[#F2F7FF]">
                          ${poolAmount.toLocaleString()}
                        </strong>
                      </div>
                    )}
                  </div>

                  {/* Hybrid Cash-Hours & High-Hand Rate Pills */}
                  {(cashRate > 0 || highHandPts > 0 || cutRank > 0) && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {cashRate > 0 && (
                        <span
                          data-testid="tablet-league-cash-rate"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] font-semibold"
                        >
                          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                          {es
                            ? `+${cashRate} Ptos/Hora En Mesas De Efectivo`
                            : `Hybrid Cash Rate: +${cashRate} Pts/Hr At Cash Tables`}
                        </span>
                      )}
                      {highHandPts > 0 && (
                        <span
                          data-testid="tablet-league-high-hand-rate"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] font-semibold"
                        >
                          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                          {es
                            ? `+${highHandPts} Ptos Por Mano Alta`
                            : `+${highHandPts} Pts Per Verified High Hand`}
                        </span>
                      )}
                      {cutRank > 0 && (
                        <span
                          data-testid="tablet-league-cut-line"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#132A42] border border-[#445E77] text-[#DCE8F5] font-semibold"
                        >
                          <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                          {es
                            ? `Corte De Final: Top ${cutRank}${cutPts != null ? ` (${cutPts} Ptos)` : ''}`
                            : `Cut Line: Top ${cutRank}${cutPts != null ? ` (${cutPts} Pts)` : ''}`}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Standings List */}
              {loadingBoard ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-[#BDD0E2]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
                  <span>{es ? 'Cargando Tabla De Posiciones...' : 'Loading Live Standings...'}</span>
                </div>
              ) : standings.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#BDD0E2]">
                  {es
                    ? 'Aún No Hay Resultados Registrados En Esta Temporada.'
                    : 'No Scored Standings Posted For This Season Yet.'}
                </p>
              ) : (
                <ol className="space-y-1.5">
                  {standings.slice(0, 25).map((row) => (
                    <li key={`${row.rank}-${row.player_name}`}>
                      <div className="flex items-center gap-3 px-3 py-2 rounded-xl bg-[#040D18] border border-[#445E77]/60 text-xs">
                        <span className="w-7 font-mono font-extrabold text-[#F2F7FF]">#{row.rank}</span>
                        <span className="w-8 font-mono text-[11px] font-bold text-[#BDD0E2]">
                          {Number(row.rank_delta) > 0
                            ? `+${row.rank_delta}`
                            : Number(row.rank_delta) < 0
                              ? `${row.rank_delta}`
                              : '-'}
                        </span>
                        <span className="flex-1 font-semibold text-white truncate">
                          {row.player_name}
                          {row.team_name ? <span className="text-[#BDD0E2]"> ({row.team_name})</span> : null}
                        </span>
                        <span className="text-[#93A9C0] hidden sm:inline">
                          {asNumber(row.events_played, 0)} {es ? 'Ev' : 'Events'}
                          {asNumber(row.wins, 0) > 0 ? ` · ${row.wins}W` : ''}
                        </span>
                        {row.clinched ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[#1054AE]/30 border border-[#1054AE]/60 text-[#F2F7FF]">
                            {es ? 'Asegurado' : 'Clinched'}
                          </span>
                        ) : row.qualified ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[#132A42] border border-[#445E77] text-[#DCE8F5]">
                            {es ? 'Clasificado' : 'In Final'}
                          </span>
                        ) : null}
                        <strong className="w-16 text-right font-mono text-sm text-[#F2F7FF]">
                          {asNumber(row.points, 0).toLocaleString()} {es ? 'Ptos' : 'Pts'}
                        </strong>
                      </div>
                      {cutRank > 0 && Number(row.rank) === cutRank && standings.length > cutRank && (
                        <div className="my-1.5 flex items-center gap-2 px-2">
                          <div className="flex-1 border-t border-dashed border-[#1054AE]" />
                          <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                            {es ? 'Línea De Corte Del Campeonato' : 'Championship Cut Line'}
                          </span>
                          <div className="flex-1 border-t border-dashed border-[#1054AE]" />
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
