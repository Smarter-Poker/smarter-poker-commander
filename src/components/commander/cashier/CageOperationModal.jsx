import { useConfirmationClub } from '../../../lib/commander/clubConfirmation';
/**
 * Unified Cage Operation Modal: Cash-Out, Table Chip Fill, and Table Credit
 * Lazy-loaded via next/dynamic on /commander/cashier.
 * Uses canonical payment methods from src/lib/commander/paymentMethods.
 */
import { useState, useEffect } from 'react';
import { Banknote, DollarSign, Users, Layers, ArrowDownLeft, ArrowUpRight, Lock, CheckCircle2, Loader2 } from 'lucide-react';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

const CASH_OUT_QUICK_AMOUNTS = [100, 200, 300, 500, 1000, 2000];
const TABLE_CHIP_QUICK_AMOUNTS = [500, 1000, 2000, 5000, 10000, 25000];

const MODE_CONFIG = {
  cash_out: {
    title: 'Cash-Out Chips',
    subtitle: 'Record Player Chip Cash-Out',
    submitPrefix: 'Record Cash-Out',
    color: '#EF4444',
    Icon: ArrowUpRight,
    quickAmounts: CASH_OUT_QUICK_AMOUNTS,
    defaultMethod: 'cash',
    isTableOp: false,
  },
  chip_fill: {
    title: 'Table Chip Fill',
    subtitle: 'Transfer Chips From Cage To Table',
    submitPrefix: 'Record Chip Fill',
    color: '#0C55C0',
    Icon: Layers,
    quickAmounts: TABLE_CHIP_QUICK_AMOUNTS,
    defaultMethod: 'chips',
    isTableOp: true,
  },
  table_credit: {
    title: 'Table Chip Credit',
    subtitle: 'Return Excess Chips From Table To Cage',
    submitPrefix: 'Record Table Credit',
    color: '#F2F7FF',
    Icon: ArrowDownLeft,
    quickAmounts: TABLE_CHIP_QUICK_AMOUNTS,
    defaultMethod: 'chips',
    isTableOp: true,
  },
};

export default function CageOperationModal({
  mode,
  venueId,
  selectedPlayer,
  onFindPlayer,
  onClose,
  onSubmit,
  actionLoading = false,
  isPinCached = false,
  verifiedStaff = null,
  onLockPin,
}) {
  const club = useConfirmationClub();
  const cfg = MODE_CONFIG[mode] || MODE_CONFIG.cash_out;
  const ModeIcon = cfg.Icon;

  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState(cfg.defaultMethod);
  const [tableNumber, setTableNumber] = useState('');
  const [runnerName, setRunnerName] = useState('');
  const [notes, setNotes] = useState('');
  const [tables, setTables] = useState([]);

  useEffect(() => {
    setAmount('');
    setPaymentMethod(cfg.defaultMethod);
    setNotes('');
    setRunnerName('');
  }, [mode, cfg.defaultMethod]);

  useEffect(() => {
    if (!venueId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/tables?venue_id=${venueId}`, {});
        if (!res.ok) return;
        const json = await readJson(res);
        const list = Array.isArray(json?.data) ? json.data : asArray(apiData(json).tables);
        if (!cancelled) {
          setTables([...list].sort((a, b) => (a.table_number || 0) - (b.table_number || 0)));
        }
      } catch { /* optional quick table selector */ }
    })();
    return () => { cancelled = true; };
  }, [venueId]);

  const parsedAmount = parseFloat(amount);
  const parsedTable = parseInt(tableNumber, 10);
  const canSubmit = Number.isFinite(parsedAmount) && parsedAmount > 0 && (!cfg.isTableOp || (Number.isInteger(parsedTable) && parsedTable > 0));

  const handleConfirm = () => {
    if (!canSubmit || actionLoading) return;
    const playerOrTarget = cfg.isTableOp
      ? (runnerName.trim() ? `Table #${parsedTable} (${runnerName.trim()})` : `Table #${parsedTable}`)
      : (selectedPlayer?.player_name || 'Walk-Up');

    onSubmit({
      type: mode,
      amount: parsedAmount,
      payment_method: cfg.isTableOp ? 'chips' : paymentMethod,
      table_number: Number.isInteger(parsedTable) && parsedTable > 0 ? parsedTable : null,
      player_name: playerOrTarget,
      // The member card the name above belongs to, by id. Never for a table
      // operation, a walk-up or a waitlist-only row: those have no member card.
      ...(!cfg.isTableOp && realMemberId(selectedPlayer) ? { member_id: realMemberId(selectedPlayer) } : {}),
      notes: notes.trim() || null,
    });
  };

  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={onClose}>
      <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4 pb-3 border-b border-[#445E77]">
          <div className="flex items-center gap-2">
            <ModeIcon className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            <div>
              <h3 className="text-lg font-bold text-[#F2F7FF]">{cfg.title}</h3>
              <p className="text-xs text-[#BDD0E2]">{cfg.subtitle}</p><p className="normal-case">{club.name}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close Modal" className="text-[#BDD0E2] text-2xl leading-none">
            &times;
          </button>
        </div>

        {/* Player Strip (Cash-Out) or Table Picker (Fill / Credit) */}
        {!cfg.isTableOp ? (
          <div className="bg-[#132A42]/40 border border-[#445E77] rounded-xl p-3 mb-4 flex items-center gap-2">
            <Users className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <span className="text-sm text-[#F2F7FF] font-medium">
              {selectedPlayer?.player_name || 'Walk-Up Player'}
            </span>
            <button
              type="button"
              onClick={onFindPlayer}
              className="text-xs text-[#F2F7FF] ml-auto font-semibold"
            >
              {selectedPlayer ? 'Change Player' : 'Find Player'}
            </button>
          </div>
        ) : (
          <div className="mb-4">
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
              Select Table Number
            </p>
            {tables.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2.5">
                {tables.slice(0, 16).map(t => (
                  <button
                    key={t.id || t.table_number}
                    type="button"
                    onClick={() => setTableNumber(String(t.table_number))}
                    className={`px-3 py-2 rounded-lg text-xs font-bold border ${
                      tableNumber === String(t.table_number)
                        ? 'bg-[#0C55C0] border-[#1054AE] text-white'
                        : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                    }`}
                  >
                    Table {t.table_number}
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                min="1"
                value={tableNumber}
                onChange={e => setTableNumber(e.target.value)}
                placeholder="Table Number"
                aria-label="Table Number"
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-3.5 py-2.5 text-[#F2F7FF] text-sm font-bold outline-none focus:border-[#1054AE] placeholder:text-[#7F97B0]"
              />
              <input
                type="text"
                value={runnerName}
                onChange={e => setRunnerName(e.target.value)}
                placeholder="Runner Or Floor Name"
                aria-label="Runner Or Floor Name"
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-3.5 py-2.5 text-[#F2F7FF] text-sm font-medium outline-none focus:border-[#1054AE] placeholder:text-[#7F97B0]"
              />
            </div>
          </div>
        )}

        {/* Optional Table # for Cash-Out */}
        {!cfg.isTableOp && (
          <div className="mb-4">
            <label htmlFor="cashout-table-num" className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">
              Table Number (Optional)
            </label>
            <input
              id="cashout-table-num"
              type="number"
              min="1"
              value={tableNumber}
              onChange={e => setTableNumber(e.target.value)}
              placeholder="Optional Table #"
              className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-3.5 py-2.5 text-[#F2F7FF] text-sm font-medium outline-none focus:border-[#1054AE] placeholder:text-[#7F97B0]"
            />
          </div>
        )}

        {/* Quick Amounts */}
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
          Select Amount
        </p>
        <div className="grid grid-cols-3 gap-2 mb-3">
          {cfg.quickAmounts.map(qa => (
            <button
              key={qa}
              type="button"
              onClick={() => setAmount(String(qa))}
              className={`py-3 rounded-xl text-sm font-bold ${
                amount === String(qa)
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#F2F7FF] active:bg-[#1B3753]'
              }`}
            >
              ${qa.toLocaleString()}
            </button>
          ))}
        </div>

        <div className="relative mb-4">
          <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
          <input
            type="number"
            min="0"
            step="0.01"
            value={amount}
            onChange={e => setAmount(e.target.value)}
            placeholder="Custom Amount"
            aria-label="Custom Amount"
            className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-lg font-bold outline-none focus:border-[#1054AE] placeholder:text-[#7F97B0]"
          />
        </div>

        {/* Payout Method (Cash-Out only; Fill/Credit are always Chips) */}
        {!cfg.isTableOp && (
          <div className="mb-4">
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
              Payout Method
            </p>
            <div className="grid grid-cols-4 gap-1.5">
              {CASH_TX_PAYMENT_METHOD_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setPaymentMethod(opt.value)}
                  className={`py-2 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 ${
                    paymentMethod === opt.value
                      ? 'bg-[#0C55C0] text-white'
                      : 'bg-[#132A42] text-[#BDD0E2]'
                  }`}
                >
                  {opt.value === 'cash' && <Banknote className="w-3.5 h-3.5" aria-hidden="true" />}
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Notes */}
        <div className="mb-4">
          <label htmlFor="cage-op-notes" className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">
            Cage Notes (Optional)
          </label>
          <input
            id="cage-op-notes"
            type="text"
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="Denomination Breakdown Or Cage Note..."
            className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-3.5 py-2.5 text-[#F2F7FF] text-sm outline-none focus:border-[#1054AE] placeholder:text-[#7F97B0]"
          />
        </div>

        {/* PIN Cached Indicator & Submit */}
        {isPinCached && (
          <div className="flex items-center justify-between p-2 rounded-lg bg-[#0C55C0]/10 mb-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              <span className="text-xs text-[#F2F7FF] font-medium">
                Verified As {verifiedStaff?.display_name || 'Staff'}
              </span>
            </div>
            {onLockPin && (
              <button type="button" onClick={onLockPin} className="text-xs text-[#BDD0E2] flex items-center gap-1">
                <Lock className="w-3 h-3" aria-hidden="true" /> Lock
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={handleConfirm}
          disabled={!canSubmit || actionLoading}
          className="w-full py-3.5 rounded-xl text-base font-bold flex items-center justify-center gap-2 text-white active:opacity-80 disabled:opacity-50"
          style={{ backgroundColor: cfg.color }}
        >
          {actionLoading ? (
            <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
          ) : (
            !isPinCached && <Lock className="w-4 h-4" aria-hidden="true" />
          )}
          {cfg.submitPrefix}
          {Number.isFinite(parsedAmount) && parsedAmount > 0 ? ` - $${parsedAmount.toLocaleString()}` : ''}
        </button>
      </div>
    </div>
  );
}
