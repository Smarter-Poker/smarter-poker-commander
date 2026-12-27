/**
 * Verified Tournament Staking / Action-Selling Ledger & Automatic Cage / Form 5754 Split Panel
 * Phase 3 Wave 2 - Item #16
 *
 * Mounted via `next/dynamic(..., { ssr: false })` in `pages/commander/td/[tournamentId]/payouts.js`.
 * Records verified backer basis-point packages (`1..10000` bps) prior to registration lock,
 * computes penny-exact Cage payout shares, and assesses per-recipient IRS Form 5754 / W-2G
 * reportability (`>=$5,000` net of proportional buy-in) + 24% backup withholding when TIN is missing.
 */
import { useState, useEffect, useCallback } from 'react';
import { Handshake, ChevronDown, ChevronUp, Lock, ShieldCheck, CheckCircle2, XCircle } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function fmtCents(cents) {
  return `$${(asNumber(cents, 0) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function TournamentStakingPanel({ tournamentId, entries = [], onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [registrationLocked, setRegistrationLocked] = useState(false);
  const [worksheets, setWorksheets] = useState([]);

  // Add split form state
  const [selectedEntryId, setSelectedEntryId] = useState('');
  const [backerName, setBackerName] = useState('');
  const [sharePercent, setSharePercent] = useState('25');
  const [markup, setMarkup] = useState('1.10');
  const [tinLast4, setTinLast4] = useState('');

  const report = useCallback((type, text) => {
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  const loadStaking = useCallback(async () => {
    if (!tournamentId) return;
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/staking-splits`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const d = asObject(apiData(json));
        setRegistrationLocked(Boolean(d.registration_locked));
        setWorksheets(asArray(d.entry_worksheets));
      }
    } catch { /* silent */ }
  }, [tournamentId]);

  useEffect(() => {
    if (expanded && tournamentId) {
      loadStaking();
    }
  }, [expanded, tournamentId, loadStaking]);

  useEffect(() => {
    if (!selectedEntryId && Array.isArray(entries) && entries.length > 0) {
      const firstActive = entries.find((e) => (e?.id || e?.entry_id) && e.status !== 'cancelled');
      const resolvedId = firstActive?.id || firstActive?.entry_id;
      if (resolvedId) setSelectedEntryId(String(resolvedId));
    }
  }, [entries, selectedEntryId]);

  const handleAddSplit = async (e) => {
    e.preventDefault();
    if (!tournamentId || busy || !selectedEntryId || !backerName.trim()) return;
    setBusy(true);
    try {
      const shareBps = Math.round((Number(sharePercent) || 0) * 100);
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/staking-splits`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'add_split',
            entry_id: selectedEntryId,
            backer_name: backerName.trim(),
            share_bps: shareBps,
            markup: Number(markup) || 1.0,
            backer_tin_last4: tinLast4.trim() || null,
          }),
        },
      );
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Add Staking Split');
        return;
      }
      setBackerName('');
      setTinLast4('');
      report('success', 'Verified Staking Split Recorded');
      await loadStaking();
    } catch {
      report('error', 'Network Error Saving Staking Split');
    } finally {
      setBusy(false);
    }
  };

  const handleSettleEntry = async (entryId) => {
    if (!tournamentId || busy) return;
    setBusy(true);
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/staking-splits`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'settle_entry', entry_id: entryId }),
        },
      );
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Settle Staking Split');
        return;
      }
      report('success', 'Cage & Form 5754 Staking Shares Settled');
      await loadStaking();
    } catch {
      report('error', 'Network Error Settling Entry Staking');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelSplit = async (splitId) => {
    if (!tournamentId || !splitId || busy || registrationLocked) return;
    setBusy(true);
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/staking-splits`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel_split', split_id: splitId }),
        },
      );
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Cancel Staking Split');
        return;
      }
      report('success', 'Staking Split Cancelled Prior To Registration Lock');
      await loadStaking();
    } catch {
      report('error', 'Network Error Cancelling Staking Split');
    } finally {
      setBusy(false);
    }
  };

  const activeEntries = asArray(entries)
    .map((e) => (e && (e.id || e.entry_id) ? { ...e, resolved_id: String(e.id || e.entry_id) } : null))
    .filter((e) => e && e.status !== 'cancelled');

  return (
    <SatinPanel depth="raised" data-testid="tournament-staking-5754-panel" className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <Handshake className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-sm font-bold text-[#F2F7FF]">
              Verified Staking / Action-Selling &amp; IRS Form 5754 Split Ledger
            </div>
            <div className="text-xs text-[#9FB3C8]">
              Locks At Registration Close · Penny-Exact Cage Disbursements · Automatic 24% Backup Withholding When TIN Missing.
            </div>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
        >
          {expanded ? 'Hide Staking Ledger' : 'Staking & Form 5754'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-bold bg-[#102238] border border-[#1E3A5F] text-[#F2F7FF]">
              {registrationLocked ? <Lock className="w-3.5 h-3.5 text-[#EF4444]" /> : <ShieldCheck className="w-3.5 h-3.5 text-[#F2F7FF]" />}
              {registrationLocked ? 'Registration Closed - Splits Permanently Locked' : 'Registration Open - Accepting Verified Backer Splits'}
            </span>
          </div>

          {!registrationLocked && (
            <SatinPanel depth="inset" className="p-3.5">
              <form onSubmit={handleAddSplit} className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={selectedEntryId}
                    onChange={(e) => setSelectedEntryId(e.target.value)}
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  >
                    <option value="">Select Seller Entry...</option>
                    {activeEntries.map((ent) => (
                      <option key={ent.resolved_id} value={ent.resolved_id}>
                        {ent.player_name || `Entry ${String(ent.resolved_id).slice(0, 8)}`}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={backerName}
                    onChange={(e) => setBackerName(e.target.value)}
                    placeholder="Backer Legal Name"
                    className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    min="0.01"
                    max="100"
                    step="0.01"
                    value={sharePercent}
                    onChange={(e) => setSharePercent(e.target.value)}
                    placeholder="Share % (e.g. 25)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="number"
                    min="0.5"
                    max="3.0"
                    step="0.05"
                    value={markup}
                    onChange={(e) => setMarkup(e.target.value)}
                    placeholder="Markup (1.10)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="text"
                    maxLength={4}
                    value={tinLast4}
                    onChange={(e) => setTinLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="TIN Last 4 (Opt)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                </div>
                <SatinButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={busy || !selectedEntryId}
                  className="w-full min-h-[44px] text-xs font-bold justify-center"
                >
                  Record Verified Backer Split
                </SatinButton>
              </form>
            </SatinPanel>
          )}

          {worksheets.length === 0 ? (
            <div className="text-xs text-[#9FB3C8] py-2">
              No Staking Packages Recorded On This Tournament.
            </div>
          ) : (
            <div className="space-y-2.5">
              {worksheets.map((ws) => {
                const pw = asObject(ws.payout_worksheet);
                const allocations = asArray(pw.allocations);
                const splitRows = asArray(ws.splits);
                return (
                  <SatinPanel key={ws.entry_id} depth="inset" className="p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-[#F2F7FF]">
                          Seller: {ws.seller_name} · Sold {(asNumber(pw.total_sold_bps, 0) / 100).toFixed(2)}%
                        </div>
                        <div className="text-[11px] text-[#9FB3C8]">
                          Gross {fmtCents(pw.gross_payout_cents)} · Withheld {fmtCents(pw.total_withholding_cents)} ·{' '}
                          {pw.form_5754_required ? 'IRS Form 5754 Required' : 'Below Form 5754 Net Threshold'}
                        </div>
                      </div>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => handleSettleEntry(ws.entry_id)}
                        className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Settle Cage Split
                      </SatinButton>
                    </div>
                    {!registrationLocked && splitRows.some((sp) => sp?.status === 'active') && (
                      <div className="space-y-1.5 pt-1">
                        {splitRows
                          .filter((sp) => sp?.status === 'active')
                          .map((sp) => (
                            <div
                              key={sp.id}
                              className="px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-semibold text-[#F2F7FF]">
                                Active Backer: {sp.backer_name} ({(asNumber(sp.share_bps, 0) / 100).toFixed(2)}% @ {asNumber(sp.markup, 1).toFixed(2)}x)
                              </span>
                              <SatinButton
                                variant="danger"
                                size="sm"
                                disabled={busy}
                                onClick={() => handleCancelSplit(sp.id)}
                                data-testid={`cancel-staking-split-${sp.id}`}
                                className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Cancel Split
                              </SatinButton>
                            </div>
                          ))}
                      </div>
                    )}
                    <div className="space-y-1">
                      {allocations.map((al, i) => (
                        <div
                          key={`${ws.entry_id}-${i}`}
                          className="px-2.5 py-1.5 rounded bg-[#0D192E] border border-[#1E3A5F] flex flex-wrap items-center justify-between text-[11px]"
                        >
                          <span className="font-semibold text-[#F2F7FF]">
                            {al.recipient_name} ({al.recipient_role === 'seller' ? 'Seller' : 'Backer'} · {al.share_percent}%)
                          </span>
                          <span className="text-[#BDD0E2]">
                            Gross {fmtCents(al.gross_share_cents)}
                            {asNumber(al.withholding_cents, 0) > 0
                              ? ` · 24% W/H ${fmtCents(al.withholding_cents)} · Net Pay ${fmtCents(al.net_disbursed_cents)}`
                              : al.w2g_reportable
                                ? ' · W-2G/5754 (TIN On File)'
                                : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  </SatinPanel>
                );
              })}
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
