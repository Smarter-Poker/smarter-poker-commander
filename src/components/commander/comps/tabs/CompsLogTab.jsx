/**
 * Comp System Log Tab (lazy-loaded via next/dynamic from pages/commander/comps.js).
 */
import { Search, Download, Loader2, X } from 'lucide-react';
import { SatinButton, SatinChip } from '../../shared/Satin';
import { asNumber } from '../../../../lib/commander/apiShape';
import { compLogSign } from '../../../../lib/commander/compRules';
import {
  COMP_CATEGORIES,
  LOG_MAX_ROWS,
  LOG_PAGE_SIZE,
  REDEMPTION_CATEGORIES,
} from './compsShared';

export default function CompsLogTab({ ctx }) {
  const {
    logSearch,
    setLogSearch,
    logDateFrom,
    setLogDateFrom,
    logDateTo,
    setLogDateTo,
    exportLogCsv,
    compLog,
    logFilter,
    setLogFilter,
    logTotal,
    loading,
    voidedIdsSet,
    voidingId,
    openPinModal,
    logLimit,
    setLogLimit,
  } = ctx;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
        <div className="sm:col-span-2 relative">
          <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={logSearch}
            onChange={e => setLogSearch(e.target.value)}
            placeholder="Filter By Member, Reason, Or Staff..."
            className="w-full pl-9 pr-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-xs"
          />
        </div>
        <input
          type="date"
          aria-label="From Date"
          value={logDateFrom}
          onChange={e => setLogDateFrom(e.target.value)}
          className="px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-xs"
        />
        <div className="flex gap-2">
          <input
            type="date"
            aria-label="To Date"
            value={logDateTo}
            onChange={e => setLogDateTo(e.target.value)}
            className="flex-1 px-2.5 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-xs"
          />
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={exportLogCsv}
            disabled={compLog.length === 0}
            className="px-2.5 py-2 text-[#F2F7FF] text-xs font-medium flex items-center gap-1"
            title="Export CSV"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </SatinButton>
        </div>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        <SatinChip
          selected={logFilter === 'all'}
          onClick={() => setLogFilter('all')}
          className="px-3 py-1.5 text-xs font-medium whitespace-nowrap"
        >
          All
        </SatinChip>
        {COMP_CATEGORIES.map(cat => (
          <SatinChip
            key={cat.key}
            selected={logFilter === cat.key}
            onClick={() => setLogFilter(cat.key)}
            className="px-3 py-1.5 text-xs font-medium whitespace-nowrap"
          >
            {cat.label}
          </SatinChip>
        ))}
      </div>

      <p className="text-xs text-[#93A9C0]">
        Showing {compLog.length} Of {logTotal} Comp Transaction{logTotal !== 1 ? 's' : ''}
      </p>

      {loading ? (
        <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" /></div>
      ) : compLog.length === 0 ? (
        <p className="py-10 text-center text-[#BDD0E2]">No Comp Transactions Found</p>
      ) : (
        <div className="space-y-1.5">
          {compLog.map((t, i) => {
            const cat = COMP_CATEGORIES.find(c => c.key === (t.comp_category || 'cash_bonus'))
              || REDEMPTION_CATEGORIES.find(c => c.key === t.comp_category)
              || COMP_CATEGORIES[4];
            const CatIcon = cat.icon;
            const isVoidEntry = t.type === 'void';
            const isRedeemEntry = t.type === 'redeem';
            const isVoided = isVoidEntry || t.is_voided || voidedIdsSet.has(String(t.id));
            const txTime = t.created_at ? new Date(t.created_at) : new Date();
            const minutesAgo = (Date.now() - txTime.getTime()) / 60000;
            const voidLabel = minutesAgo <= 15 ? 'Void' : 'Revoke';
            const amtVal = Math.abs(asNumber(t.amount, 0));

            return (
              <div
                key={t.id || i}
                className={`flex items-center gap-3 px-4 py-3 bg-[#0A1829] border rounded-xl ${
                  isVoided ? 'border-[#EF4444]/30 opacity-60' : 'border-[#445E77]'
                }`}
              >
                <div
                  className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
                  style={{ backgroundColor: (isVoidEntry ? '#EF4444' : cat.color) + '20' }}
                >
                  {isVoidEntry ? <X className="w-4 h-4 text-[#EF4444]" /> : <CatIcon className="w-4 h-4" style={{ color: cat.color }} />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className={`text-sm font-medium truncate ${isVoided ? 'text-[#93A9C0] line-through' : 'text-white'}`}>
                    {t.member_name || 'Member'}
                  </p>
                  <p className="text-xs text-[#93A9C0] truncate">
                    {isVoidEntry ? <span className="text-[#EF4444] font-semibold">VOID - </span> : null}
                    {isRedeemEntry ? <span className="text-[#F2F7FF] font-semibold">REDEEM - </span> : null}
                    {t.type === 'expired' ? <span className="text-[#EF4444] font-semibold">EXPIRED - </span> : null}
                    {t.reason || cat.label}
                    {t.authorized_pin && <span className="text-[#F2F7FF] ml-1">[PIN]</span>}
                  </p>
                  {t.authorized_by && (
                    <p className="text-xs text-[#8FA6BE]">By: {t.authorized_by}</p>
                  )}
                  {isVoided && !isVoidEntry && (
                    <p className="text-xs text-[#EF4444] font-semibold">VOIDED</p>
                  )}
                </div>
                <div className="text-right flex-shrink-0">
                  <p className={`text-sm font-bold font-mono ${
                    compLogSign(t) === '-'
                      ? 'text-[#EF4444]'
                      : isVoided
                        ? 'text-[#93A9C0] line-through'
                        : 'text-[#F2F7FF]'
                  }`}>
                    {compLogSign(t)}${amtVal.toFixed(2)}
                  </p>
                  <p className="text-xs text-[#93A9C0]">
                    {t.created_at
                      ? new Date(t.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
                      : ''}
                  </p>
                  {!isVoided && !isVoidEntry && (
                    <SatinButton
                      variant={minutesAgo <= 15 ? 'danger' : 'secondary'}
                      size="sm"
                      onClick={() => openPinModal('void', { logEntry: t, actionLabel: voidLabel })}
                      disabled={voidingId !== null}
                      className={`mt-1 text-xs px-2 py-0.5 font-medium ${minutesAgo <= 15 ? '' : 'text-[#F2F7FF]'}`}
                    >
                      {voidingId === t.id ? 'Working...' : voidLabel}
                    </SatinButton>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && compLog.length > 0 && compLog.length < logTotal && (
        logLimit < LOG_MAX_ROWS ? (
          <SatinButton
            variant="secondary"
            onClick={() => setLogLimit(n => Math.min(n + LOG_PAGE_SIZE, LOG_MAX_ROWS))}
            className="w-full py-2.5 text-[#F2F7FF] text-sm font-medium justify-center"
          >
            Show More ({logTotal - compLog.length} Not Shown)
          </SatinButton>
        ) : (
          <p className="text-xs text-center text-[#93A9C0]">
            Showing The Newest {LOG_MAX_ROWS}. Narrow The Dates Or Search To See Older Entries.
          </p>
        )
      )}
    </div>
  );
}
