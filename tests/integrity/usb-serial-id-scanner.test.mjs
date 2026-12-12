/**
 * USB SERIAL + M280 WEBUSB FLATBED ID SCANNER + SCAN ID STACKING CONTRACT
 *
 * Pins the end-to-end Club Commander hardware ID scanner integration:
 *  - AddMemberModal and MembersPage share ONE tab-wide Web Serial session
 *    (`getSharedSerialScanner`) and ONE tab-wide WebUSB M280 flatbed session
 *    (`getSharedFlatbedScanner`) with priority routing so opening/closing
 *    Add Member never drops the hardware or hits "Port Is Busy".
 *  - M280/M280v2 flatbed driver (0x28A6:0x0282 / 0x0280) decodes 20-byte
 *    calibration packets, 16-bit status/physical-button words, and 1024x768
 *    big-endian RGB565 frames locally with zero companion software.
 *  - IdCaptureModal paints above SatinDialog scrims (99999) and global headers,
 *    and offers a 1-click "Use USB ID Scanner" fallback when no camera exists.
 *  - next.config.js allows serial=(self) and usb=(self) in Permissions-Policy.
 *  - E-Seek M280v2 FTDI profile defaults to 9600 8N1, recognizes NR0..NR3
 *    no-read codes, supports TXPING ACK test, and rejects payment cards.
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
import {
  M280_USB_VENDOR_ID,
  describeFlatbedDevice,
  parseM280Status,
  parseM280ImageInfo,
  decodeM280PixelsToRgba,
} from '../../vendor/commander-shared/src/lib/idscan/m280Flatbed.mjs';
import { parseAamva, looksLikeAamva } from '../../vendor/commander-shared/src/lib/idscan/aamva.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('AddMemberModal wires WebUSB M280 flatbed, shared Web Serial session, baud toggle, and zero emoji', () => {
  const modal = read('src/components/commander/members/AddMemberModal.jsx');
  assert.match(modal, /@smarter-poker\/commander-shared\/lib\/idscan\/serialScanner\.mjs/);
  assert.match(modal, /@smarter-poker\/commander-shared\/lib\/idscan\/m280Flatbed\.mjs/);
  assert.match(modal, /getSharedSerialScanner/);
  assert.match(modal, /getSharedFlatbedScanner/);
  assert.match(modal, /decodeM280FlatbedFrame/);
  assert.match(modal, /Connect M280 Flatbed Glass/);
  assert.match(modal, /Scan ID On Flatbed/);
  assert.match(modal, /Test Slot Reader/);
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

test('MembersPage wires shared Web Serial + WebUSB flatbed toolbar controls and zero emoji', () => {
  const page = read('pages/commander/members.js');
  assert.match(page, /getSharedSerialScanner/);
  assert.match(page, /getSharedFlatbedScanner/);
  assert.match(page, /decodeM280FlatbedFrame/);
  assert.match(page, /Scan Flatbed/);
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

test('M280v2 WebUSB flatbed protocol decodes real calibration bytes, button status, and RGB565 pixels', () => {
  const dev = describeFlatbedDevice({ vendorId: M280_USB_VENDOR_ID, productId: 0x0282 });
  assert.equal(dev.label, 'E-Seek M280v2 Flatbed');
  assert.equal(dev.known, true);

  const cal = parseM280ImageInfo(Uint8Array.from(Buffer.from('00310069037c0234018e0000017c011000000000', 'hex')));
  assert.equal(cal.datumX, 49);
  assert.equal(cal.datumY, 105);
  assert.equal(cal.cropWidth, 892);
  assert.equal(cal.cropHeight, 564);
  assert.equal(cal.rgbFormat, 1);
  assert.equal(cal.dpi, 272);

  const pressed = parseM280Status(new Uint8Array([0x19, 0x00]));
  assert.equal(pressed.cameraInitialized, true);
  assert.equal(pressed.captureButtonPressed, true);

  const rgba = decodeM280PixelsToRgba(new Uint8Array([0xF8, 0x00, 0x07, 0xE0]), 2, 1, 1);
  assert.deepEqual(Array.from(rgba), [255, 0, 0, 255, 0, 255, 0, 255]);
});

test('E-Seek M280v2 FTDI profile defaults to 9600 baud, parses PDF417/MagStripe, and diagnoses NR0 + wrong baud', () => {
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

  const noRead = diagnoseRawScanPayload('NR0');
  assert.equal(noRead.isNoRead, true);
  assert.match(noRead.suggestion, /Barcode Slot Could Not Read/i);

  const garbled = diagnoseRawScanPayload('\u00f8\u0080\u00fe\u00fc\u00e0\u00ff\u0081\u0099\u00aa\u00bb\u00cc\u00dd');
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
