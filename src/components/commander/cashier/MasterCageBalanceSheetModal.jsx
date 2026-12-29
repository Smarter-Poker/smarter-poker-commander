/**
 * Master End-of-Day Cage Balance Sheet Modal (P7-03)
 *
 * Uses SatinDialog (registered in SATIN_DIALOG_IDS as 'cashier-master-balance-sheet')
 * and #SMARTERDESIGN palette strictly (zero baby blue, zero yellow/amber,
 * zero light text on #EF4444, zero em-dashes, Title Case).
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Printer, RefreshCw, ShieldCheck } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData, apiError, apiFailed, asNumber, readJson } from '../../../lib/commander/apiShape';
import dlg from './CashierDialogs.module.css';

function formatUsd(amount) {
  const num = asNumber(amount, 0);
  const abs = Math.abs(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return num < 0 ? `-$${abs}` : `$${abs}`;
}

export default function MasterCageBalanceSheetModal({
  venueId,
  businessDate: initialBusinessDate = '',
  onClose,
}) {
  const [selectedDate, setSelectedDate] = useState(initialBusinessDate || '');
  const [sheet, setSheet] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const loadBalanceSheet = useCallback(async (signal) => {
    if (!venueId || String(venueId) === 'practice') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = new URLSearchParams({ venue_id: String(venueId) });
      if (selectedDate) qs.set('business_date', selectedDate);
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/cashier/master-balance-sheet?${qs.toString()}`, opts);
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(json, 'Could Not Load Master Cage Balance Sheet'));
        return;
      }
      const payload = apiData(json);
      setSheet(payload);
      if (!selectedDate && payload.business_date) {
        setSelectedDate(String(payload.business_date));
      }
    } catch {
      if (!signal?.aborted) {
        setErrorMsg('Network Error Loading Master Cage Balance Sheet');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, selectedDate]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadBalanceSheet(ctrl.signal);
    return () => ctrl.abort();
  }, [loadBalanceSheet]);

  const handlePrint = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const rows = sheet
    ? [
        { label: 'Opening Vault Bank', value: sheet.opening_vault, sign: '+' },
        { label: 'Cash & Chip Buy-Ins', value: sheet.buy_ins, sign: '+' },
        { label: 'Player Cashouts & Payouts', value: -asNumber(sheet.cashouts, 0), sign: '-' },
        { label: 'Front-Money Deposits', value: sheet.front_money_deposits, sign: '+' },
        { label: 'Front-Money Withdrawals', value: -asNumber(sheet.front_money_withdrawals, 0), sign: '-' },
        { label: 'Active Table Fills Out', value: -asNumber(sheet.active_table_fills, 0), sign: '-' },
        { label: 'Table Credits Returned', value: sheet.table_credits, sign: '+' },
      ]
    : [];

  return (
    <SatinDialog
      id="cashier-master-balance-sheet"
      onDismiss={onClose}
      label="Master End-Of-Day Cage Balance Sheet"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimCover}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetLarge || dlg.sheetMedium}`}
    >
      <div className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#445E77] pb-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            <div>
              <h3 className="text-lg font-bold text-[#F2F7FF]">
                Master End-Of-Day Cage Balance Sheet
              </h3>
              <p className="text-xs text-[#BDD0E2]">
                Daily Vault Closeout Ledger &amp; SHA-256 Regulatory Seal
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              aria-label="Balance Sheet Business Date"
              className="min-h-[44px] bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-semibold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => loadBalanceSheet()}
              disabled={loading}
              aria-label="Refresh Master Balance Sheet"
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </SatinButton>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={handlePrint}
              disabled={!sheet || loading}
              data-testid="print-master-balance-sheet"
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              Print Closeout
            </SatinButton>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-2 bg-[#132A42] border border-[#EF4444] rounded-xl p-3 text-xs font-bold text-[#F2F7FF]"
          >
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
          </div>
        ) : sheet ? (
          <div className="space-y-4">
            <div className="bg-[#040D18] border border-[#445E77] rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs text-[#F2F7FF]">
                <thead className="bg-[#0A1829] border-b border-[#445E77] text-[#BDD0E2] uppercase">
                  <tr>
                    <th className="py-2.5 px-4">Ledger Component</th>
                    <th className="py-2.5 px-4 text-right">Amount (USD)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#132A42]">
                  {rows.map((row) => (
                    <tr key={row.label}>
                      <td className="py-2.5 px-4 font-semibold text-[#BDD0E2]">{row.label}</td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold text-[#F2F7FF]">
                        {formatUsd(row.value)}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-[#0A1829] border-t border-[#445E77]">
                    <td className="py-3 px-4 font-extrabold text-[#F2F7FF]">Expected Closing Vault</td>
                    <td className="py-3 px-4 text-right font-mono text-sm font-black text-[#F2F7FF]" data-testid="balance-sheet-expected">
                      {formatUsd(sheet.expected_closing_vault)}
                    </td>
                  </tr>
                  <tr className="bg-[#0A1829]">
                    <td className="py-2.5 px-4 font-bold text-[#BDD0E2]">
                      Attested Closing Vault Count
                      {!sheet.has_closing_count && ' (Pending Blind Count)'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-[#F2F7FF]" data-testid="balance-sheet-closing">
                      {formatUsd(sheet.closing_vault_count)}
                    </td>
                  </tr>
                  <tr className="bg-[#0A1829] border-t border-[#445E77]">
                    <td className="py-3 px-4 font-extrabold text-[#F2F7FF]">Closeout Variance</td>
                    <td
                      className={`py-3 px-4 text-right font-mono text-sm font-black ${sheet.is_balanced ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}
                      data-testid="balance-sheet-variance"
                    >
                      {formatUsd(sheet.variance_dollars)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-[#F2F7FF]">
                  {sheet.is_balanced ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />
                      <span>Vault Balanced ($0.00 Variance)</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                      <span>Vault Variance Detected ({formatUsd(sheet.variance_dollars)})</span>
                    </>
                  )}
                </div>
                <span className="text-xs text-[#BDD0E2]">
                  Business Date: <strong className="text-[#F2F7FF]">{sheet.business_date || selectedDate}</strong>
                </span>
              </div>
              <div className="flex items-start gap-2 bg-[#040D18] border border-[#445E77] rounded-lg p-2.5 text-xs">
                <ShieldCheck className="w-4 h-4 text-[#1054AE] shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="font-bold text-[#BDD0E2] uppercase tracking-wider text-[11px]">
                    SHA-256 Closeout Seal
                  </div>
                  <div className="font-mono text-[#F2F7FF] break-all" data-testid="master-balance-sheet-seal">
                    {sheet.sha256_seal || 'Unavailable'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <p className="text-xs text-[#BDD0E2] py-4">
            No Cage Balance Sheet Data Available For This Business Date.
          </p>
        )}

        <div className="flex justify-end pt-2 border-t border-[#445E77]">
          <SatinButton
            type="button"
            variant="primary"
            size="md"
            onClick={onClose}
            className="min-h-[44px] px-4 py-2 text-xs font-bold"
          >
            Close Balance Sheet
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}
