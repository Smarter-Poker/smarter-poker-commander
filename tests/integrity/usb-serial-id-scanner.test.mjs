/**
 * USB SERIAL ID SCANNER + SCAN ID STACKING CONTRACT
 *
 * Pins the end-to-end Club Commander hardware ID scanner integration:
 *  - AddMemberModal wires Web Serial (E-Seek M280v2 / FTDI / USB-COM readers)
 *    side by side with keyboard-wedge HID readers, built on Satin primitives.
 *  - next.config.js allows serial=(self) and usb=(self) in Permissions-Policy.
 *  - IdCaptureModal paints above SatinDialog scrims (99999) and global headers.
 *  - E-Seek M280v2 (VID 0x0403 / PID 0x6001, 9600 8N1) streams chunked AAMVA
 *    PDF417 and MagStripe records cleanly while rejecting payment cards.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  describeSerialPort,
  createScanStreamAccumulator,
  DEFAULT_BAUD_RATE,
} from '../../vendor/commander-shared/src/lib/idscan/serialScanner.mjs';
import { parseAamva, looksLikeAamva } from '../../vendor/commander-shared/src/lib/idscan/aamva.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('AddMemberModal wires Web Serial scanner connection and Satin controls with zero emoji', () => {
  const modal = read('src/components/commander/members/AddMemberModal.jsx');
  assert.match(modal, /@smarter-poker\/commander-shared\/lib\/idscan\/serialScanner\.mjs/);
  assert.match(modal, /createSerialScanner/);
  assert.match(modal, /Connect USB Scanner/);
  assert.match(modal, /Disconnect/);
  assert.match(modal, /USB Scanner Baud Rate/);
  assert.match(modal, /wedgeRef\.current\.value = ''/);
  assert.match(modal, /onBlur=\{\(\) => \{ if \(wedgeRef\.current\) wedgeRef\.current\.value = ''; \}\}/);
  assert.doesNotMatch(modal, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u);
});

test('IdCaptureModal paints above SatinDialog scrims (99999) and global headers', () => {
  const capture = read('vendor/commander-shared/src/components/commander/members/IdCaptureModal.jsx');
  assert.match(capture, /zIndex:\s*100000/);
});

test('Commander Permissions-Policy enables serial=(self) and usb=(self)', () => {
  const nextCfg = read('next.config.js');
  assert.match(nextCfg, /serial=\(self\)/);
  assert.match(nextCfg, /usb=\(self\)/);
});

test('E-Seek M280v2 FTDI profile defaults to 9600 baud and parses chunked PDF417 & MagStripe scans', () => {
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
  acc.dispose();
});
