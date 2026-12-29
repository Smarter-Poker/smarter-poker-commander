/**
 * TdQrActionBar - Instant Tournament Director QR Lookup & Floor Actions
 *
 * Dynamically loaded (ssr: false) on /commander/td/[tournamentId] so scanning any
 * player QR card on the TD Control Center immediately pulls up their entry with
 * 1-tap Register, Re-Entry, Rebuy, Eliminate, or Thermal Seat Card Print.
 */
import { useRoomReceiptCopies } from '../../../hooks/useRoomReceiptCopies';
import useClubBranding from '../../../lib/commander/useClubBranding';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import {
  CheckCircle2, ExternalLink, Loader2, Printer, QrCode, RefreshCw,
  Skull, Trophy, X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import {
  HARDWARE_SCAN_EVENT,
  extractExpressPayToken,
  isExpressPayScan,
  isMemberCardScan,
  isSatelliteVoucherScan,
} from '../../../lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import { ticketRefusal, ticketSummary } from '../../../lib/commander/ticketScan';
import { tournamentChargeBody } from '../../../lib/commander/tournamentChargeKey';
import { buyBack, dollars } from '../../../lib/commander/liveTournaments';
import { printRebuyReceipt, REBUY_PRINT_TEXT, rebuyReceiptFields, rebuySeatText, tournamentReceiptBase } from '../../../lib/commander/rebuyReceipt';
import { SatinButton, SatinChip } from '../shared/Satin';
import CashOrChips from '../shared/CashOrChips';

export default function TdQrActionBar({
  tournamentId,
  tournament,
  venueId,
  onRefresh,
}) {
  const { clubName: receiptClubName, logoUrl: receiptClubLogo } = useClubBranding();
  const router = useRouter();
  useRoomReceiptCopies();
  const [scannedMember, setScannedMember] = useState(null);
  const [entry, setEntry] = useState(null);
  const [paidWith, setPaidWith] = useState('cash');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [rapidReg, setRapidReg] = useState(false);
  const [rapidRegCount, setRapidRegCount] = useState(0);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const scanCtrlRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      try { scanCtrlRef.current?.abort(); } catch { /* ignore */ }
      scanCtrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!tournamentId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      const resolvedVenueId = venueId || getVenueId();
      if (isExpressPayScan(parsed)) {
        const exprTok = extractExpressPayToken(parsed.token || parsed.code || parsed.raw);
        if (!exprTok || !resolvedVenueId) return;
        event.preventDefault();
        setBusy(true);
        setErrorMsg('');
        setStatusMsg('');
        try {
          const expressMethod = paidWith === 'chips' ? 'chips' : 'cash';
          const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/express-redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: resolvedVenueId,
              express_qr_token: exprTok,
              payment_method: expressMethod,
            }),
          });
          const json = await readJson(res);
          if (!mountedRef.current) return;
          if (!res.ok || !json?.success) {
            playScanTone('error');
            setErrorMsg((typeof json?.error === 'string' && json.error) || json?.error?.message || 'Could Not Redeem Express Pay QR');
            return;
          }
          const d = apiData(json);
          const holder = d?.entry?.player_name || d?.reservation?.player_name || 'Player';
          const paidUsd = Number(d?.total_paid_usd ?? 0).toFixed(2);
          playScanTone('success');
          setStatusMsg(`Express Pay QR Redeemed - Registered ${holder} ($${paidUsd})`);
          recordScanTelemetry({
            venueId: resolvedVenueId,
            eventType: 'express_pay_qr_redeem',
            message: `TD Desk Express Pay QR Redeemed: ${holder} ($${paidUsd})`,
            metadata: { tournament_id: tournamentId, entry_id: d?.entry?.id || null },
          });
          onRefresh?.();
        } catch {
          if (mountedRef.current) {
            playScanTone('error');
            setErrorMsg('Network Error Redeeming Express Pay QR');
          }
        } finally {
          if (mountedRef.current) setBusy(false);
        }
        return;
      }
      if (isSatelliteVoucherScan(parsed)) {
        const vTok = parsed.token || parsed.code || parsed.raw;
        if (!vTok || !resolvedVenueId) return;
        event.preventDefault();
        setBusy(true);
        setErrorMsg('');
        setStatusMsg('');
        try {
          const res = await commanderFetch('/api/commander/tournaments/satellite-voucher', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token: vTok,
              venue_id: resolvedVenueId,
              target_tournament_id: String(tournamentId),
              ...(scannedMember?.user_id ? { player_id: scannedMember.user_id } : {}),
              ...(scannedMember?.id ? { member_id: scannedMember.id } : {}),
            }),
          });
          const json = await readJson(res);
          if (!mountedRef.current) return;
          if (!res.ok || !json?.success) {
            playScanTone('error');
            setErrorMsg((typeof json?.error === 'string' && json.error) || json?.error?.message || 'Could Not Redeem Satellite Voucher');
            return;
          }
          const d = apiData(json);
          const holder = d?.entry?.player_name || d?.ticket?.player_name || 'Player';
          const vCode = d?.ticket?.voucher_code || 'SAT Voucher';
          playScanTone('success');
          setStatusMsg(`Redeemed ${vCode} - Registered ${holder}`);
          recordScanTelemetry({
            venueId: resolvedVenueId,
            eventType: 'satellite_voucher_qr_redeem',
            message: `TD Desk Voucher Redeemed: ${vCode} (${holder})`,
            metadata: { tournament_id: tournamentId, voucher_code: vCode },
          });
          onRefresh?.();
        } catch {
          if (mountedRef.current) {
            playScanTone('error');
            setErrorMsg('Network Error Redeeming Satellite Voucher');
          }
        } finally {
          if (mountedRef.current) setBusy(false);
        }
        return;
      }
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code || !resolvedVenueId) return;
      event.preventDefault();
      try { scanCtrlRef.current?.abort(); } catch { /* ignore */ }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      scanCtrlRef.current = ctrl;
      const signal = ctrl?.signal;
      setBusy(true);
      setErrorMsg('');
      setStatusMsg('');
      try {
        const [scanRes, floorRes] = await Promise.all([
          commanderFetch('/api/commander/members/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: code, venue_id: resolvedVenueId, record_visit: false, accept_ticket: true }),
            ...(signal ? { signal } : {}),
          }),
          commanderFetch(
            `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/floor-view`,
            signal ? { signal } : {}
          ),
        ]);
        const [scanJson, floorJson] = await Promise.all([readJson(scanRes), readJson(floorRes)]);
        if (signal?.aborted || !mountedRef.current) return;
        const { member, ticket } = apiData(scanJson);
        const ticketNote = ticketRefusal(ticket, tournamentId) || (ticket && !member ? ticketSummary(ticket) : '');
        if (ticketNote) {
          playScanTone(ticketRefusal(ticket, tournamentId) ? 'error' : 'success');
          if (ticketRefusal(ticket, tournamentId)) setErrorMsg(ticketNote);
          else setStatusMsg(ticketNote);
          setScannedMember(null);
          setEntry(null);
          return;
        }
        if (!scanRes.ok || !scanJson?.success || !member?.id) {
          playScanTone('error');
          setErrorMsg((typeof scanJson?.error === 'string' && scanJson.error) || scanJson?.error?.message || 'Member Card Not Found');
          setScannedMember(null);
          setEntry(null);
          return;
        }
        setScannedMember(member);
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        const targetIds = new Set([member.id, member.user_id].filter(Boolean).map((v) => String(v)));
        const normName = fullName.toLowerCase();
        const fd = apiData(floorJson);
        const entries = asArray(fd.entries).length > 0 ? asArray(fd.entries) : asArray(fd.players);
        const matches = entries.filter((e) => {
          if (ticket) return String(e.entry_id || e.id) === String(ticket.entry_id);
          const entUserId = e.user_id || e.player_id;
          if (entUserId && targetIds.has(String(entUserId))) return true;
          if (e.member_id && targetIds.has(String(e.member_id))) return true;
          return normName && String(e.player_name || '').trim().toLowerCase() === normName;
        });
        const activeEntry = matches.find((e) => !['eliminated', 'cancelled', 'voided'].includes(String(e.status || '').toLowerCase()));
        setEntry(activeEntry || matches[0] || null);
        playScanTone('success');
        recordScanTelemetry({
          venueId: resolvedVenueId,
          eventType: 'td_qr_scan',
          message: `TD Desk QR Scan: ${fullName}`,
          memberId: member.id,
          metadata: { tournament_id: tournamentId, avg_interkey_ms: parsed.stats?.avgInterKeyMs ?? null },
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted || !mountedRef.current) return;
        playScanTone('error');
        setErrorMsg('Could Not Load Player Tournament Status');
      } finally {
        if (scanCtrlRef.current === ctrl) {
          scanCtrlRef.current = null;
        }
        if (!signal?.aborted && mountedRef.current) {
          setBusy(false);
        }
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => {
      window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
      try { scanCtrlRef.current?.abort(); } catch { /* ignore */ }
      scanCtrlRef.current = null;
    };
  }, [tournamentId, venueId, scannedMember, onRefresh]);

  if (!scannedMember && !errorMsg && !statusMsg && !busy && !rapidReg) return null;

  const fullName = scannedMember
    ? `${scannedMember.first_name || ''} ${scannedMember.last_name || ''}`.trim() || 'Member'
    : '';
  const photoUrl = scannedMember?.photo_url || scannedMember?.avatar_url || null;
  const entryStatus = String(entry?.status || '').toLowerCase();
  const isEliminated = entryStatus === 'eliminated';
  const back = buyBack(tournament, entry);
  const isActive = Boolean(entry && !isEliminated && entryStatus !== 'cancelled' && entryStatus !== 'voided');

  const runAction = async (kind) => {
    if (!scannedMember || busy || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const entryId = entry?.entry_id || entry?.id || null;
      const linkedUserId =
        scannedMember.user_id && String(scannedMember.user_id) !== String(scannedMember.id || '')
          ? scannedMember.user_id
          : null;
      let url = '';
      let body = {};
      if (kind === 'register' || kind === 'reentry') {
        url = `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/register`;
        body = {
          ...(scannedMember.qr_code ? { qr_code: scannedMember.qr_code } : {}),
          ...(linkedUserId ? { player_id: linkedUserId } : {}),
          ...(scannedMember.id ? { member_id: scannedMember.id } : {}),
          player_name: fullName,
          ...(scannedMember.phone ? { player_phone: scannedMember.phone } : {}),
          ...(kind === 'reentry' && entryId ? { reentry_of: entryId, is_reentry: true } : {}),
          payment_method: paidWith,
        };
      } else if (kind === 'rebuy' && entryId) {
        url = `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/entries/${encodeURIComponent(entryId)}/rebuy`;
        body = tournamentChargeBody('rebuy', entry, paidWith);
      } else if (kind === 'eliminate' && entryId) {
        // A scan identifies the busted entry only. Confirm the same-table
        // winner against the full roster before submitting a mystery bust.
        if (tournament?.tournament_type === 'mystery_bounty') {
          await router.push(`/commander/td/${encodeURIComponent(tournamentId)}/players?knockout=${encodeURIComponent(entryId)}`);
          return;
        }
        url = `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/eliminate`;
        body = { entry_id: entryId };
      }
      if (!url) return;

      const res = await commanderFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (!mountedRef.current) return;
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg((typeof json?.error === 'string' && json.error) || json?.error?.message || 'Tournament Action Failed');
        return;
      }
      const d = apiData(json);
      playScanTone('success');
      if (d.entry) setEntry(d.entry);
      else if (kind === 'rebuy') setEntry((prev) => prev ? { ...prev, status: d.status || prev.status, table_number: d.seat_assignment?.table_number ?? null, seat_number: d.seat_assignment?.seat_number ?? null, rebuy_count: d.rebuy_number ?? (Number(prev.rebuy_count) || 0) + 1 } : prev);
      else if (kind === 'eliminate') setEntry((prev) => prev ? { ...prev, status: 'eliminated' } : prev);
      const labels = {
        register: `Registered ${fullName}`,
        reentry: `Rebuy Recorded For ${fullName}. ${rebuySeatText(d)}`,
        rebuy: `${d.replayed ? 'Rebuy Was Already Recorded' : 'Rebuy Recorded'} For ${fullName}. ${rebuySeatText(d)}`,
        eliminate: `Eliminated ${fullName}`,
      };
      setStatusMsg(labels[kind] || 'Updated');
      if (kind === 'rebuy' || kind === 'reentry') {
        const base = tournamentReceiptBase({
          tournament, venueName: receiptClubName, venueLogoUrl: receiptClubLogo, playerName: fullName,
          playerId: scannedMember.member_number || scannedMember.id || '', paidWith,
        });
        const { where } = await printRebuyReceipt(rebuyReceiptFields(d, base, tournament), {
          role: 'tournament', tournamentId, fetchImpl: commanderFetch,
          dedupeKey: `td-${kind}:${d.entry?.id || entryId}:${d.rebuy_number || ''}`,
        });
        if (!mountedRef.current) return;
        if (where === 'none') setErrorMsg('The Receipt Did Not Print. Check The Printer, Then Press Print Seat Card');
        else setStatusMsg(`${labels[kind]}. ${REBUY_PRINT_TEXT[where]}`);
      }
      if (kind === 'register' || kind === 'reentry') {
        if (rapidReg) {
          setRapidRegCount((c) => c + 1);
          setScannedMember(null);
          setEntry(null);
        }
      }
      onRefresh?.();
    } catch {
      if (!mountedRef.current) return;
      playScanTone('error');
      setErrorMsg('Network Error Running Tournament Action');
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const handlePrintSeatCard = async () => {
    try {
      const {
        autoPrintReceipt,
        buildBuyinReceiptHtml,
        buildBuyinThermalPayload,
      } = await import('../../../lib/commander/receiptTemplates');
      let staffMeta = {};
      let venueMeta = {};
      try { staffMeta = JSON.parse(localStorage.getItem('commander_staff') || '{}') || {}; } catch { /* ignore */ }
      try { venueMeta = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; } catch { /* ignore */ }
      // The signed code that seats this entry at its table. The card still
      // prints without it.
      let seatTicket = '';
      const seatEntryId = entry?.entry_id || entry?.id;
      if (seatEntryId && tournament?.id) {
        try {
          const ticketRes = await commanderFetch(`/api/commander/tournaments/${tournament.id}/entries/${seatEntryId}/seat-ticket`);
          const ticketJson = await ticketRes.json();
          if (ticketRes.ok && ticketJson?.success) seatTicket = ticketJson.data?.seat_ticket || '';
        } catch (ticketErr) {
          console.warn('[TdQrActionBar] seat ticket code unavailable:', ticketErr?.message || ticketErr);
        }
      }
      const receiptData = {
        seatTicket,
        venueName: receiptClubName,
        venueLogoUrl: receiptClubLogo || venueMeta.logo_url || staffMeta.venue_logo_url || '',
        venueCity: staffMeta.venue_city || venueMeta.city || '',
        venueState: staffMeta.venue_state || venueMeta.state || '',
        tournamentName: tournament?.name || 'Tournament',
        flightName: tournament?.flight_label || tournament?.flight_name || '',
        scheduledStart: tournament?.scheduled_start || null,
        startingChips: Number(tournament?.starting_chips) || 0,
        playerName: fullName,
        playerId: scannedMember?.member_number || scannedMember?.id || '',
        tableNumber: entry?.table_number || '',
        seatNumber: entry?.seat_number || '',
        buyinAmount: Number(tournament?.buyin_amount) || 0,
        buyinFee: Number(tournament?.buyin_fee) || 0,
        dealerAddon: Number(tournament?.dealer_addon || tournament?.staff_bonus) || 0,
        entryNumber: (entry?.entry_id || entry?.id) ? String(entry.entry_id || entry.id).slice(-5).toUpperCase() : '',
        staffName: staffMeta.name || staffMeta.display_name || '',
        timestamp: new Date().toISOString(),
      };
      const html = buildBuyinReceiptHtml(receiptData, 'PLAYER COPY', { isReprint: true });
      const thermalReceipts = [buildBuyinThermalPayload(receiptData, 'PLAYER COPY', { isReprint: true })];
      if (html) {
        autoPrintReceipt({
          html,
          thermalReceipts,
          title: `Seat Card - ${fullName}`,
          role: 'tournament',
          receiptKind: 'buyin',
          playerName: fullName,
          isReprint: true,
        });
      }
    } catch {
      // ignore print errors
    }
  };

  return (
    <div
      role="region"
      aria-label="Tournament Director QR Quick Actions"
      data-testid="td-qr-action-bar"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[80] w-[min(720px,calc(100vw-2rem))] rounded-2xl border border-[#1054AE] bg-[#0A1829]/95 shadow-2xl backdrop-blur-md p-4 text-[#F2F7FF]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="w-12 h-12 rounded-xl border border-[#2A4560] bg-[#132A42] overflow-hidden shrink-0 flex items-center justify-center">
            {photoUrl ? (
              <img src={photoUrl} alt={fullName} className="w-full h-full object-cover" />
            ) : (
              <QrCode className="w-6 h-6 text-[#F2F7FF]" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-bold text-[#F2F7FF] truncate">
                {busy && !scannedMember
                  ? 'Looking Up Tournament Player...'
                  : (fullName || (rapidReg ? 'Rapid Reg Ready - Scan Next Card' : 'Scanner Notice'))}
              </p>
              <SatinChip
                selected={rapidReg}
                onClick={() => setRapidReg((prev) => !prev)}
                data-testid="td-rapid-reg-toggle"
              >
                {rapidReg
                  ? `Rapid Reg: On${rapidRegCount > 0 ? ` (${rapidRegCount})` : ''}`
                  : 'Rapid Reg'}
              </SatinChip>
            </div>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              {isActive
                ? `Active Entry · ${entry.table_number ? `Table ${entry.table_number} Seat ${entry.seat_number || '-'}` : 'Unassigned Seat'}`
                : isEliminated
                  ? 'Out Of This Tournament'
                  : scannedMember
                    ? 'Not Yet Registered In This Tournament'
                    : ''}
            </p>
            {errorMsg && <p className="text-xs font-semibold text-[#EF4444] mt-1">{errorMsg}</p>}
            {statusMsg && (
              <p className="text-xs font-semibold text-[#F2F7FF] mt-1 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> {statusMsg}
              </p>
            )}

            {scannedMember && (
              <div className="flex flex-wrap items-center gap-2 mt-2.5">
                <CashOrChips value={paidWith} onChange={setPaidWith} disabled={busy} className="basis-full" />
                {!entry && (
                  <SatinButton type="button" variant="primary" size="sm" disabled={busy} onClick={() => runAction('register')}>
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5 mr-1 inline" />}
                    Register Player
                  </SatinButton>
                )}
                {isEliminated && (
                  <SatinButton type="button" variant="primary" size="sm" disabled={busy || !back} onClick={() => runAction(back.kind)}>
                    <RefreshCw className="w-3.5 h-3.5 mr-1 inline" /> {back ? `Rebuy · ${dollars(back.price)}` : 'Rebuys Are Closed'}
                  </SatinButton>
                )}
                {isActive && (
                  <>
                    {back && (
                      <SatinButton type="button" variant="primary" size="sm" disabled={busy} onClick={() => runAction('rebuy')}>
                        <RefreshCw className="w-3.5 h-3.5 mr-1 inline" /> {`Rebuy · ${dollars(back.price)}`}
                      </SatinButton>
                    )}
                    <SatinButton type="button" variant="secondary" size="sm" disabled={busy} onClick={handlePrintSeatCard}>
                      <Printer className="w-3.5 h-3.5 mr-1 inline" /> Print Seat Card
                    </SatinButton>
                    <SatinButton type="button" variant="danger" size="sm" disabled={busy} onClick={() => runAction('eliminate')}>
                      <Skull className="w-3.5 h-3.5 mr-1 inline" /> Eliminate
                    </SatinButton>
                  </>
                )}
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => router.push(`/commander/td/${encodeURIComponent(tournamentId)}/register?member_id=${encodeURIComponent(scannedMember.id)}`)}
                >
                  <ExternalLink className="w-3.5 h-3.5 mr-1 inline" /> Registration Desk
                </SatinButton>
              </div>
            )}
          </div>
        </div>
        <SatinButton
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setScannedMember(null);
            setEntry(null);
            setErrorMsg('');
            setStatusMsg('');
            setRapidReg(false);
          }}
          aria-label="Close Tournament QR Bar"
          className="w-11 h-11 sm:w-8 sm:h-8 p-0 flex items-center justify-center shrink-0"
        >
          <X className="w-4 h-4" />
        </SatinButton>
      </div>
    </div>
  );
}
