/**
 * Member Import launchpad (2026-12-28, wave 2), Step 5 of /commander/member-import.
 *
 * Gets an imported roster ready for opening night:
 *  - Print member cards for the new members, 50 per print job (the batch
 *    printer's limit), never for banned or self-excluded members.
 *  - Send Smarter.Poker invites through the existing per-member invite route,
 *    which links an existing player account when the email already has one
 *    (with its own self-exclusion and duplicate-link checks) or sends the
 *    club invite link. Active members with an email only.
 *  - Refresh this device's offline card cache so the new cards scan with no signal.
 *  - Training imports link to the owner's Test Batch review to retire them.
 *
 * No emoji (per /no-emoji-commander).
 */
import { useEffect, useMemo, useState } from 'react';
import { Printer, Send, Wifi, GraduationCap } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson } from '../../../lib/commander/apiShape';
import { autoPrintBatchMemberCards } from '../../../lib/commander/memberCardPrint';
import { syncOfflineQrCache } from '../../../lib/commander/offlineQrCache';

const PRINT_BATCH = 50;
const INVITE_CAP = 300;

export default function ImportLaunchpad({ venueId, createdMembers, trainingBatch, venueName }) {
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
  const [inviteState, setInviteState] = useState({ running: false, done: 0, linked: 0, sent: 0, failed: 0, finished: false });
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

  const sendInvites = async () => {
    const list = invitable.slice(0, INVITE_CAP);
    setInviteState({ running: true, done: 0, linked: 0, sent: 0, failed: 0, finished: false });
    let done = 0; let linked = 0; let sent = 0; let failed = 0;
    for (let i = 0; i < list.length; i += 2) {
      const pair = list.slice(i, i + 2);
      const results = await Promise.all(pair.map(async (m) => {
        try {
          const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(m.id)}/resend-invite`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venue_id: venueId }),
          });
          const json = await readJson(res);
          if (!res.ok || json?.success === false) return 'failed';
          const d = json?.data || {};
          if (d.linked) return 'linked';
          return d.email_sent || d.sms_sent ? 'sent' : 'failed';
        } catch {
          return 'failed';
        }
      }));
      for (const r of results) {
        done += 1;
        if (r === 'linked') linked += 1; else if (r === 'sent') sent += 1; else failed += 1;
      }
      setInviteState({ running: true, done, linked, sent, failed, finished: false });
    }
    setInviteState({ running: false, done, linked, sent, failed, finished: true });
  };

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
          {printedThrough >= printable.length
            ? `All ${printable.length} Cards Sent To The Printer`
            : `Print Member Cards ${printedThrough + 1} To ${Math.min(printedThrough + PRINT_BATCH, printable.length)} Of ${printable.length}`}
        </SatinButton>
        {printMsg && <p className="text-[11px] text-[#BDD0E2]" role="status">{printMsg}</p>}
      </div>

      {invitable.length > 0 && !trainingBatch && (
        <div className="space-y-1.5">
          <SatinButton
            variant="secondary"
            type="button"
            disabled={inviteState.running || inviteState.finished}
            data-testid="launchpad-send-invites-btn"
            onClick={sendInvites}
            className="w-full min-h-[44px] py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2"
          >
            <Send className="w-4 h-4" />
            {inviteState.running
              ? `Sending Invites ${inviteState.done} Of ${Math.min(invitable.length, INVITE_CAP)}...`
              : `Link Accounts And Send Digital Card Invites (${Math.min(invitable.length, INVITE_CAP)})`}
          </SatinButton>
          <p className="text-[11px] text-[#9FB3C8]">
            Players Who Already Have A Smarter.Poker Account Are Linked; Everyone Else Gets An Email Invite To Their Digital Member Card.
            {invitable.length > INVITE_CAP ? ` The First ${INVITE_CAP} Are Sent Now; Run It Again From Members For The Rest.` : ''}
          </p>
          {inviteState.finished && (
            <p className="text-[11px] text-[#F2F7FF]" role="status">
              {inviteState.linked} Linked, {inviteState.sent} Invited, {inviteState.failed} Not Sent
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
