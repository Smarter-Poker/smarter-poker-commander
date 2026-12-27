/**
 * Wave R+S Anti-Regression Law Suite & Rush-Hour Concurrency Stress Harness
 *
 * Permanently enforces:
 *  1. Resilient offline writes (`resilientWrite`) wired across all 6 core staff write surfaces
 *  2. Optimistic Concurrency (`If-Match` / `X-Expected-Updated-At` -> 409), Schema Validation,
 *     Server-Timing, Idempotency Deduplication & PII Masking (`concurrencyAndSchema.js`)
 *  3. Mystery Bounty envelope pool, atomic draw bounds, W-2G bounty aggregation & Chip-Count Audit
 *  4. Pure-Node PKZIP Regulatory Packet builder + CRC32 integrity
 *  5. Global Hardware Wedge detector, 15s Undo Bus, First-Party Vitals, TV Display Accessibility,
 *     4-Language i18n (EN/ES/ZH/VI), Offline Blind Audio & Live Floor Source bridge
 *  6. Security headers (`Content-Security-Policy` & `Permissions-Policy`) in `next.config.js`
 *  7. Deterministic Rush-Hour Concurrency Stress Tests (50-way offline queue burst,
 *     Mystery Bounty pool exhaustion under concurrency, rate-limit anti-spray stress)
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resilientWrite, createIdempotencyKey } from '../../src/lib/commander/resilientWrite';
import { clearOfflineQueue, listIdbMutations, flushOfflineQueue, MAX_QUEUE_ITEMS } from '../../src/lib/commander/offlineQueue';
import {
  checkExpectedUpdatedAt,
  validateRequestBody,
  createServerTimer,
  lookupIdempotentResponse,
  storeIdempotentResponse,
  maskPiiValue,
  redactRecordPii,
} from '../../src/lib/commander/concurrencyAndSchema';
import {
  summarizeMysteryBountyPool,
  drawMysteryBountyEnvelope,
  aggregatePlayerW2GWithBounties,
  computeChipCountAudit,
} from '../../src/lib/commander/mysteryBounty';
import { buildZipArchive, crc32 } from '../../src/lib/commander/zipBuilder';
import { classifyHardwareScan, createHardwareWedgeDetector } from '../../src/lib/commander/hardwareWedge';
import { pushUndoAction, UNDO_EVENT } from '../../src/lib/commander/undoBus';
import { parseServerTimingHeader, recordWebVital, recordApiTiming, getPerfSnapshot, clearPerfSnapshot } from '../../src/lib/commander/perfTelemetry';
import { buildDisplayContainerStyle, getBurnInShiftOffset } from '../../src/lib/commander/displayPrefs';
import { formatBlindAnnouncementText } from '../../src/lib/commander/offlineBlindAudio';
import { SUPPORTED_LANGS, t, formatSmsTemplate } from '../../src/lib/commander/i18n';
import { mergeLiveTablesWithGames } from '../../src/lib/commander/liveFloorSource';
import { rateLimit } from '../../src/lib/apiRateLimit';

const ROOT = process.cwd();

describe('Wave R+S — Resilient Offline Writes & 6 Core Surface Wiring', () => {
  beforeEach(() => {
    clearOfflineQueue();
  });

  it('auto-attaches X-Idempotency-Key and If-Match headers and surfaces 409 CONFLICT cleanly', async () => {
    let capturedInit = null;
    const mockFetch = async (_url, init) => {
      capturedInit = init;
      return {
        ok: false,
        status: 409,
        json: async () => ({
          success: false,
          error: { code: 'CONFLICT', message: 'Updated elsewhere' },
          server_state: { status: 'seated' },
        }),
      };
    };

    const res = await resilientWrite(
      '/api/commander/waitlist',
      { method: 'POST', body: { player_name: 'Alice' } },
      {
        actionType: 'waitlist_join',
        expectedUpdatedAt: '2026-12-02T20:00:00.000Z',
        fetchImpl: mockFetch,
      }
    );

    expect(capturedInit.headers['X-Idempotency-Key']).toMatch(/^waitlist_join_/);
    expect(capturedInit.headers['If-Match']).toBe('"2026-12-02T20:00:00.000Z"');
    expect(res.ok).toBe(false);
    expect(res.conflict).toBe(true);
    expect(res.status).toBe(409);
    expect(res.serverState).toEqual({ status: 'seated' });
  });

  it('queues into IndexedDB fallback on network failure without faking server persistence', async () => {
    const failingFetch = async () => {
      throw new TypeError('Failed to fetch');
    };

    const res = await resilientWrite(
      '/api/commander/floor-calls',
      { method: 'POST', body: { table_number: 4, reason: 'chip_fill' } },
      { actionType: 'floor_call', label: 'Chip Fill T4', fetchImpl: failingFetch }
    );

    expect(res.ok).toBe(true);
    expect(res.queuedOffline).toBe(true);
    const queued = await listIdbMutations();
    expect(queued.length).toBe(1);
    expect(queued[0].url).toBe('/api/commander/floor-calls');
    expect(queued[0].idempotency_key).toBeTruthy();
  });

  it('LAW: all 6 core operational write surfaces wire resilientWrite', () => {
    const surfaces = [
      'pages/commander/waitlist/desk.js',
      'src/components/commander/cashier/cashierChipActions.js',
      'pages/commander/dealer/[tableNumber].js',
      'pages/commander/tablet/[tableNumber].js',
      'pages/commander/floor-calls.js',
      'pages/commander/td/[tournamentId]/index.js',
    ];
    for (const rel of surfaces) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, `${rel} must import and use resilientWrite`).toMatch(/resilientWrite\s*\(/);
    }
  });
});

describe('Wave R+S — Concurrency Control, Request Schema, Server-Timing & PII Masking', () => {
  it('enforces optimistic concurrency (409 when server updated_at > If-Match)', () => {
    let sentStatus = null;
    let sentBody = null;
    const res = {
      status(code) {
        sentStatus = code;
        return { json(body) { sentBody = body; } };
      },
    };
    const allowed = checkExpectedUpdatedAt(
      { headers: { 'if-match': '"2026-12-02T10:00:00.000Z"' } },
      '2026-12-02T10:05:00.000Z',
      res,
      { id: 'row-1', version: 2 }
    );
    expect(allowed).toBe(false);
    expect(sentStatus).toBe(409);
    expect(sentBody.error.code).toBe('CONFLICT');
    expect(sentBody.server_state.version).toBe(2);
  });

  it('validates declarative request schemas accurately', () => {
    const schema = {
      table_id: { type: 'string', required: true, minLength: 1 },
      max_players: { type: 'integer', min: 2, max: 10, default: 9 },
      action: { type: 'enum', values: ['configure', 'draw'], required: true },
    };
    const bad = validateRequestBody({ table_id: '', max_players: 99, action: 'invalid' }, schema);
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBe(3);

    const good = validateRequestBody({ table_id: 'tbl-1', action: 'draw' }, schema);
    expect(good.ok).toBe(true);
    expect(good.value).toEqual({ table_id: 'tbl-1', max_players: 9, action: 'draw' });
  });

  it('emits RFC Server-Timing headers and masks sensitive PII fields', () => {
    const headers = {};
    const timer = createServerTimer({
      headersSent: false,
      setHeader(k, v) { headers[k] = v; },
    });
    timer.mark('auth', 4.2);
    timer.mark('db', 18.7);
    const val = timer.flush();
    expect(val).toContain('auth;dur=4.2');
    expect(val).toContain('db;dur=18.7');
    expect(val).toContain('total;dur=');
    expect(parseServerTimingHeader(headers['Server-Timing']).db).toBe(18.7);

    expect(maskPiiValue('123-45-6789', 'ssn')).toBe('***-**-6789');
    expect(maskPiiValue('(512) 555-0199', 'phone')).toBe('(***) ***-0199');
    const redacted = redactRecordPii({ player_name: 'Alex', ssn: '123-45-6789', player_phone: '5125550199' });
    expect(redacted.ssn).toBe('***-**-6789');
    expect(redacted.player_phone).toBe('(***) ***-0199');
    expect(redacted.player_name).toBe('Alex');

    storeIdempotentResponse('cashier', 'idem-test-12345', 200, { success: true, id: 'tx-1' });
    expect(lookupIdempotentResponse('cashier', 'idem-test-12345')?.payload?.id).toBe('tx-1');
  });
});

describe('Wave R+S — Mystery Bounty, W-2G Aggregation, Chip-Count Audit & Regulatory ZIP', () => {
  it('reconciles Mystery Bounty draws, enforces pool exhaustion, and computes W-2G threshold', () => {
    let config = {
      enabled: true,
      tiers: [
        { id: 'grand', label: 'Grand', amount: 5000, total_count: 1 },
        { id: 'std', label: 'Standard', amount: 500, total_count: 2 },
      ],
      draws: [],
    };

    const draw1 = drawMysteryBountyEnvelope(config, { winnerName: 'Jordan', tierId: 'grand' });
    expect(draw1.ok).toBe(true);
    expect(draw1.draw.amount_usd).toBe(5000);
    expect(draw1.summary.remaining_envelopes).toBe(2);
    expect(draw1.summary.top_remaining_usd).toBe(500);

    const w2g = aggregatePlayerW2GWithBounties({
      placePayoutUsd: 1200,
      bountyDraws: [draw1.draw],
      totalBuyinsUsd: 600,
    });
    expect(w2g.gross_proceeds_usd).toBe(6200);
    expect(w2g.net_reportable_usd).toBe(5600);
    expect(w2g.w2g_required).toBe(true);

    const audit = computeChipCountAudit({
      entryCount: 10,
      startingChips: 20000,
      rebuyCount: 2,
      countedStacks: [120200, 119800],
      nextMinChipDenom: 500,
    });
    expect(audit.expected_total_chips).toBe(240000);
    expect(audit.balanced).toBe(true);
    expect(audit.race_off_new_chips_to_issue).toBe(1);
  });

  it('builds a valid PKZIP binary archive with accurate CRC32', () => {
    const buf = buildZipArchive([
      { name: '00-SHA256-MANIFEST.json', content: '{"ok":true}' },
      { name: '01-eod-summary.json', content: '{"net_drop":1250}' },
    ]);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.readUInt32LE(0)).toBe(0x04034b50); // Local File Header signature
    expect(buf.includes(Buffer.from('00-SHA256-MANIFEST.json'))).toBe(true);
    expect(buf.includes(Buffer.from('01-eod-summary.json'))).toBe(true);
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
});

describe('Wave R+S — Hardware Wedge, Undo Bus, Telemetry, Display Prefs, 4-Lang i18n, Live Floor & CSP', () => {
  it('classifies AAMVA ID, MagStripe, Member Card, Satellite Voucher and ignores slow human typing', () => {
    expect(classifyHardwareScan('SAT-AB12CD').kind).toBe('satellite_voucher');
    expect(classifyHardwareScan('CMD-998877').kind).toBe('member_card');
    expect(classifyHardwareScan('@\nANSI 636015080002DL\nDCSDOE\nDACJANE\n').fullName).toBe('JANE DOE');

    const scanned = [];
    const detector = createHardwareWedgeDetector({ onScan: (p) => scanned.push(p) });
    // Fast scanner burst (10ms per char)
    let ts = 1000;
    for (const ch of 'CMD-123456') {
      detector.handleKeyDown({ key: ch }, (ts += 10));
    }
    detector.handleKeyDown({ key: 'Enter' }, ts + 10);
    expect(scanned.length).toBe(1);
    expect(scanned[0].code).toBe('CMD-123456');

    // Slow human typing (250ms per char) must NOT trigger scan
    ts = 5000;
    for (const ch of 'CMD-999999') {
      detector.handleKeyDown({ key: ch }, (ts += 250));
    }
    detector.handleKeyDown({ key: 'Enter' }, ts + 250);
    expect(scanned.length).toBe(1);
  });

  it('supports 5 player languages (en, es, zh, vi, ko), offline blind audio, display prefs, undo & perf snapshot', () => {
    expect(SUPPORTED_LANGS).toEqual(['en', 'es', 'zh', 'vi', 'ko']);
    for (const lang of SUPPORTED_LANGS) {
      expect(t(lang, 'seatReady')).toBeTruthy();
      expect(formatSmsTemplate(lang, 'seat_called', { venueName: 'Club', gameLabel: '$1/$3 NLH' })).toContain('$1/$3 NLH');
    }

    expect(formatBlindAnnouncementText({ small_blind: 1000, big_blind: 2000, ante: 2000 })).toContain('Big Blind Ante');
    expect(getBurnInShiftOffset(3, true)).toEqual({ x: 0, y: 2 });
    expect(buildDisplayContainerStyle({ highContrast: true, overscanPct: 2.5, burnInShift: true }, 2).padding).toBe('2.5vh 2.5vw');

    expect(UNDO_EVENT).toBe('commander-undo-action');
    expect(pushUndoAction({ label: 'Undo test', onUndo: async () => true })?.id).toMatch(/^undo_/);

    clearPerfSnapshot();
    recordWebVital('LCP', 1420);
    recordApiTiming({ path: '/api/commander/cashier', method: 'POST', status: 200, durationMs: 650, serverTiming: 'db;dur=410' });
    const snap = getPerfSnapshot();
    expect(snap.vitals.lcpMs).toBe(1420);
    expect(snap.slowApis.length).toBe(1);
  });

  it('bridges commander_tables + commander_table_sessions in liveFloorSource and enforces CSP + Permissions-Policy in next.config.js', () => {
    const merged = mergeLiveTablesWithGames(
      [
        { id: 't1', table_number: 1, status: 'in_use', mode: 'cash', game_type: 'nlh', stakes: '$1/$3', max_seats: 9 },
        { id: 't2', table_number: 2, status: 'in_use', mode: 'tournament', game_type: 'nlh', stakes: 'MTT', max_seats: 9 },
      ],
      [
        { table_number: 1, status: 'active' },
        { table_number: 1, status: 'active' },
        { table_number: 1, status: 'meal_break' },
      ],
      []
    );
    expect(merged.length).toBe(1);
    expect(merged[0].current_players).toBe(3);
    expect(merged[0].max_players).toBe(9);

    const nextConfigSrc = readFileSync(join(ROOT, 'next.config.js'), 'utf8');
    expect(nextConfigSrc).toContain('Content-Security-Policy');
    expect(nextConfigSrc).toContain('Permissions-Policy');
  });
});

describe('Deterministic Rush-Hour Concurrency Stress Harness', () => {
  beforeEach(() => {
    clearOfflineQueue();
  });

  it('handles 50 parallel offline waitlist joins and replays every queued mutation cleanly on reconnect', async () => {
    const offlineFetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const jobs = Array.from({ length: 50 }, (_, idx) =>
      resilientWrite(
        '/api/commander/waitlist',
        { method: 'POST', body: { player_name: `Player ${idx + 1}`, game_type: 'NLH', stakes: '$1/$3' } },
        { actionType: 'waitlist_join', label: `Waitlist #${idx + 1}`, fetchImpl: offlineFetch }
      )
    );
    const results = await Promise.all(jobs);
    expect(results.every((r) => r.ok && r.queuedOffline)).toBe(true);

    const queued = await listIdbMutations();
    expect(queued.length).toBe(MAX_QUEUE_ITEMS);
    const uniqueKeys = new Set(queued.map((q) => q.idempotency_key));
    expect(uniqueKeys.size).toBe(MAX_QUEUE_ITEMS);

    const replayedKeys = new Set();
    const replayFetch = async (_url, init) => {
      replayedKeys.add(init.headers['X-Idempotency-Key']);
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    const flushed = await flushOfflineQueue(replayFetch);
    expect(flushed.flushed).toBe(MAX_QUEUE_ITEMS);
    expect(flushed.remaining).toBe(0);
    expect(replayedKeys.size).toBe(MAX_QUEUE_ITEMS);
  });

  it('prevents Mystery Bounty over-issuance across 20 sequential/burst draws on a 15-envelope pool', () => {
    let config = {
      enabled: true,
      tiers: [
        { id: 't1', label: '$2,500', amount: 2500, total_count: 1 },
        { id: 't2', label: '$500', amount: 500, total_count: 4 },
        { id: 't3', label: '$100', amount: 100, total_count: 10 },
      ],
      draws: [],
    };
    let awarded = 0;
    let rejected = 0;
    for (let i = 0; i < 20; i += 1) {
      const r = drawMysteryBountyEnvelope(config, { winnerName: `Winner ${i + 1}` });
      if (r.ok) {
        awarded += 1;
        config = r.config;
      } else {
        rejected += 1;
      }
    }
    expect(awarded).toBe(15);
    expect(rejected).toBe(5);
    const summary = summarizeMysteryBountyPool(config);
    expect(summary.remaining_envelopes).toBe(0);
    expect(summary.awarded_usd).toBe(2500 + 4 * 500 + 10 * 100);
  });

  it('enforces rate-limit ceiling under 50-request burst from one IP', () => {
    const ip = `10.99.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`;
    let allowed = 0;
    let blocked = 0;
    for (let i = 0; i < 50; i += 1) {
      const res = rateLimit(
        { url: '/api/waitlist/stress-test', headers: { 'x-forwarded-for': ip } },
        { max: 30, windowMs: 60_000, scope: 'stress' }
      );
      if (res.ok) allowed += 1;
      else blocked += 1;
    }
    expect(allowed).toBe(30);
    expect(blocked).toBe(20);
    expect(createIdempotencyKey('stress')).toMatch(/^stress_/);
  });
});
