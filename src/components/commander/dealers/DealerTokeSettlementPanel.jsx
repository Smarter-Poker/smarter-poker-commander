/**
 * Nightly Dealer Toke / Tip-Out Pool Settlement & IRS Form 4070 Panel (#13)
 *
 * Expandable SatinPanel (zero raw <button>, zero native dialog tags) wired to:
 *  - GET  /api/commander/dealers/toke-settlement
 *  - GET  /api/commander/dealers/toke-settlement?format=irs_4070_csv
 *  - POST /api/commander/dealers/toke-settlement (settle_cash_tips & distribute_tournament_toke_pool)
 */
import { useState, useEffect, useCallback } from 'react';
import { Coins, ChevronDown, ChevronUp, Download, CheckCircle2, RefreshCw, Scale } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { formatDateKey } from '../../../lib/commander/businessDate';

function makeAttemptKey(prefix) {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export default function DealerTokeSettlementPanel({ venueId, onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState('cash'); // 'cash' | 'tournament'
  const [businessDate, setBusinessDate] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setBusinessDate((prev) => prev || formatDateKey(new Date()));
  }, []);
  const [submitting, setSubmitting] = useState(false);
  const [verifiedDowns, setVerifiedDowns] = useState([]);
  const [settlements, setSettlements] = useState([]);
  const [summary, setSummary] = useState(null);
  const [statusMsg, setStatusMsg] = useState(null);

  // Cash chip tip-out form
  const [dealerName, setDealerName] = useState('');
  const [selectedDealerId, setSelectedDealerId] = useState('');
  const [cashAmount, setCashAmount] = useState('');
  const [declaredTips, setDeclaredTips] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');

  // Tournament pool split form
  const [poolAmount, setPoolAmount] = useState('');
  const [tournamentId, setTournamentId] = useState('');

  const notify = useCallback((type, text) => {
    setStatusMsg({ type, text });
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  const loadSettlements = useCallback(async () => {
    if (!venueId || !businessDate) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        business_date: businessDate,
      });
      if (tournamentId.trim()) qs.set('tournament_id', tournamentId.trim());
      const res = await commanderFetch(`/api/commander/dealers/toke-settlement?${qs.toString()}`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const d = apiData(json);
        const downs = asArray(d.verified_downs);
        setVerifiedDowns(downs);
        setSettlements(asArray(d.settlements));
        setSummary(d.summary || null);
      }
    } catch {
      notify('error', 'Could Not Load Dealer Toke Settlements');
    } finally {
      setLoading(false);
    }
  }, [venueId, businessDate, tournamentId, notify]);

  useEffect(() => {
    if (expanded && venueId) loadSettlements();
  }, [expanded, venueId, loadSettlements]);

  const handleSettleCashTips = async (e) => {
    e.preventDefault();
    if (!venueId || submitting || !dealerName.trim() || !(Number(cashAmount) > 0)) return;
    setSubmitting(true);
    try {
      const matchedDown = verifiedDowns.find(
        (d) => (selectedDealerId && String(d.dealer_id) === String(selectedDealerId))
          || String(d.dealer_name).toLowerCase() === dealerName.trim().toLowerCase(),
      );
      const res = await commanderFetch('/api/commander/dealers/toke-settlement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'settle_cash_tips',
          business_date: businessDate,
          dealer_id: selectedDealerId || matchedDown?.dealer_id || null,
          dealer_name: dealerName.trim(),
          downs_dealt: matchedDown?.downs_dealt || 0,
          amount: Number(cashAmount),
          declared_tips: declaredTips.trim() !== '' ? Number(declaredTips) : Number(cashAmount),
          payment_method: paymentMethod,
          idempotency_key: makeAttemptKey('toke-cash'),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        notify('error', json?.error?.message || 'Could Not Settle Dealer Cash Tips');
        return;
      }
      setCashAmount('');
      setDeclaredTips('');
      notify('success', `Settled $${Number(cashAmount).toFixed(2)} Tip-Out For ${dealerName.trim()}`);
      await loadSettlements();
    } catch {
      notify('error', 'Network Error Settling Dealer Tips');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDistributePool = async (e) => {
    e.preventDefault();
    if (!venueId || submitting || !(Number(poolAmount) > 0)) return;
    setSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/dealers/toke-settlement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'distribute_tournament_toke_pool',
          business_date: businessDate,
          tournament_id: tournamentId.trim() || null,
          pool_amount: Number(poolAmount),
          payment_method: paymentMethod,
          idempotency_key: makeAttemptKey('toke-pool'),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        notify('error', json?.error?.message || 'Could Not Distribute Tournament Toke Pool');
        return;
      }
      const split = apiData(json).split;
      setPoolAmount('');
      notify(
        'success',
        `Distributed $${((Number(split?.distributed_cents) || 0) / 100).toFixed(2)} Across ${split?.allocations?.length || 0} Dealers`,
      );
      await loadSettlements();
    } catch {
      notify('error', 'Network Error Distributing Tournament Toke Pool');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadForm4070Csv = async () => {
    if (!venueId) return;
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        business_date: businessDate,
        format: 'irs_4070_csv',
      });
      const res = await commanderFetch(`/api/commander/dealers/toke-settlement?${qs.toString()}`);
      if (!res.ok) {
        notify('error', 'Could Not Export IRS Form 4070 CSV');
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `irs-form-4070-tokes-${businessDate}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify('success', 'IRS Form 4070 Tip Ledger CSV Downloaded');
    } catch {
      notify('error', 'Could Not Download IRS Form 4070 CSV');
    }
  };

  return (
    <SatinPanel depth="raised" data-testid="dealer-toke-settlement-panel" className="rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <Coins className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-[#F2F7FF]">Nightly Dealer Toke Settlement &amp; IRS Form 4070 Ledger</h2>
            <p className="text-xs text-[#9FB3C8]">
              Settle Chip Tip-Outs, Split Tournament Toke Pools Penny-Exact By Verified Downs, And Export IRS Form 4070 CSV.
            </p>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
        >
          {expanded ? 'Hide Settlement Desk' : 'Open Settlement Desk'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <SatinChip selected={mode === 'cash'} onClick={() => setMode('cash')} className="px-3 py-1.5 text-xs font-semibold">
                Cash Chip Tip-Out
              </SatinChip>
              <SatinChip selected={mode === 'tournament'} onClick={() => setMode('tournament')} className="px-3 py-1.5 text-xs font-semibold">
                Tournament Toke Pool Split
              </SatinChip>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                aria-label="Business Date"
                value={businessDate}
                onChange={(e) => setBusinessDate(e.target.value)}
                className="h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
              <SatinButton variant="secondary" size="sm" onClick={loadSettlements} disabled={loading} className="min-h-[44px] px-2.5">
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleDownloadForm4070Csv}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> IRS Form 4070 CSV
              </SatinButton>
            </div>
          </div>

          {statusMsg && (
            <div
              className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                statusMsg.type === 'error'
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}
            >
              {statusMsg.text}
            </div>
          )}

          {summary && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <SatinPanel depth="inset" className="rounded-lg p-2.5">
                <div className="text-[11px] text-[#9FB3C8]">Dealers With Downs</div>
                <div className="text-base font-bold text-[#F2F7FF]">{summary.dealers_with_downs ?? 0}</div>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-2.5">
                <div className="text-[11px] text-[#9FB3C8]">Verified Downs</div>
                <div className="text-base font-bold text-[#F2F7FF]">{summary.total_verified_downs ?? 0}</div>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-2.5">
                <div className="text-[11px] text-[#9FB3C8]">Settled Today</div>
                <div className="text-base font-bold text-[#F2F7FF]">${Number(summary.total_settled_usd || 0).toFixed(2)}</div>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-lg p-2.5">
                <div className="text-[11px] text-[#9FB3C8]">Form 4070 Declared</div>
                <div className="text-base font-bold text-[#F2F7FF]">${Number(summary.total_declared_tips_usd || 0).toFixed(2)}</div>
              </SatinPanel>
            </div>
          )}

          {mode === 'cash' ? (
            <form onSubmit={handleSettleCashTips} className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1">Dealer</label>
                <input
                  type="text"
                  list="cmdr-verified-dealers-list"
                  value={dealerName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDealerName(val);
                    const match = verifiedDowns.find((d) => d.dealer_name === val);
                    setSelectedDealerId(match?.dealer_id || '');
                  }}
                  placeholder="Dealer Name"
                  required
                  className="w-full h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <datalist id="cmdr-verified-dealers-list">
                  {verifiedDowns.map((d, idx) => (
                    <option key={d.dealer_id || idx} value={d.dealer_name} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1">Gross Tip-Out ($)</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={cashAmount}
                  onChange={(e) => setCashAmount(e.target.value)}
                  placeholder="0.00"
                  required
                  className="w-full h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1">Form 4070 Declared ($)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={declaredTips}
                  onChange={(e) => setDeclaredTips(e.target.value)}
                  placeholder="Same As Gross"
                  className="w-full h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1">Method</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full h-10 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                >
                  <option value="cash">Cash Out</option>
                  <option value="payroll">Payroll</option>
                  <option value="chip_exchange">Chip Exchange</option>
                </select>
              </div>
              <SatinButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={submitting || !dealerName.trim() || !(Number(cashAmount) > 0)}
                className="min-h-[44px] text-xs font-bold justify-center flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> {submitting ? 'Settling...' : 'Settle Tips'}
              </SatinButton>
            </form>
          ) : (
            <form onSubmit={handleDistributePool} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1">Total Toke Pool ($)</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={poolAmount}
                  onChange={(e) => setPoolAmount(e.target.value)}
                  placeholder="0.00"
                  required
                  className="w-full h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1">Tournament ID (Optional)</label>
                <input
                  type="text"
                  value={tournamentId}
                  onChange={(e) => setTournamentId(e.target.value)}
                  placeholder="All Shift Downs"
                  className="w-full h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1">Payout Method</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full h-10 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                >
                  <option value="payroll">Payroll</option>
                  <option value="cash">Cash Out</option>
                </select>
              </div>
              <SatinButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={submitting || !(Number(poolAmount) > 0)}
                className="min-h-[44px] text-xs font-bold justify-center flex items-center gap-1.5"
              >
                <Scale className="w-3.5 h-3.5" /> {submitting ? 'Splitting...' : 'Split By Verified Downs'}
              </SatinButton>
            </form>
          )}

          {settlements.length > 0 && (
            <div className="space-y-1.5 max-h-52 overflow-y-auto">
              {settlements.slice(0, 20).map((row) => (
                <SatinPanel key={row.id} depth="row" className="rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <strong className="text-[#F2F7FF]">{row.dealer_name}</strong>
                    <span className="text-[#9FB3C8]">
                      {' · '}
                      {row.settlement_type === 'tournament_toke_pool' ? 'Tournament Pool' : 'Cash Chip Tip-Out'}
                      {Number(row.downs_dealt) > 0 ? ` · ${row.downs_dealt} Downs` : ''}
                    </span>
                  </div>
                  <div className="font-mono font-bold text-[#F2F7FF]">
                    ${((Number(row.gross_amount_cents) || 0) / 100).toFixed(2)}
                    <span className="text-[#9FB3C8] font-sans font-normal"> ({row.payment_method})</span>
                  </div>
                </SatinPanel>
              ))}
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
