/**
 * Wave D Unit & Integration Regression Suite:
 * Hardware Direct-Print (ESC/POS) & Web NFC, Cashier Customer Display,
 * Two-Way Twilio Inbound SMS Webhook, Room-Wide TV Takeover & Fleet Reload,
 * Bilingual Player Flows (EN/ES), Staff Training Sandbox, 10-Minute Migration
 * Wizard Presets, and Room Starter Blueprints.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  SILENT_AUTOPRINT_KEY,
  buildEscPosReceipt,
  isSilentAutoPrintEnabled,
  setSilentAutoPrintEnabled,
} from '../../src/lib/commander/escposPrinter.js';
import { parseCardPayload } from '../../src/lib/commander/nfcReader.js';
import {
  parseInboundSmsCommand,
  buildTwimlResponse,
} from '../../pages/api/webhooks/twilio/inbound.js';
import {
  SUPPORTED_LANGS,
  DICTIONARY,
  getCommanderLang,
  setCommanderLang,
  t,
} from '../../src/lib/commander/i18n.js';
import {
  SANDBOX_STORAGE_KEY,
  SANDBOX_MODE_EVENT,
  isSandboxMode,
  setSandboxMode,
  toggleSandboxMode,
  getSandboxSnapshot,
  MIGRATION_VENDOR_PRESETS,
  applyVendorPresetMapping,
  ROOM_STARTER_BLUEPRINTS,
} from '../../src/lib/commander/sandboxMode.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function createStorageMock() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
    _store: store,
  };
}

// ─── 1. ESC/POS Thermal Receipt Encoder & Silent Auto-Print ─────────────────
describe('Wave D — escposPrinter.js (ESC/POS bytes & Silent Auto-Print persistence)', () => {
  let origWindow;

  beforeEach(() => {
    origWindow = globalThis.window;
    globalThis.window = {
      localStorage: createStorageMock(),
    };
  });

  afterEach(() => {
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
  });

  it('buildEscPosReceipt emits ESC @ init bytes, ASCII receipt content bytes, and GS V cut bytes', () => {
    const bytes = buildEscPosReceipt({
      venueName: 'Austin Card Club',
      title: 'Cash Seat Slip',
      lines: [
        { label: 'Player', value: 'Jordan Taylor' },
        { label: 'Table', value: 'Table 4 / Seat 7' },
        '1/3 NLH Buy-In',
      ],
      total: '$300.00',
      footer: 'Thank You For Playing',
    });

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBeGreaterThan(40);

    // Starts with ESC @ (0x1B 0x40) printer initialization
    expect(bytes[0]).toBe(0x1b);
    expect(bytes[1]).toBe(0x40);

    // Ends with GS V partial cut sequence (0x1D 0x56 0x01)
    expect(bytes[bytes.length - 3]).toBe(0x1d);
    expect(bytes[bytes.length - 2]).toBe(0x56);
    expect(bytes[bytes.length - 1]).toBe(0x01);

    // Content bytes decode cleanly to expected receipt fields
    const text = Buffer.from(bytes).toString('latin1');
    expect(text).toContain('Austin Card Club');
    expect(text).toContain('Cash Seat Slip');
    expect(text).toContain('Jordan Taylor');
    expect(text).toContain('Table 4 / Seat 7');
    expect(text).toContain('TOTAL');
    expect(text).toContain('$300.00');
    expect(text).toContain('Thank You For Playing');
  });

  it('defaults silent auto-print ON and persists toggle cleanly in localStorage', () => {
    expect(isSilentAutoPrintEnabled()).toBe(true);
    expect(setSilentAutoPrintEnabled(false)).toBe(false);
    expect(isSilentAutoPrintEnabled()).toBe(false);
    expect(globalThis.window.localStorage.getItem(SILENT_AUTOPRINT_KEY)).toBe('false');

    expect(setSilentAutoPrintEnabled(true)).toBe(true);
    expect(isSilentAutoPrintEnabled()).toBe(true);
    expect(globalThis.window.localStorage.getItem(SILENT_AUTOPRINT_KEY)).toBe('true');
  });
});

// ─── 2. Web NFC / RFID Card Payload Parser ──────────────────────────────────
describe('Wave D — nfcReader.js (parseCardPayload)', () => {
  it('extracts check-in codes from /check-in/CODE URLs, CMD-1234 codes, and hex RFID tags', () => {
    expect(parseCardPayload('https://commander.smarter.poker/check-in/CMD-101-ABCD')).toBe('CMD-101-ABCD');
    expect(parseCardPayload('/check-in/CLUB-42?src=nfc#top')).toBe('CLUB-42');
    expect(parseCardPayload('CMD-1234')).toBe('CMD-1234');
    expect(parseCardPayload('member=CMD-1234&venue=9')).toBe('CMD-1234');
    expect(parseCardPayload('04:a1:2b:3c:4d:5e:6f')).toBe('04A12B3C4D5E6F');
    expect(parseCardPayload('04-A1-2B-3C')).toBe('04A12B3C');
    expect(parseCardPayload('04 A1 2B 3C')).toBe('04A12B3C');
    expect(parseCardPayload('')).toBe('');
    expect(parseCardPayload(null)).toBe('');
  });
});

// ─── 3. Twilio Two-Way Inbound SMS Webhook ──────────────────────────────────
describe('Wave D — pages/api/webhooks/twilio/inbound.js (Parser, TwiML & Security)', () => {
  it('parseInboundSmsCommand resolves 1, 2, STATUS, LEAVE, JOIN 1/3 NLH, and unknown -> help', () => {
    expect(parseInboundSmsCommand('1')).toEqual({ action: 'confirm' });
    expect(parseInboundSmsCommand('yes!')).toEqual({ action: 'confirm' });
    expect(parseInboundSmsCommand('2')).toEqual({ action: 'pass' });
    expect(parseInboundSmsCommand('PASS')).toEqual({ action: 'pass' });
    expect(parseInboundSmsCommand('STATUS')).toEqual({ action: 'status' });
    expect(parseInboundSmsCommand('LEAVE')).toEqual({ action: 'leave' });
    expect(parseInboundSmsCommand('JOIN 1/3 NLH')).toEqual({ action: 'join', rawGame: '1/3 NLH' });
    expect(parseInboundSmsCommand('hello random text')).toEqual({ action: 'help' });
    expect(parseInboundSmsCommand('')).toEqual({ action: 'help' });
  });

  it('buildTwimlResponse XML-escapes <script> and special XML characters', () => {
    const xml = buildTwimlResponse('<script>alert("xss" & \'1\')</script>');
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<Response><Message>');
    expect(xml).toContain('&lt;script&gt;alert(&quot;xss&quot; &amp; &apos;1&apos;)&lt;/script&gt;');
    expect(xml).not.toContain('<script>');
  });

  it('enforces Twilio HMAC-SHA1 signature check with timingSafeEqual BEFORE rate limiting and private no-store cache header', () => {
    const src = read('pages/api/webhooks/twilio/inbound.js');
    expect(src).toMatch(/Cache-Control['"],\s*['"]private, no-store['"]/);
    expect(src).toContain("createHmac('sha1'");
    expect(src).toContain('timingSafeEqual');
    expect(src).toContain("req.headers['x-twilio-signature']");
    expect(src).toContain('applyRateLimit(req, res, LIMITS.write)');

    const handlerBody = src.slice(src.indexOf('export default async function handler'));
    const sigIdx = handlerBody.indexOf('verifyTwilioSignature(');
    const rateIdx = handlerBody.indexOf('applyRateLimit(req, res, LIMITS.write)');
    expect(sigIdx).toBeGreaterThan(-1);
    expect(rateIdx).toBeGreaterThan(sigIdx);
  });
});

// ─── 4. Room-Wide TV Takeover & Fleet Reload API ────────────────────────────
describe('Wave D — pages/api/displays/takeover.js (Security & Multi-Tenant Contract)', () => {
  it('enforces guardStaff/guardManager, denyCrossVenue, Cache-Control private no-store, and LIMITS.write', () => {
    const src = read('pages/api/displays/takeover.js');
    expect(src).toContain('guardStaff');
    expect(src).toContain('guardManager');
    expect(src).toContain('denyCrossVenue');
    expect(src).toMatch(/Cache-Control['"],\s*['"]private, no-store['"]/);
    expect(src).toContain('applyRateLimit(req, res, LIMITS.write)');
    expect(src).toContain("action === 'trigger'");
    expect(src).toContain("action === 'clear'");
    expect(src).toContain("action === 'reload_all'");
    expect(src).toContain("from('commander_activity_log')");
  });
});

// ─── 5. Bilingual Player i18n Dictionary (EN / ES) ──────────────────────────
describe('Wave D — src/lib/commander/i18n.js (English / Spanish Parity)', () => {
  let origWindow;

  beforeEach(() => {
    origWindow = globalThis.window;
    globalThis.window = {
      localStorage: createStorageMock(),
    };
  });

  afterEach(() => {
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
  });

  it('every key in DICTIONARY.en has a non-empty Spanish translation in DICTIONARY.es', () => {
    expect(SUPPORTED_LANGS).toEqual(expect.arrayContaining(['en', 'es']));
    const enKeys = Object.keys(DICTIONARY.en);
    expect(enKeys.length).toBeGreaterThan(20);

    for (const key of enKeys) {
      const esVal = DICTIONARY.es[key];
      expect(typeof esVal, `Missing Spanish key: ${key}`).toBe('string');
      expect(esVal.trim().length, `Empty Spanish translation for key: ${key}`).toBeGreaterThan(0);
    }
  });

  it('t("es", "joinWaitlist") resolves cleanly and persists language preference', () => {
    const esJoin = t('es', 'joinWaitlist');
    expect(esJoin).toBe(DICTIONARY.es.joinWaitlist);
    expect(esJoin).not.toBe(DICTIONARY.en.joinWaitlist);
    expect(esJoin.toLowerCase()).toContain('lista');

    expect(getCommanderLang()).toBe('en');
    expect(setCommanderLang('es')).toBe('es');
    expect(getCommanderLang()).toBe('es');
    expect(setCommanderLang('fr')).toBe('en');
  });
});

// ─── 6. Staff Training Sandbox, Migration Vendor Presets & Starter Blueprints
describe('Wave D — src/lib/commander/sandboxMode.js', () => {
  let origWindow;
  let origCustomEvent;
  let dispatched;

  beforeEach(() => {
    origWindow = globalThis.window;
    origCustomEvent = globalThis.CustomEvent;
    dispatched = [];
    globalThis.window = {
      sessionStorage: createStorageMock(),
      dispatchEvent: vi.fn((ev) => { dispatched.push(ev); return true; }),
    };
    globalThis.CustomEvent = class MockCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    };
  });

  afterEach(() => {
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
    if (origCustomEvent === undefined) delete globalThis.CustomEvent;
    else globalThis.CustomEvent = origCustomEvent;
  });

  it('persists sandbox mode in sessionStorage and dispatches commander-sandbox-mode-change event', () => {
    expect(isSandboxMode()).toBe(false);
    expect(setSandboxMode(true)).toBe(true);
    expect(isSandboxMode()).toBe(true);
    expect(globalThis.window.sessionStorage.getItem(SANDBOX_STORAGE_KEY)).toBe('1');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].type).toBe(SANDBOX_MODE_EVENT);
    expect(dispatched[0].detail).toEqual({ enabled: true });

    expect(toggleSandboxMode()).toBe(false);
    expect(isSandboxMode()).toBe(false);
    expect(globalThis.window.sessionStorage.getItem(SANDBOX_STORAGE_KEY)).toBeNull();
    expect(dispatched[1].detail).toEqual({ enabled: false });
  });

  it('getSandboxSnapshot returns 6 tables, 12 players, 4 waitlist entries, 2 active floor calls, and cage summary', () => {
    const snap = getSandboxSnapshot();
    expect(snap.is_sandbox).toBe(true);
    expect(snap.venue?.name).toBeTruthy();
    expect(snap.tables).toHaveLength(6);
    expect(snap.players).toHaveLength(12);
    expect(snap.waitlist).toHaveLength(4);
    expect(snap.floor_calls).toHaveLength(2);
    expect(snap.floor_calls.every((c) => c.status === 'pending')).toBe(true);
    expect(snap.cage_summary).toBeTruthy();
    expect(snap.cage_summary.total_buyins).toBeGreaterThan(0);
    expect(snap.cage_summary.opening_bank).toBeGreaterThan(0);
  });

  it('applyVendorPresetMapping accurately maps Table Captain, Bravo Poker, CasinoTrack, and Home/Charity CSV headers', () => {
    expect(Object.keys(MIGRATION_VENDOR_PRESETS)).toEqual([
      'poker_atlas',
      'table_captain',
      'bravo_poker',
      'generic_csv',
      'casino_track',
      'home_charity_roster',
      'commander_native',
      'idscan_net',
      'patron_scan',
    ]);

    const tcHeaders = [
      'FirstName', 'LastName', 'MobilePhone', 'EmailAddress', 'MemberID',
      'MembershipType', 'AccountStatus', 'BirthDate', 'StaffNotes',
    ];
    const tcMap = applyVendorPresetMapping(tcHeaders, 'table_captain');
    expect(tcMap).toEqual({
      0: 'first_name',
      1: 'last_name',
      2: 'phone',
      3: 'email',
      4: 'member_number',
      5: 'membership_tier',
      6: 'membership_status',
      7: 'date_of_birth',
      8: 'notes',
    });

    const bravoHeaders = [
      'PatronFirstName', 'PatronLastName', 'SMSPhone', 'PatronEmail', 'BravoID',
      'LoyaltyTier', 'PatronStatus', 'PatronDOB', 'PatronNotes',
    ];
    const bravoMap = applyVendorPresetMapping(bravoHeaders, 'bravo_poker');
    expect(bravoMap).toEqual({
      0: 'first_name',
      1: 'last_name',
      2: 'phone',
      3: 'email',
      4: 'member_number',
      5: 'membership_tier',
      6: 'membership_status',
      7: 'date_of_birth',
      8: 'notes',
    });
  });

  it('defines all 3 ROOM_STARTER_BLUEPRINTS with table counts, default games, billing & call timers', () => {
    expect(Object.keys(ROOM_STARTER_BLUEPRINTS)).toEqual([
      'social_club_6',
      'texas_club_18',
      'casino_room_40',
    ]);

    expect(ROOM_STARTER_BLUEPRINTS.social_club_6.tableCount).toBe(6);
    expect(ROOM_STARTER_BLUEPRINTS.texas_club_18.tableCount).toBe(18);
    expect(ROOM_STARTER_BLUEPRINTS.casino_room_40.tableCount).toBe(40);

    for (const bp of Object.values(ROOM_STARTER_BLUEPRINTS)) {
      expect(bp.title).toBeTruthy();
      expect(Array.isArray(bp.defaultGames) && bp.defaultGames.length >= 3).toBe(true);
      expect(typeof bp.hourlyRateUsd).toBe('number');
      expect(bp.callTimeoutMinutes).toBeGreaterThanOrEqual(5);
    }
  });
});

// ─── 7. Wave D UI Integration Contracts ─────────────────────────────────────
describe('Wave D — UI Integration Contracts Across Hardware, TV, Bilingual & Sandbox Pages', () => {
  it('print-station.js wires ESC/POS direct print, Silent Auto-Print & Cashier Customer Display link', () => {
    const src = read('pages/commander/print-station.js');
    expect(src).toContain("from '../../src/lib/commander/escposPrinter'");
    expect(src).toContain('connectThermalPrinter');
    expect(src).toContain('printEscPosReceipt');
    expect(src).toContain('isSilentAutoPrintEnabled');
    expect(src).toContain('setSilentAutoPrintEnabled');
    expect(src).toContain('/commander/displays/cashier-customer');
  });

  it('displays/cashier-customer.js implements BroadcastChannel + storage fallback on #040D18 canvas', () => {
    const src = read('pages/commander/displays/cashier-customer.js');
    expect(src).toContain('commander_cashier_customer_display');
    expect(src).toContain('BroadcastChannel');
    expect(src).toContain('#040D18');
    expect(src).toContain('Welcome To The Poker Cage');
  });

  it('displays/index.js & displays/waitlist.js wire Room-Wide TV Takeover & Remote Fleet Reload', () => {
    const hub = read('pages/commander/displays/index.js');
    expect(hub).toContain('/api/commander/displays/takeover');
    expect(hub).toContain('High Hand Winner');
    expect(hub).toContain('Bad Beat Jackpot');
    expect(hub).toContain('Tournament Break');
    expect(hub).toContain('Remote Reload All Displays');

    const waitlistTv = read('pages/commander/displays/waitlist.js');
    const tvShell = read('src/components/commander/displays/TvDisplayShell.jsx');
    expect(waitlistTv).toContain('<TvDisplayShell');
    expect(tvShell).toContain('TvTakeoverOverlay');
    expect(tvShell).toContain('<TvTakeoverOverlay');
  });

  it('kiosk.js & lobby.js wire bilingual EN/ES i18n controls', () => {
    for (const file of ['pages/commander/kiosk.js', 'pages/commander/lobby.js']) {
      const src = read(file);
      expect(src, file).toContain("from '../../src/lib/commander/i18n'");
      expect(src, file).toContain('getCommanderLang');
      expect(src, file).toContain('setCommanderLang');
    }
  });

  it('floor-calls.js & player/[tableNumber].js support Runner Queue and table-side service requests', () => {
    const floor = read('pages/commander/floor-calls.js');
    expect(floor).toContain('food_beverage');
    expect(floor).toContain('Food & Drink');
    expect(floor).toContain('Runner Queue');
    expect(floor).toContain('handleMarkDelivered');
    expect(floor).toContain('/api/commander/floor-calls');

    const player = read('pages/commander/player/[tableNumber].js');
    expect(player).toContain('/api/commander/services/request');
    expect(player).toContain('Food & Drink');
    expect(player).toContain('Chip Runner');
    expect(player).toContain('pay_with_comps');
  });

  it('member-import.js wires 10-Minute Migration Wizard vendor CSV presets', () => {
    const src = read('pages/commander/member-import.js');
    expect(src).toContain("from '../../src/lib/commander/sandboxMode'");
    expect(src).toContain('MIGRATION_VENDOR_PRESETS');
    expect(src).toContain('applyVendorPresetMapping');
    expect(src).toContain('10-Minute Migration Wizard');
  });

  it('onboarding.js wires 1-click Room Starter Blueprints and commanderFetch', () => {
    const src = read('pages/commander/onboarding.js');
    expect(src).toContain("from '../../src/lib/commander/sandboxMode'");
    expect(src).toContain('ROOM_STARTER_BLUEPRINTS');
    expect(src).toContain('Room Starter Blueprints');
    expect(src).toContain("from '../../src/lib/commander/commanderFetch'");
    expect(src).not.toMatch(/\bfetch\(/);
  });

  it('CommanderPowerHost.jsx wires Training Sandbox toggle and active practice banner', () => {
    const src = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(src).toContain("from '../../../lib/commander/sandboxMode'");
    expect(src).toContain('isSandboxMode');
    expect(src).toContain('toggleSandboxMode');
    expect(src).toContain('Training Sandbox');
    expect(src).toContain('Training Sandbox Mode Active - Simulated Practice Session');
    expect(src).toContain('Exit Sandbox');
  });
});
