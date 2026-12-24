/** A satellite voucher at the cage: look it up, scan it, redeem it. */
import { useState, useCallback, useEffect } from 'react';
import { extractSatelliteVoucherToken, isSatelliteVoucherScan, HARDWARE_SCAN_EVENT } from '../../../lib/commander/hardwareWedge';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { readJson, apiData, asArray } from '../../../lib/commander/apiShape';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { scanSignal } from './cashierScanSignal';
import { extractErrorMessage } from './cashierUtils';

export function useSatelliteVoucher({
  mode, onChangeMode, venueId, selectedPlayer, initialVoucherToken, onClearVoucher, onMirrorDisplay, onNotify,
  submitting, setSubmitting, setErrorMsg, setSuccessMsg, tournaments, voucherToken, setVoucherToken,
  playerDisplayName,
}) {
  const [voucherInfo, setVoucherInfo] = useState(null);
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [voucherTargetId, setVoucherTargetId] = useState('');

  const lookupSatelliteVoucher = useCallback(async (rawTok) => {
    const cleanTok = extractSatelliteVoucherToken(rawTok);
    if (!cleanTok || !venueId) return false;
    setVoucherLoading(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/satellite-voucher?token=${encodeURIComponent(cleanTok)}&venue_id=${encodeURIComponent(venueId)}`
      );
      const json = await readJson(res);
      const d = apiData(json);
      if (!res.ok || !json?.success || !d.ticket) {
        scanSignal('failure');
        setVoucherInfo(null);
        setErrorMsg(extractErrorMessage(json, 'Satellite Voucher Not Recognized'));
        return true;
      }
      setVoucherToken(cleanTok);
      setVoucherInfo({
        ticket: d.ticket,
        signatureVerified: Boolean(d.signature_verified),
        eligibleTournaments: asArray(d.eligible_tournaments),
      });
      const defaultTarget = d.ticket.target_tournament_id
        || asArray(d.eligible_tournaments)[0]?.id
        || '';
      setVoucherTargetId(defaultTarget ? String(defaultTarget) : '');
      scanSignal(String(d.ticket.status || '').toLowerCase() === 'redeemed' ? 'alert' : 'success');
      return true;
    } catch {
      scanSignal('failure');
      setErrorMsg('Network Error Looking Up Satellite Voucher');
      return true;
    } finally {
      setVoucherLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (initialVoucherToken) {
      lookupSatelliteVoucher(initialVoucherToken);
    }
  }, [initialVoucherToken, lookupSatelliteVoucher]);

  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isSatelliteVoucherScan(parsed)) return;
      const tok = parsed.token || parsed.code || parsed.raw;
      if (!tok) return;
      event.preventDefault();
      if (mode !== 'register_tournament' && typeof onChangeMode === 'function') {
        onChangeMode('register_tournament');
      }
      lookupSatelliteVoucher(tok);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, mode, onChangeMode, lookupSatelliteVoucher]);

  const handleRedeemSatelliteVoucher = async () => {
    if (!voucherInfo?.ticket || !voucherToken || submitting) return;
    const targetId = voucherTargetId || voucherInfo.ticket.target_tournament_id || tournaments[0]?.id || '';
    if (!targetId) {
      setErrorMsg('Select A Target Tournament To Redeem Voucher');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await commanderFetch('/api/commander/tournaments/satellite-voucher', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: voucherToken,
          venue_id: venueId,
          target_tournament_id: targetId,
          ...(selectedPlayer?.user_id ? { player_id: selectedPlayer.user_id } : {}),
          ...(selectedPlayer?.id && !String(selectedPlayer.id).startsWith('wl-') ? { member_id: selectedPlayer.id } : {}),
          player_name: playerDisplayName || voucherInfo.ticket.player_name,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg(extractErrorMessage(json, 'Could Not Redeem Satellite Voucher'));
        return;
      }
      const d = apiData(json);
      const tName = d.target_tournament?.name || voucherInfo.ticket.target_tournament_name || 'Tournament';
      const holder = d.entry?.player_name || playerDisplayName || voucherInfo.ticket.player_name || 'Player';
      const text = `Redeemed ${voucherInfo.ticket.voucher_code} - Registered ${holder} In ${tName}`;
      playScanTone('success');
      recordScanTelemetry({
        venueId,
        eventType: 'satellite_voucher_qr_redeem',
        message: text,
        memberId: selectedPlayer?.id || null,
        metadata: { voucher_code: voucherInfo.ticket.voucher_code, target_tournament_id: targetId },
      });
      onMirrorDisplay?.({
        title: 'Satellite Seat Voucher Redeemed',
        playerName: holder,
        total: Number(voucherInfo.ticket.buyin_value) || undefined,
        items: [{ label: `${tName} (${voucherInfo.ticket.voucher_code})`, amount: Number(voucherInfo.ticket.buyin_value) || undefined }],
        status: 'completed',
      });
      setVoucherInfo((prev) => prev ? { ...prev, ticket: { ...prev.ticket, status: 'redeemed' } } : null);
      onClearVoucher?.();
      setSuccessMsg(text);
      onNotify?.({ type: 'success', text });
      broadcastChange('tournaments');
      broadcastChange('tables');
    } catch {
      playScanTone('error');
      setErrorMsg('Network Error Redeeming Satellite Voucher');
    } finally {
      setSubmitting(false);
    }
  };

  return {
    voucherInfo, setVoucherInfo, voucherLoading, voucherTargetId, setVoucherTargetId, lookupSatelliteVoucher,
    handleRedeemSatelliteVoucher,
  };
}
