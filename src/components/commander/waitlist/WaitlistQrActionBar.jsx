/**
 * WaitlistQrActionBar - Context-Aware QR Check-In & Seating Bar for /commander/waitlist/desk
 *
 * Dynamically loaded (ssr: false) on Waitlist Desk so scanning a member QR card
 * intercepts HARDWARE_SCAN_EVENT without navigating away from the desk.
 *  - If the scanned member is on any waitlist -> 1-tap Check In, Call Player, or Seat
 *  - If not yet on a waitlist -> 1-tap Add To Waitlist for active games
 *  - Always shows Face-Match photo, compliance/time alerts, and View Full Profile link
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import {
  Bell, CheckCircle2, ExternalLink, Loader2, PlusCircle, QrCode, UserCheck, X,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../lib/commander/hardwareWedge';
import {
  canShowClubJaqkScanSimulator,
  dispatchSimulatedHardwareCardScan,
} from '../../../lib/commander/clubJaqkDemoScanSimulator';
import {
  evaluateMemberScanAlerts,
  playScanTone,
  recordScanTelemetry,
} from '../../../lib/commander/scanFeedback';
import { SatinButton } from '../shared/Satin';

function initialsFor(name) {
  const parts = String(name || 'M').trim().split(/\s+/);
  return `${parts[0]?.charAt(0) || ''}${parts[1]?.charAt(0) || ''}`.toUpperCase() || 'M';
}

export default function WaitlistQrActionBar({
  venueId,
  waitlists = [],
  gameLabels = [],
  onCheckIn,
  onCallPlayer,
  onQuickAdd,
  onRefresh,
}) {
  const router = useRouter();
  const [scannedMember, setScannedMember] = useState(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const waitlistsRef = useRef(waitlists);
  waitlistsRef.current = waitlists;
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
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      const resolvedVenueId = venueId || getVenueId();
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
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: resolvedVenueId, record_visit: false }),
          ...(signal ? { signal } : {}),
        });
        const json = await readJson(res);
        if (signal?.aborted || !mountedRef.current) return;
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          const err = (typeof json?.error === 'string' && json.error) || json?.error?.message || 'Member Card Not Found';
          setErrorMsg(err);
          setScannedMember(null);
          return;
        }
        const alerts = evaluateMemberScanAlerts(member);
        playScanTone(alerts.some((a) => a.severity === 'danger') ? 'error' : 'success');
        setScannedMember(member);
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
        recordScanTelemetry({
          venueId: resolvedVenueId,
          eventType: 'waitlist_qr_scan',
          message: `Waitlist Desk QR Scan: ${fullName}`,
          memberId: member.id,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted || !mountedRef.current) return;
        playScanTone('error');
        setErrorMsg('Could Not Verify Member Card');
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
  }, [venueId]);

  if (!scannedMember && !errorMsg && !busy) {
    if (!canShowClubJaqkScanSimulator()) return null;
    return (
      <div className="px-4 py-1.5 flex justify-end">
        <SatinButton
          type="button"
          variant="secondary"
          size="sm"
          data-testid="jaqk-waitlist-desk-simulate-scan-btn"
          onClick={() => dispatchSimulatedHardwareCardScan()}
          className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
        >
          <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Sample Card Scan</span>
        </SatinButton>
      </div>
    );
  }

  const fullName = scannedMember
    ? `${scannedMember.first_name || ''} ${scannedMember.last_name || ''}`.trim() || 'Member'
    : '';
  const normName = fullName.toLowerCase();
  const matchingEntries = scannedMember
    ? (Array.isArray(waitlists) ? waitlists : []).filter((w) => {
        if (!w || ['seated', 'cancelled', 'no_show', 'removed'].includes(String(w.status || '').toLowerCase())) {
          return false;
        }
        if (w.member_id && String(w.member_id) === String(scannedMember.id)) return true;
        if (w.player_id && scannedMember.user_id && String(w.player_id) === String(scannedMember.user_id)) return true;
        return normName && String(w.player_name || '').trim().toLowerCase() === normName;
      })
    : [];

  const alerts = scannedMember ? evaluateMemberScanAlerts(scannedMember) : [];
  const photoUrl = scannedMember?.photo_url || scannedMember?.avatar_url || null;

  const handleDirectCheckIn = async (entry) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setErrorMsg('');
    try {
      if (typeof onCheckIn === 'function') {
        await onCheckIn(entry);
      } else {
        const res = await commanderFetch(`/api/commander/waitlist/${encodeURIComponent(entry.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ checked_in_at: new Date().toISOString() }),
        });
        if (!res.ok) throw new Error('Check-In Failed');
      }
      if (!mountedRef.current) return;
      playScanTone('success');
      setStatusMsg(`Checked In ${fullName} For ${entry.stakes || ''} ${entry.game_type || ''}`.trim());
      onRefresh?.();
    } catch {
      if (!mountedRef.current) return;
      playScanTone('error');
      setErrorMsg('Could Not Check In Player');
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleDirectCall = async (entry) => {
    if (typeof onCallPlayer !== 'function' || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setErrorMsg('');
    try {
      await onCallPlayer(entry);
    } catch {
      if (mountedRef.current) {
        playScanTone('error');
        setErrorMsg('Could Not Call Player');
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleDirectAdd = async (label) => {
    if (!scannedMember || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setErrorMsg('');
    try {
      if (typeof onQuickAdd === 'function') {
        await onQuickAdd(label, scannedMember);
      } else {
        const parts = String(label || '').trim().split(/\s+/);
        const stakes = parts[0] || '';
        const gameType = parts.slice(1).join(' ') || 'NLH';
        const resolvedVenueId = venueId || getVenueId();
        const res = await commanderFetch('/api/commander/waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venue_id: resolvedVenueId,
            game_type: gameType,
            stakes,
            player_name: fullName,
            player_phone: scannedMember.phone || undefined,
            member_id: scannedMember.id,
            player_id: scannedMember.user_id || undefined,
            signup_method: 'qr_desk',
          }),
        });
        if (!res.ok) throw new Error('Could Not Add Player');
      }
      if (!mountedRef.current) return;
      playScanTone('success');
      setStatusMsg(`Added ${fullName} To ${label}`);
      onRefresh?.();
    } catch {
      if (!mountedRef.current) return;
      playScanTone('error');
      setErrorMsg('Could Not Add Player To Waitlist');
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Waitlist QR Quick Check-In"
      data-testid="waitlist-qr-action-bar"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[80] w-[min(680px,calc(100vw-2rem))] rounded-2xl border border-[#1054AE] bg-[#0A1829]/95 shadow-2xl backdrop-blur-md p-4 text-[#F2F7FF]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="w-12 h-12 rounded-xl border border-[#2A4560] bg-[#132A42] overflow-hidden shrink-0 flex items-center justify-center">
            {photoUrl ? (
              <img src={photoUrl} alt={fullName} className="w-full h-full object-cover" />
            ) : scannedMember ? (
              <span className="text-sm font-extrabold text-[#F2F7FF]">{initialsFor(fullName)}</span>
            ) : (
              <QrCode className="w-6 h-6 text-[#F2F7FF]" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-bold text-[#F2F7FF] truncate">
                {busy && !scannedMember ? 'Looking Up Scanned Card...' : (fullName || 'Scanner Notice')}
              </p>
              {scannedMember?.member_number && (
                <span className="text-[11px] font-mono text-[#9FB3C8]">{scannedMember.member_number}</span>
              )}
            </div>

            {alerts.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {alerts.map((al) => (
                  <span
                    key={al.code}
                    className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold border"
                    style={
                      al.severity === 'danger'
                        ? { backgroundColor: 'rgba(239, 68, 68, 0.18)', borderColor: '#EF4444', color: '#F2F7FF' }
                        : { backgroundColor: '#132A42', borderColor: '#1054AE', color: '#F2F7FF' }
                    }
                  >
                    {al.label}
                  </span>
                ))}
              </div>
            )}

            {errorMsg && (
              <p className="text-xs font-semibold text-[#EF4444] mt-1.5">{errorMsg}</p>
            )}
            {statusMsg && (
              <p className="text-xs font-semibold text-[#F2F7FF] mt-1.5 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> {statusMsg}
              </p>
            )}

            {scannedMember && matchingEntries.length > 0 && (
              <div className="mt-2.5 space-y-2">
                {matchingEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-[#2A4560] bg-[#040D18] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="text-xs">
                      <span className="font-bold text-[#F2F7FF]">
                        {entry.stakes ? `${entry.stakes} ` : ''}{entry.game_type || 'Cash Game'}
                      </span>
                      <span className="text-[#9FB3C8] ml-2">
                        {entry.checked_in_at ? 'Checked In' : String(entry.status || 'Waiting').toUpperCase()}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!entry.checked_in_at && (
                        <SatinButton
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleDirectCheckIn(entry)}
                        >
                          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserCheck className="w-3.5 h-3.5 mr-1 inline" />}
                          Check In Player
                        </SatinButton>
                      )}
                      {typeof onCallPlayer === 'function' && entry.status !== 'called' && (
                        <SatinButton
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleDirectCall(entry)}
                        >
                          <Bell className="w-3.5 h-3.5 mr-1 inline" /> Call Player
                        </SatinButton>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {scannedMember && matchingEntries.length === 0 && (
              <div className="mt-2.5">
                <p className="text-xs text-[#BDD0E2] mb-1.5">
                  Not Currently On A Waitlist - 1-Tap Add:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {(gameLabels.length > 0 ? gameLabels.slice(0, 5) : ['1/3 NLH', '2/5 NLH']).map((lbl) => (
                    <SatinButton
                      key={lbl}
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => handleDirectAdd(lbl)}
                    >
                      <PlusCircle className="w-3.5 h-3.5 mr-1 inline" /> Add To {lbl}
                    </SatinButton>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {scannedMember?.id && (
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => router.push(`/commander/members/${encodeURIComponent(scannedMember.id)}`)}
            >
              <ExternalLink className="w-3.5 h-3.5 mr-1 inline" /> Full Profile
            </SatinButton>
          )}
          <SatinButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setScannedMember(null);
              setErrorMsg('');
              setStatusMsg('');
            }}
            aria-label="Close Waitlist QR Bar"
            className="w-11 h-11 sm:w-8 sm:h-8 p-0 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </SatinButton>
        </div>
      </div>
    </div>
  );
}
