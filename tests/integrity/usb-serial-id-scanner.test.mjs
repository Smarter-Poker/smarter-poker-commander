/**
 * USB SERIAL ID SCANNER + SHARED TAB SESSION + SCAN ID STACKING CONTRACT
 *
 * Pins the end-to-end Club Commander hardware ID scanner integration:
 *  - AddMemberModal and MembersPage share ONE tab-wide Web Serial scanner
 *    session (`getSharedSerialScanner`) with priority payload routing so
 *    opening/closing Add Member never drops the port or hits "Port Is Busy".
 *  - IdCaptureModal paints above SatinDialog scrims (99999) and global headers,
 *    and offers a 1-click "Use USB ID Scanner" fallback when no camera exists.
 *  - next.config.js allows serial=(self) and usb=(self) in Permissions-Policy.
 *  - E-Seek M280v2 (VID 0x0403 / PID 0x6001, 9600 8N1) streams chunked AAMVA
 *    PDF417 and MagStripe records cleanly, rejects payment cards, and surfaces
 *    PII-free baud-mismatch diagnostics on garbled bytes.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  describeSerialPort,
  createScanStreamAccumulator,
  createSharedSerialSession,
  diagnoseRawScanPayload,
  DEFAULT_BAUD_RATE,
} from '../../vendor/commander-shared/src/lib/idscan/serialScanner.mjs';
import { parseAamva, looksLikeAamva } from '../../vendor/commander-shared/src/lib/idscan/aamva.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('AddMemberModal wires shared Web Serial session, baud diagnostics, camera fallback, and zero emoji', () => {
  const modal = read('src/components/commander/members/AddMemberModal.jsx');
  assert.match(modal, /@smarter-poker\/commander-shared\/lib\/idscan\/serialScanner\.mjs/);
  assert.match(modal, /getSharedSerialScanner/);
  assert.match(modal, /diagnoseRawScanPayload/);
  assert.match(modal, /initialIdData/);
  assert.match(modal, /initialOpenScanner/);
  assert.match(modal, /onUseHardwareScanner/);
  assert.match(modal, /Connect USB Scanner/);
  assert.match(modal, /Disconnect/);
  assert.match(modal, /USB Scanner Baud Rate/);
  assert.match(modal, /usb-scanner-activity/);
  assert.match(modal, /wedgeRef\.current\.value = ''/);
  assert.match(modal, /onBlur=\{\(\) => \{ if \(wedgeRef\.current\) wedgeRef\.current\.value = ''; \}\}/);
  assert.doesNotMatch(modal, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u);
});

test('MembersPage wires shared Web Serial toolbar button, scan lookup/pre-fill, and zero emoji', () => {
  const page = read('pages/commander/members.js');
  assert.match(page, /getSharedSerialScanner/);
  assert.match(page, /diagnoseRawScanPayload/);
  assert.match(page, /looksLikeAamva/);
  assert.match(page, /parseAamva/);
  assert.match(page, /Scanner Ready/);
  assert.match(page, /ID Scanner/);
  assert.match(page, /initialIdData=\{pendingScannedId\}/);
  assert.match(page, /initialOpenScanner=\{openAddWithScanner\}/);
  assert.doesNotMatch(page, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u);
});

test('IdCaptureModal paints above SatinDialog scrims (99999) and offers USB ID Scanner fallback', () => {
  const capture = read('vendor/commander-shared/src/components/commander/members/IdCaptureModal.jsx');
  assert.match(capture, /zIndex:\s*100000/);
  assert.match(capture, /onUseHardwareScanner/);
  assert.match(capture, /Use USB ID Scanner/);
});

test('Commander Permissions-Policy enables serial=(self) and usb=(self)', () => {
  const nextCfg = read('next.config.js');
  assert.match(nextCfg, /serial=\(self\)/);
  assert.match(nextCfg, /usb=\(self\)/);
});

test('E-Seek M280v2 FTDI profile defaults to 9600 baud, parses PDF417/MagStripe, and diagnoses wrong baud', () => {
  const info = describeSerialPort({ getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }) });
  assert.equal(info.known, true);
  assert.equal(info.defaultBaudRate, DEFAULT_BAUD_RATE);
  assert.equal(DEFAULT_BAUD_RATE, 9600);

  const frames = [];
  const acc = createScanStreamAccumulator({ onFrame: (f) => frames.push(f), idleMs: 50 });
  acc.push('\x02@\n\x1e\rANSI 636014080001DL00410099');
  acc.push('DLDAQDL987654\nDCSVARGAS\nDACELENA\nDBB09121989\nDAJNV\r\x03');
  assert.equal(frames.length, 1);

  const pdf = parseAamva(frames[0]);
  assert.equal(pdf.ok, true);
  assert.equal(pdf.fields.first_name, 'Elena');
  assert.equal(pdf.fields.last_name, 'Vargas');
  assert.equal(pdf.fields.id_number, 'DL987654');
  assert.equal(pdf.fields.id_state, 'NV');

  const swipe = '%NVLAS VEGAS^VARGAS$ELENA^777 STRIP BLVD?;636049987654=300919890912?';
  assert.equal(looksLikeAamva(swipe), true);
  const mag = parseAamva(swipe);
  assert.equal(mag.ok, true);
  assert.equal(mag.fields.first_name, 'Elena');
  assert.equal(mag.fields.address_city, 'Las Vegas');

  const card = '%B4111111111111111^VARGAS/ELENA^29051010000000?;4111111111111111=2905101123456?';
  assert.equal(looksLikeAamva(card), false);
  assert.equal(parseAamva(card).ok, false);

  const garbled = diagnoseRawScanPayload('\x00\x01\x02\x03\x04\x05\x06\x07\x08\x0f\x11\x12');
  assert.equal(garbled.likelyBaudMismatch, true);
  assert.match(garbled.suggestion, /Baud Rate/i);

  acc.dispose();
});

test('Shared serial session routes payloads to highest priority subscriber and reuses open port without conflict', async () => {
  let controller;
  let openCalls = 0;
  const mockPort = {
    getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
    open: async () => {
      openCalls += 1;
      mockPort.readable = new ReadableStream({
        start(c) { controller = c; },
      });
    },
    close: async () => { mockPort.readable = null; },
    readable: null,
  };
  const mockSerial = {
    requestPort: async () => mockPort,
    getPorts: async () => [mockPort],
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const shared = createSharedSerialSession({ serial: mockSerial, idleMs: 25 });
  const pagePayloads = [];
  const modalPayloads = [];

  const unsubPage = shared.subscribe({ priority: 1, onPayload: (p) => pagePayloads.push(p) });
  const conn = await shared.connect({ baudRate: 9600 });
  assert.equal(conn.ok, true);
  assert.equal(openCalls, 1);

  const unsubModal = shared.subscribe({ priority: 10, onPayload: (p) => modalPayloads.push(p) });
  const reused = await shared.reconnectAuthorized({ baudRate: 9600 });
  assert.equal(reused.ok, true);
  assert.equal(reused.reused, true);
  assert.equal(openCalls, 1);

  const enc = new TextEncoder();
  controller.enqueue(enc.encode('\x02@\n\x1e\rANSI 636014080001DL00410099DLDAQD1\nDCSDOE\nDACJANE\r\x03'));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(modalPayloads.length, 1);
  assert.equal(pagePayloads.length, 0);

  unsubModal();
  controller.enqueue(enc.encode('\x02@\n\x1e\rANSI 636014080001DL00410099DLDAQD2\nDCSSMITH\nDACJOHN\r\x03'));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(pagePayloads.length, 1);

  unsubPage();
  await shared.dispose();
});
