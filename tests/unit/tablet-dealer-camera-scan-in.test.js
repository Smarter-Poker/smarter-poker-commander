/**
 * Regression & Hardening Suite: Table Tablet Dealer Camera & Scan-In
 *
 * Prevents regression across all 4 root causes fixed in this change:
 *  1. Shared camera acquisition 3-tier fallback & accurate DOMException classification
 *  2. Stable <video> ref + muted autoplay + session cancellation + sequential decode loop
 *  3. Proxied smarter.poker/commander/* ZXing WASM URL resolution & vercel.json CORS headers
 *  4. Dealer roster resolution (id/user_id/active/no-empty-lastname false match, 422 DEALER_RECORD_NOT_FOUND)
 *     and open-table dealer scan-in before a cash game starts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireTabletCameraStream, formatCameraError } from '../../src/lib/commander/cameraErrors.js';
import { resolveZxingWasmUrl, ZXING_WASM_URL, COMMANDER_PROD_ORIGIN } from '../../src/lib/commander/registerQrFallback.js';

const ROOT = process.cwd();
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('1. Tablet camera acquisition & accurate error classification', () => {
  const origNavigator = globalThis.navigator;
  const origWindow = globalThis.window;

  afterEach(() => {
    if (origNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { value: origNavigator, configurable: true, writable: true });
    if (origWindow === undefined) delete globalThis.window;
    else Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true });
  });

  it('falls back across 3 constraint tiers on OverconstrainedError / NotFoundError', async () => {
    const fakeStream = { getTracks: () => [{ stop: vi.fn() }] };
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('overconstrained'), { name: 'OverconstrainedError' }))
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { name: 'NotFoundError' }))
      .mockResolvedValueOnce(fakeStream);

    Object.defineProperty(globalThis, 'navigator', {
      value: { mediaDevices: { getUserMedia } },
      configurable: true,
      writable: true,
    });

    const stream = await acquireTabletCameraStream('user');
    expect(stream).toBe(fakeStream);
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(getUserMedia.mock.calls[0][0]).toMatchObject({ video: { facingMode: { ideal: 'user' } }, audio: false });
    expect(getUserMedia.mock.calls[2][0]).toEqual({ video: true, audio: false });
  });

  it('fails fast without re-prompting on NotAllowedError or SecurityError', async () => {
    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const getUserMedia = vi.fn().mockRejectedValue(denied);
    Object.defineProperty(globalThis, 'navigator', {
      value: { mediaDevices: { getUserMedia } },
      configurable: true,
      writable: true,
    });

    await expect(acquireTabletCameraStream('environment')).rejects.toBe(denied);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('throws CameraUnavailableError when mediaDevices is absent', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
      writable: true,
    });
    await expect(acquireTabletCameraStream('user')).rejects.toMatchObject({ name: 'CameraUnavailableError' });
  });

  it('classifies each camera failure mode into an actionable operator message', () => {
    Object.defineProperty(globalThis, 'window', { value: { isSecureContext: true }, configurable: true, writable: true });
    expect(formatCameraError({ name: 'NotAllowedError' })).toContain('Permission Denied');
    expect(formatCameraError({ name: 'NotFoundError' })).toContain('No Camera Found');
    expect(formatCameraError({ name: 'NotReadableError' })).toContain('In Use By Another App');
    expect(formatCameraError({ name: 'OverconstrainedError' })).toContain('Camera Lens Is Unavailable');
    expect(formatCameraError({ name: 'SecurityError' })).toContain('Browser Security Policy');
    expect(formatCameraError({ name: 'CameraUnavailableError' })).toContain('Unavailable On This Device');

    Object.defineProperty(globalThis, 'window', { value: { isSecureContext: false }, configurable: true, writable: true });
    expect(formatCameraError({ name: 'NotAllowedError' })).toContain('Requires HTTPS');
  });
});

describe('2. TableTabletModals & tablet camera surfaces hardening contracts', () => {
  it('TableTabletModals renders muted <video> with stable ref and Flip Camera control', () => {
    const src = readRepo('src/components/commander/tablets/TableTabletModals.jsx');
    // Must not use an inline callback ref that reassigns srcObject on every 1-second tick
    expect(src).not.toMatch(/ref=\{\(el\)\s*=>\s*\{\s*videoRef\.current\s*=\s*el;/);
    expect(src).toMatch(/if\s*\(el\.srcObject\s*!==\s*streamRef\.current\)/);
    expect(src).toMatch(/<video[\s\S]*?ref=\{videoRef\}[\s\S]*?autoPlay[\s\S]*?playsInline[\s\S]*?muted/);
    expect(src).toContain('onToggleDealerCamera');
  });

  it('table-tablets.js uses session guards, acquireTabletCameraStream, formatCameraError, and sequential setTimeout decode', () => {
    const src = readRepo('pages/commander/table-tablets.js');
    expect(src).toContain('acquireTabletCameraStream');
    expect(src).toContain('formatCameraError');
    expect(src).toContain('dealerCameraSessionRef');
    expect(src).toContain('scheduleDealerDetect');
    // Must not use overlapping setInterval(async () => ... decodeQrFromSource)
    expect(src).not.toMatch(/setInterval\(async\s*\(\)\s*=>\s*\{[\s\S]{0,300}decodeQrFromSource/);
  });

  it('dealer/[tableNumber].js and TabletSeatScanModal.jsx both use shared cameraErrors helpers', () => {
    for (const rel of [
      'pages/commander/dealer/[tableNumber].js',
      'src/components/commander/tablets/TabletSeatScanModal.jsx',
    ]) {
      const src = readRepo(rel);
      expect(src, rel).toContain('acquireTabletCameraStream');
      expect(src, rel).toContain('formatCameraError');
    }
  });
});

describe('3. Proxied ZXing WASM resolution and vercel.json CORS headers', () => {
  it('routes proxied smarter.poker hosts to commander.smarter.poker WASM and keeps direct/local same-origin', () => {
    expect(resolveZxingWasmUrl({ hostname: 'smarter.poker' })).toBe(`${COMMANDER_PROD_ORIGIN}${ZXING_WASM_URL}`);
    expect(resolveZxingWasmUrl({ hostname: 'www.smarter.poker' })).toBe(`${COMMANDER_PROD_ORIGIN}${ZXING_WASM_URL}`);
    expect(resolveZxingWasmUrl({ hostname: 'commander.smarter.poker' })).toBe(ZXING_WASM_URL);
    expect(resolveZxingWasmUrl({ hostname: 'localhost' })).toBe(ZXING_WASM_URL);
    expect(resolveZxingWasmUrl(null)).toBe(ZXING_WASM_URL);
  });

  it('vercel.json keeps immutable Cache-Control on /zxing/(.*) and /tesseract/(.*) without clobbering dynamic CORS origins', () => {
    const cfg = JSON.parse(readRepo('vercel.json'));
    const rules = cfg.headers || [];
    // Verify top-level dynamic CORS rules cover commander.smarter.poker, smarter.poker, and www.smarter.poker
    const allowedOrigins = rules
      .filter((h) => h.source === '/(.*)')
      .flatMap((h) => h.headers || [])
      .filter((hd) => hd.key === 'Access-Control-Allow-Origin')
      .map((hd) => hd.value);
    expect(allowedOrigins).toContain('https://commander.smarter.poker');
    expect(allowedOrigins).toContain('https://smarter.poker');
    expect(allowedOrigins).toContain('https://www.smarter.poker');

    for (const source of ['/zxing/(.*)', '/tesseract/(.*)']) {
      const rule = rules.find((h) => h.source === source);
      expect(rule, `missing vercel.json header rule for ${source}`).toBeTruthy();
      const cache = (rule.headers || []).find((h) => h.key === 'Cache-Control');
      expect(cache?.value).toContain('immutable');
      // Must NOT hardcode Access-Control-Allow-Origin here, or it would clobber www.smarter.poker
      const cors = (rule.headers || []).find((h) => h.key === 'Access-Control-Allow-Origin');
      expect(cors, `${source} must not unconditionally override Access-Control-Allow-Origin`).toBeUndefined();
    }
  });
});

describe('4. Dealer scan-in API roster resolution & open-table scan-in', () => {
  let mockDb;
  let scanInHandler;
  let tablesDealerScanHandler;

  function makeQuery(table) {
    const state = { table, op: 'select', filters: [], payload: null };
    const chain = {
      select() { return chain; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return chain; },
      update(payload) { state.op = 'update'; state.payload = payload; return chain; },
      eq(col, val) { state.filters.push(['eq', col, val]); return chain; },
      ilike(col, val) { state.filters.push(['ilike', col, val]); return chain; },
      in(col, val) { state.filters.push(['in', col, val]); return chain; },
      is(col, val) { state.filters.push(['is', col, val]); return chain; },
      order() { return chain; },
      limit() { return chain; },
      maybeSingle() { return Promise.resolve(mockDb.run(state, true)); },
      single() { return Promise.resolve(mockDb.run(state, true)); },
      then(resolve, reject) { return Promise.resolve(mockDb.run(state, false)).then(resolve, reject); },
    };
    return chain;
  }

  function makeReqRes(body) {
    const req = {
      method: 'POST',
      headers: { 'x-forwarded-for': '127.0.0.1' },
      socket: { remoteAddress: '127.0.0.1' },
      body,
    };
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      headersSent: false,
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; this.headersSent = true; return this; },
    };
    return { req, res };
  }

  beforeEach(async () => {
    vi.resetModules();
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';

    mockDb = {
      handlers: {},
      run(state, single) {
        const fn = this.handlers[state.table];
        if (!fn) return { data: single ? null : [], error: null };
        return fn(state, single);
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({ from: (table) => makeQuery(table) }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { write: {} },
    }));
    vi.doMock('../../src/lib/commander/tableTabletAuth', () => ({
      resolveTableTabletCaller: async () => ({ ok: true, venueId: 101, access: 'staff', tableNumber: 3 }),
      denyWrongDeviceTable: () => false,
      broadcastTableSync: vi.fn(),
      isTournamentTableRow: () => false,
      extractEntryVerificationFields: () => ({ pending_verification: false }),
    }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({
      fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 }),
    }));

    ({ default: scanInHandler } = await import('../../pages/api/dealer/scan-in.js'));
    ({ default: tablesDealerScanHandler } = await import('../../pages/api/tables/dealer-scan.js'));
  });

  it('pages/api/dealer/scan-in.js resolves dealer by user_id even when display_name differs from roster name', async () => {
    mockDb.handlers.commander_tables = () => ({ data: { id: 'tbl-3', venue_id: 101 }, error: null });
    mockDb.handlers.commander_staff = () => ({
      data: [{
        id: 'staff-9',
        user_id: 'user-uuid-9',
        venue_id: 101,
        display_name: 'Dan B.',
        role: 'dealer',
        is_active: true,
        member_id: null,
      }],
      error: null,
    });
    mockDb.handlers.commander_dealers = () => ({
      data: [{ id: 'dealer-99', user_id: 'user-uuid-9', name: 'Daniel Bekavac', is_active: true }],
      error: null,
    });
    mockDb.handlers.commander_dealer_rotations = (state, single) => {
      if (state.op === 'insert') {
        expect(state.payload.dealer_id).toBe('dealer-99');
        return { data: { id: 'rot-1', started_at: '2026-12-14T19:00:00.000Z' }, error: null };
      }
      return { data: single ? null : [], error: null };
    };
    mockDb.handlers.commander_venue_settings = () => ({ data: null, error: null });

    const { req, res } = makeReqRes({ qr_code: 'STAFF-101-ABC999', table_number: 3, venue_id: 101 });
    await scanInHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.rotation_id).toBe('rot-1');
  });

  it('pages/api/dealer/scan-in.js enrolls a verified dealer with no roster row (and does not false-match empty last_name)', async () => {
    mockDb.handlers.commander_tables = () => ({ data: { id: 'tbl-3', venue_id: 101 }, error: null });
    mockDb.handlers.commander_staff = () => ({
      data: [{
        id: 'staff-new',
        user_id: 'user-new',
        venue_id: 101,
        display_name: 'Alex', // single word -> empty last_name
        role: 'dealer',
        is_active: true,
        member_id: null,
      }],
      error: null,
    });
    let enrolled = null;
    mockDb.handlers.commander_dealers = (state) => {
      if (state.op === 'insert') {
        enrolled = state.payload;
        return { data: { id: 'dealer-new' }, error: null };
      }
      if (state.op === 'update') return { data: null, error: null };
      return {
        data: [{ id: 'dealer-other', user_id: 'user-other', name: 'Alex Rodriguez', is_active: true }],
        error: null,
      };
    };
    let rotationDealerId = null;
    mockDb.handlers.commander_dealer_rotations = (state, single) => {
      if (state.op === 'insert') {
        rotationDealerId = state.payload.dealer_id;
        return { data: { id: 'rot-new', started_at: '2026-12-22T17:00:00.000Z' }, error: null };
      }
      return { data: single ? null : [], error: null };
    };
    mockDb.handlers.commander_venue_settings = () => ({ data: null, error: null });

    const { req, res } = makeReqRes({ qr_code: 'STAFF-101-NEW001', table_number: 3, venue_id: 101 });
    await scanInHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    // Never the other Alex: a new roster row tied to this staff id.
    expect(enrolled).toMatchObject({ venue_id: 101, name: 'Alex', employee_id: 'staff-new', user_id: 'user-new', is_active: true });
    expect(rotationDealerId).toBe('dealer-new');
  });

  it('pages/api/dealer/scan-in.js returns 422 DEALER_RECORD_NOT_FOUND only when the roster row cannot be written', async () => {
    mockDb.handlers.commander_tables = () => ({ data: { id: 'tbl-3', venue_id: 101 }, error: null });
    mockDb.handlers.commander_staff = () => ({
      data: [{ id: 'staff-new', user_id: 'user-new', venue_id: 101, display_name: 'Alex', role: 'dealer', is_active: true, member_id: null }],
      error: null,
    });
    mockDb.handlers.commander_dealers = (state) => {
      if (state.op === 'insert') return { data: null, error: { message: 'insert refused' } };
      return { data: [], error: null };
    };
    let rotationWrites = 0;
    mockDb.handlers.commander_dealer_rotations = (state, single) => {
      if (state.op === 'insert' || state.op === 'update') rotationWrites += 1;
      return { data: single ? null : [], error: null };
    };

    const { req, res } = makeReqRes({ qr_code: 'STAFF-101-NEW001', table_number: 3, venue_id: 101 });
    await scanInHandler(req, res);

    expect(res.statusCode).toBe(422);
    expect(res.body?.code).toBe('DEALER_RECORD_NOT_FOUND');
    expect(rotationWrites).toBe(0);
  });

  it('pages/api/tables/dealer-scan.js allows scanning a dealer onto an open table before a cash game starts', async () => {
    mockDb.handlers.commander_staff = () => ({
      data: [{ id: 'staff-1', user_id: 'u-1', display_name: 'Sam Dealer', role: 'dealer', venue_id: 101 }],
      error: null,
    });
    mockDb.handlers.commander_tables = () => ({
      data: { id: 'tbl-3', table_number: 3, game_type: 'nlh', stakes: '1/3', mode: 'cash', table_purpose: 'cash', tournament_id: null },
      error: null,
    });
    mockDb.handlers.commander_games = () => ({ data: [], error: null }); // no active game yet!
    mockDb.handlers.commander_dealers = () => ({
      data: [{ id: 'dealer-1', user_id: 'u-1', name: 'Sam Dealer' }],
      error: null,
    });
    mockDb.handlers.commander_dealer_rotations = (state, single) => {
      if (state.op === 'insert') {
        return { data: { id: 'rot-open-1', started_at: '2026-12-14T19:00:00.000Z' }, error: null };
      }
      return { data: single ? null : [], error: null };
    };

    const { req, res } = makeReqRes({ qr_code: 'STAFF-101-SAM001', table_number: 3, venue_id: 101 });
    await tablesDealerScanHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.dealer_name).toBe('Sam Dealer');
    expect(res.body?.data?.rotation_id).toBe('rot-open-1');
  });
});
