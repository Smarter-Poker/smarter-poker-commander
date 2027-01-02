/**
 * SCAN AN ID ON A MEMBER'S PAGE, WITH NOTHING OPEN (2026-12-22)
 *
 * The Members desk already looked up an ID scanned with no window open. A
 * member's own page did so only for keyboard-type scanners, by way of the
 * app-wide listener: a flatbed or slot reader did nothing, two possible matches
 * was a dead end, and a scan made while a window was open could leave the page
 * and lose what staff were typing.
 *
 * The ID is matched on the server (POST /members/identify, this club only). ID
 * details go nowhere else: not a URL, not storage, not a log. The hand-off to
 * Add Member is the in-memory one the app-wide listener uses.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { parseAamva, looksLikeAamva } from '@smarter-poker/commander-shared/lib/idscan/aamva.mjs';
import { HARDWARE_SCAN_EVENT, isDriverLicenseScan } from '../../../lib/commander/hardwareWedge';
import { identifyScannedMember, ID_LOOKUP_FAILED } from '../../../lib/commander/identifyScannedMember';
import { playScanTone, stashPendingAamvaMember } from '../../../lib/commander/scanFeedback';
import useDirectIdScanners from '../../../lib/commander/useDirectIdScanners';
import IdMatchChooserDialog from './IdMatchChooserDialog';
import {
  buildSimulatedIdScanPayload,
  canShowClubJaqkScanSimulator,
} from '../../../lib/commander/clubJaqkDemoScanSimulator';

const fullName = (r) => `${r?.first_name || ''} ${r?.last_name || ''}`.trim();

/** Is any window on screen? Every Commander window is a dialog. */
export function anyWindowOpen(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return false;
  return Array.from(doc.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal=true]'))
    .some((el) => el.getAttribute('aria-hidden') !== 'true' && !el.hidden);
}

export default function MemberPageIdScan({ venueId, staff, memberId, enabled = false, windowOpen = false, onNotice }) {
  const router = useRouter();
  const [choice, setChoice] = useState(null); // { candidates, fields, pictures }
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const latest = useRef({});
  latest.current = { venueId, staff, memberId, windowOpen, onNotice, router };

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const notify = useCallback((type, text) => latest.current.onNotice?.({ type, text }), []);
  const blocked = useCallback(() => latest.current.windowOpen || anyWindowOpen(), []);

  const openMember = useCallback((m) => {
    setChoice(null);
    playScanTone('success');
    if (String(m.id) === String(latest.current.memberId)) {
      notify('success', 'This ID Belongs To The Member On Screen');
      return;
    }
    notify('success', `Found Member: ${fullName(m) || 'Member'}`);
    latest.current.router.push(`/commander/members/${encodeURIComponent(m.id)}`);
  }, [notify]);

  const addNew = useCallback((fields, pictures = null) => {
    setChoice(null);
    if (!stashPendingAamvaMember(fields, latest.current.staff, pictures)) {
      playScanTone('error');
      notify('error', ID_LOOKUP_FAILED);
      return;
    }
    playScanTone('success');
    notify('success', 'New ID - Opening Add Member');
    latest.current.router.push('/commander/members?add_from_id=1');
  }, [notify]);

  const lookup = useCallback(async (fields, pictures = null) => {
    if (busyRef.current) {
      notify('error', 'Still Checking The Last ID. Scan This One Again In A Moment.');
      return;
    }
    if (!fields || Object.keys(fields).length === 0) {
      playScanTone('error');
      notify('error', 'That Scan Could Not Be Read As An ID.');
      return;
    }
    busyRef.current = true;
    try {
      const match = await identifyScannedMember(latest.current.venueId, fields);
      if (!mountedRef.current) return;
      if (match) openMember(match);
      else addNew(fields, pictures);
    } catch (err) {
      if (!mountedRef.current) return;
      playScanTone(err?.candidates?.length ? 'alert' : 'error');
      if (err?.candidates?.length) setChoice({ candidates: err.candidates, fields, pictures });
      else notify('error', err?.message || ID_LOOKUP_FAILED);
    } finally {
      busyRef.current = false;
    }
  }, [addNew, notify, openMember]);

  const lookupRaw = useCallback((raw) => {
    const record = looksLikeAamva(raw) ? parseAamva(raw) : null;
    return lookup(record?.ok ? record.fields : null);
  }, [lookup]);

  /** Never leave the page from under a window staff are working in, and say so. */
  const refusedByWindow = useCallback(() => {
    if (!blocked()) return false;
    playScanTone('error');
    notify('error', 'Close The Open Window, Then Scan The ID Again.');
    return true;
  }, [blocked, notify]);

  useEffect(() => {
    if (!enabled || !venueId) return undefined;
    const onScan = (event) => {
      if (event?.defaultPrevented || !isDriverLicenseScan(event?.detail) || !event.detail.raw) return;
      event.preventDefault();
      if (refusedByWindow()) return;
      lookupRaw(event.detail.raw);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onScan);
  }, [enabled, venueId, refusedByWindow, lookupRaw]);

  // Lowest priority: the Scan Or Enter ID window outranks this while it is open.
  useDirectIdScanners({
    active: Boolean(enabled && venueId),
    priority: 1,
    onPayload: (raw) => { if (!refusedByWindow()) lookupRaw(raw); },
    onFlatbedResult: (result) => {
      if (refusedByWindow()) return;
      if (result.ok) {
        lookup(result.fields, result);
        return;
      }
      playScanTone('error');
      notify('error', result.error || 'No ID Found On The Glass. Place The ID Face-Down And Scan Again.');
    },
  });

  const showDemoSimulator =
    Boolean(enabled && venueId && !windowOpen)
    && typeof window !== 'undefined'
    && canShowClubJaqkScanSimulator();

  if (!choice && !showDemoSimulator) return null;
  return (
    <>
      {showDemoSimulator && (
        <div
          data-testid="jaqk-member-page-scan-simulator"
          className="mt-3 flex items-center justify-end"
        >
          <button
            type="button"
            data-testid="jaqk-member-page-simulate-id-scan-btn"
            onClick={() => {
              if (!refusedByWindow()) {
                lookup(buildSimulatedIdScanPayload());
              }
            }}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#1054AE] bg-[#0A1829] px-3 py-1.5 text-xs font-bold text-[#F2F7FF] hover:bg-[#132A42] transition-colors"
          >
            <span>Simulate Sample ID Scan</span>
          </button>
        </div>
      )}
      {choice && (
        <IdMatchChooserDialog
          candidates={choice.candidates}
          scannedName={fullName(choice.fields)}
          onChoose={openMember}
          onAddNew={() => addNew(choice.fields, choice.pictures)}
          onClose={() => setChoice(null)}
        />
      )}
    </>
  );
}
