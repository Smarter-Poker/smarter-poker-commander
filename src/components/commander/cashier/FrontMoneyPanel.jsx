/**
 * Front-Money / Wire Sub-Ledgers & Multi-Currency FX Cage Panel (P5-12)
 *
 * Manages player front-money accounts (`member_id`-scoped), multi-currency FX
 * deposits (USD, CAD, EUR, GBP), draws/returns, dual-custody indicator at
 * >= $10,000 USD equivalent, and Title 31 CTR aggregation visibility.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { Landmark, RefreshCw, ShieldAlert, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { SUPPORTED_FX_CURRENCIES, validateFxRate, convertToUsd, TITLE31_CTR_THRESHOLD_USD } from '../../../lib/commander/fxRates';
import { SatinButton } from '../shared/Satin';

const ENTRY_TYPES = [
  { value: 'wire_deposit', label: 'Wire Deposit (+)' },
  { value: 'cash_deposit', label: 'Cash Deposit (+)' },
  { value: 'fx_deposit', label: 'FX Deposit (+)' },
  { value: 'draw_buyin', label: 'Draw For Cash Buy-In (-)' },
  { value: 'draw_tournament', label: 'Draw For Tournament (-)' },
  { value: 'wire_return', label: 'Wire Return (-)' },
  { value: 'cash_return', label: 'Cash Return (-)' },
];

export default function FrontMoneyPanel({ venueId, selectedMemberId = '' }) {
  const [accounts, setAccounts] = useState([]);
  const [ledger, setLedger] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [memberId, setMemberId] = useState(selectedMemberId);
  const [entryType, setEntryType] = useState('wire_deposit');
  const [currency, setCurrency] = useState('USD');
  const [nativeAmount, setNativeAmount] = useState('');
  const [fxRate, setFxRate] = useState('1');
  const [referenceCode, setReferenceCode] = useState('');

  useEffect(() => {
    if (selectedMemberId) setMemberId(selectedMemberId);
  }, [selectedMemberId]);

  const loadData = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = new URLSearchParams({ venue_id: String(venueId) });
      if (memberId) qs.set('member_id', memberId);
      const res = await commanderFetch(`/api/commander/cashier/front-money?${qs.toString()}`);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg('Could Not Load Front-Money Ledger');
        setAccounts([]);
        setLedger([]);
        return;
      }
      const payload = apiData(json);
      setAccounts(asArray(payload.accounts));
      setLedger(asArray(payload.ledger));
    } catch {
      setErrorMsg('Could Not Load Front-Money Ledger');
      setAccounts([]);
      setLedger([]);
    } finally {
      setLoading(false);
    }
  }, [venueId, memberId]);

  useEffect(() => { loadData(); }, [loadData]);

  const previewUsd = useMemo(() => {
    const amt = Number(nativeAmount);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    const check = validateFxRate(currency, currency === 'USD' ? 1 : Number(fxRate));
    if (!check.ok) return null;
    try {
      return convertToUsd(amt, check.currency, check.rate);
    } catch {
      return null;
    }
  }, [nativeAmount, currency, fxRate]);

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg('');
    const idempotencyKey = `fm-${venueId}-${memberId}-${Date.now()}`;
    try {
      const res = await commanderFetch('/api/commander/cashier/front-money', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({
          venue_id: Number(venueId),
          member_id: memberId.trim(),
          entry_type: entryType,
          currency,
          native_amount: Number(nativeAmount),
          fx_rate: currency === 'USD' ? 1 : Number(fxRate),
          reference_code: referenceCode.trim() || undefined,
          idempotency_key: idempotencyKey,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(json?.error?.message || 'Front-Money Transaction Failed');
        return;
      }
      setNativeAmount('');
      setReferenceCode('');
      await loadData();
    } catch {
      setErrorMsg('Network Error Recording Front-Money Entry');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-xl border border-[#445E77] bg-[#0A1829] p-4 space-y-4 text-sm text-[#F2F7FF]">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Landmark className="w-4 h-4 text-[#F2F7FF]" />
          <h3 className="font-bold text-white">Front-Money &amp; Multi-Currency FX Cage</h3>
        </div>
        <SatinButton variant="secondary" onClick={loadData} disabled={loading} className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5">
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
          Refresh
        </SatinButton>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <input
          type="text"
          placeholder="Verified Member ID"
          value={memberId}
          onChange={(e) => setMemberId(e.target.value)}
          required
          className="rounded bg-[#132A42] border border-[#445E77] px-3 py-2 text-white"
        />
        <select
          value={entryType}
          onChange={(e) => setEntryType(e.target.value)}
          className="rounded bg-[#132A42] border border-[#445E77] px-3 py-2 text-white"
        >
          {ENTRY_TYPES.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </select>
        <div className="flex gap-2">
          <select
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              if (e.target.value === 'USD') setFxRate('1');
            }}
            className="rounded bg-[#132A42] border border-[#445E77] px-2.5 py-2 text-white"
          >
            {SUPPORTED_FX_CURRENCIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <input
            type="number"
            min="0.01"
            step="0.01"
            placeholder="Amount"
            value={nativeAmount}
            onChange={(e) => setNativeAmount(e.target.value)}
            required
            className="flex-1 rounded bg-[#132A42] border border-[#445E77] px-3 py-2 text-white"
          />
        </div>
        {currency !== 'USD' && (
          <input
            type="number"
            step="0.0001"
            placeholder={`Locked FX Rate (1 ${currency} = ? USD)`}
            value={fxRate}
            onChange={(e) => setFxRate(e.target.value)}
            required
            className="rounded bg-[#132A42] border border-[#445E77] px-3 py-2 text-white"
          />
        )}
        <input
          type="text"
          placeholder="Wire / Reference # (Optional)"
          value={referenceCode}
          onChange={(e) => setReferenceCode(e.target.value)}
          className="rounded bg-[#132A42] border border-[#445E77] px-3 py-2 text-white"
        />
        <SatinButton type="submit" variant="primary" disabled={submitting} className="px-3 py-2 text-xs font-semibold flex items-center justify-center gap-1.5">
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          Post Ledger Entry
        </SatinButton>
      </form>

      {previewUsd !== null && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-[#9FB3C8]">
            USD Equivalent: <strong className="text-white">${previewUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}</strong>
          </span>
          {previewUsd >= TITLE31_CTR_THRESHOLD_USD && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#EF4444]/20 border border-[#EF4444]/50 px-2.5 py-0.5 text-[#F2F7FF] font-semibold">
              <ShieldAlert className="w-3.5 h-3.5" /> Dual Custody &amp; Title 31 Review Required
            </span>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="rounded border border-red-400/40 bg-red-500/15 px-3 py-2 text-xs text-red-200">{errorMsg}</div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-lg border border-white/10 p-3 space-y-2">
          <div className="text-xs font-bold uppercase text-[#9FB3C8]">Active Accounts ({accounts.length})</div>
          {accounts.map((acc) => (
            <div key={acc.id} className="flex items-center justify-between text-xs border-b border-white/5 pb-1.5">
              <span className="font-mono text-white">{acc.member_id}</span>
              <span className="font-bold text-[#F2F7FF]">${Number(acc.balance_usd || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
            </div>
          ))}
        </div>
        <div className="rounded-lg border border-white/10 p-3 space-y-2">
          <div className="text-xs font-bold uppercase text-[#9FB3C8]">Recent Ledger ({ledger.length})</div>
          {ledger.slice(0, 10).map((row) => (
            <div key={row.id} className="flex items-center justify-between text-xs border-b border-white/5 pb-1.5">
              <span>
                <span className="font-semibold text-white">{String(row.entry_type || '').replace(/_/g, ' ')}</span>
                {' '}({row.currency} {Number(row.native_amount || 0).toLocaleString()})
              </span>
              <span className="font-mono text-[#BDD0E2]">${Number(row.amount_usd || 0).toFixed(2)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
