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
  buildEnhancedFlatbedCanvas,
  mergeFlatbedFaceResults,
} from '../../vendor/commander-shared/src/lib/idscan/m280Flatbed.mjs';
import { parseAamva, looksLikeAamva } from '../../vendor/commander-shared/src/lib/idscan/aamva.mjs';
import {
  hasPdf417Fallback,
  resetPdf417ForTests,
} from '../../vendor/commander-shared/src/lib/idscan/pdf417.mjs';
import {
  hasFaceReader,
  parseLicenceFace,
  resetFaceReaderForTests,
} from '../../vendor/commander-shared/src/lib/idscan/licenceFace.mjs';
import {
  installPdf417Fallback,
  resetPdf417FallbackRegistrationForTests,
} from '../../src/lib/idscan/registerPdf417Fallback.js';
import {
  installFaceReader,
  releaseFaceReader,
  resetFaceReaderRegistrationForTests,
} from '../../src/lib/idscan/registerFaceReader.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('AddMemberModal wires WebUSB M280 flatbed, shared Web Serial session, baud toggle, and zero emoji', () => {
  const modal = read('src/components/commander/members/AddMemberModal.jsx');
  assert.match(modal, /@smarter-poker\/commander-shared\/lib\/idscan\/serialScanner\.mjs/);
  assert.match(modal, /@smarter-poker\/commander-shared\/lib\/idscan\/m280Flatbed\.mjs/);
  assert.match(modal, /getSharedSerialScanner/);
  assert.match(modal, /getSharedFlatbedScanner/);
  assert.match(modal, /readFlatbedId/);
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
  assert.match(page, /readFlatbedId/);
  assert.match(read('src/lib/commander/flatbedIdScan.js'), /decodeM280FlatbedFrame/);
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

test('registerPdf417Fallback wraps createZxingPdf417Decoder inside an async lazy loader (iPad regression guard)', () => {
  const reg = read('src/lib/idscan/registerPdf417Fallback.js');
  assert.match(reg, /registerPdf417Fallback\(\s*async \(\) => createZxingPdf417Decoder\(/);
  assert.match(reg, /\{\s*lazy:\s*true\s*\}/);
  assert.match(reg, /export function resetPdf417FallbackRegistrationForTests\(/);

  // Runtime check: reset + re-install leaves fallback registered.
  resetPdf417ForTests();
  resetPdf417FallbackRegistrationForTests();
  assert.equal(hasPdf417Fallback(), false);
  installPdf417Fallback();
  assert.equal(hasPdf417Fallback(), true);
});

test('registerFaceReader uses automatic PSM 3, colon charset, per-call PSM switching, errorHandler, 15s timeout, and keeps lazy loader registered after release', async () => {
  const reg = read('src/lib/idscan/registerFaceReader.js');
  assert.match(reg, /tessedit_pageseg_mode:\s*'3'/);
  assert.match(reg, /LICENCE_CHARSET\s*=\s*"[^"]*:/);
  assert.match(reg, /ALLOWED_PSM\s*=\s*new Set\(\['3',\s*'4',\s*'6',\s*'11'\]\)/);
  assert.match(reg, /requestedPsm !== activePsm/);
  assert.match(reg, /errorHandler:\s*\(\) => \{\}/);
  assert.match(reg, /FACE_READER_TIMEOUT_MS\s*=\s*15000/);
  assert.match(reg, /withTimeout\(/);
  assert.match(reg, /if \(registered\)\s*\{\s*registerFaceReader\(createFaceReaderWorker,\s*\{\s*lazy:\s*true\s*\}\)/);

  // Runtime check: releasing worker must NOT permanently unregister faceLoader
  // so opening Scan ID a second time on the same iPad still has OCR available.
  resetFaceReaderForTests();
  resetFaceReaderRegistrationForTests();
  assert.equal(hasFaceReader(), false);
  installFaceReader();
  assert.equal(hasFaceReader(), true);
  await releaseFaceReader();
  assert.equal(hasFaceReader(), true);
});

test('M280 flatbed 2x grayscale multi-pass OCR + portrait-border AAMVA face parsing extracts all member fields', () => {
  assert.equal(typeof buildEnhancedFlatbedCanvas, 'function');
  const m280Src = read('vendor/commander-shared/src/lib/idscan/m280Flatbed.mjs');
  assert.match(m280Src, /flatbed-crop-2x/);
  assert.match(m280Src, /xRatio:\s*0\.28/);
  assert.match(m280Src, /readLicenceFace\(rightZone2x,\s*\{\s*psm:\s*'6'\s*\}\)/);
  assert.match(m280Src, /readLicenceFace\(fullEnhanced \|\| baseCanvas,\s*\{\s*psm:\s*'3'\s*\}\)/);

  const modal = read('src/components/commander/members/AddMemberModal.jsx');
  assert.match(modal, /flatbedDecoding/);
  assert.match(modal, /Reading ID\.\.\./);

  const passRight = parseLicenceFace(
    'ILLINOIS DRIVER\'S LICENSE\n— 3 DOB: 08/15/1985\n| 1 SMITH |\n~~ 2 DANIEL JAMES\n~. 8 742 EVERGREEN TER\n\\ SPRINGFIELD, IL 62701',
  );
  const passFull = parseLicenceFace(
    'ILLINOIS\n4d DLN: S530-1658-5227\n3 DOB: 08/15/1985\n: 2 4b EXP: 08/1 5/2029 4a ISS: 08/15/2021',
  );
  const merged = mergeFlatbedFaceResults(passRight, passFull);
  assert.equal(merged.ok, true);
  assert.equal(merged.fields.first_name, 'Daniel');
  assert.equal(merged.fields.last_name, 'Smith');
  assert.equal(merged.fields.date_of_birth, '1985-08-15');
  assert.equal(merged.fields.id_number, 'S530-1658-5227');
  assert.equal(merged.fields.id_expiry, '2029-08-15');
  assert.equal(merged.fields.id_state, 'IL');
  assert.equal(merged.fields.address_street, '742 Evergreen Ter');
  assert.equal(merged.fields.address_city, 'Springfield');
  assert.equal(merged.fields.address_zip, '62701');
});

test('AddMemberModal holds ID images in ref only, uploads to Club DB endpoint, and wipes on close/unmount/post-upload', () => {
  const modal = read('src/components/commander/members/AddMemberModal.jsx');
  // The flatbed pixels and their encoding have one owner (2026-12-22).
  const flatbedReader = read('src/lib/commander/flatbedIdScan.js');
  assert.match(modal, /readFlatbedId/);
  assert.match(flatbedReader, /encodeEphemeralIdCanvas/);
  assert.match(flatbedReader, /new Uint8ClampedArray\(frame\.rgba\)/);
  assert.match(flatbedReader, /finally \{\s*if \(rgba\) \{\s*try \{ rgba\.fill\(0\)/);
  assert.doesNotMatch(flatbedReader, /\b(sessionStorage|localStorage|indexedDB|console)\b/);
  assert.match(modal, /onReleaseFaceReader=\{releaseFaceReader\}/);
  assert.match(modal, /const pendingIdImagesRef = useRef\(null\)/);
  assert.match(modal, /\/api\/commander\/members\/\$\{encodeURIComponent\([^)]+\)\}\/id-images/);
  assert.match(modal, /ID Images Ready \(Club Database Only - Never Saved To Device\)/);
  // Wipes on Clear, unmount, resetAndClose, and successful post-upload (retained in memory only for Retry ID Image Upload on failure).
  assert.match(modal, /clearPendingIdImages/);
  assert.match(modal, /return \(\) => \{[\s\S]*?pendingIdImagesRef\.current = null;[\s\S]*?\};/);
  assert.match(modal, /if \(imgRes\.ok && imgJson\?\.success\)[\s\S]*?pendingIdImagesRef\.current = null;/);
  // Never writes ID images to browser persistent storage or caches.
  assert.doesNotMatch(modal, /\bsessionStorage\b/);
  assert.doesNotMatch(modal, /\bindexedDB\b/);
  assert.doesNotMatch(modal, /\bcaches\./);
  assert.doesNotMatch(modal, /localStorage\.setItem\([^)]*(?:idImage|pendingId|front|back)/i);
  // SatinDialog owns Escape and focus-trap pausing during IdCaptureModal (no redundant document Escape listener).
  assert.match(modal, /disableEscape=\{showIdCapture\}/);
  assert.match(modal, /pauseFocusTrap=\{showIdCapture\}/);
  assert.doesNotMatch(modal, /if\s*\(!isOpen \|\| showIdCapture\)\s*return undefined;/);
});

test('Member profile page gates Club ID Images behind CASHIER_VIEW_ROLES and renders canvas-only with zero downloads', () => {
  const profile = read('pages/commander/members/[id].js');
  assert.match(profile, /import '\.\.\/\.\.\/\.\.\/src\/lib\/idscan\/registerPdf417Fallback'/);
  assert.match(profile, /import '\.\.\/\.\.\/\.\.\/src\/lib\/idscan\/registerFaceReader'/);
  assert.match(profile, /releaseFaceReader/);
  assert.match(profile, /hasRole\(staffSession, CASHIER_VIEW_ROLES\)/);
  assert.match(profile, /Club ID Images/);
  assert.match(profile, /View ID Images/);
  assert.match(profile, /Hide ID Images/);
  assert.match(profile, /Scan \/ Update ID/);
  assert.match(profile, /createImageBitmap\(blob\)/);
  assert.match(profile, /bitmap\.close\(\)/);
  assert.match(profile, /<canvas ref=\{frontIdCanvasRef\}/);
  assert.match(profile, /<canvas ref=\{backIdCanvasRef\}/);
  assert.match(profile, /onReleaseFaceReader=\{releaseFaceReader\}/);
  assert.match(profile, /\/api\/commander\/members\/\$\{encodeURIComponent\([^)]+\)\}\/id-images/);
  assert.doesNotMatch(profile, /createObjectURL/);
  assert.doesNotMatch(profile, /\bdownload\s*=/);
  assert.doesNotMatch(profile, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u);
});
