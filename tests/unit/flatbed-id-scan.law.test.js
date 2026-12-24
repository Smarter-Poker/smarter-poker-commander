// @vitest-environment jsdom
/**
 * LAW (2026-12-22): one reader for an ID on the flatbed glass, and the Scan Or
 * Enter ID window can use it to put the front and back pictures on file.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ decoded: null, sub: null, encoded: 0, commanderFetch: null }));
const session = vi.hoisted(() => ({
  captureRawFrame: null, connect: null, setAutoTrigger: () => {}, reconnectAuthorized: async () => ({}),
}));
vi.mock('@smarter-poker/commander-shared/lib/idscan/m280Flatbed.mjs', () => ({
  isWebUsbSupported: () => true,
  getSharedFlatbedScanner: () => ({
    ...session,
    subscribe: (s) => { h.sub = s; s.onStatusChange({ status: 'connected', deviceLabel: 'M280' }); return () => { h.sub = null; }; },
  }),
  decodeM280FlatbedFrame: async () => h.decoded,
  renderM280FrameToCanvases: () => ({ croppedCanvas: 'upright', rotated180Canvas: 'turned', dispose() {} }),
}));
vi.mock('@smarter-poker/commander-shared/lib/idscan/ephemeralIdImage.mjs', () => ({
  encodeEphemeralIdCanvas: (c) => `data:image/jpeg;base64,${c}`,
  encodeIdPortraitPhoto: (c) => `portrait-${c}`,
  assessPortraitImageQuality: () => ({ ok: true }),
}));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...a) => h.commanderFetch(...a) }));

import { flatbedSideOf, readFlatbedId } from '../../src/lib/commander/flatbedIdScan';
import { saveMemberIdEntry } from '../../src/lib/commander/memberIdSave';
import MemberIdScannerModal from '../../src/components/commander/members/MemberIdScannerModal';

const FRONT = { ok: true, via: 'face', mode: 'face', detectedSide: 'front', orientation: 'rotated180', fields: { id_number: 'WRONG0CR', date_of_birth: '1988-07-14' }, meta: { source: 'face' } };
const BACK = { ok: true, mode: 'barcode', detectedSide: 'back', fields: { id_type: 'drivers_license', id_number: 'TX90817263', id_state: 'TX', id_expiry: '2041-07-14', date_of_birth: '1988-07-14' }, meta: {} };
let pixels;
beforeEach(() => {
  pixels = [];
  session.captureRawFrame = vi.fn(async () => {
    const rgba = new Uint8ClampedArray(16).fill(9);
    pixels.push(rgba);
    return { ok: true, rgba, width: 2, height: 2, info: {} };
  });
});
afterEach(cleanup);

describe('readFlatbedId', () => {
  it('knows the side, including a passport card whose code is on its back', () => {
    expect(flatbedSideOf(FRONT).sideKey).toBe('front');
    expect(flatbedSideOf(BACK).sideKey).toBe('back');
    expect(flatbedSideOf({ detectedSide: 'back', mode: 'mrz' }).sideKey).toBe('back');
    expect(flatbedSideOf({ detectedSide: 'front', mode: 'mrz', fields: { id_type: 'id_card' } }).sideKey).toBe('back');
    expect(flatbedSideOf({ detectedSide: 'passport', mode: 'mrz', fields: { id_type: 'passport' } }).sideKey).toBe('front');
  });

  it('turns an upside-down front the right way up, and trusts only a code for the details', async () => {
    h.decoded = FRONT;
    const front = await readFlatbedId(session);
    expect(front.images).toEqual({ front: 'data:image/jpeg;base64,turned' });
    expect(front.authoritative).toBe(false);
    h.decoded = BACK;
    const back = await readFlatbedId(session);
    expect(back.images).toEqual({ back: 'data:image/jpeg;base64,upright' });
    expect(back.authoritative).toBe(true);
    expect(back.portraitPhotoUrl).toBeNull();
  });

  it('keeps an unreadable front only when asked to', async () => {
    h.decoded = { ok: false };
    expect(await readFlatbedId(session)).toEqual({ ok: false, reason: 'no_id' });
    expect(await readFlatbedId(session, { keepUnreadFront: true })).toMatchObject({ ok: true, photoOnly: true, sideKey: 'front' });
  });

  it('tells a broken scanner from a busy one', async () => {
    session.captureRawFrame = async () => ({ ok: false, busy: true });
    expect((await readFlatbedId(session)).reason).toBe('busy');
    session.captureRawFrame = async () => ({ ok: false, error: 'Unplugged' });
    expect(await readFlatbedId(session)).toEqual({ ok: false, reason: 'hardware', error: 'Unplugged' });
  });
});

describe('the window with a flatbed connected', () => {
  const scan = async (decoded) => { h.decoded = decoded; await act(async () => { await h.sub.onCardDetected(); }); };

  it('scans both sides, prefers the barcode, and saves details with both pictures', async () => {
    const onSave = vi.fn(async () => ({ ok: true, imagesSaved: true }));
    render(React.createElement(MemberIdScannerModal, { isOpen: true, onClose: vi.fn(), onSave }));
    expect(h.sub.priority).toBe(10);
    await scan(FRONT);
    expect(screen.getByTestId('member-id-sides').textContent).toMatch(/Front Picture Ready.*Back Picture Needed/);
    await scan(FRONT);
    expect(screen.getByTestId('member-id-scanner-notice').textContent).toMatch(/Front Again/);
    await scan(BACK);
    expect(screen.getByTestId('member-id-number').value).toBe('TX90817263');
    fireEvent.click(screen.getByTestId('member-id-scanner-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    const [patch, extras] = onSave.mock.calls[0];
    expect(patch.id_number).toBe('TX90817263');
    expect(extras.idImages).toEqual({ front: 'data:image/jpeg;base64,turned', back: 'data:image/jpeg;base64,upright' });
    expect(extras.portraitPhotoUrl).toBe('portrait-turned');
  });

  it('a front read by eye never replaces what the barcode or staff put in', async () => {
    render(React.createElement(MemberIdScannerModal, { isOpen: true, onClose: vi.fn(), onSave: vi.fn() }));
    await scan(BACK);
    await scan(FRONT);
    expect(screen.getByTestId('member-id-number').value).toBe('TX90817263');
  });

  it('lets go of the scanner when it closes', () => {
    const { rerender } = render(React.createElement(MemberIdScannerModal, { isOpen: true, onClose: vi.fn() }));
    expect(h.sub).not.toBeNull();
    rerender(React.createElement(MemberIdScannerModal, { isOpen: false, onClose: vi.fn() }));
    expect(h.sub).toBeNull();
  });
});

describe('saving', () => {
  const res = (status, body) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
  it('sends pictures to the private route in the body, then the details', async () => {
    const calls = [];
    h.commanderFetch = async (url, init) => {
      calls.push([init.method, url, JSON.parse(init.body)]);
      return url.endsWith('/id-images')
        ? res(200, { success: true, data: { has_front: true, has_back: true, id_images_captured_at: 'now' } })
        : res(200, { success: true, data: { member: { id: 'm1', id_state: 'TX' } } });
    };
    const out = await saveMemberIdEntry('m1', { id_state: 'TX' }, { idImages: { front: 'F', back: 'B' } });
    expect(calls).toEqual([
      ['POST', '/api/commander/members/m1/id-images', { front: 'F', back: 'B' }],
      ['PUT', '/api/commander/members/m1', { id_state: 'TX' }],
    ]);
    expect(out).toMatchObject({ ok: true, imagesSaved: true, memberPatch: { has_id_front: true, has_id_back: true, id_state: 'TX' } });
  });
  it('says so when the pictures saved but the details were refused, and never claims more', async () => {
    h.commanderFetch = async (url) => (url.endsWith('/id-images')
      ? res(200, { success: true, data: { has_front: true, has_back: false } })
      : res(403, { success: false, error: 'Supervisor Only' }));
    const out = await saveMemberIdEntry('m1', { id_number: 'X' }, { idImages: { front: 'F' } });
    expect(out.ok).toBe(false);
    expect(out.error).toBe('ID Pictures Saved, But The Details Were Not: Supervisor Only');
    expect(out.memberPatch).toEqual({ has_id_front: true, has_id_back: false, has_id_on_file: true });
    h.commanderFetch = async () => { throw new Error('Offline'); };
    expect(await saveMemberIdEntry('m1', { id_number: 'X' })).toMatchObject({ ok: false, error: 'Offline', imagesSaved: false });
  });
});
