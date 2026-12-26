/**
 * Promo & Bad-Beat Jackpot Trust Escrow Ledger Panel (#14)
 *
 * Expandable SatinPanel (zero raw <button>, zero native dialog tags) wired to:
 *  - GET  /api/commander/promotions/escrow-ledger
 *  - POST /api/commander/promotions/escrow-ledger (commander_append_jackpot_escrow_entry)
 */
import { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, ChevronDown, ChevronUp, RefreshCw, PlusCircle } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

const ENTRY_TYPES = [
  { value: 'drop', label: 'Escrow Drop (+)' },
  { value: 'seed', label: 'Seed Deposit (+)' },
  { value: 'payout', label: 'Verified Payout (-)' },
  { value: 'adjustment_credit', label: 'Audit Credit (+)' },
  { value: 'adjustment_debit', label: 'Audit Debit (-)' },
];

export default function PromoEscrowLedgerPanel({ venueId, onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [ledgerData, setLedgerData] = useState(null);
  const [poolKey, setPoolKey] = useState('main_jackpot');
  const [entryType, setEntryType] = useState('drop');
  const [amountUsd, setAmountUsd] = useState('');
  const [notes, setNotes] = useState('');
  const [feedback, setFeedback] = useState(null);

  const loadEscrow = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/promotions/escrow-ledger?venue_id=${encodeURIComponent(venueId)}`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setLedgerData(apiData(json));
      }
    } catch {
      setFeedback({ type: 'error', text: 'Could Not Load Promo Trust Escrow Ledger' });
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (expanded && venueId) loadEscrow();
  }, [expanded, venueId, loadEscrow]);

  const handleAppendEntry = async (e) => {
    e.preventDefault();
    if (!venueId || submitting || !(Number(amountUsd) > 0)) return;
    setSubmitting(true);
    setFeedback(null);
    const refId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `escrow-${crypto.randomUUID()}`
      : `escrow-${Date.now()}`;
    try {
      const res = await commanderFetch('/api/commander/promotions/escrow-ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          pool_key: poolKey,
          entry_type: entryType,
          amount: Number(amountUsd),
          reference_id: refId,
          notes: notes.trim() || null,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const errText = json?.error?.message || 'Escrow Mutation Refused';
        setFeedback({ type: 'error', text: errText });
        if (typeof onNotify === 'function') onNotify({ type: 'error', text: errText });
        return;
      }
      setLedgerData(apiData(json));
      setAmountUsd('');
      setNotes('');
      const okText = `Recorded ${entryType.replace(/_/g, ' ')} ($${Number(amountUsd).toFixed(2)}) In ${poolKey}`;
      setFeedback({ type: 'success', text: okText });
      if (typeof onNotify === 'function') onNotify({ type: 'success', text: okText });
    } catch {
      setFeedback({ type: 'error', text: 'Network Error Recording Escrow Entry' });
    } finally {
      setSubmitting(false);
    }
  };

  const heldUsd = Number(ledgerData?.held_escrow_balance_usd || 0);
  const dropsUsd = Number(ledgerData?.total_drops_usd || 0);
  const payoutsUsd = Number(ledgerData?.total_payouts_usd || 0);

  return (
    <SatinPanel depth="raised" data-testid="promo-escrow-ledger-panel" className="rounded-2xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF]">Promo &amp; Bad-Beat Jackpot Trust Escrow Ledger</h3>
            <p className="text-xs text-[#9FB3C8]">
              Advisory-Locked Player Trust Account (Drops Minus Payouts = Held Escrow; Negative Balance Hard-Locked).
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
          {expanded ? 'Hide Trust Escrow' : 'Open Trust Escrow'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-center">
            <SatinPanel depth="inset" className="rounded-lg p-3">
              <div className="text-xs text-[#9FB3C8]">Total Drops &amp; Credits</div>
              <div className="text-lg font-extrabold text-[#F2F7FF] font-mono">${dropsUsd.toFixed(2)}</div>
            </SatinPanel>
            <SatinPanel depth="inset" className="rounded-lg p-3">
              <div className="text-xs text-[#9FB3C8]">Total Payouts &amp; Debits</div>
              <div className="text-lg font-extrabold text-[#BDD0E2] font-mono">${payoutsUsd.toFixed(2)}</div>
            </SatinPanel>
            <SatinPanel depth="inset" className="rounded-lg p-3">
              <div className="text-xs text-[#9FB3C8]">Held Trust Escrow Balance</div>
              <div className="text-lg font-extrabold text-[#F2F7FF] font-mono">${heldUsd.toFixed(2)}</div>
            </SatinPanel>
          </div>

          {feedback && (
            <div
              className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                feedback.type === 'error'
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            {ENTRY_TYPES.map((item) => (
              <SatinChip
                key={item.value}
                selected={entryType === item.value}
                tone={item.value === 'payout' || item.value === 'adjustment_debit' ? 'danger' : 'default'}
                onClick={() => setEntryType(item.value)}
                className="px-3 py-1.5 text-xs font-semibold"
              >
                {item.label}
              </SatinChip>
            ))}
          </div>

          <form onSubmit={handleAppendEntry} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Escrow Pool</label>
              <select
                value={poolKey}
                onChange={(e) => setPoolKey(e.target.value)}
                className="w-full h-10 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              >
                <option value="main_jackpot">Main Bad-Beat Jackpot</option>
                <option value="backup_bbj">Backup BBJ Seed</option>
                <option value="high_hand_pool">High-Hand Escrow</option>
                <option value="splash_pot_pool">Splash-Pot Escrow</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Amount ($)</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={amountUsd}
                onChange={(e) => setAmountUsd(e.target.value)}
                placeholder="0.00"
                required
                className="w-full h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Audit Note</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Table / Shift / Hand Reference"
                className="w-full h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </div>
            <div className="flex gap-2">
              <SatinButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={submitting || !(Number(amountUsd) > 0)}
                className="flex-1 min-h-[44px] text-xs font-bold justify-center flex items-center gap-1.5"
              >
                <PlusCircle className="w-3.5 h-3.5" /> {submitting ? 'Posting...' : 'Append Entry'}
              </SatinButton>
              <SatinButton variant="secondary" size="sm" onClick={loadEscrow} disabled={loading} className="min-h-[44px] px-2.5">
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </SatinButton>
            </div>
          </form>

          {asArray(ledgerData?.entries).length > 0 && (
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {asArray(ledgerData.entries).slice(0, 12).map((row) => (
                <SatinPanel key={row.id} depth="row" className="rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <strong className="text-[#F2F7FF] uppercase">{row.entry_type}</strong>
                    <span className="text-[#9FB3C8]"> · {row.pool_key}{row.notes ? ` · ${row.notes}` : ''}</span>
                  </div>
                  <div className="font-mono text-[#F2F7FF]">
                    ${((Number(row.amount_cents) || 0) / 100).toFixed(2)}
                    <span className="text-[#9FB3C8]"> (Bal: ${((Number(row.balance_after_cents) || 0) / 100).toFixed(2)})</span>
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
