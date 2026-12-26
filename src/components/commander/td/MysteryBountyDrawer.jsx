/**
 * Mystery Bounty Pool, Atomic Envelope Draw & Live Chip-Count Color-Up Auditor
 * Lazy-loaded inside /commander/td/[tournamentId]/payouts via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import { Gift, Sparkles, Calculator, Loader2, CheckCircle2, AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { resilientWrite } from '../../../lib/commander/resilientWrite';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { computeChipCountAudit } from '../../../lib/commander/mysteryBounty';
import { prizePoolCounts } from '../../../lib/commander/prizePoolCounts';
import { SatinButton } from '../shared/Satin';
import { apiData } from '../../../lib/commander/apiShape';

const DEFAULT_TIERS = [
  { label: 'Grand Mystery Envelope', amount: 5000, total_count: 1, is_top_prize: true },
  { label: 'Major Bounty', amount: 1000, total_count: 3, is_top_prize: false },
  { label: 'Standard Bounty', amount: 250, total_count: 10, is_top_prize: false },
];

export default function MysteryBountyDrawer({ tournamentId, tournament, entries = [] }) {
  const [pool, setPool] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);

  // Configure form
  const [editTiers, setEditTiers] = useState(DEFAULT_TIERS);
  const [winnerName, setWinnerName] = useState('');
  const [eliminatedName, setEliminatedName] = useState('');
  const [selectedTierId, setSelectedTierId] = useState('');
  const [lastDraw, setLastDraw] = useState(null);

  // Live Chip-Count Audit & Color-Up state
  const [nextMinDenom, setNextMinDenom] = useState(500);

  const loadPool = useCallback(async () => {
    if (!tournamentId) return;
    setLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/mystery-bounty`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        const d = apiData(json);
        setPool(d.mystery_bounty || null);
        setUpdatedAt(d.updated_at || null);
        if (d.mystery_bounty?.tiers?.length > 0) {
          setEditTiers(
            d.mystery_bounty.tiers.map((t) => ({
              label: t.label,
              amount: t.amount,
              total_count: t.total_count,
              is_top_prize: Boolean(t.is_top_prize),
            }))
          );
        }
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, [tournamentId]);

  useEffect(() => {
    loadPool();
  }, [loadPool]);

  const handleSavePool = async () => {
    setSaving(true);
    setNotice(null);
    const res = await resilientWrite(
      `/api/commander/tournaments/${tournamentId}/mystery-bounty`,
      {
        method: 'POST',
        body: {
          action: 'configure',
          enabled: true,
          tiers: editTiers,
          preserve_draws: true,
        },
      },
      {
        actionType: 'mystery_bounty_configure',
        label: 'Configure Mystery Bounty Envelopes',
        expectedUpdatedAt: updatedAt,
        allowOfflineQueue: false,
      }
    );
    setSaving(false);
    if (!res.ok) {
      setNotice({ type: 'error', text: res.error || 'Could Not Save Mystery Bounty Pool' });
      return;
    }
    const d = apiData(res.data);
    setPool(d.mystery_bounty);
    setUpdatedAt(d.updated_at || null);
    setNotice({ type: 'success', text: 'Mystery Bounty Envelope Pool Saved' });
  };

  const handleDrawEnvelope = async (e) => {
    e.preventDefault();
    if (!winnerName.trim()) return;
    setSaving(true);
    setNotice(null);
    const res = await resilientWrite(
      `/api/commander/tournaments/${tournamentId}/mystery-bounty`,
      {
        method: 'POST',
        body: {
          action: 'draw',
          winner_name: winnerName.trim(),
          eliminated_player_name: eliminatedName.trim() || undefined,
          tier_id: selectedTierId || undefined,
        },
      },
      {
        actionType: 'mystery_bounty_draw',
        label: `Draw Mystery Bounty For ${winnerName.trim()}`,
        expectedUpdatedAt: updatedAt,
        allowOfflineQueue: false,
      }
    );
    setSaving(false);
    if (!res.ok) {
      setNotice({ type: 'error', text: res.error || 'Could Not Draw Envelope' });
      return;
    }
    const d = apiData(res.data);
    setPool(d.mystery_bounty);
    setUpdatedAt(d.updated_at || null);
    setLastDraw(d.draw || null);
    setWinnerName('');
    setEliminatedName('');
    setSelectedTierId('');
    setNotice({
      type: 'success',
      text: `${d.draw?.winner_name} Pulled $${Number(d.draw?.amount_usd || 0).toLocaleString()} (${d.draw?.label})!`,
    });
  };

  // Compute live chip-count audit from prizePoolCounts-filtered entries (excludes cancelled/alternate) + explicit rebuyChips
  const activeEntries = Array.isArray(entries)
    ? entries.filter((e) => ['active', 'playing', 'seated', 'bagged', 'registered'].includes(e?.status))
    : [];
  const poolCounts = prizePoolCounts(Array.isArray(entries) ? entries : []);
  const startingChipsVal = Number(tournament?.starting_chips) || 0;
  const chipAudit = computeChipCountAudit({
    entryCount: poolCounts.entries || (Array.isArray(entries) && entries.length > 0 ? 0 : (Number(tournament?.current_entries) || 0)),
    startingChips: startingChipsVal,
    rebuyCount: poolCounts.rebuys,
    rebuyChips: Number(tournament?.rebuy_chips) || startingChipsVal,
    addonCount: poolCounts.addons,
    addonChips: Number(tournament?.addon_chips) || 0,
    countedStacks: activeEntries.map((e) => Number(e?.current_chips) || 0).filter((c) => c > 0),
    nextMinChipDenom: nextMinDenom,
  });

  return (
    <div className="space-y-4 mt-6">
      {notice && (
        <div
          className={`rounded-xl px-4 py-3 text-sm font-semibold border flex items-center gap-2 ${
            notice.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/60 text-[#F2F7FF]'
              : 'bg-[#2A0A0A] border-red-500/50 text-red-400'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Mystery Bounty Envelope Pool & Atomic Draw */}
      <section className="rounded-2xl bg-[#0A1829] border border-[#445E77] p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <Gift className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            <div>
              <h3 className="text-base font-bold text-white">Mystery Bounty Envelope Pool &amp; Live Draw</h3>
              <p className="text-xs text-[#BDD0E2]">
                Atomic Remaining-Envelope Tracking · Syncs Live Draw Reveals To TV Clock Display
              </p>
            </div>
          </div>
          {pool && pool.total_envelopes > 0 && (
            <div className="flex items-center gap-2 text-xs font-bold">
              <span className="px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                {pool.remaining_envelopes}/{pool.total_envelopes} Left
              </span>
              <span className="px-2.5 py-1 rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/50 text-[#F2F7FF]">
                Top Prize: ${Number(pool.top_remaining_usd || 0).toLocaleString()}
              </span>
            </div>
          )}
        </div>

        {lastDraw && (
          <div className="rounded-xl bg-[#0C55C0]/25 border border-[#1054AE] p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Sparkles className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
              <div>
                <div className="text-xs uppercase font-bold tracking-wider text-[#F2F7FF]">Latest Reveal</div>
                <div className="text-lg font-extrabold text-white">
                  {lastDraw.winner_name} - ${Number(lastDraw.amount_usd || 0).toLocaleString()} ({lastDraw.label})
                </div>
              </div>
            </div>
          </div>
        )}

        {loading ? (
          <div className="text-xs text-[#BDD0E2] flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading Mystery Bounty Pool...
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Draw Form */}
            <form onSubmit={handleDrawEnvelope} className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4 space-y-3">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Execute Live Envelope Draw</h4>
              <input
                type="text"
                value={winnerName}
                onChange={(e) => setWinnerName(e.target.value)}
                placeholder="Bounty Winner Name *"
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-white placeholder-[#7F97B0]"
              />
              <input
                type="text"
                value={eliminatedName}
                onChange={(e) => setEliminatedName(e.target.value)}
                placeholder="Eliminated Player (Optional)"
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-white placeholder-[#7F97B0]"
              />
              <select
                value={selectedTierId}
                onChange={(e) => setSelectedTierId(e.target.value)}
                aria-label="Envelope Selection Mode"
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-white"
              >
                <option value="">Random Draw</option>
                {(pool?.tiers || [])
                  .filter((t) => t.remaining_count > 0)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      Manual Stage Pull: ${t.amount.toLocaleString()} ({t.remaining_count} Left)
                    </option>
                  ))}
              </select>
              {!selectedTierId && <p className="text-sm text-[#BDD0E2]">Random Cryptographic Draw From Remaining Pool</p>}
              <button
                type="submit"
                disabled={saving || !winnerName.trim() || !pool?.remaining_envelopes}
                className="w-full py-2.5 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-white text-sm font-bold disabled:opacity-50"
              >
                {saving ? 'Drawing...' : 'Draw & Reveal Mystery Bounty'}
              </button>
            </form>

            {/* Configure Tiers */}
            <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Envelope Distribution</h4>
                <button
                  type="button"
                  onClick={() =>
                    setEditTiers((prev) => [...prev, { label: 'Bonus Envelope', amount: 500, total_count: 2 }])
                  }
                  className="min-h-[36px] px-2.5 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add Tier
                </button>
              </div>
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {editTiers.map((tier, idx) => (
                  <div key={idx} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px] gap-2 sm:grid-cols-[minmax(0,1fr)_6rem_4rem_44px]">
                    <input
                      type="text"
                      aria-label="Tier Name"
                      value={tier.label}
                      onChange={(e) =>
                        setEditTiers((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))
                      }
                      className="col-span-3 sm:col-span-1 min-w-0 min-h-11 px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
                    />
                    <input
                      type="number"
                      min="1"
                      aria-label="Amount"
                      value={tier.amount}
                      onChange={(e) =>
                        setEditTiers((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, amount: Number(e.target.value) || 0 } : x))
                        )
                      }
                      className="min-w-0 min-h-11 px-2 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white font-mono"
                    />
                    <input
                      type="number"
                      min="1"
                      aria-label="Quantity"
                      value={tier.total_count}
                      onChange={(e) =>
                        setEditTiers((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, total_count: Number(e.target.value) || 1 } : x))
                        )
                      }
                      className="min-w-0 min-h-11 px-2 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white font-mono"
                    />
                    <SatinButton variant="ghost" size="lg"
                      type="button"
                      onClick={() => setEditTiers((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label="Remove Envelope Tier"
                      className="p-1.5 text-[#BDD0E2] hover:text-red-400"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </SatinButton>
                  </div>
                ))}
              </div>
              <button
                type="button"
                disabled={saving || editTiers.length === 0}
                onClick={handleSavePool}
                className="w-full py-2 rounded-xl bg-[#132A42] border border-[#1054AE]/60 text-white text-xs font-bold hover:bg-[#1C3D5E] disabled:opacity-50"
              >
                Save Envelope Pool
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Live Chip-Count Reconciliation & Color-Up Calculator */}
      <section className="rounded-2xl bg-[#0A1829] border border-[#445E77] p-5 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <Calculator className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            <div>
              <h3 className="text-base font-bold text-white">Live Chip-Count Audit &amp; Color-Up Calculator</h3>
              <p className="text-xs text-[#BDD0E2]">
                Reconciles Starting Stacks + Rebuys + Add-Ons Against Entered Player Chip Stacks Before Bag-And-Tag
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-[#BDD0E2]" htmlFor="colorup-denom">Next Min Chip:</label>
            <select
              id="colorup-denom"
              value={nextMinDenom}
              onChange={(e) => setNextMinDenom(Number(e.target.value) || 500)}
              className="px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-white font-mono"
            >
              {[100, 500, 1000, 5000, 25000].map((d) => (
                <option key={d} value={d}>{d.toLocaleString()}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <div className="text-xs text-[#BDD0E2]">Expected In Play</div>
            <div className="text-base font-bold text-white font-mono mt-1">
              {chipAudit.expected_total_chips.toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <div className="text-xs text-[#BDD0E2]">Counted Stacks</div>
            <div className="text-base font-bold text-white font-mono mt-1">
              {chipAudit.counted_total_chips.toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <div className="text-xs text-[#BDD0E2]">Discrepancy</div>
            <div
              className={`text-base font-bold font-mono mt-1 ${
                chipAudit.within_tolerance ? 'text-[#F2F7FF]' : 'text-[#EF4444]'
              }`}
            >
              {chipAudit.discrepancy_chips >= 0 ? '+' : ''}
              {chipAudit.discrepancy_chips.toLocaleString()} ({chipAudit.discrepancy_pct}%)
            </div>
          </div>
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <div className="text-xs text-[#BDD0E2]">Race-Off New Chips</div>
            <div className="text-base font-bold text-[#F2F7FF] font-mono mt-1">
              {chipAudit.race_off_new_chips_to_issue} × {nextMinDenom.toLocaleString()}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
