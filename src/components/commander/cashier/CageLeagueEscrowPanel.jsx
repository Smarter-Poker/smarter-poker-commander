/**
 * Cashier Cage Quick-View Panel: League Escrow & Dues
 *
 * Non-intrusive cage panel displaying active league prize pools, accrued
 * restricted escrow, buy-in withholding rules, and season dues rates, with
 * 1-tap navigation to Season Console Dues/Payouts and Receipt Verification.
 */
import { useState, useEffect, useCallback } from 'react';
import { Trophy, Loader2, RefreshCw, ExternalLink, ShieldCheck, X } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';
import { staysInPractice } from './cashierPageBasics';
import { getScoringLabel, parseLeagueConfig } from '../../../lib/commander/leagueConfig';

function fmtDollars(amount) {
  const n = asNumber(amount, 0);
  const whole = Number.isInteger(n);
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

export default function CageLeagueEscrowPanel({ venueId, onClose }) {
  const [leagues, setLeagues] = useState([]);
  const [escrowByLeague, setEscrowByLeague] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadLeagues = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const opts = signal ? { signal } : {};
      const res = await commanderFetch('/api/commander/leagues?limit=20', opts);
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLeagues([]);
        setError('Could Not Load Venue Leagues');
        return;
      }
      const raw = asArray(apiData(json).leagues);
      const realLeagues = raw.filter((l) => !parseLeagueConfig(l.scoring_system).practice);
      setLeagues(realLeagues);

      // Fetch live accrued prize pool / escrow per active or completed league (read-only sync=0)
      const activeOrCompleted = realLeagues.filter((l) =>
        ['active', 'completed'].includes(String(l.status || '').toLowerCase())
      ).slice(0, 8);

      const summaries = await Promise.all(
        activeOrCompleted.map(async (lg) => {
          try {
            const stRes = await commanderFetch(
              `/api/commander/leagues/${encodeURIComponent(lg.id)}/standings?sync=0&limit=5`,
              opts
            );
            const stJson = await readJson(stRes);
            if (!stRes.ok || apiFailed(stRes, stJson)) return [lg.id, null];
            return [lg.id, apiData(stJson)?.summary || null];
          } catch {
            return [lg.id, null];
          }
        })
      );
      if (signal?.aborted) return;
      const map = {};
      for (const [id, sum] of summaries) {
        if (id && sum) map[id] = sum;
      }
      setEscrowByLeague(map);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError('Could Not Load Venue Leagues');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadLeagues(controller.signal);
    return () => controller.abort();
  }, [loadLeagues, venueId]);

  return (
    <SatinPanel
      as="section"
      depth="raised"
      data-testid="cashier-league-escrow-panel"
      aria-label="League Escrow & Dues"
      className="mx-2 my-3 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#445E77]/60 pb-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <Trophy className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-bold text-white">League Escrow &amp; Dues</h2>
            <p className="text-xs text-[#BDD0E2]">
              Active Season Pools, Accrued Restricted Escrow, And Season Membership Dues Rates.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => {
              if (!staysInPractice()) window.location.assign('/commander/leagues');
            }}
            className="px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Season Console (Dues &amp; Payouts)
            <ExternalLink className="w-3 h-3 text-[#BDD0E2]" aria-hidden="true" />
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => {
              if (!staysInPractice()) window.location.assign('/commander/verify-receipt');
            }}
            className="px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Verify Receipt
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadLeagues()}
            disabled={loading}
            aria-label="Refresh League Escrow"
            className="p-1.5 min-w-[36px] flex items-center justify-center"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
          {onClose && (
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={onClose}
              aria-label="Close League Escrow Panel"
              className="p-1.5 min-w-[36px] flex items-center justify-center"
            >
              <X className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
            </SatinButton>
          )}
        </div>
      </div>

      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#BDD0E2]">
          <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
          <span>Loading Active Poker Leagues...</span>
        </div>
      ) : error ? (
        <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5]">
          {error}
        </div>
      ) : leagues.length === 0 ? (
        <p className="text-xs text-[#BDD0E2] py-3 text-center">
          No Active Or Upcoming Poker Leagues Configured For This Venue.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {leagues.map((lg) => {
            const cfg = parseLeagueConfig(lg.scoring_system);
            const sum = escrowByLeague[lg.id] || null;
            const accrued = sum?.accrued_prize_pool ?? sum?.prize_pool ?? null;
            const targetPool = asNumber(lg.prize_pool, 0);
            const duesRate = asNumber(cfg.season_dues, 0);
            const withholdingLabel = cfg.funding_source === 'withholding'
              ? [
                  cfg.withholding_pct > 0 ? `${cfg.withholding_pct}% Buy-In` : null,
                  cfg.withholding_flat > 0 ? `${fmtDollars(cfg.withholding_flat)} Per Entry` : null,
                ].filter(Boolean).join(' + ') || 'No Withholding'
              : cfg.funding_source === 'dues'
                ? 'Funded By Season Dues'
                : cfg.funding_source === 'house_guaranteed'
                  ? 'House Guaranteed Pool'
                  : 'Venue / Sponsor Funded';

            return (
              <div
                key={lg.id}
                className="p-3 rounded-xl bg-[#040D18] border border-[#445E77]/70 flex flex-col justify-between gap-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">
                      {lg.name}{lg.season ? ` (${lg.season})` : ''}
                    </p>
                    <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                      {getScoringLabel(lg.scoring_system)} · {asNumber(lg.player_count, 0)} Players · {asNumber(lg.events_count, 0)} Events
                    </p>
                  </div>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] shrink-0">
                    {String(lg.status || 'Active')}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-[11px] pt-1 border-t border-[#445E77]/40">
                  <div>
                    <span className="text-[#93A9C0] block">Target Pool</span>
                    <strong className="text-[#F2F7FF] font-mono">{fmtDollars(targetPool)}</strong>
                  </div>
                  <div>
                    <span className="text-[#93A9C0] block">Accrued Escrow</span>
                    <strong className="text-[#F2F7FF] font-mono">
                      {accrued !== null ? fmtDollars(accrued) : fmtDollars(targetPool)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[#93A9C0] block">Season Dues</span>
                    <strong className="text-[#F2F7FF] font-mono">
                      {duesRate > 0 ? fmtDollars(duesRate) : (cfg.dues_included_with_membership ? 'Included' : 'None')}
                    </strong>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px] text-[#BDD0E2]">
                  <span className="truncate">{withholdingLabel}</span>
                  <a
                    href={`/commander/leagues?league_id=${encodeURIComponent(lg.id)}`}
                    onClick={(event) => { if (staysInPractice()) event.preventDefault(); }}
                    className="font-semibold text-[#F2F7FF] hover:underline shrink-0 inline-flex items-center gap-1"
                  >
                    Collect Dues / Pay
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SatinPanel>
  );
}
