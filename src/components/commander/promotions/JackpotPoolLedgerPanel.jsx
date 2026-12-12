/**
 * Promotional Drop & Jackpot Pool Ledger Panel
 * Lazy-loaded via next/dynamic({ ssr: false }) in pages/commander/high-hands.js.
 *
 * Displays live Primary Bad Beat, Backup Seed Pool, High Hand Fund, and Splash Pot Fund
 * balances with Total Promo Reserves, quick drop/seed/payout/transfer entry form,
 * audited immutable ledger table, and 1-click CSV export.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import {
  Vault,
  Download,
  RefreshCw,
  PlusCircle,
  ArrowRightLeft,
  ArrowUpRight,
  ArrowDownLeft,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import {
  apiData,
  asArray,
  asObject,
  asNumber,
  readJson,
  apiFailed,
  apiError,
} from '../../../lib/commander/apiShape';
import { downloadCsv } from '../../../lib/commander/reportExport';
import { playSuccess } from '../../../lib/commander/soundEngine';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { businessDateKey } from '../../../lib/commander/businessDate';
import { useBusinessDate } from '../../../hooks/useVenueTimeZone';
import { formatClientDateTime } from '../../../hooks/useClientNow';
import LoadError from '../shared/LoadError';
import { canDo } from '../../../lib/commander/promotionRoles';
import {
  extractDualCustodyThreshold,
  isDualCustodyRequired,
  makeIdempotencyKey,
} from '../../../lib/commander/promoPayoutSlip';

const PromoDualCustodyModal = dynamic(
  () => import('./PromoDualCustodyModal'),
  { ssr: false }
);

export const JACKPOT_POOL_DEFS = [
  { key: 'primary_bbj', label: 'Primary Bad Beat', accent: '#22D3EE' },
  { key: 'backup_bbj', label: 'Backup Seed Pool', accent: '#86DAFF' },
  { key: 'high_hand_pool', label: 'High Hand Fund', accent: '#5AA9FF' },
  { key: 'splash_pot_pool', label: 'Splash Pot Fund', accent: '#1981EC' },
];

export const LEDGER_ACTION_DEFS = [
  { value: 'drop', label: 'Record Drop', shortLabel: 'Drop' },
  { value: 'seed', label: 'Add Seed', shortLabel: 'Seed' },
  { value: 'payout', label: 'Record Payout', shortLabel: 'Payout' },
  { value: 'transfer', label: 'Transfer Pool', shortLabel: 'Transfer' },
];

const VALID_POOL_KEYS = JACKPOT_POOL_DEFS.map((p) => p.key);
const VALID_ENTRY_TYPES = LEDGER_ACTION_DEFS.map((a) => a.value);
const MAX_POOL_AMOUNT = 5000000;
const MAX_LEDGER_ROWS = 200;

const POOL_LABEL_MAP = Object.fromEntries(JACKPOT_POOL_DEFS.map((p) => [p.key, p.label]));
const ACTION_LABEL_MAP = Object.fromEntries(LEDGER_ACTION_DEFS.map((a) => [a.value, a.shortLabel]));

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatMoney(value) {
  const n = roundMoney(value);
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Pure helper: only this panel's reserve pool rows. The ledger table also
 * holds the progressive jackpot cards' rows (pool_key progressive:<id>,
 * src/lib/commander/progressiveJackpotLedger.js); they are listed on the
 * Promotions Ledger tab, never here as extra pools.
 */
export function reservePoolEntries(entries) {
  return (Array.isArray(entries) ? entries : []).filter(
    (row) => row && VALID_POOL_KEYS.includes(row.pool)
  );
}

/**
 * Pure helper: apply a jackpot/promo ledger entry without mutating input pools.
 * Validates pool, entry_type ('drop' | 'seed' | 'payout' | 'transfer'), finite positive amount,
 * target_pool on transfer, and overdraft protection.
 */
export function applyJackpotLedgerEntry(pools = {}, entry = {}) {
  const next = {
    primary_bbj: roundMoney(Math.max(0, Number(pools?.primary_bbj) || 0)),
    backup_bbj: roundMoney(Math.max(0, Number(pools?.backup_bbj) || 0)),
    high_hand_pool: roundMoney(Math.max(0, Number(pools?.high_hand_pool) || 0)),
    splash_pot_pool: roundMoney(Math.max(0, Number(pools?.splash_pot_pool) || 0)),
  };

  const pool = entry?.pool;
  const entryType = entry?.entry_type;
  const targetPool = entry?.target_pool || null;
  const rawAmount = Number(entry?.amount);

  if (!VALID_POOL_KEYS.includes(pool)) {
    return { ok: false, error: 'Invalid Jackpot Pool', pools: next };
  }
  if (!VALID_ENTRY_TYPES.includes(entryType)) {
    return { ok: false, error: 'Invalid Ledger Entry Type', pools: next };
  }
  if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > MAX_POOL_AMOUNT) {
    return { ok: false, error: 'Amount Must Be Greater Than $0 And At Most $5,000,000', pools: next };
  }
  const amount = roundMoney(rawAmount);
  if (amount <= 0) {
    return { ok: false, error: 'Amount Must Be Greater Than $0 And At Most $5,000,000', pools: next };
  }

  if (entryType === 'drop' || entryType === 'seed') {
    next[pool] = roundMoney(next[pool] + amount);
  } else if (entryType === 'payout') {
    if (amount > next[pool]) {
      return { ok: false, error: 'Insufficient Pool Balance', pools: next };
    }
    next[pool] = roundMoney(next[pool] - amount);
  } else if (entryType === 'transfer') {
    if (!VALID_POOL_KEYS.includes(targetPool) || targetPool === pool) {
      return { ok: false, error: 'Select A Different Target Pool For Transfer', pools: next };
    }
    if (amount > next[pool]) {
      return { ok: false, error: 'Insufficient Pool Balance', pools: next };
    }
    next[pool] = roundMoney(next[pool] - amount);
    next[targetPool] = roundMoney(next[targetPool] + amount);
  }

  const totalPromoFunds = roundMoney(
    VALID_POOL_KEYS.reduce((sum, key) => sum + next[key], 0)
  );

  return {
    ok: true,
    pools: next,
    total_promo_funds: totalPromoFunds,
    balance_after: next[pool],
  };
}

function getActionBadgeClasses(entryType) {
  if (entryType === 'drop') {
    return 'bg-[#0C55C0]/15 border border-[#5AA9FF]/40 text-[#5AA9FF]';
  }
  if (entryType === 'seed') {
    return 'bg-[#22D3EE]/15 border border-[#22D3EE]/40 text-[#22D3EE]';
  }
  if (entryType === 'payout') {
    return 'bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444]';
  }
  return 'bg-[#1981EC]/15 border border-[#86DAFF]/40 text-[#86DAFF]';
}

export default function JackpotPoolLedgerPanel({ venueId, staffRole = '' }) {
  const { timeZone: venueTimeZone, today } = useBusinessDate();

  const [pools, setPools] = useState({
    primary_bbj: 0,
    backup_bbj: 0,
    high_hand_pool: 0,
    splash_pot_pool: 0,
  });
  const [totalPromoFunds, setTotalPromoFunds] = useState(0);
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [activeTab, setActiveTab] = useState('all');
  const [filterPool, setFilterPool] = useState('all');

  // Quick Entry Form state
  const [pool, setPool] = useState('primary_bbj');
  const [entryType, setEntryType] = useState('drop');
  const [targetPool, setTargetPool] = useState('backup_bbj');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [dualCustodyChallenge, setDualCustodyChallenge] = useState(null);
  const [dualCustodyError, setDualCustodyError] = useState('');

  const normalizedRole = String(staffRole || '').toLowerCase();
  const isManagerRole = !normalizedRole || canDo(normalizedRole, 'jackpot.ledger_post');

  const fetchLedger = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal instanceof AbortSignal ? { signal } : {};
    setLoading(true);
    try {
      const res = await commanderFetch(
        `/api/commander/promotions/jackpot-ledger?venue_id=${encodeURIComponent(venueId)}`,
        opts
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Jackpot Pool Ledger'));
        return;
      }
      setLoadError(null);
      const payload = apiData(json);
      const rawPools = asObject(payload.pools);
      const nextPools = {
        primary_bbj: asNumber(rawPools.primary_bbj, 0),
        backup_bbj: asNumber(rawPools.backup_bbj, 0),
        high_hand_pool: asNumber(rawPools.high_hand_pool, 0),
        splash_pot_pool: asNumber(rawPools.splash_pot_pool, 0),
      };
      setPools(nextPools);
      setTotalPromoFunds(
        asNumber(
          payload.total_promo_funds,
          roundMoney(
            nextPools.primary_bbj +
            nextPools.backup_bbj +
            nextPools.high_hand_pool +
            nextPools.splash_pot_pool
          )
        )
      );
      setEntries(reservePoolEntries(asArray(payload.entries)));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadError('Could Not Load Jackpot Pool Ledger');
      }
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchLedger(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchLedger]);

  useEffect(() => {
    if (!feedback) return undefined;
    const timer = setTimeout(() => setFeedback(null), 4500);
    return () => clearTimeout(timer);
  }, [feedback]);

  // Keep transfer target pool distinct from source pool
  useEffect(() => {
    if (entryType !== 'transfer') return;
    if (targetPool === pool) {
      const fallback = VALID_POOL_KEYS.find((k) => k !== pool) || 'primary_bbj';
      setTargetPool(fallback);
    }
  }, [entryType, pool, targetPool]);

  const previewResult = useMemo(() => {
    const parsed = Number(amount);
    if (!amount || !Number.isFinite(parsed) || parsed <= 0) return null;
    return applyJackpotLedgerEntry(pools, {
      pool,
      entry_type: entryType,
      amount: parsed,
      target_pool: entryType === 'transfer' ? targetPool : null,
    });
  }, [pools, pool, entryType, amount, targetPool]);

  const filteredEntries = useMemo(() => {
    if (filterPool === 'all') return entries;
    return entries.filter((row) => row.pool === filterPool || row.target_pool === filterPool);
  }, [entries, filterPool]);

  const submitLedgerEntry = async ({ idempotencyKey, approverPin } = {}) => {
    if (!venueId || submitting) return;
    const key = idempotencyKey || makeIdempotencyKey();

    const localCheck = applyJackpotLedgerEntry(pools, {
      pool,
      entry_type: entryType,
      amount: Number(amount),
      target_pool: entryType === 'transfer' ? targetPool : null,
    });
    if (!localCheck.ok) {
      setFeedback({ type: 'error', text: localCheck.error });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    setDualCustodyError('');
    try {
      const bodyPayload = {
        venue_id: venueId,
        pool,
        entry_type: entryType,
        amount: Number(amount),
        note: note.trim(),
        target_pool: entryType === 'transfer' ? targetPool : null,
      };
      if (approverPin) bodyPayload.approver_pin = approverPin;
      const res = await commanderFetch('/api/commander/promotions/jackpot-ledger', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(bodyPayload),
      });
      const json = await readJson(res);
      if (isDualCustodyRequired(res, json)) {
        setDualCustodyChallenge({
          pool,
          amount: Number(amount),
          idempotencyKey: key,
          threshold: extractDualCustodyThreshold(json),
        });
        return;
      }
      if (apiFailed(res, json)) {
        const errMsg = apiError(res, json, 'Jackpot Ledger Entry');
        if (approverPin) {
          setDualCustodyError(errMsg);
          return;
        }
        setFeedback({ type: 'error', text: errMsg });
        return;
      }

      const payload = apiData(json);
      const savedPools = asObject(payload.pools);
      const nextPools = {
        primary_bbj: asNumber(savedPools.primary_bbj, localCheck.pools.primary_bbj),
        backup_bbj: asNumber(savedPools.backup_bbj, localCheck.pools.backup_bbj),
        high_hand_pool: asNumber(savedPools.high_hand_pool, localCheck.pools.high_hand_pool),
        splash_pot_pool: asNumber(savedPools.splash_pot_pool, localCheck.pools.splash_pot_pool),
      };
      setPools(nextPools);
      setTotalPromoFunds(asNumber(payload.total_promo_funds, localCheck.total_promo_funds));
      if (payload.entry && typeof payload.entry === 'object') {
        setEntries((prev) => [payload.entry, ...prev].slice(0, MAX_LEDGER_ROWS));
      }

      setDualCustodyChallenge(null);
      setDualCustodyError('');
      setAmount('');
      setNote('');
      setFeedback({
        type: 'success',
        text: `${ACTION_LABEL_MAP[entryType] || 'Ledger'} Recorded For ${POOL_LABEL_MAP[pool] || pool}`,
      });
      playSuccess();
      broadcastChange('promotions');
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Failed To Save Jackpot Ledger Entry',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    await submitLedgerEntry({ idempotencyKey: makeIdempotencyKey() });
  };

  const handleExportCsv = () => {
    downloadCsv({
      filename: `jackpot-pool-ledger-${today || 'all'}.csv`,
      headers: [
        'Business Date',
        'Timestamp',
        'Pool',
        'Target Pool',
        'Action',
        'Amount',
        'Balance After',
        'Staff',
        'Note',
      ],
      rows: filteredEntries.map((row) => [
        row.at ? businessDateKey(new Date(row.at), venueTimeZone) : '',
        row.at ? formatClientDateTime(row.at) : '',
        POOL_LABEL_MAP[row.pool] || row.pool || '',
        row.target_pool ? (POOL_LABEL_MAP[row.target_pool] || row.target_pool) : '',
        ACTION_LABEL_MAP[row.entry_type] || row.entry_type || '',
        roundMoney(row.amount).toFixed(2),
        roundMoney(row.balance_after).toFixed(2),
        row.actor || '',
        row.note || '',
      ]),
    });
  };

  return (
    <div className="space-y-4">
      {/* Header Row With Total Promo Reserves Badge & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#0C55C0]/15 border border-[#5AA9FF]/40 text-[#5AA9FF] text-xs font-bold">
            <ShieldCheck className="w-4 h-4" />
            Total Promo Reserves: {formatMoney(totalPromoFunds)}
          </span>
          {!isManagerRole && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-xs font-semibold">
              Manager Role Required To Post Entries
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredEntries.length === 0}
            className="min-h-[40px] px-3 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5 hover:text-[#F2F7FF] disabled:opacity-50"
          >
            <Download className="w-4 h-4 text-[#86DAFF]" />
            Export Ledger CSV
          </button>
          <button
            type="button"
            onClick={() => fetchLedger()}
            disabled={loading}
            className="min-h-[40px] px-3 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5 hover:text-[#F2F7FF] disabled:opacity-50"
            aria-label="Refresh Jackpot Pool Ledger"
          >
            <RefreshCw className={`w-4 h-4 text-[#22D3EE] ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {loadError && <LoadError message={loadError} onRetry={() => fetchLedger()} />}

      {feedback && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#5AA9FF]/40 text-[#5AA9FF]'
              : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 4 Summary Pool Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {JACKPOT_POOL_DEFS.map((def) => {
          const isSelected = pool === def.key;
          return (
            <button
              key={def.key}
              type="button"
              onClick={() => setPool(def.key)}
              className={`text-left rounded-xl p-3.5 bg-[#040D18] border transition-colors ${
                isSelected ? 'border-[#22D3EE]' : 'border-[#2A4560] hover:border-[#445E77]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#9FB3C8] uppercase tracking-wider">
                  {def.label}
                </span>
                <Vault className="w-4 h-4 shrink-0" style={{ color: def.accent }} />
              </div>
              <p className="text-xl font-extrabold font-mono text-[#F2F7FF] mt-1.5">
                {formatMoney(pools[def.key])}
              </p>
              <p className="text-xs text-[#9FB3C8] mt-1">
                {isSelected ? 'Selected For Entry' : 'Click To Select Pool'}
              </p>
            </button>
          );
        })}
      </div>

      {/* Section Tabs */}
      <div className="flex items-center gap-2 border-b border-[#2A4560] pb-2 flex-wrap">
        {[
          { id: 'all', label: 'Overview & Ledger' },
          { id: 'entry', label: 'Quick Entry' },
          { id: 'ledger', label: `Audit Ledger (${entries.length})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`min-h-[38px] px-3.5 rounded-lg text-xs font-bold border transition-colors ${
              activeTab === tab.id
                ? 'bg-[#22D3EE] text-[#040D18] border-[#22D3EE]'
                : 'bg-[#132A42] text-[#BDD0E2] border-[#445E77] hover:text-[#F2F7FF]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Quick Entry Form */}
      {(activeTab === 'all' || activeTab === 'entry') && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h4 className="text-sm font-bold text-[#F2F7FF]">Post Pool Adjustment</h4>
            {previewResult && (
              <span
                className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${
                  previewResult.ok
                    ? 'bg-[#132A42] border-[#22D3EE]/40 text-[#86DAFF]'
                    : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                }`}
              >
                {previewResult.ok
                  ? `Projected Balance: ${formatMoney(previewResult.balance_after)}`
                  : previewResult.error}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label
                htmlFor="jackpot-pool-select"
                className="text-xs font-semibold text-[#BDD0E2] block mb-1.5"
              >
                Source Pool
              </label>
              <select
                id="jackpot-pool-select"
                value={pool}
                onChange={(e) => setPool(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#22D3EE] focus:outline-none"
              >
                {JACKPOT_POOL_DEFS.map((def) => (
                  <option key={def.key} value={def.key}>
                    {def.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="jackpot-action-select"
                className="text-xs font-semibold text-[#BDD0E2] block mb-1.5"
              >
                Action
              </label>
              <select
                id="jackpot-action-select"
                value={entryType}
                onChange={(e) => setEntryType(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#22D3EE] focus:outline-none"
              >
                {LEDGER_ACTION_DEFS.map((act) => (
                  <option key={act.value} value={act.value}>
                    {act.label}
                  </option>
                ))}
              </select>
            </div>

            {entryType === 'transfer' && (
              <div>
                <label
                  htmlFor="jackpot-target-select"
                  className="text-xs font-semibold text-[#BDD0E2] block mb-1.5"
                >
                  Target Pool
                </label>
                <select
                  id="jackpot-target-select"
                  value={targetPool}
                  onChange={(e) => setTargetPool(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#22D3EE] focus:outline-none"
                >
                  {JACKPOT_POOL_DEFS.filter((d) => d.key !== pool).map((def) => (
                    <option key={def.key} value={def.key}>
                      {def.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label
                htmlFor="jackpot-amount-input"
                className="text-xs font-semibold text-[#BDD0E2] block mb-1.5"
              >
                Amount ($)
              </label>
              <input
                id="jackpot-amount-input"
                type="number"
                min="0.01"
                max="5000000"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#22D3EE] focus:outline-none"
              />
            </div>

            <div className={entryType === 'transfer' ? 'sm:col-span-2 lg:col-span-4' : ''}>
              <label
                htmlFor="jackpot-note-input"
                className="text-xs font-semibold text-[#BDD0E2] block mb-1.5"
              >
                Audit Note
              </label>
              <input
                id="jackpot-note-input"
                type="text"
                maxLength={240}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="E.g., Shift 2 Promo Drop Or BBJ Reseed"
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#22D3EE] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!isManagerRole || submitting || !amount || Number(amount) <= 0}
              title={isManagerRole ? undefined : 'Manager Role Required To Post Entries'}
              className="min-h-[44px] px-5 rounded-xl bg-[#0C55C0] hover:bg-[#1981EC] text-[#F2F7FF] text-sm font-bold flex items-center gap-2 disabled:opacity-50 transition-colors"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : entryType === 'transfer' ? (
                <ArrowRightLeft className="w-4 h-4" />
              ) : entryType === 'payout' ? (
                <ArrowUpRight className="w-4 h-4" />
              ) : entryType === 'seed' ? (
                <PlusCircle className="w-4 h-4" />
              ) : (
                <ArrowDownLeft className="w-4 h-4" />
              )}
              {LEDGER_ACTION_DEFS.find((a) => a.value === entryType)?.label || 'Submit Entry'}
            </button>
          </div>
        </form>
      )}

      {/* Audited Ledger Table */}
      {(activeTab === 'all' || activeTab === 'ledger') && (
        <div className="rounded-xl bg-[#040D18] border border-[#2A4560] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#2A4560] flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-[#F2F7FF]">Audited Pool Ledger</h4>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setFilterPool('all')}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                  filterPool === 'all'
                    ? 'bg-[#22D3EE] text-[#040D18] border-[#22D3EE]'
                    : 'bg-[#132A42] text-[#BDD0E2] border-[#445E77]'
                }`}
              >
                All Pools
              </button>
              {JACKPOT_POOL_DEFS.map((def) => (
                <button
                  key={def.key}
                  type="button"
                  onClick={() => setFilterPool(def.key)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                    filterPool === def.key
                      ? 'bg-[#22D3EE] text-[#040D18] border-[#22D3EE]'
                      : 'bg-[#132A42] text-[#BDD0E2] border-[#445E77]'
                  }`}
                >
                  {def.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="py-10 flex items-center justify-center">
              <Loader2 className="w-6 h-6 text-[#86DAFF] animate-spin" />
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="py-8 text-center text-sm text-[#9FB3C8]">
              No Ledger Entries Recorded Yet
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#0A1829] border-b border-[#2A4560] text-xs font-bold text-[#9FB3C8] uppercase">
                    <th className="px-3.5 py-2.5">Date & Time</th>
                    <th className="px-3.5 py-2.5">Pool</th>
                    <th className="px-3.5 py-2.5">Action</th>
                    <th className="px-3.5 py-2.5 text-right">Amount</th>
                    <th className="px-3.5 py-2.5 text-right">Balance After</th>
                    <th className="px-3.5 py-2.5">Staff</th>
                    <th className="px-3.5 py-2.5">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2A4560] text-xs">
                  {filteredEntries.map((row) => (
                    <tr key={row.id || `${row.at}-${row.pool}-${row.amount}`} className="hover:bg-[#0A1829]/60">
                      <td className="px-3.5 py-2.5 text-[#BDD0E2] whitespace-nowrap font-mono">
                        {row.at ? formatClientDateTime(row.at) : '-'}
                      </td>
                      <td className="px-3.5 py-2.5 text-[#F2F7FF] font-semibold whitespace-nowrap">
                        {POOL_LABEL_MAP[row.pool] || row.pool}
                        {row.target_pool && (
                          <span className="text-[#86DAFF]">
                            {' '}To {POOL_LABEL_MAP[row.target_pool] || row.target_pool}
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold ${getActionBadgeClasses(
                            row.entry_type
                          )}`}
                        >
                          {ACTION_LABEL_MAP[row.entry_type] || row.entry_type}
                        </span>
                      </td>
                      <td
                        className={`px-3.5 py-2.5 text-right font-mono font-bold whitespace-nowrap ${
                          row.entry_type === 'payout'
                            ? 'text-[#EF4444]'
                            : row.entry_type === 'transfer'
                              ? 'text-[#86DAFF]'
                              : 'text-[#5AA9FF]'
                        }`}
                      >
                        {row.entry_type === 'payout' ? '-' : row.entry_type === 'transfer' ? '' : '+'}
                        {formatMoney(row.amount)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono text-[#F2F7FF] whitespace-nowrap">
                        {formatMoney(row.balance_after)}
                      </td>
                      <td className="px-3.5 py-2.5 text-[#BDD0E2] whitespace-nowrap">
                        {row.actor || 'Staff'}
                      </td>
                      <td className="px-3.5 py-2.5 text-[#9FB3C8] max-w-[260px] truncate">
                        {row.note || '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {dualCustodyChallenge && (
        <PromoDualCustodyModal
          open={Boolean(dualCustodyChallenge)}
          title="Approve Jackpot Reserve Payout"
          detail={`Payout From ${POOL_LABEL_MAP[dualCustodyChallenge.pool] || dualCustodyChallenge.pool}`}
          amount={dualCustodyChallenge.amount}
          threshold={dualCustodyChallenge.threshold}
          busy={submitting}
          error={dualCustodyError}
          onSubmitPin={(pin) => submitLedgerEntry({
            idempotencyKey: dualCustodyChallenge.idempotencyKey,
            approverPin: pin,
          })}
          onCancel={() => { setDualCustodyChallenge(null); setDualCustodyError(''); }}
        />
      )}
    </div>
  );
}
