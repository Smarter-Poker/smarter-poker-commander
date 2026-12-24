/** Cage Compliance drawer, Title 31: who reached a cash threshold today, and the CSV. */
import { RefreshCw, Download, Loader2 } from 'lucide-react';
import { classifyTitle31Tier, getTierBadgeMeta } from './cageComplianceRules';
import { formatCurrency } from './cashierUtils';

export default function CageTitle31Tab({
  t31Loading, t31Error, t31Players, t31Counts, t31ShowAll, setT31ShowAll, loadTitle31, visibleT31Players,
  handleExportTitle31Csv,
}) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2.5">
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#EF4444]/45">
          <p className="text-xs font-semibold text-[#BDD0E2]">CTR Alerts (Over $10,000)</p>
          <p className="text-2xl font-black text-[#EF4444] mt-1">{t31Counts.ctr}</p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/45">
          <p className="text-xs font-semibold text-[#BDD0E2]">MTL Alerts (&ge; $3,000)</p>
          <p className="text-2xl font-black text-[#F2F7FF] mt-1">{t31Counts.mtl}</p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/45">
          <p className="text-xs font-semibold text-[#BDD0E2]">Watch List (&ge; $2,000)</p>
          <p className="text-2xl font-black text-[#F2F7FF] mt-1">{t31Counts.watch}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setT31ShowAll((v) => !v)}
            className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
          >
            {t31ShowAll ? 'Show Flagged Only' : 'Show All Cash Players'}
          </button>
          <button
            type="button"
            onClick={loadTitle31}
            disabled={t31Loading}
            className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${t31Loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
        <button
          type="button"
          onClick={handleExportTitle31Csv}
          disabled={t31Players.length === 0}
          className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          Export Title 31 CSV
        </button>
      </div>

      {t31Error && (
        <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
          {t31Error}
        </div>
      )}

      {t31Loading ? (
        <div className="py-12 flex items-center justify-center">
          <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
        </div>
      ) : visibleT31Players.length === 0 ? (
        <div className="p-6 rounded-xl bg-[#0A1829] border border-[#2A4560] text-center">
          <p className="text-sm font-semibold text-[#F2F7FF]">No Title 31 Thresholds Triggered Today</p>
          <p className="text-xs text-[#9FB3C8] mt-1">
            Players Reaching $2,000 Watch Or $3,000 MTL, Or Over $10,000 CTR (Cash In Or Cash Out), Appear Here Automatically.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {visibleT31Players.map((p) => {
            const tier = p.tier && p.tier !== 'standard' ? p.tier : classifyTitle31Tier(p.cash_in, p.cash_out);
            const badge = getTierBadgeMeta(tier);
            return (
              <div
                key={p.player_key || p.player_name}
                className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-bold text-[#F2F7FF] truncate">{p.player_name}</p>
                    <span className={`px-2 py-0.5 rounded-md text-xs font-bold ${badge.classes}`}>
                      {badge.label}
                    </span>
                  </div>
                  <p className="text-xs text-[#9FB3C8] mt-1">
                    Cash In: <strong className="text-[#F2F7FF]">{formatCurrency(p.cash_in || 0)}</strong>
                    {' • '}
                    Cash Out: <strong className="text-[#EF4444]">{formatCurrency(p.cash_out || 0)}</strong>
                    {' • '}
                    {p.transaction_count || 0} Transactions
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-[#9FB3C8]">Total Cash</p>
                  <p className="text-lg font-black text-[#F2F7FF]">{formatCurrency(p.total_cash || 0)}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
