/**
 * FloorQrSpotlightBar - In-Place Floor & Tables QR / Dealer Badge Spotlight
 *
 * Mounted lazily on `/commander/floor` and inside `TablesWave3OpsDeck` on `/commander/tables`
 * (zero First-Load JS impact on `/commander/tables`).
 *
 * When a floor manager scans a player QR card or a `STAFF-` dealer badge:
 *  - Player QR: resolves member via `/api/commander/members/scan`, locates their live table/seat
 *    or active waitlist entries, highlights that table on the floor map/grid, and offers 1-tap
 *    `Seat At Table N` (when a table is selected), `Transfer To Table N`, or `Open Table`.
 *  - Dealer `STAFF-` Badge: scans the dealer directly into the selected table via
 *    `POST /api/commander/tables/dealer-scan`, or holds the badge ready for 1-tap table pick.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import {
  Armchair, ArrowRightLeft, CheckCircle2, ExternalLink, Loader2, QrCode, ShieldCheck, UserPlus, X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { getMemberCardQrPayload } from '../../../lib/commander/memberCardQr';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import {
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
  isSeatPlaqueScan,
  isStaffBadgeScan,
} from '../../../lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import { SatinButton } from '../shared/Satin';

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export default function FloorQrSpotlightBar({
  venueId,
  tables = [],
  sessions = {},
  waitlist = [],
  selectedTableId = null,
  disabled = false,
  onSelectTable,
  onRefreshTables,
  onToast,
  initialScan = null,
  onInitialScanConsumed,
}) {
  const router = useRouter();
  const [spotlight, setSpotlight] = useState(null); // { kind: 'member'|'dealer', member, code, statusMsg, errorMsg }
  const spotlightRef = useRef(spotlight);
  spotlightRef.current = spotlight;
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const onSelectTableRef = useRef(onSelectTable);
  onSelectTableRef.current = onSelectTable;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onInitialScanConsumedRef = useRef(onInitialScanConsumed);
  onInitialScanConsumedRef.current = onInitialScanConsumed;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const selectedTable = useMemo(() => {
    if (!selectedTableId) return null;
    return (tables || []).find((t) => String(t?.id) === String(selectedTableId)) || null;
  }, [tables, selectedTableId]);

  const flatSessions = useMemo(() => {
    if (Array.isArray(sessions)) return sessions;
    if (sessions && typeof sessions === 'object') {
      const out = [];
      for (const [tNum, list] of Object.entries(sessions)) {
        for (const s of asArray(list)) {
          out.push({ ...s, table_number: s?.table_number ?? Number(tNum) });
        }
      }
      return out;
    }
    return [];
  }, [sessions]);

  const flatWaitlist = useMemo(() => {
    if (Array.isArray(waitlist)) return waitlist;
    if (waitlist && typeof waitlist === 'object') {
      const out = [];
      for (const list of Object.values(waitlist)) {
        for (const item of asArray(list)) out.push(item);
      }
      return out;
    }
    return [];
  }, [waitlist]);

  const assignDealerToTable = async (badgeCode, tableObj) => {
    const tNum = Number(tableObj?.table_number || tableObj?.number || 0);
    if (!badgeCode || !tNum || !venueId) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/tables/dealer-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qr_code: badgeCode,
          table_number: tNum,
          venue_id: venueId,
        }),
      });
      const json = await readJson(res);
      if (!mountedRef.current) return;
      if (!res.ok || !json?.success) {
        playScanTone('error');
        const msg = extractErr(json, 'Could Not Scan Dealer Into Table');
        setSpotlight((prev) => prev ? { ...prev, errorMsg: msg, statusMsg: '' } : null);
        onToast?.({ type: 'error', text: msg });
        return;
      }
      const d = apiData(json);
      const dealerName = d.dealer_name || d.dealer?.name || 'Dealer';
      const msg = `Dealer ${dealerName} Scanned Into Table ${tNum}`;
      playScanTone('success');
      recordScanTelemetry({
        venueId,
        eventType: 'dealer_rotation_qr_scan',
        message: msg,
        tableNumber: tNum,
      });
      setSpotlight({
        kind: 'dealer',
        code: badgeCode,
        dealerName,
        tableNumber: tNum,
        statusMsg: msg,
        errorMsg: '',
      });
      broadcastChange('dealers');
      broadcastChange('tables');
      onToast?.({ type: 'success', text: msg });
      await onRefreshTables?.();
    } catch {
      if (mountedRef.current) {
        playScanTone('error');
        setSpotlight((prev) => prev ? { ...prev, errorMsg: 'Network Error Assigning Dealer' } : null);
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  useEffect(() => {
    if (!venueId || disabled) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;

      // 2-Scan Table Move: Scan #1 Player QR -> Scan #2 Destination Seat Plaque QR
      if (isSeatPlaqueScan(parsed)) {
        const plaque = parsed.seatPlaque;
        if (!plaque) return;
        event.preventDefault();
        if (plaque.venueId && String(plaque.venueId) !== String(venueId)) {
          playScanTone('error');
          const msg = 'Destination Seat Plaque Belongs To A Different Venue';
          setSpotlight((prev) => prev ? { ...prev, errorMsg: msg, statusMsg: '' } : { kind: 'member', member: null, code: plaque.code, statusMsg: '', errorMsg: msg });
          onToastRef.current?.({ type: 'error', text: msg });
          return;
        }
        const activeMember = spotlightRef.current?.kind === 'member' ? spotlightRef.current.member : null;
        if (!activeMember?.id) {
          playScanTone('alert');
          const msg = `Destination Table ${plaque.tableNumber} Seat ${plaque.seatNumber} Ready - Scan Player Card First To Move`;
          onToastRef.current?.({ type: 'info', text: msg });
          return;
        }
        const qrPayload = getMemberCardQrPayload(activeMember) || spotlightRef.current?.code;
        setBusy(true);
        try {
          const moveRes = await commanderFetch('/api/commander/dealer/player-scan-in', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              qr_code: qrPayload,
              venue_id: venueId,
              table_number: plaque.tableNumber,
              seat_number: plaque.seatNumber,
              move_existing: true,
            }),
          });
          const moveJson = await readJson(moveRes);
          if (!mountedRef.current) return;
          if (!moveRes.ok || !moveJson?.success) {
            playScanTone('error');
            const err = extractErr(moveJson, `Seat ${plaque.seatNumber} At Table ${plaque.tableNumber} Unavailable`);
            setSpotlight((prev) => prev ? { ...prev, errorMsg: err, statusMsg: '' } : null);
            onToastRef.current?.({ type: 'error', text: err });
            return;
          }
          const fullName = `${activeMember.first_name || ''} ${activeMember.last_name || ''}`.trim() || 'Player';
          const msg = `Moved ${fullName} To Table ${plaque.tableNumber} Seat ${plaque.seatNumber} Via Seat Plaque`;
          playScanTone('success');
          recordScanTelemetry({
            venueId,
            eventType: 'table_move_plaque_scan',
            message: msg,
            memberId: activeMember.id,
            tableNumber: plaque.tableNumber,
            metadata: { seat_number: plaque.seatNumber, plaque_code: plaque.code },
          });
          setSpotlight((prev) => prev ? { ...prev, statusMsg: msg, errorMsg: '' } : null);
          broadcastChange('tables');
          broadcastChange('waitlist');
          onToastRef.current?.({ type: 'success', text: msg });
          await onRefreshTables?.();
        } catch {
          if (mountedRef.current) {
            playScanTone('error');
            setSpotlight((prev) => prev ? { ...prev, errorMsg: 'Network Error Executing Seat-Plaque Move' } : null);
          }
        } finally {
          if (mountedRef.current) setBusy(false);
        }
        return;
      }

      if (isStaffBadgeScan(parsed)) {
        const code = parsed.code || parsed.raw;
        if (!code) return;
        event.preventDefault();
        if (selectedTable) {
          await assignDealerToTable(code, selectedTable);
        } else {
          playScanTone('alert');
          setSpotlight({
            kind: 'dealer',
            code,
            dealerName: '',
            tableNumber: null,
            statusMsg: 'Select Or Tap A Table Below To Scan Dealer Into That Box',
            errorMsg: '',
          });
        }
        return;
      }

      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      setBusy(true);
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            qr_code: code,
            venue_id: venueId,
            record_visit: false,
            door_label: 'Floor Manager',
          }),
        });
        const json = await readJson(res);
        if (!mountedRef.current) return;
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          const err = extractErr(json, 'Member Card Not Recognized');
          setSpotlight({ kind: 'member', member: null, code, statusMsg: '', errorMsg: err });
          onToast?.({ type: 'error', text: err });
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
        const normName = fullName.toLowerCase();
        const seatedSess = flatSessions.find((s) => (
          (s?.member_id && String(s.member_id) === String(member.id)) ||
          (normName && String(s?.player_name || '').trim().toLowerCase() === normName)
        ));
        const seatedTableNum = seatedSess?.table_number ?? member.active_table_number ?? null;
        const seatedSeatNum = seatedSess?.seat_number ?? member.active_seat_number ?? null;
        if (seatedTableNum != null) {
          const matchedTable = (tables || []).find(
            (t) => Number(t?.table_number || t?.number) === Number(seatedTableNum)
          );
          if (matchedTable && typeof onSelectTable === 'function') {
            onSelectTable(matchedTable.id ?? matchedTable);
          }
        }
        playScanTone('success');
        recordScanTelemetry({
          venueId,
          eventType: 'floor_qr_spotlight',
          message: `Floor QR Spotlight: ${fullName}`,
          memberId: member.id,
          ...(seatedTableNum != null ? { tableNumber: Number(seatedTableNum) } : {}),
        });
        setSpotlight({
          kind: 'member',
          member,
          code,
          seatedTableNum,
          seatedSeatNum,
          statusMsg: '',
          errorMsg: '',
        });
      } catch {
        if (mountedRef.current) {
          playScanTone('error');
          setSpotlight({ kind: 'member', member: null, code, statusMsg: '', errorMsg: 'Could Not Look Up Member Card' });
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    if (initialScan) {
      onInitialScanConsumedRef.current?.();
      onHardwareScan({ detail: initialScan, defaultPrevented: false, preventDefault() {} });
    }
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, disabled, selectedTable, flatSessions, tables, initialScan]);

  if (!spotlight && !busy) return null;

  const member = spotlight?.member || null;
  const fullName = member
    ? `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member'
    : '';
  const normName = fullName.toLowerCase();
  const matchingWaitlist = member
    ? flatWaitlist.filter((w) => (
        ['waiting', 'called'].includes(String(w?.status || '').toLowerCase()) &&
        ((w?.member_id && String(w.member_id) === String(member.id)) ||
          (normName && String(w?.player_name || '').trim().toLowerCase() === normName))
      ))
    : [];

  const targetTableNum = Number(selectedTable?.table_number || selectedTable?.number || 0) || null;
  const canSeatAtSelected = Boolean(
    member &&
    targetTableNum &&
    selectedTable?.status !== 'maintenance' &&
    String(selectedTable?.mode || selectedTable?.table_purpose || '').toLowerCase() !== 'tournament'
  );
  const isTransfer = Boolean(
    canSeatAtSelected &&
    spotlight?.seatedTableNum != null &&
    Number(spotlight.seatedTableNum) !== Number(targetTableNum)
  );

  const handleSeatAtSelectedTable = async () => {
    if (!member || !targetTableNum || busy) return;
    const qr = getMemberCardQrPayload(member) || spotlight?.code;
    if (!qr) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qr_code: qr,
          table_number: targetTableNum,
          venue_id: venueId,
          ...(isTransfer ? { move_existing: true } : {}),
        }),
      });
      const json = await readJson(res);
      if (!mountedRef.current) return;
      if (!res.ok || !json?.success) {
        playScanTone('error');
        const err = extractErr(json, 'Could Not Seat Player At Selected Table');
        setSpotlight((prev) => prev ? { ...prev, errorMsg: err, statusMsg: '' } : null);
        onToast?.({ type: 'error', text: err });
        return;
      }
      const d = apiData(json);
      const seatNum = d.seat_number || '?';
      const msg = isTransfer
        ? `Moved ${fullName} From Table ${spotlight.seatedTableNum} To Table ${targetTableNum} Seat ${seatNum}`
        : `Seated ${fullName} At Table ${targetTableNum} Seat ${seatNum}`;
      playScanTone('success');
      setSpotlight((prev) => prev ? {
        ...prev,
        seatedTableNum: targetTableNum,
        seatedSeatNum: seatNum,
        statusMsg: msg,
        errorMsg: '',
      } : null);
      broadcastChange('tables');
      broadcastChange('waitlist');
      onToast?.({ type: 'success', text: msg });
      await onRefreshTables?.();
    } catch {
      if (mountedRef.current) {
        playScanTone('error');
        setSpotlight((prev) => prev ? { ...prev, errorMsg: 'Network Error Seating Player' } : null);
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Floor QR Spotlight"
      data-testid="floor-qr-spotlight-bar"
      className="mb-3 rounded-2xl border border-[#1054AE] bg-[#0A1829]/95 p-3.5 shadow-xl text-[#F2F7FF]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="w-10 h-10 rounded-xl bg-[#132A42] border border-[#2A4560] flex items-center justify-center shrink-0 overflow-hidden">
            {(member?.effective_photo_url || member?.photo_url) ? (
              <img src={member.effective_photo_url || member.photo_url} alt={fullName} className="w-full h-full object-cover" />
            ) : spotlight?.kind === 'dealer' ? (
              <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" />
            ) : (
              <QrCode className="w-5 h-5 text-[#F2F7FF]" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-bold text-[#F2F7FF] truncate">
                {busy && !spotlight
                  ? 'Resolving Floor QR Scan...'
                  : spotlight?.kind === 'dealer'
                    ? (spotlight.dealerName ? `Dealer: ${spotlight.dealerName}` : `Dealer Badge: ${spotlight.code}`)
                    : (fullName || 'Floor Scanner Spotlight')}
              </p>
              {spotlight?.seatedTableNum != null && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#0C55C0] text-white">
                  Seated: Table {spotlight.seatedTableNum}{spotlight.seatedSeatNum ? ` · Seat ${spotlight.seatedSeatNum}` : ''}
                </span>
              )}
              {matchingWaitlist.length > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#132A42] border border-[#1054AE] text-[#F2F7FF]">
                  On Waitlist: {matchingWaitlist.map((w) => `${w.game_type || ''} ${w.stakes || ''}`.trim()).join(', ')}
                </span>
              )}
            </div>

            {spotlight?.statusMsg && (
              <p className="text-xs text-[#BDD0E2] mt-1 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#F2F7FF]" />
                <span>{spotlight.statusMsg}</span>
              </p>
            )}
            {spotlight?.errorMsg && (
              <p className="text-xs font-semibold text-[#EF4444] mt-1">{spotlight.errorMsg}</p>
            )}

            <div className="flex flex-wrap gap-2 mt-2.5">
              {spotlight?.kind === 'dealer' && selectedTable && spotlight.code && (
                <SatinButton
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() => assignDealerToTable(spotlight.code, selectedTable)}
                  data-testid="floor-qr-assign-dealer-btn"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : `Scan Dealer Into Table ${targetTableNum}`}
                </SatinButton>
              )}

              {canSeatAtSelected && (spotlight?.seatedTableNum == null || isTransfer) && (
                <SatinButton
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={handleSeatAtSelectedTable}
                  data-testid="floor-qr-seat-selected-btn"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isTransfer ? (
                    <><ArrowRightLeft className="w-3.5 h-3.5 mr-1 inline" /> Transfer To Table {targetTableNum}</>
                  ) : (
                    <><UserPlus className="w-3.5 h-3.5 mr-1 inline" /> Seat At Table {targetTableNum}</>
                  )}
                </SatinButton>
              )}

              {spotlight?.seatedTableNum != null && (
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const matched = (tables || []).find(
                      (t) => Number(t?.table_number || t?.number) === Number(spotlight.seatedTableNum)
                    );
                    if (matched?.id) {
                      router.push(`/commander/table/${encodeURIComponent(matched.id)}`);
                    }
                  }}
                >
                  <Armchair className="w-3.5 h-3.5 mr-1 inline" /> Open Table {spotlight.seatedTableNum}
                </SatinButton>
              )}

              {member?.id && (
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => router.push(`/commander/members/${encodeURIComponent(member.id)}`)}
                >
                  <ExternalLink className="w-3.5 h-3.5 mr-1 inline" /> View Profile
                </SatinButton>
              )}
            </div>
          </div>
        </div>

        <SatinButton
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Close Floor QR Spotlight"
          onClick={() => setSpotlight(null)}
          className="w-11 h-11 sm:w-8 sm:h-8 p-0 flex items-center justify-center shrink-0"
        >
          <X className="w-4 h-4" />
        </SatinButton>
      </div>
    </div>
  );
}
