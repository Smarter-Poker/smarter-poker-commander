/**
 * Member Import launchpad (2026-12-28, wave 2 + wave 3), Step 5 of /commander/member-import.
 *
 * Gets an imported roster ready for opening night:
 *  - Print member cards for the new members, 50 per print job.
 *  - Print a multi-up 2x4 Avery-style QR Welcome Badge Sheet.
 *  - Print an audit-ready Opening Balance Transfer Certificate.
 *  - Send Smarter.Poker invites in paced batches with Pause/Resume and Retry Failed.
 *  - Refresh this device's offline card cache so the new cards scan with no signal.
 *
 * No emoji (per /no-emoji-commander).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Printer, Send, Wifi, GraduationCap, FileCheck2, QrCode, Pause, Play, RotateCcw } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson } from '../../../lib/commander/apiShape';
import { autoPrintBatchMemberCards } from '../../../lib/commander/memberCardPrint';
import { syncOfflineQrCache } from '../../../lib/commander/offlineQrCache';
import {
  openOpeningBalanceCertificateWindow,
  openQrBadgeSheetWindow,
} from '../../../lib/commander/memberImportExports';

const PRINT_BATCH = 50;
const INVITE_CAP = 300;
const INVITE_BATCH_SIZE = 5;

export default function ImportLaunchpad({
  venueId,
  createdMembers,
  trainingBatch,
  venueName,
  certificateData = null,
}) {
  const printable = useMemo(
    () => (Array.isArray(createdMembers) ? createdMembers : []).filter((m) => m && m.qr_code && m.membership_status === 'active'),
    [createdMembers]
  );
  const invitable = useMemo(
    () => (Array.isArray(createdMembers) ? createdMembers : []).filter((m) => m && m.has_email && m.membership_status === 'active'),
    [createdMembers]
  );
  const [printedThrough, setPrintedThrough] = useState(0);
  const [printMsg, setPrintMsg] = useState('');
  const [inviteState, setInviteState] = useState({
    running: false,
    paused: false,
    done: 0,
    linked: 0,
    sent: 0,
    failed: 0,
    failedMembers: [],
    finished: false,
  });
  const pauseRef = useRef(false);
  const activeQueueRef = useRef({ list: [], nextIndex: 0 });
  const [cacheMsg, setCacheMsg] = useState('');

  useEffect(() => {
    if (!venueId || !Array.isArray(createdMembers) || createdMembers.length === 0) return;
    let cancelled = false;
    syncOfflineQrCache(venueId, (url) => commanderFetch(url))
      .then((r) => { if (!cancelled) setCacheMsg(r?.ok ? `Offline Card Cache Refreshed (${r.count} Cards)` : 'Offline Card Cache Will Refresh Within 15 Minutes'); })
      .catch(() => { if (!cancelled) setCacheMsg('Offline Card Cache Will Refresh Within 15 Minutes'); });
    return () => { cancelled = true; };
  }, [venueId, createdMembers]);

  if (!Array.isArray(createdMembers) || createdMembers.length === 0) return null;

  const printNext = async () => {
    const batch = printable.slice(printedThrough, printedThrough + PRINT_BATCH);
    if (batch.length === 0) return;
    setPrintMsg('');
    const out = await autoPrintBatchMemberCards(batch.map((m) => ({ ...m, venue_id: venueId })), { venueName: venueName || undefined });
    if (out?.printed) {
      setPrintedThrough(printedThrough + batch.length);
      setPrintMsg(`Sent ${batch.length} Cards To The Printer`);
    } else {
      setPrintMsg(out?.error || 'Could Not Print Cards. Check The Printer And Try Again.');
    }
  };

  const runInviteQueue = async (queueList, startIndex = 0, prior = { done: 0, linked: 0, sent: 0, failed: 0, failedMembers: [] }) => {
    pauseRef.current = false;
    activeQueueRef.current = { list: queueList, nextIndex: startIndex };
    let { done, linked, sent, failed, failedMembers } = prior;
    failedMembers = [...failedMembers];
    setInviteState({ running: true, paused: false, done, linked, sent, failed, failedMembers, finished: false });
    for (let i = startIndex; i < queueList.length; i += INVITE_BATCH_SIZE) {
      if (pauseRef.current) {
        activeQueueRef.current = { list: queueList, nextIndex: i };
        setInviteState({ running: false, paused: true, done, linked, sent, failed, failedMembers, finished: false });
        return;
      }
      const slice = queueList.slice(i, i + INVITE_BATCH_SIZE);
      const results = await Promise.all(slice.map(async (m) => {
        try {
          const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(m.id)}/resend-invite`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venue_id: venueId }),
          });
          const json = await readJson(res);
          if (!res.ok || json?.success === false) return { status: 'failed', member: m };
          const d = json?.data || {};
          if (d.linked) return { status: 'linked', member: m };
          return d.email_sent || d.sms_sent ? { status: 'sent', member: m } : { status: 'failed', member: m };
        } catch {
          return { status: 'failed', member: m };
        }
      }));
      for (const r of results) {
        done += 1;
        if (r.status === 'linked') linked += 1;
        else if (r.status === 'sent') sent += 1;
        else {
          failed += 1;
          failedMembers.push(r.member);
        }
      }
      activeQueueRef.current = { list: queueList, nextIndex: Math.min(queueList.length, i + INVITE_BATCH_SIZE) };
      setInviteState({ running: true, paused: false, done, linked, sent, failed, failedMembers, finished: false });
    }
    setInviteState({ running: false, paused: false, done, linked, sent, failed, failedMembers, finished: true });
  };

  const sendInvites = () => {
    const list = invitable.slice(0, INVITE_CAP);
    runInviteQueue(list, 0, { done: 0, linked: 0, sent: 0, failed: 0, failedMembers: [] });
  };

  const resumeInvites = () => {
    const { list, nextIndex } = activeQueueRef.current;
    if (!Array.isArray(list) || nextIndex >= list.length) return;
    runInviteQueue(list, nextIndex, inviteState);
  };

  const retryFailedInvites = () => {
    if (!inviteState.failedMembers.length) return;
    const retryList = [...inviteState.failedMembers];
    runInviteQueue(retryList, 0, {
      done: inviteState.linked + inviteState.sent,
      linked: inviteState.linked,
      sent: inviteState.sent,
      failed: 0,
      failedMembers: [],
    });
  };

  const inviteTotal = Math.min(invitable.length, INVITE_CAP);

  return (
    <div data-testid="import-launchpad" className="bg-[#0A1829] border border-[#1054AE]/60 rounded-xl p-4 space-y-3 text-left">
      <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Get Your New Members Ready</p>

      <div className="space-y-1.5">
        <SatinButton
          variant="secondary"
          type="button"
          disabled={printedThrough >= printable.length}
          data-testid="launchpad-print-cards-btn"
          onClick={printNext}
          className="w-full min-h-[44px] py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2"
        >
          <Printer className="w-4 h-4" />
          {printable.length === 0
            ? 'No Printable Member Cards'
            : (printedThrough >= printable.length
              ? `All ${printable.length} Cards Sent To The Printer`
              : `Print Member Cards ${printedThrough + 1} To ${Math.min(printedThrough + PRINT_BATCH, printable.length)} Of ${printable.length}`)}
        </SatinButton>
        {printMsg && <p className="text-[11px] text-[#BDD0E2]" role="status">{printMsg}</p>}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <SatinButton
          variant="secondary"
          type="button"
          disabled={printable.length === 0}
          data-testid="launchpad-print-qr-sheet-btn"
          onClick={() => {
            const win = openQrBadgeSheetWindow(printable.slice(0, 200), venueName);
            if (!win) setPrintMsg('Pop-Up Blocked. Allow Pop-Ups For This Site To Print.');
          }}
          className="min-h-[44px] py-2.5 text-xs font-semibold inline-flex items-center justify-center gap-2"
        >
          <QrCode className="w-4 h-4" /> Print QR Welcome Badge Sheet
        </SatinButton>
        {certificateData && (
          <SatinButton
            variant="secondary"
            type="button"
            data-testid="launchpad-print-certificate-btn"
            onClick={() => {
              const win = openOpeningBalanceCertificateWindow(certificateData);
              if (!win) setPrintMsg('Pop-Up Blocked. Allow Pop-Ups For This Site To Print.');
            }}
            className="min-h-[44px] py-2.5 text-xs font-semibold inline-flex items-center justify-center gap-2"
          >
            <FileCheck2 className="w-4 h-4" /> Print Opening Balance Certificate
          </SatinButton>
        )}
      </div>

      {invitable.length > 0 && !trainingBatch && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap gap-2">
            <SatinButton
              variant="secondary"
              type="button"
              disabled={inviteState.running || inviteState.finished || inviteState.paused}
              data-testid="launchpad-send-invites-btn"
              onClick={sendInvites}
              className="flex-1 min-h-[44px] py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              <Send className="w-4 h-4" />
              {inviteState.running
                ? `Sending Invites ${inviteState.done} Of ${inviteTotal}...`
                : `Link Accounts And Send Digital Card Invites (${inviteTotal})`}
            </SatinButton>
            {inviteState.running && (
              <SatinButton
                variant="secondary"
                type="button"
                onClick={() => { pauseRef.current = true; }}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Pause className="w-4 h-4" /> Pause
              </SatinButton>
            )}
            {inviteState.paused && (
              <SatinButton
                variant="primary"
                type="button"
                onClick={resumeInvites}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Play className="w-4 h-4" /> Resume ({Math.max(0, (activeQueueRef.current.list.length || inviteTotal) - activeQueueRef.current.nextIndex)} Left)
              </SatinButton>
            )}
            {inviteState.finished && inviteState.failedMembers.length > 0 && (
              <SatinButton
                variant="secondary"
                type="button"
                onClick={retryFailedInvites}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-4 h-4" /> Retry {inviteState.failedMembers.length} Failed
              </SatinButton>
            )}
          </div>
          <p className="text-[11px] text-[#9FB3C8]">
            Players Who Already Have A Smarter.Poker Account Are Linked; Everyone Else Gets An Email Invite To Their Digital Member Card.
            {invitable.length > INVITE_CAP ? ` The First ${INVITE_CAP} Are Sent Now; Run It Again From Members For The Rest.` : ''}
          </p>
          {(inviteState.done > 0 || inviteState.finished) && (
            <p className="text-[11px] text-[#F2F7FF]" role="status">
              Claim Progress: {inviteState.linked} Linked, {inviteState.sent} Invited, {inviteState.failed} Not Sent
            </p>
          )}
        </div>
      )}

      {cacheMsg && (
        <p className="text-[11px] text-[#BDD0E2] flex items-center gap-1.5"><Wifi className="w-3.5 h-3.5" /> {cacheMsg}</p>
      )}

      {trainingBatch && (
        <div className="bg-[#132A42] rounded-lg p-3 space-y-1.5">
          <p className="text-xs text-[#F2F7FF] flex items-center gap-1.5"><GraduationCap className="w-4 h-4" /> Training Import: {trainingBatch}</p>
          <p className="text-[11px] text-[#BDD0E2]">
            These Practice Members Stay Out Of Reports. Before Opening, The Owner Retires The Batch From System Info, Test Batch Review.
          </p>
          <a href="/commander/system-info" className="text-[11px] font-semibold text-[#F2F7FF] underline">Open Test Batch Review</a>
        </div>
      )}
    </div>
  );
}
