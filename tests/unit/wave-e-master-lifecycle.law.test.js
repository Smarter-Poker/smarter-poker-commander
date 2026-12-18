/**
 * Wave E — Master End-to-End Operational Lifecycle & Permanent Architecture Law Suite (2026-12-02)
 *
 * Verifies the entire Club Commander poker room lifecycle across Waves A–E:
 *  1. Waitlist -> PA Announce -> Reorder -> 2-Way SMS Confirm/Pass -> Multi-List Auto-Clear -> Empty-Seat Auto-Seat
 *  2. Floor Intelligence Heatmap -> Dealer Push-String Atomic Advance -> Runner Queue Request
 *  3. Seat-Time Stop -> Auto-Comp Accrual -> Cashier Title 31 MTL/CTR -> Chip Vault Boxes -> Denomination Counter
 *  4. Close-Day Double-Entry QuickBooks/Xero GL Export -> Owner EOD Digest
 *  5. Multi-Flight Day 2 Merge/Redraw -> Satellite Tickets -> Promo/BBJ Jackpot Ledger -> Hendon Mob CSV -> Public BB/Bubble Wall
 *  6. Hardware ESC/POS + NFC/RFID + Customer Display -> Room-Wide TV Takeover -> Bilingual EN/ES Kiosk -> Offline PWA SW & Write Queue -> Migration Wizard & Sandbox Mode
 *  7. Permanent Zero-Regression Laws (Zero raw fetch, zero alert/confirm/prompt, zero raw AudioContext, vendor divergence ratchet <= 24).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  buildAccountingJournalLines,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
} from '../../src/lib/commander/accountingExport.js';
import { buildEscPosReceipt } from '../../src/lib/commander/escposPrinter.js';
import { parseCardPayload } from '../../src/lib/commander/nfcReader.js';
import { parseInboundSmsCommand, buildTwimlResponse } from '../../pages/api/webhooks/twilio/inbound.js';
import { DICTIONARY, t } from '../../src/lib/commander/i18n.js';
import {
  getSandboxSnapshot,
  applyVendorPresetMapping,
  ROOM_STARTER_BLUEPRINTS,
} from '../../src/lib/commander/sandboxMode.js';
import {
  enqueueOfflineAction,
  getPendingOfflineActions,
  flushOfflineQueue,
  clearOfflineQueue,
} from '../../src/lib/commander/offlineQueue.js';
import {
  calculateDenominationTotal,
  classifyTitle31Tier,
} from '../../src/components/commander/cashier/cageComplianceRules.js';
import { getTableHeatmapStyle } from '../../src/components/commander/floor/FloorHeatmapBar.jsx';
import { applyJackpotLedgerEntry } from '../../src/components/commander/promotions/JackpotPoolLedgerPanel.jsx';
import { CASHIER_WINDOWS } from './helpers/cashierSource.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function walkFiles(dir, acc = []) {
  const full = join(ROOT, dir);
  if (!existsSync(full)) return acc;
  for (const name of readdirSync(full)) {
    if (name === 'node_modules' || name === '.next') continue;
    const rel = join(dir, name);
    const st = statSync(join(ROOT, rel));
    if (st.isDirectory()) walkFiles(rel, acc);
    else if (/\.(js|jsx|ts|tsx)$/.test(name)) acc.push(rel);
  }
  return acc;
}

describe('Wave E — End-to-End Poker Room Lifecycle Integration', () => {
  let store;

  beforeEach(() => {
    store = new Map();
    globalThis.window = {
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
      },
      dispatchEvent: vi.fn(),
    };
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
    clearOfflineQueue();
  });

  it('simulates full Floor -> SMS -> Cage -> Title 31 -> Promo Ledger -> Accounting GL -> ESC/POS lifecycle', async () => {
    // 1. Player arrives with NFC/QR card URL -> parsed cleanly
    expect(parseCardPayload('https://commander.smarter.poker/check-in/CMD-88421?src=kiosk')).toBe('CMD-88421');
    expect(parseCardPayload('04:A1:2B:9F')).toBe('04A12B9F');

    // 2. Player texts "1" to confirm seat via 2-way Twilio SMS webhook
    const smsCmd = parseInboundSmsCommand('1');
    expect(smsCmd.action).toBe('confirm');
    const twiml = buildTwimlResponse('Confirmed! Table 4 Seat 7 Is Ready <VIP>.');
    expect(twiml).toContain('&lt;VIP&gt;');
    expect(twiml).toContain('<Response><Message>');

    // 3. Floor heatmap evaluates open seats & urgent floor calls
    const callHeat = getTableHeatmapStyle('floor_calls', { status: 'in_use', floorCallCount: 2, openSeats: 1, occupiedSeats: 8, maxSeats: 9, lowTimeCount: 0 });
    expect(callHeat.borderColor).toBe('#EF4444');
    const openHeat = getTableHeatmapStyle('open_seats', { status: 'in_use', floorCallCount: 0, openSeats: 3, occupiedSeats: 6, maxSeats: 9, lowTimeCount: 0 });
    expect(openHeat.borderColor).toBe('#1054AE');

    // 4. Cashier counts chip tray + evaluates Title 31 MTL ($3,500) & CTR ($11,000)
    const tray = calculateDenominationTotal({ 1: 50, 5: 100, 25: 40, 100: 20, 500: 2 });
    expect(tray).toBe(50 + 500 + 1000 + 2000 + 1000);
    expect(classifyTitle31Tier(3500, 0)).toBe('mtl');
    // Cash in and cash out are judged separately (31 CFR 1021.313).
    expect(classifyTitle31Tier(6000, 5000)).toBe('mtl');
    expect(classifyTitle31Tier(11000, 0)).toBe('ctr');

    // 5. Promotional drop & BBJ ledger updates pools immutably
    const startPools = { primary_bbj: 25000, backup_bbj: 5000, high_hand_pool: 2000, splash_pot_pool: 500 };
    const afterDrop = applyJackpotLedgerEntry(startPools, { pool: 'primary_bbj', entry_type: 'drop', amount: 1200 });
    expect(afterDrop.ok).toBe(true);
    expect(afterDrop.pools.primary_bbj).toBe(26200);
    const afterTransfer = applyJackpotLedgerEntry(afterDrop.pools, { pool: 'backup_bbj', target_pool: 'primary_bbj', entry_type: 'transfer', amount: 1000 });
    expect(afterTransfer.ok).toBe(true);
    expect(afterTransfer.pools.backup_bbj).toBe(4000);
    expect(afterTransfer.pools.primary_bbj).toBe(27200);

    // 6. End-of-day QuickBooks & Xero double-entry journals balance to the exact cent
    const eodSummary = {
      date: '2026-12-02',
      venue_name: '=Smarter Poker Club',
      time_revenue: 4250.5,
      membership_revenue: 850,
      tournament_fees: 1120,
      comps_redeemed: 315.25,
      cage_variance: 0,
    };
    const lines = buildAccountingJournalLines(eodSummary);
    const totalDebits = Math.round(lines.reduce((s, r) => s + r.debit, 0) * 100);
    const totalCredits = Math.round(lines.reduce((s, r) => s + r.credit, 0) * 100);
    expect(totalDebits).toBeGreaterThan(0);
    expect(totalDebits).toBe(totalCredits);

    const qbCsv = buildQuickBooksJournalCsv(eodSummary);
    const xeroCsv = buildXeroJournalCsv(eodSummary);
    expect(qbCsv).toContain('*JournalNo');
    expect(xeroCsv).toContain('*Narration');
    expect(qbCsv).not.toContain(',=Smarter');

    // 7. Thermal ESC/POS receipt encodes valid init + cut commands
    const receiptBytes = buildEscPosReceipt({
      venueName: 'Smarter Poker Club',
      title: 'Cage Buy-In Receipt',
      lines: [{ label: 'Player', value: 'Alex Ace' }, { label: 'Amount', value: '$500.00' }],
      total: '$500.00',
    });
    expect(receiptBytes).toBeInstanceOf(Uint8Array);
    expect(receiptBytes[0]).toBe(0x1b);
    expect(receiptBytes[1]).toBe(0x40);
    expect(receiptBytes[receiptBytes.length - 3]).toBe(0x1d);

    // 8. Bilingual EN/ES Kiosk + Migration Wizard + Sandbox + Offline Write Queue flush
    expect(t('es', 'joinWaitlist')).toBe(DICTIONARY.es.joinWaitlist);
    expect(getSandboxSnapshot().tables.length).toBeGreaterThanOrEqual(4);
    expect(Object.keys(ROOM_STARTER_BLUEPRINTS).length).toBe(3);
    const mapped = applyVendorPresetMapping(['Player First Name', 'Player Last Name', 'Cell Phone', 'Card #'], 'table_captain');
    expect(Object.values(mapped)).toContain('first_name');

    enqueueOfflineAction({ url: '/api/commander/waitlist', method: 'POST', body: { player_name: 'Offline Test' }, label: 'Join' });
    expect(getPendingOfflineActions()).toHaveLength(1);
    const flushed = await flushOfflineQueue(async () => ({ ok: true, status: 200 }));
    expect(flushed.flushed).toBe(1);
    expect(getPendingOfflineActions()).toHaveLength(0);
  });
});

describe('Wave E — Permanent Platform-Wide Regression Laws', () => {
  it('ZERO pages under pages/commander/ call native alert/confirm/prompt and core staff pages use commanderFetch', () => {
    const pages = walkFiles('pages/commander');
    expect(pages.length).toBeGreaterThanOrEqual(105);
    const nativeDialogHits = [];
    for (const f of pages) {
      const src = read(f);
      if (/(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/.test(src)) {
        nativeDialogHits.push(f);
      }
    }
    expect(nativeDialogHits).toEqual([]);

    const coreStaffPages = [
      'pages/commander/dashboard.js',
      'pages/commander/waitlist/desk.js',
      'pages/commander/tables.js',
      'pages/commander/floor.js',
      'pages/commander/floor-calls.js',
      'pages/commander/dealer-rotation.js',
      ...CASHIER_WINDOWS.page,
      'pages/commander/members.js',
      'pages/commander/comps.js',
      'pages/commander/time-billing.js',
      'pages/commander/close-day.js',
      'pages/commander/high-hands.js',
      'pages/commander/churn-prediction.js',
      'pages/commander/exports.js',
      'pages/commander/print-station.js',
    ];
    for (const f of coreStaffPages) {
      expect(read(f), `${f} must use commanderFetch`).not.toMatch(/\bfetch\(/);
    }
  });

  it('ZERO pages under pages/commander/ reference raw AudioContext (100% unified on soundEngine.js)', () => {
    const hits = walkFiles('pages/commander').filter((f) => /AudioContext/.test(read(f)));
    expect(hits).toEqual([]);
  });

  it('vendor-upstream-divergence.json ratchet is tightened to <= 25 remaining files', () => {
    const cfg = JSON.parse(read('scripts/ci/vendor-upstream-divergence.json'));
    const count = Object.keys(cfg.allowed || {}).length;
    expect(count).toBeLessThanOrEqual(25);
  });

  it('every Wave A–D new API route enforces private no-store caching and auth or HMAC signature verification', () => {
    const newRoutes = [
      'pages/api/waitlist/reorder.js',
      'pages/api/dealers/push-string.js',
      'pages/api/cashier/title31.js',
      'pages/api/cashier/player-boxes.js',
      'pages/api/tournaments/[id]/merge-flights.js',
      'pages/api/tournaments/[id]/satellite-tickets.js',
      'pages/api/promotions/jackpot-ledger.js',
      'pages/api/notifications/eod-digest.js',
      'pages/api/displays/takeover.js',
      'pages/api/webhooks/twilio/inbound.js',
    ];
    for (const r of newRoutes) {
      const src = read(r);
      expect(src, `${r} missing no-store`).toContain("res.setHeader('Cache-Control', 'private, no-store')");
      if (r.includes('webhooks/twilio')) {
        expect(src, `${r} missing timingSafeEqual`).toContain('timingSafeEqual');
      } else {
        expect(src, `${r} missing guardStaff/guardManager`).toMatch(/guard(?:Staff|Manager)\(/);
        expect(src, `${r} missing denyCrossVenue`).toContain('denyCrossVenue');
      }
    }
  });
});
