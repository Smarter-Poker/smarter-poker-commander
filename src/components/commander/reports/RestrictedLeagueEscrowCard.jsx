/**
 * Restricted League Escrow Liability (Non-House Funds) Panel
 *
 * Segregates player-funded league prize pools (buy-in withholdings and paid
 * season membership dues) from house rake, time billing, and membership revenue
 * on Revenue Report and Daily Summary / Shift Z-Report.
 */
import { useRouter } from 'next/router';
import { ShieldCheck, Trophy, ExternalLink } from 'lucide-react';
import CommanderMetricCard from '../shared/CommanderMetricCard';
import { SatinButton } from '../shared/Satin';
import { asArray, asNumber, asObject } from '../../../lib/commander/apiShape';

function fmtCurrency(n) {
  const val = asNumber(n, 0);
  return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function RestrictedLeagueEscrowCard({ escrow, periodLabel = 'Selected Period' }) {
  const router = useRouter();
  const root = asObject(escrow);
  const live = root.cumulative && typeof root.cumulative === 'object' ? asObject(root.cumulative) : root;
  const leagues = asArray(live.leagues);
  const restrictedBalance = asNumber(live.restricted_escrow_balance, 0);
  const withheldBuyins = asNumber(live.withheld_buyins, 0);
  const duesCollected = asNumber(live.dues_collected, 0);
  const prizesDisbursed = asNumber(live.prizes_disbursed, 0);
  const overlayExposure = asNumber(live.guaranteed_overlay_exposure, 0);
  const periodInflows = asNumber(root.gross_escrow_inflows, 0);
  const periodDisbursed = asNumber(root.prizes_disbursed, 0);
  const isPeriodFiltered = Boolean(root.period_filtered);

  return (
    <section
      data-testid="restricted-league-escrow-card"
      aria-label="Restricted League Escrow Liability (Non-House Funds)"
      className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-bold text-white">
              Restricted League Escrow Liability (Non-House Funds)
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#1054AE]/25 border border-[#1054AE]/50 text-[#F2F7FF]">
              Excluded From House Revenue
            </span>
          </div>
          <p className="text-xs text-[#BDD0E2] mt-1">
            Withheld Tournament Buy-Ins And Paid Season Membership Dues Held In Custodial Trust For Player Season Payouts.
          </p>
        </div>

        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => router.push('/commander/leagues')}
          className="min-h-[44px] sm:min-h-[40px] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
        >
          <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
          Open Leagues Console
          <ExternalLink className="w-3 h-3 text-[#BDD0E2]" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
        <CommanderMetricCard
          className="p-3 text-lg"
          label="Restricted Escrow Balance"
          value={fmtCurrency(restrictedBalance)}
          color="#F2F7FF"
          labelFirst
          footer={
            <p className="text-xs text-[#93A9C0] mt-1">
              {asNumber(live.active_league_count, 0)} Active {asNumber(live.active_league_count, 0) === 1 ? 'Season' : 'Seasons'}
            </p>
          }
        />
        <CommanderMetricCard
          className="p-3 text-lg"
          label="Gross Escrow Inflows"
          value={fmtCurrency(asNumber(live.gross_escrow_inflows, 0))}
          color="#F2F7FF"
          labelFirst
          footer={
            <p className="text-xs text-[#93A9C0] mt-1">
              {fmtCurrency(withheldBuyins)} Withheld · {fmtCurrency(duesCollected)} Dues
            </p>
          }
        />
        <CommanderMetricCard
          className="p-3 text-lg"
          label="Season Prizes Disbursed"
          value={fmtCurrency(prizesDisbursed)}
          color="#F2F7FF"
          labelFirst
          footer={
            <p className="text-xs text-[#93A9C0] mt-1">
              {isPeriodFiltered ? `${periodLabel}: +${fmtCurrency(periodInflows)} / -${fmtCurrency(periodDisbursed)}` : 'Cumulative Season Payouts'}
            </p>
          }
        />
        <CommanderMetricCard
          className="p-3 text-lg"
          label="Guaranteed Overlay Exposure"
          value={fmtCurrency(overlayExposure)}
          color={overlayExposure > 0 ? '#EF4444' : '#F2F7FF'}
          labelFirst
          footer={
            <p className="text-xs text-[#93A9C0] mt-1">
              {overlayExposure > 0 ? 'Unfunded Guarantee Gap' : 'Fully Covered By Escrow'}
            </p>
          }
        />
      </div>

      {leagues.length > 0 && (
        <div className="space-y-1.5 pt-1">
          {leagues.slice(0, 6).map((lg) => (
            <div
              key={lg.league_id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77]/60 text-xs"
            >
              <div className="min-w-0">
                <span className="font-semibold text-white">{lg.name}</span>
                {lg.season ? <span className="text-[#BDD0E2]"> ({lg.season})</span> : null}
                <span className="text-[#93A9C0]">
                  {' '}· {asNumber(lg.events_scored, 0)} {asNumber(lg.events_scored, 0) === 1 ? 'Event' : 'Events'} Scored
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-xs shrink-0">
                <span className="text-[#BDD0E2]">Inflows: {fmtCurrency(lg.gross_escrow_inflows)}</span>
                <span className="text-[#BDD0E2]">Paid: {fmtCurrency(lg.prizes_disbursed)}</span>
                <span className="font-bold text-[#F2F7FF]">Escrow: {fmtCurrency(lg.restricted_escrow_balance)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
