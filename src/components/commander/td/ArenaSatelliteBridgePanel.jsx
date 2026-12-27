/**
 * Online-To-Live Club Arena Satellite Bridge Desk (`SAT-ARENA-*`)
 * Phase 4 Lane C - Item P4-16
 *
 * Mounted via `next/dynamic(..., { ssr: false })` on `pages/commander/td/[tournamentId]/register.js`.
 * Wired to `GET/POST /api/commander/tournaments/arena-satellite-bridge` and
 * `POST /api/commander/tournaments/satellite-voucher` so TDs and managers can view,
 * issue, and redeem `SAT-ARENA-*` online satellite vouchers in 1 click.
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { useState, useEffect, useCallback } from 'react';
import { Ticket, ChevronDown, ChevronUp, RefreshCw, CheckCircle2, Plus } from 'lucide-react';
import { SatinPanel, SatinButton, SatinBadge } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function fmtUsdFromCents(cents) {
  return `$${(asNumber(cents, 0) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function ArenaSatelliteBridgePanel({
  venueId,
  tournamentId,
  tournament = null,
  selectedPlayer = null,
  onRedeemed,
  onNotify,
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [tickets, setTickets] = useState([]);

  // Issue bridged voucher form state
  const [clubArenaClubId, setClubArenaClubId] = useState('');
  const [playerIdInput, setPlayerIdInput] = useState('');
  const [externalEventId, setExternalEventId] = useState('');
  const [seatValueDollars, setSeatValueDollars] = useState('');

  const report = useCallback((type, text) => {
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  useEffect(() => {
    if (selectedPlayer?.id) {
      setPlayerIdInput(String(selectedPlayer.id));
    }
  }, [selectedPlayer?.id]);

  useEffect(() => {
    if (!seatValueDollars && tournament) {
      const totalBuyin = (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0);
      if (totalBuyin > 0) {
        setSeatValueDollars(String(totalBuyin));
      }
    }
  }, [tournament, seatValueDollars]);

  const loadBridgedTickets = useCallback(async () => {
    if (!venueId) return;
    setLoadingList(true);
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/arena-satellite-bridge?venue_id=${encodeURIComponent(venueId)}`,
      );
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setTickets(asArray(apiData(json).tickets));
      }
    } catch {
      /* non-fatal */
    } finally {
      setLoadingList(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (expanded && venueId) {
      loadBridgedTickets();
    }
  }, [expanded, venueId, loadBridgedTickets]);

  const handleIssueArenaVoucher = async (e) => {
    e.preventDefault();
    if (!venueId || busy) return;
    if (!clubArenaClubId.trim() || !playerIdInput.trim() || !externalEventId.trim()) {
      report('error', 'Club Arena Club UUID, Player UUID, And Online Satellite Event ID Are Required');
      return;
    }
    const seatCents = Math.round((Number(seatValueDollars) || 0) * 100);
    if (seatCents <= 0) {
      report('error', 'Seat Value Must Be Greater Than Zero');
      return;
    }

    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/tournaments/arena-satellite-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          club_arena_club_id: clubArenaClubId.trim(),
          player_id: playerIdInput.trim(),
          target_tournament_id: tournamentId ? String(tournamentId) : null,
          seat_value_cents: seatCents,
          external_event_id: externalEventId.trim(),
          ...(selectedPlayer?.player_name ? { player_name: selectedPlayer.player_name } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const errMsg = json?.error?.message || json?.error || 'Could Not Issue Club Arena Satellite Voucher';
        report('error', errMsg);
        return;
      }
      const d = asObject(apiData(json));
      setExternalEventId('');
      report(
        'success',
        d.replayed
          ? `Idempotent Replay: Voucher ${d.voucher_code} Already Issued`
          : `Issued Bridged Satellite Voucher ${d.voucher_code}`,
      );
      await loadBridgedTickets();
    } catch {
      report('error', 'Network Error Issuing Bridged Satellite Voucher');
    } finally {
      setBusy(false);
    }
  };

  const handleRedeemTicket = async (ticket) => {
    if (!venueId || !tournamentId || busy || !ticket?.voucher_code) return;
    setBusy(true);
    try {
      const tokenToRedeem = ticket.metadata?.signed_token || ticket.voucher_code;
      const res = await commanderFetch('/api/commander/tournaments/satellite-voucher', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: tokenToRedeem,
          voucher_code: ticket.voucher_code,
          venue_id: Number(venueId),
          target_tournament_id: String(tournamentId),
          ...(ticket.player_id ? { player_id: ticket.player_id } : {}),
          ...(ticket.member_id ? { member_id: ticket.member_id } : {}),
          ...(ticket.holder_name ? { player_name: ticket.holder_name } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const errMsg = json?.error?.message || json?.error || 'Could Not Redeem Bridged Satellite Voucher';
        report('error', errMsg);
        return;
      }
      report('success', `Redeemed ${ticket.voucher_code} For ${ticket.holder_name || 'Winner'} Into This Event`);
      await loadBridgedTickets();
      if (typeof onRedeemed === 'function') onRedeemed(apiData(json));
    } catch {
      report('error', 'Network Error Redeeming Satellite Voucher');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="arena-satellite-bridge-panel"
      className="p-4 space-y-3 mb-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <Ticket className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-sm font-bold text-[#F2F7FF]">
              Online-To-Live Club Arena Satellite Bridge (`SAT-ARENA-*`)
            </div>
            <div className="text-xs text-[#9FB3C8]">
              View, Issue, And 1-Click Redeem Online Club Arena Satellite Seat Vouchers Into This Live Event.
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
          {expanded ? 'Hide Arena Bridge' : 'SAT-ARENA Vouchers'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
          <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
            <div className="text-xs font-bold text-[#F2F7FF]">
              Issue Bridged Online Satellite Seat Voucher
            </div>
            <form onSubmit={handleIssueArenaVoucher} className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={clubArenaClubId}
                  onChange={(e) => setClubArenaClubId(e.target.value)}
                  placeholder="Linked Club Arena Club UUID"
                  aria-label="Linked Club Arena Club UUID"
                  className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <input
                  type="text"
                  value={playerIdInput}
                  onChange={(e) => setPlayerIdInput(e.target.value)}
                  placeholder="Winner Player UUID"
                  aria-label="Winner Player UUID"
                  className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={externalEventId}
                  onChange={(e) => setExternalEventId(e.target.value)}
                  placeholder="Online Satellite Event ID"
                  aria-label="Online Satellite Event ID"
                  className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={seatValueDollars}
                  onChange={(e) => setSeatValueDollars(e.target.value)}
                  placeholder="Seat Value ($)"
                  aria-label="Satellite Seat Value Dollars"
                  className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <SatinButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={busy || !venueId}
                  className="min-h-[44px] px-3 text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Issue SAT-ARENA Voucher
                </SatinButton>
              </div>
            </form>
          </SatinPanel>

          <SatinPanel depth="inset" className="p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#F2F7FF]">
                Bridged `SAT-ARENA-*` Vouchers ({tickets.length})
              </span>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={loadingList}
                onClick={loadBridgedTickets}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                Refresh
              </SatinButton>
            </div>

            {tickets.length === 0 ? (
              <div className="text-xs text-[#9FB3C8] py-2">
                No Bridged Club Arena Satellite Vouchers Found At This Venue Yet.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-60 overflow-y-auto">
                {tickets.map((t) => {
                  const isIssued = String(t.status || '').toLowerCase() === 'issued';
                  return (
                    <div
                      key={t.id || t.voucher_code}
                      className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-bold text-[#F2F7FF]">
                          {t.holder_name || 'Satellite Winner'} ·{' '}
                          <span className="font-mono">{t.voucher_code}</span>
                        </div>
                        <div className="text-[11px] text-[#9FB3C8]">
                          Value {fmtUsdFromCents(t.ticket_value_cents)} · Status:{' '}
                          {String(t.status || 'issued').toUpperCase()}
                        </div>
                      </div>
                      {isIssued && tournamentId ? (
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleRedeemTicket(t)}
                          data-testid={`redeem-arena-voucher-${t.voucher_code}`}
                          className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1.5"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          1-Click Redeem Seat
                        </SatinButton>
                      ) : (
                        <SatinBadge>{String(t.status || 'redeemed').toUpperCase()}</SatinBadge>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </SatinPanel>
        </div>
      )}
    </SatinPanel>
  );
}
