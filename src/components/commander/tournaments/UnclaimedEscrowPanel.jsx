import { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Vault,
  X,
} from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function formatUsd(val) {
  return `$${asNumber(val, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Unclaimed Tournament Prize Escrow & Cage Disbursement Panel (P8-02)
 *
 * Supports:
 *   1. Direct `tournamentId` prop on Tournament Director Payouts (`td/[tournamentId]/payouts.js`)
 *   2. Tournament selector / ID lookup mode on Cashier Cage (`cashier.js`)
 *
 * Wires:
 *   - `GET /api/commander/tournaments/[id]/unclaimed-escrow`
 *   - `POST /api/commander/tournaments/[id]/unclaimed-escrow` (`action: 'escrow'` & `action: 'claim'`)
 */
export default function UnclaimedEscrowPanel({
  venueId = null,
  tournamentId: propTournamentId = '',
  tournamentName = '',
  onClose = null,
  onRefresh = null,
  onToast = null,
}) {
  const [selectedTournamentId, setSelectedTournamentId] = useState(propTournamentId || '');
  const [manualTournamentId, setManualTournamentId] = useState('');
  const [venueTournaments, setVenueTournaments] = useState([]);
  const [loadingTournaments, setLoadingTournaments] = useState(false);

  const [records, setRecords] = useState([]);
  const [summary, setSummary] = useState(null);
  const [closeoutGate, setCloseoutGate] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Escrow transfer state
  const [escrowReason, setEscrowReason] = useState('Winner Departed Before Cage Collection');
  const [escrowing, setEscrowing] = useState(false);

  // Cage claim disbursement state
  const [claimingId, setClaimingId] = useState('');
  const [payoutTxDraft, setPayoutTxDraft] = useState({});
  const [claimNotesDraft, setClaimNotesDraft] = useState({});

  useEffect(() => {
    if (propTournamentId) {
      setSelectedTournamentId(String(propTournamentId));
    }
  }, [propTournamentId]);

  const notify = useCallback((type, msg) => {
    if (typeof onToast === 'function') {
      onToast({ type, msg, text: msg });
    }
  }, [onToast]);

  // Load recent venue tournaments when mounted in Cage lookup mode without a fixed tournamentId
  useEffect(() => {
    if (propTournamentId || !venueId) return undefined;
    let active = true;
    setLoadingTournaments(true);
    commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(String(venueId))}&limit=30`)
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (!active || apiFailed(res, json)) return;
        const payload = apiData(json);
        const list = asArray(payload.tournaments).length > 0
          ? asArray(payload.tournaments)
          : asArray(json?.data);
        setVenueTournaments(list);
        if (!selectedTournamentId && list[0]?.id) {
          setSelectedTournamentId(String(list[0].id));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingTournaments(false);
      });
    return () => { active = false; };
  }, [propTournamentId, venueId, selectedTournamentId]);

  const activeTournamentId = String(propTournamentId || selectedTournamentId || '').trim();

  const loadEscrow = useCallback(async () => {
    if (!activeTournamentId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(activeTournamentId)}/unclaimed-escrow`
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setRecords([]);
        setSummary(null);
        setCloseoutGate(null);
        setErrorMsg(apiError(res, json, 'Unclaimed Prize Escrow'));
        return;
      }
      const payload = apiData(json);
      setRecords(asArray(payload.records));
      setSummary(asObject(payload.summary));
      setCloseoutGate(asObject(payload.closeout_gate));
    } catch {
      setRecords([]);
      setSummary(null);
      setCloseoutGate(null);
      setErrorMsg('Could Not Load Unclaimed Prize Escrow');
    } finally {
      setLoading(false);
    }
  }, [activeTournamentId]);

  useEffect(() => {
    loadEscrow();
  }, [loadEscrow]);

  const handleLookupManualTournament = (e) => {
    e.preventDefault();
    const trimmed = manualTournamentId.trim();
    if (!trimmed) return;
    setSelectedTournamentId(trimmed);
  };

  const handleEscrowUnpaid = async () => {
    if (!activeTournamentId || escrowing) return;
    setEscrowing(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(activeTournamentId)}/unclaimed-escrow`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'escrow',
            reason: escrowReason.trim() || 'Winner Departed Before Cage Collection',
          }),
        }
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Escrow Unpaid Prizes');
        setErrorMsg(msg);
        notify('error', msg);
        return;
      }
      const payload = apiData(json);
      const count = asNumber(payload.count, 0);
      notify('success', `Transferred ${count} Unpaid Prize Entries Into Escrow`);
      await loadEscrow();
      if (typeof onRefresh === 'function') onRefresh();
    } catch {
      setErrorMsg('Network Error Transferring Unpaid Prizes To Escrow');
      notify('error', 'Network Error Transferring Unpaid Prizes To Escrow');
    } finally {
      setEscrowing(false);
    }
  };

  const handleClaimPrize = async (record) => {
    if (!activeTournamentId || !record?.id || claimingId) return;
    const rawTxId = String(payoutTxDraft[record.id] || '').trim()
      || `CAGE-ESCROW-${String(record.id).slice(0, 8)}-${Date.now()}`;
    const notes = String(claimNotesDraft[record.id] || '').trim();

    setClaimingId(String(record.id));
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(activeTournamentId)}/unclaimed-escrow`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'claim',
            escrow_id: record.id,
            payout_transaction_id: rawTxId,
            ...(notes ? { notes } : {}),
          }),
        }
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Disburse Escrowed Prize');
        setErrorMsg(msg);
        notify('error', msg);
        return;
      }
      notify('success', `Disbursed Escrowed Prize For ${record.player_name}`);
      await loadEscrow();
      if (typeof onRefresh === 'function') onRefresh();
    } catch {
      setErrorMsg('Network Error Disbursing Escrowed Prize');
      notify('error', 'Network Error Disbursing Escrowed Prize');
    } finally {
      setClaimingId('');
    }
  };

  const safeSummary = asObject(summary);
  const safeGate = asObject(closeoutGate);
  const canComplete = safeGate.canComplete !== false;
  const unescrowedCount = asNumber(safeGate.unescrowedCount, 0);
  const unescrowedTotal = asNumber(safeGate.unescrowedTotal, 0);

  return (
    <SatinPanel
      depth="raised"
      data-testid="unclaimed-escrow-panel"
      className="p-4 space-y-4 bg-[#0A1829] border border-[#285681] rounded-xl text-xs text-[#F2F7FF]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h3 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
            <Vault className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            Unclaimed Tournament Prize Escrow
            {tournamentName ? ` - ${tournamentName}` : ''}
          </h3>
          <p className="text-xs text-[#BDD0E2]">
            Transfer Unpaid ITM Winning Entries Into Custodial Escrow For Clean Tournament Closeout Or Disburse Claimed Prizes At The Cage.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading || !activeTournamentId}
            onClick={loadEscrow}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            )}
            Refresh
          </SatinButton>
          {typeof onClose === 'function' && (
            <SatinButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              aria-label="Close Unclaimed Escrow Panel"
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </SatinButton>
          )}
        </div>
      </div>

      {!propTournamentId && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <label className="space-y-1 text-xs text-[#BDD0E2]">
            <span>Select Recent Venue Tournament</span>
            <select
              value={selectedTournamentId}
              onChange={(e) => setSelectedTournamentId(e.target.value)}
              disabled={loadingTournaments}
              aria-label="Select Tournament For Escrow"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF]"
            >
              <option value="">Select A Tournament</option>
              {venueTournaments.map((t) => (
                <option key={t.id} value={t.id}>
                  {`${t.name || 'Tournament'} (${t.status || 'active'})`}
                </option>
              ))}
            </select>
          </label>
          <form onSubmit={handleLookupManualTournament} className="flex items-end gap-2">
            <label className="flex-1 space-y-1 text-xs text-[#BDD0E2]">
              <span>Or Lookup By Tournament ID</span>
              <input
                type="text"
                value={manualTournamentId}
                onChange={(e) => setManualTournamentId(e.target.value)}
                placeholder="Paste Tournament UUID"
                aria-label="Lookup Tournament ID"
                className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF] font-mono"
              />
            </label>
            <SatinButton
              type="submit"
              variant="secondary"
              size="sm"
              className="min-h-[44px] px-3.5 text-xs font-semibold"
            >
              Load Escrow
            </SatinButton>
          </form>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#EF4444] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {activeTournamentId && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
              <div className="text-xs text-[#BDD0E2]">Escrowed Liability</div>
              <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">
                {formatUsd(safeSummary.escrowed_total)}
              </div>
              <div className="text-[11px] text-[#BDD0E2]">
                {`${asNumber(safeSummary.escrowed_count)} Open Records`}
              </div>
            </SatinPanel>
            <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
              <div className="text-xs text-[#BDD0E2]">Claimed At Cage</div>
              <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">
                {formatUsd(safeSummary.claimed_total)}
              </div>
              <div className="text-[11px] text-[#BDD0E2]">
                {`${asNumber(safeSummary.claimed_count)} Disbursed`}
              </div>
            </SatinPanel>
            <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
              <div className="text-xs text-[#BDD0E2]">Closeout Escrow Gate</div>
              <div className={`text-sm font-bold mt-1 flex items-center gap-1.5 ${canComplete ? 'text-[#F2F7FF]' : 'text-[#1054AE]'}`}>
                {canComplete ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Closeout Ready</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{`${unescrowedCount} Unpaid (${formatUsd(unescrowedTotal)})`}</span>
                  </>
                )}
              </div>
            </SatinPanel>
          </div>

          {/* Transfer Unpaid ITM Prizes Into Escrow */}
          <div className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] flex flex-wrap items-end gap-3">
            <label className="flex-1 min-w-[220px] space-y-1 text-xs text-[#BDD0E2]">
              <span>Escrow Custody Note</span>
              <input
                type="text"
                value={escrowReason}
                onChange={(e) => setEscrowReason(e.target.value)}
                maxLength={300}
                placeholder="Winner Departed Before Cage Collection"
                aria-label="Escrow Custody Note"
                className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF]"
              />
            </label>
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              disabled={escrowing}
              onClick={handleEscrowUnpaid}
              data-testid="escrow-unpaid-prizes-btn"
              className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
            >
              {escrowing ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              )}
              Transfer Unpaid Prizes To Escrow
            </SatinButton>
          </div>

          {/* Escrowed Records Table / Cards */}
          {records.length === 0 ? (
            <div className="p-4 text-center rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#BDD0E2]">
              No Unclaimed Prize Escrow Records For This Tournament.
            </div>
          ) : (
            <div className="space-y-2">
              {records.map((rec) => {
                const isEscrowed = rec.status === 'escrowed';
                const busy = claimingId === String(rec.id);
                return (
                  <div
                    key={rec.id}
                    data-testid="unclaimed-escrow-row"
                    className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-sm text-[#F2F7FF]">{rec.player_name}</span>
                        {rec.finish_position ? (
                          <span className="ml-2 text-xs text-[#BDD0E2]">{`Place #${rec.finish_position}`}</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-[#F2F7FF]">{formatUsd(rec.amount_dollars)}</span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase ${
                            isEscrowed
                              ? 'bg-[#1054AE]/25 border border-[#0C55C0] text-[#F2F7FF]'
                              : 'bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF]'
                          }`}
                        >
                          {isEscrowed ? 'Escrowed' : 'Claimed'}
                        </span>
                      </div>
                    </div>

                    {rec.notes && (
                      <div className="text-xs text-[#BDD0E2]">{rec.notes}</div>
                    )}

                    {isEscrowed ? (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                        <input
                          type="text"
                          value={payoutTxDraft[rec.id] || ''}
                          onChange={(e) => setPayoutTxDraft((prev) => ({ ...prev, [rec.id]: e.target.value }))}
                          placeholder="Cage Payout Tx ID (Optional Auto)"
                          aria-label="Cage Payout Transaction ID"
                          className="min-h-[44px] px-3 py-1.5 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF] font-mono"
                        />
                        <input
                          type="text"
                          value={claimNotesDraft[rec.id] || ''}
                          onChange={(e) => setClaimNotesDraft((prev) => ({ ...prev, [rec.id]: e.target.value }))}
                          placeholder="Claim Notes (Optional)"
                          aria-label="Claim Disbursement Notes"
                          className="min-h-[44px] px-3 py-1.5 bg-[#132A42] border border-[#285681] rounded-lg text-xs text-[#F2F7FF]"
                        />
                        <SatinButton
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleClaimPrize(rec)}
                          data-testid="claim-escrow-prize-btn"
                          className="min-h-[44px] px-3 text-xs font-bold flex items-center justify-center gap-1.5"
                        >
                          {busy ? (
                            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                          ) : (
                            <Coins className="w-4 h-4" aria-hidden="true" />
                          )}
                          Disburse Claim At Cage
                        </SatinButton>
                      </div>
                    ) : (
                      <div className="text-[11px] text-[#BDD0E2] font-mono">
                        {`Claimed Tx: ${rec.payout_transaction_id || 'Recorded'}`}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </SatinPanel>
  );
}
