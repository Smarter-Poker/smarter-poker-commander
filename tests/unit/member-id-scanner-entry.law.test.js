// @vitest-environment jsdom
/**
 * LAW (2026-12-22): on a member's page, "Scan / Update ID" must work on a desk
 * computer with no camera and a plugged-in ID scanner.
 *
 * What broke (reported from a Mac Studio with a USB ID scanner):
 *   1. The member page opened the shared camera capture without
 *      `onUseHardwareScanner`, so its "Use USB ID Scanner" button was never
 *      drawn, and the page had no scanner box for the message "Use The ID
 *      Scanner Field" to point at.
 *   2. "Try Again" only cleared the error; the capture asked for the same
 *      missing camera and drew the same error, so it looked dead.
 *   3. "Enter By Hand" only closed the capture; the member page had no
 *      by-hand form behind it.
 * Each test below pins one of those so it cannot come back.
 */
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  countVideoInputs,
  cameraCaptureSupported,
  chooseIdEntryMode,
  readIdScannerPayload,
  buildMemberIdDetailsPatch,
  checkIdDetails,
  SCANNER_BURST_SETTLE_MS,
} from '../../src/lib/commander/memberIdScannerEntry';
import { HARDWARE_SCAN_EVENT } from '../../src/lib/commander/hardwareWedge';
import MemberIdScannerModal from '../../src/components/commander/members/MemberIdScannerModal';

const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/** What a USB keyboard-wedge ID scanner types for a licence barcode. */
const AAMVA_PAYLOAD = [
  '@\n\x1e\rANSI 636015090002DL00410288ZT03290015DLDAQTX90817263',
  'DCSRAMIREZ',
  'DACELENA',
  'DBB07141988',
  'DBA07142031',
  'DAG742 EVERGREEN TER',
  'DAIAUSTIN',
  'DAJTX',
  'DAK787010000',
  'DCGUSA\r',
].join('\n');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('which window Scan / Update ID opens', () => {
  it('counts cameras, and says "unknown" rather than "none" when the browser cannot tell', async () => {
    const md = (devices) => ({ enumerateDevices: async () => devices });
    expect(await countVideoInputs(md([{ kind: 'audioinput' }, { kind: 'audiooutput' }]))).toBe(0);
    expect(await countVideoInputs(md([{ kind: 'videoinput' }, { kind: 'videoinput' }, { kind: 'audioinput' }]))).toBe(2);
    expect(await countVideoInputs(null)).toBe(null);
    expect(await countVideoInputs({})).toBe(null);
    expect(await countVideoInputs({ enumerateDevices: async () => { throw new Error('refused'); } })).toBe(null);
  });

  it('goes straight to the scanner / by-hand window when there is no camera or no way to open one', () => {
    expect(chooseIdEntryMode(0)).toBe('scanner');
    expect(chooseIdEntryMode(1)).toBe('camera');
    expect(chooseIdEntryMode(null)).toBe('camera');
    expect(chooseIdEntryMode(2, { captureSupported: false })).toBe('scanner');
    expect(chooseIdEntryMode(null, { captureSupported: false })).toBe('scanner');
    expect(cameraCaptureSupported(null)).toBe(false);
    expect(cameraCaptureSupported({ getUserMedia: () => {} })).toBe(true);
  });
});

describe('what a plugged-in ID scanner types', () => {
  it('fills the ID details from a licence barcode', () => {
    const out = readIdScannerPayload(AAMVA_PAYLOAD);
    expect(out.ok).toBe(true);
    expect(out.fields).toEqual({
      id_type: 'drivers_license',
      id_number: 'TX90817263',
      id_state: 'TX',
      id_expiry: '2031-07-14',
      date_of_birth: '1988-07-14',
    });
    expect(out.name).toBe('Elena Ramirez');
  });

  it('answers with a readable reason, never silence, for anything that is not an ID', () => {
    for (const bad of ['', '   ', 'CMD-1996-abcdef12', 'hello this is somebody typing in the wrong box', null, undefined, 42]) {
      const out = readIdScannerPayload(bad);
      expect(out.ok).toBe(false);
      expect(typeof out.error).toBe('string');
      expect(out.error.length).toBeGreaterThan(10);
    }
  });
});

describe('details typed by hand', () => {
  const today = new Date(2026, 11, 22);
  it('sends only the boxes that were filled in', () => {
    expect(buildMemberIdDetailsPatch({ id_type: 'state_id', id_number: ' D123 ', id_state: 'il', id_expiry: '', date_of_birth: '' }, { today }))
      .toEqual({ ok: true, patch: { id_type: 'state_id', id_number: 'D123', id_state: 'IL' } });
    expect(buildMemberIdDetailsPatch({ id_expiry: '2030-01-31', date_of_birth: '1990-05-06' }, { today }))
      .toEqual({ ok: true, patch: { id_expiry: '2030-01-31', date_of_birth: '1990-05-06' } });
  });

  it('refuses with a readable reason', () => {
    const cases = [
      [{}, /At Least One Detail/],
      [{ id_type: 'library_card' }, /Valid ID Type/],
      [{ id_state: 'Illinois' }, /2 Letter Code/],
      [{ id_expiry: '2020-01-01' }, /Expired/],
      [{ id_expiry: '31/01/2030' }, /Expiry Date/],
      [{ date_of_birth: '2030-01-01' }, /In The Past/],
      [{ id_number: 'X'.repeat(65) }, /Too Long/],
    ];
    for (const [form, re] of cases) {
      const out = buildMemberIdDetailsPatch(form, { today });
      expect(out.ok, JSON.stringify(form)).toBe(false);
      expect(out.error).toMatch(re);
    }
  });
});

describe('expired and under-age IDs follow Add Member', () => {
  const opts = { minimumAge: 21, todayKey: '2026-12-22' };
  it('names each problem as soon as the date is known', () => {
    expect(checkIdDetails({ id_expiry: '2026-12-21' }, opts).map((x) => x.code)).toEqual(['ID_EXPIRED']);
    expect(checkIdDetails({ id_expiry: '2026-12-22', date_of_birth: '2005-12-22' }, opts)).toEqual([]);
    expect(checkIdDetails({ date_of_birth: '2005-12-23' }, opts).map((x) => x.code)).toEqual(['UNDER_MINIMUM_AGE']);
    expect(checkIdDetails({ date_of_birth: '2005-12-23' }, { ...opts, minimumAge: 18 })).toEqual([]);
  });
  it('never guesses an age rule it has not read, and leaves a mistyped future date to its own message', () => {
    expect(checkIdDetails({ date_of_birth: '2015-01-01' }, { todayKey: '2026-12-22' })).toEqual([]);
    expect(checkIdDetails({ date_of_birth: '2030-01-01' }, opts)).toEqual([]);
  });
  it('is refused by the save as well as the screen', () => {
    const out = buildMemberIdDetailsPatch({ date_of_birth: '2010-01-01' }, { today: new Date(2026, 11, 22), minimumAge: 21 });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/Must Be At Least 21/);
  });
});

describe('the scanner / by-hand window', () => {
  const baseProps = () => ({
    isOpen: true,
    onClose: vi.fn(),
    onSave: vi.fn(async () => ({ ok: true })),
    onCheckCamera: vi.fn(async () => 0),
    onUseCamera: vi.fn(),
    openedBecauseNoCamera: true,
    cameraAvailable: false,
    memberName: 'Dan Bekavac',
  });

  it('opens with the scanner box holding the keyboard, so a plugged-in scanner needs no click', async () => {
    render(React.createElement(MemberIdScannerModal, baseProps()));
    const box = screen.getByTestId('member-id-scanner-input');
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(screen.getByText('Use Plugged-In ID Scanner')).toBeTruthy();
    expect(screen.getByTestId('member-id-scanner-state').textContent).toMatch(/Ready/);
  });

  it('a scanned licence fills the boxes and saves exactly those details', async () => {
    const props = baseProps();
    render(React.createElement(MemberIdScannerModal, props));
    const box = screen.getByTestId('member-id-scanner-input');
    await waitFor(() => expect(document.activeElement).toBe(box));

    fireEvent.change(box, { target: { value: AAMVA_PAYLOAD } });
    await waitFor(() => expect(screen.getByTestId('member-id-number').value).toBe('TX90817263'), { timeout: SCANNER_BURST_SETTLE_MS + 1500 });
    expect(screen.getByTestId('member-id-state').value).toBe('TX');
    expect(screen.getByTestId('member-id-expiry').value).toBe('2031-07-14');
    expect(screen.getByTestId('member-id-dob').value).toBe('1988-07-14');
    expect(screen.getByTestId('member-id-scanner-notice').getAttribute('data-tone')).toBe('ok');

    fireEvent.click(screen.getByTestId('member-id-scanner-save'));
    await waitFor(() => expect(props.onSave).toHaveBeenCalledOnce());
    expect(props.onSave.mock.calls[0][0]).toEqual({
      id_type: 'drivers_license',
      id_number: 'TX90817263',
      id_state: 'TX',
      id_expiry: '2031-07-14',
      date_of_birth: '1988-07-14',
    });
  });

  it('a scan that is not an ID says so in the window', async () => {
    render(React.createElement(MemberIdScannerModal, baseProps()));
    const box = screen.getByTestId('member-id-scanner-input');
    fireEvent.change(box, { target: { value: 'CMD-1996-abcdef1234567890' } });
    const notice = await screen.findByTestId('member-id-scanner-notice', {}, { timeout: SCANNER_BURST_SETTLE_MS + 1500 });
    expect(notice.getAttribute('data-tone')).toBe('error');
    expect(notice.textContent).toMatch(/Not An ID Barcode/);
  });

  it('by hand: typed details save; an empty form and a refused save both say why', async () => {
    const props = baseProps();
    props.onSave = vi.fn(async () => ({ ok: false, error: 'Only Owners And Supervisors May Overwrite Or Clear An Existing ID Number' }));
    render(React.createElement(MemberIdScannerModal, { ...props, currentIdType: 'drivers_license' }));

    fireEvent.click(screen.getByTestId('member-id-scanner-save'));
    expect((await screen.findByTestId('member-id-scanner-notice')).textContent).toMatch(/At Least One Detail/);
    expect(props.onSave).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('member-id-number'), { target: { value: 'B4455667' } });
    fireEvent.change(screen.getByTestId('member-id-state'), { target: { value: 'il' } });
    fireEvent.click(screen.getByTestId('member-id-scanner-save'));
    await waitFor(() => expect(props.onSave).toHaveBeenCalledOnce());
    expect(props.onSave.mock.calls[0][0]).toEqual({ id_type: 'drivers_license', id_number: 'B4455667', id_state: 'IL' });
    await waitFor(() => expect(screen.getByTestId('member-id-scanner-notice').textContent).toMatch(/Only Owners And Supervisors/));
  });

  it('a save that throws is shown, not swallowed', async () => {
    const props = baseProps();
    props.onSave = vi.fn(async () => { throw new Error('Network Error'); });
    render(React.createElement(MemberIdScannerModal, props));
    fireEvent.change(screen.getByTestId('member-id-number'), { target: { value: 'B4455667' } });
    fireEvent.click(screen.getByTestId('member-id-scanner-save'));
    await waitFor(() => expect(screen.getByTestId('member-id-scanner-notice').textContent).toMatch(/Network Error/));
  });

  it('warns on screen and will not save an under-age or expired ID', () => {
    const props = { ...baseProps(), minimumAge: 21 };
    render(React.createElement(MemberIdScannerModal, props));
    const thisYear = new Date().getFullYear();
    fireEvent.change(screen.getByTestId('member-id-dob'), { target: { value: `${thisYear - 10}-01-01` } });
    expect(screen.getByTestId('member-id-problem-UNDER_MINIMUM_AGE').textContent).toMatch(/At Least 21/);
    fireEvent.change(screen.getByTestId('member-id-expiry'), { target: { value: '2020-01-01' } });
    expect(screen.getByTestId('member-id-problem-ID_EXPIRED')).toBeTruthy();
    expect(screen.getByTestId('member-id-scanner-save').disabled).toBe(true);
    fireEvent.change(screen.getByTestId('member-id-dob'), { target: { value: '1980-01-01' } });
    fireEvent.change(screen.getByTestId('member-id-expiry'), { target: { value: `${thisYear + 4}-01-01` } });
    expect(screen.getByTestId('member-id-scanner-save').disabled).toBe(false);
  });

  it('takes a scan that lands while a button has the keyboard, and keeps it from the page behind', async () => {
    render(React.createElement(MemberIdScannerModal, baseProps()));
    const event = new CustomEvent(HARDWARE_SCAN_EVENT, { detail: { kind: 'aamva_id', raw: AAMVA_PAYLOAD }, cancelable: true, bubbles: true });
    await act(async () => { document.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByTestId('member-id-number').value).toBe('TX90817263');
  });

  it('says in plain words when the browser cannot reach a flatbed or slot reader', () => {
    render(React.createElement(MemberIdScannerModal, baseProps()));
    expect(screen.getByTestId('member-id-direct-unsupported').textContent).toMatch(/Chrome Or Edge/);
    expect(screen.queryByTestId('member-id-connect-flatbed')).toBeNull();
  });

  it('Check For A Camera Again really looks, and says what it found', async () => {
    const props = baseProps();
    render(React.createElement(MemberIdScannerModal, props));
    fireEvent.click(screen.getByTestId('member-id-check-camera'));
    await waitFor(() => expect(props.onCheckCamera).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByTestId('member-id-scanner-notice').textContent).toMatch(/Still No Camera Found/));

    props.onCheckCamera.mockResolvedValueOnce(1);
    fireEvent.click(screen.getByTestId('member-id-check-camera'));
    await waitFor(() => expect(screen.getByTestId('member-id-scanner-notice').textContent).toMatch(/Camera Found/));
  });

  it('offers the camera as soon as one is connected', async () => {
    const props = { ...baseProps(), cameraAvailable: true };
    render(React.createElement(MemberIdScannerModal, props));
    await act(async () => { fireEvent.click(screen.getByTestId('member-id-use-camera')); });
    expect(props.onUseCamera).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('member-id-no-camera-note')).toBeNull();
  });
});

describe('the member page is wired to it', () => {
  const page = read('pages/commander/members/[id].js');

  it('checks for a camera before opening the camera capture, from every Scan / Update ID button', () => {
    expect(page).toMatch(/const openIdEntry = useCallback\(async \(\) => \{\s*const count = await countVideoInputs\(\);/);
    expect(page).toContain("chooseIdEntryMode(count, { captureSupported: cameraCaptureSupported() }) === 'scanner'");
    const request = page.slice(page.indexOf('const handleRequestIdCapture = useCallback'), page.indexOf('// Fetch and render private Club ID Images'));
    expect(request).toContain('openIdEntry();');
    // The camera capture is never opened blind from the request handler again.
    expect(request).not.toContain('setShowIdCapture(true)');
  });

  it('gives the camera capture a working scanner button and a place for Enter By Hand to land', () => {
    const block = page.slice(page.indexOf('<IdCaptureModal'), page.indexOf('<ConfirmDialog />'));
    expect(block).toContain('onUseHardwareScanner={() => openIdScannerEntry(');
    expect(block).toContain('onClose={handleIdCaptureClosed}');
    expect(block).not.toContain('onClose={() => setShowIdCapture(false)}');
    expect(block).toContain('<MemberIdScannerModal');
    expect(block).toContain('onSave={handleSaveIdDetails}');
    expect(block).toContain('onCheckCamera={handleCheckIdCamera}');
    const closed = page.slice(page.indexOf('const handleIdCaptureClosed = useCallback'), page.indexOf('const handleCheckIdCamera = useCallback'));
    expect(closed).toContain('if (count === 0) openIdScannerEntry({ noCamera: true');
  });

  it('notices a camera plugged in while the window is open', () => {
    expect(page).toContain("md.addEventListener('devicechange', onChange)");
    expect(page).toContain("md.removeEventListener('devicechange', onChange)");
  });

  it('saves through the one save path, and shows the club age rule', () => {
    const save = page.slice(page.indexOf('const handleSaveIdDetails = useCallback'), page.indexOf('const handleRequestIdCapture = useCallback'));
    expect(save).toContain('await saveMemberIdEntry(targetMemberId, patch, {');
    expect(save).toContain('return outcome;');
    expect(page).toContain('setMinimumAge(normalizedIdSec.minimum_age);');
    expect(page).toContain('minimumAge={minimumAge}');
    expect(page).toContain('onEnterByHand={() => openIdScannerEntry(');
    expect(page).toContain('<MemberPageIdScan');
  });

  it('the Members desk panel hands its ID capture the same window', () => {
    const desk = read('pages/commander/members.js');
    expect(desk).toContain('onOpenIdScanner={canCreateMember ? handleOpenIdScanner : undefined}');
    expect(desk).toContain('onSave={handleSaveScannedId}');
    expect(desk).toContain('await saveMemberIdEntry(target.id, patch, {');
    expect(desk).toContain('setMinimumAge(readIdSecurityFromSettings(settingsData).minimum_age);');
  });
});
