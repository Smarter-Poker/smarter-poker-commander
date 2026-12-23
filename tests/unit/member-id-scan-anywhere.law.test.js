// @vitest-environment jsdom
/**
 * LAW (2026-12-22): an ID scanned on a member's page with no window open finds
 * its member, offers a choice when several could match, or starts Add Member.
 * ID details never reach a URL, storage or the console.
 */
import React from 'react';
import fs from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fetch: null, push: null }));
vi.mock('next/router', () => ({ useRouter: () => ({ push: h.push, pathname: '/commander/members/[id]' }) }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...a) => h.fetch(...a) }));

import MemberPageIdScan from '../../src/components/commander/members/MemberPageIdScan';
import { HARDWARE_SCAN_EVENT, attachWindowHardwareWedge } from '../../src/lib/commander/hardwareWedge';
import { consumePendingAamvaMember, consumePendingIdScan, stashPendingAamvaMember } from '../../src/lib/commander/scanFeedback';

const RAW = '@\nANSI 636015090002DL00410288ZT03290015DLDAQTX90817263\nDCSRAMIREZ\nDACELENA\nDBB07141988\nDBA07142041\nDAJTX\nDCGUSA\r';
const staff = { id: 's1', venue_id: 12 };
const res = (status, body) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
const notices = [];
const mount = (props = {}) => render(React.createElement(MemberPageIdScan, {
  venueId: 12, staff, memberId: 'current', enabled: true, onNotice: (n) => notices.push(n), ...props,
}));
const scan = async () => {
  const event = new CustomEvent(HARDWARE_SCAN_EVENT, { detail: { kind: 'aamva_id', raw: RAW }, cancelable: true, bubbles: true });
  await act(async () => { document.dispatchEvent(event); });
  return event;
};
let logs;
let stores;
beforeEach(() => {
  notices.length = 0;
  h.push = vi.fn();
  logs = ['log', 'warn', 'error', 'info'].map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
  stores = vi.spyOn(Storage.prototype, 'setItem');
});
afterEach(() => {
  const leaked = JSON.stringify([...logs.flatMap((l) => l.mock.calls), ...stores.mock.calls, ...h.push.mock.calls]);
  cleanup();
  consumePendingAamvaMember(staff);
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  expect(leaked).not.toMatch(/TX90817263|1988-07-14|07141988/);
});

describe('scan from anywhere on a member page', () => {
  it('opens the member the ID belongs to, searching with a POST body', async () => {
    h.fetch = vi.fn(async () => res(200, { success: true, data: { member: { id: 'm-elena', first_name: 'Elena', last_name: 'Ramirez' } } }));
    mount();
    const event = await scan();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/commander/members/m-elena'));
    expect(event.defaultPrevented).toBe(true);
    const [url, init] = h.fetch.mock.calls[0];
    expect(url).toBe('/api/commander/members/identify');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toMatchObject({ venue_id: 12, id_number: 'TX90817263', date_of_birth: '1988-07-14' });
  });

  it('stays put when the ID belongs to the member on screen', async () => {
    h.fetch = async () => res(200, { success: true, data: { member: { id: 'current' } } });
    mount();
    await scan();
    await waitFor(() => expect(notices.at(-1)?.text).toMatch(/Member On Screen/));
    expect(h.push).not.toHaveBeenCalled();
  });

  it('starts Add Member with the details held in memory only', async () => {
    h.fetch = async () => res(200, { success: true, data: { member: null } });
    mount();
    await scan();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/commander/members?add_from_id=1'));
    expect(consumePendingAamvaMember(staff)).toMatchObject({ first_name: expect.any(String), id_number: 'TX90817263' });
  });

  it('lets staff choose between several records, or none of them', async () => {
    h.fetch = async () => res(409, { success: false, error: 'Review', data: { candidates: [
      { id: 'a', first_name: 'Elena', last_name: 'Ramirez', member_number: 'M-1' },
      { id: 'b', first_name: 'Elena', last_name: 'Ramirez', member_number: 'M-2' },
    ] } });
    mount();
    await scan();
    const rows = await screen.findAllByTestId('id-match-candidate');
    expect(rows).toHaveLength(2);
    expect(screen.getByTestId('id-match-add-new')).toBeTruthy();
    fireEvent.click(rows[1]);
    expect(h.push).toHaveBeenCalledWith('/commander/members/b');
  });

  it('says why when the lookup fails', async () => {
    h.fetch = async () => res(503, { success: false, error: 'Member Lookup Failed. Search The Directory Or Scan Again.' });
    mount();
    await scan();
    await waitFor(() => expect(notices.at(-1)).toMatchObject({ type: 'error', text: expect.stringMatching(/Lookup Failed/) }));
  });

  it('never leaves the page from under an open window', async () => {
    h.fetch = vi.fn();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    mount();
    const event = await scan();
    expect(event.defaultPrevented).toBe(true);
    expect(h.fetch).not.toHaveBeenCalled();
    expect(notices.at(-1).text).toMatch(/Close The Open Window/);
  });

  it('carries the flatbed pictures to Add Member, for the same person only, once', () => {
    const images = { front: 'data:image/jpeg;base64,AAAA' };
    stashPendingAamvaMember({ first_name: 'Elena' }, staff, { images, portraitPhotoUrl: 'data:image/jpeg;base64,BBBB', portraitQuality: { ok: true }, sideKey: 'front' });
    expect(consumePendingIdScan(staff)).toEqual({
      fields: { first_name: 'Elena' }, meta: {}, source: 'scanner',
      idImages: images, portraitPhotoUrl: 'data:image/jpeg;base64,BBBB', portraitQuality: { ok: true }, flatbedSide: 'front',
    });
    expect(consumePendingIdScan(staff)).toBeNull();
    stashPendingAamvaMember({ first_name: 'Elena' }, staff, { images });
    expect(consumePendingIdScan({ id: 'other', venue_id: 12 })).toBeNull();
    const page = fs.readFileSync('src/components/commander/members/MemberPageIdScan.jsx', 'utf8');
    expect(page).toContain('lookup(result.fields, result)');
    expect(page).toContain('addNew(choice.fields, choice.pictures)');
    expect(fs.readFileSync('pages/commander/members.js', 'utf8')).toContain('setPendingScannedId(waitingScan)');
  });

  it('a second scan while the first is still being checked says so', async () => {
    let finish;
    h.fetch = vi.fn(() => new Promise((resolve) => { finish = () => resolve(res(200, { success: true, data: { member: { id: 'current' } } })); }));
    mount();
    await scan();
    await scan();
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(notices.at(-1).text).toMatch(/Still Checking The Last ID/);
    await act(async () => { finish(); });
  });

  it('does nothing for a role that cannot look up members', async () => {
    h.fetch = vi.fn();
    mount({ enabled: false });
    expect((await scan()).defaultPrevented).toBe(false);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('keystrokes typed in a field never become a scan', () => {
    const onScan = vi.fn();
    const off = attachWindowHardwareWedge({ onScan });
    const input = document.createElement('input');
    document.body.appendChild(input);
    for (const key of [...'CMD-1996-abcdef12', 'Enter']) input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    off();
    expect(onScan).not.toHaveBeenCalled();
  });
});

it('the Members desk offers the same choice', () => {
  const desk = fs.readFileSync('pages/commander/members.js', 'utf8');
  expect(desk).toContain('if (err?.candidates?.length) {');
  expect(desk).toContain('<IdMatchChooserDialog');
});
