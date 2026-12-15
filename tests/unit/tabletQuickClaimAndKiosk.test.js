/**
 * Table Tablet Quick-Claim, In-App QR Pairing, Exclusive Open Position,
 * Fullscreen Chrome Removal & Manager PIN Lock Tests (2026-12-14)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

globalThis.React = React;

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const {
  extractLocalCredentialPairingId,
  resolveTableAssignmentState,
  parseScannedTabletPairingInput,
  isTabletFullscreenOrStandalone,
  requestTabletFullscreen,
  exitTabletFullscreen,
} = await import('../../src/lib/commander/tabletQuickPair.js');

const { default: TabletQuickPairModal } = await import(
  '../../src/components/commander/tablets/TabletQuickPairModal.jsx'
);

const {
  signDeviceCredential,
  signPairingCode,
  DEVICE_CREDENTIAL_HEADER,
} = await import('../../src/lib/commander/deviceCredential.js');

// ── 1. Pure Client Helpers ─────────────────────────────────────────────

describe('1. tabletQuickPair.js — QR Parsing, Open/Taken State & Fullscreen API', () => {
  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'test-secret-for-tablet-quick-claim-2026';
  });

  it('extractLocalCredentialPairingId decodes pairing_id from a real signed credential without Node crypto', () => {
    const token = signDeviceCredential({
      kind: 'tablet',
      venue_id: 1996,
      table_number: 3,
      version: 1,
      pairing_id: 'abcd1234ef567890',
    });
    expect(extractLocalCredentialPairingId(token)).toBe('abcd1234ef567890');
    expect(extractLocalCredentialPairingId('not-a-token')).toBeNull();
  });

  it('resolveTableAssignmentState distinguishes open, taken-by-other, owned-by-this-device, and pending placeholders', () => {
    const status = {
      1: [],
      2: [{ device_id: 'paired-1996-table-2-v1-aaaa1111bbbb2222-1765370000000', pairing_id: 'aaaa1111bbbb2222', pairing_label: 'BBBB2222', is_online: true }],
      3: [{ device_id: 'paired-1996-table-3-v1-cccc3333dddd4444-1765370000000', pairing_id: 'cccc3333dddd4444', pairing_label: 'DDDD4444', is_online: false }],
      4: [{ device_id: 'paired-1996-table-4-v1-eeee5555ffff6666-1765370000000', config: { pairing_pending: true }, is_online: false }],
    };

    expect(resolveTableAssignmentState(1, status, null)).toMatchObject({ isOpen: true, takenByOther: false, ownedByThisDevice: false });
    expect(resolveTableAssignmentState(2, status, null)).toMatchObject({ isOpen: false, takenByOther: true, holderLabel: 'BBBB2222', isOnline: true });
    expect(resolveTableAssignmentState(3, status, 'cccc3333dddd4444')).toMatchObject({ isOpen: true, takenByOther: false, ownedByThisDevice: true });
    expect(resolveTableAssignmentState(4, status, null)).toMatchObject({ isOpen: true, takenByOther: false });
  });

  it('parseScannedTabletPairingInput parses pairing URLs, raw pair1 codes, plain table URLs, and rejects wrong QR types or venues', () => {
    const pairCode = signPairingCode({
      deviceId: 'paired-1996-table-5-v1-11223344aabbccdd-1765370000000',
      venueId: 1996,
      tableNumber: 5,
      version: 1,
      nonce: '11223344aabbccdd',
    });

    const fromUrl = parseScannedTabletPairingInput(
      `https://commander.smarter.poker/commander/tablet/5?venue=1996&pair=${encodeURIComponent(pairCode)}`,
      1996
    );
    expect(fromUrl).toMatchObject({ ok: true, kind: 'pairing_code', tableNumber: 5, venueId: '1996', pairingCode: pairCode });

    const fromRaw = parseScannedTabletPairingInput(pairCode, 1996);
    expect(fromRaw).toMatchObject({ ok: true, kind: 'pairing_code', tableNumber: 5, venueId: '1996', pairingCode: pairCode });

    const fromPlainUrl = parseScannedTabletPairingInput('https://commander.smarter.poker/commander/tablet/7?venue=1996', 1996);
    expect(fromPlainUrl).toMatchObject({ ok: true, kind: 'table_url', tableNumber: 7, venueId: '1996', pairingCode: null });

    const wrongVenue = parseScannedTabletPairingInput(pairCode, 9999);
    expect(wrongVenue.ok).toBe(false);
    expect(wrongVenue.kind).toBe('venue_mismatch');

    const memberBadge = parseScannedTabletPairingInput('CMD-1996-ABCD1234', 1996);
    expect(memberBadge.ok).toBe(false);
    expect(memberBadge.kind).toBe('wrong_qr_type');
  });

  it('requestTabletFullscreen and isTabletFullscreenOrStandalone handle standard, webkit, standalone PWA, and safe exit', async () => {
    expect(isTabletFullscreenOrStandalone({}, { navigator: { standalone: true } })).toBe(true);
    expect(isTabletFullscreenOrStandalone({ fullscreenElement: {} }, {})).toBe(true);
    expect(isTabletFullscreenOrStandalone({}, {})).toBe(false);

    const requestFullscreen = vi.fn(async () => {});
    const okStd = await requestTabletFullscreen({ documentElement: { requestFullscreen } }, {});
    expect(okStd).toBe(true);
    expect(requestFullscreen).toHaveBeenCalledWith({ navigationUI: 'hide' });

    const webkitRequestFullscreen = vi.fn(async () => {});
    const okWebkit = await requestTabletFullscreen({ documentElement: { webkitRequestFullscreen } }, {});
    expect(okWebkit).toBe(true);
    expect(webkitRequestFullscreen).toHaveBeenCalledTimes(1);

    const exitFullscreen = vi.fn(async () => {});
    expect(await exitTabletFullscreen({ fullscreenElement: {}, exitFullscreen })).toBe(true);
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
  });
});

// ── 2. Server Exclusive Open-Table Claim API ───────────────────────────

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader: vi.fn((k, v) => { headers[k.toLowerCase()] = v; }),
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
}

function makeQueryBuilder(resolved = { data: null, error: null }) {
  const builder = {
    select: vi.fn(() => builder),
    insert: vi.fn(() => builder),
    update: vi.fn(() => builder),
    upsert: vi.fn(() => builder),
    delete: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    in: vi.fn(() => builder),
    order: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    maybeSingle: vi.fn(() => Promise.resolve(resolved)),
    then: (resolve, reject) => Promise.resolve(resolved).then(resolve, reject),
  };
  return builder;
}

let mockFromHandler = () => makeQueryBuilder();
let mockGuardStaffResult = { id: 'staff-1', venue_id: 1996, role: 'floor', user_id: 'user-1' };

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => mockFromHandler(table),
  }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
}));

vi.mock('../../src/lib/commander/auth', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    guardStaff: async (_req, res) => {
      if (!mockGuardStaffResult) {
        res.status(401).json({ success: false, error: 'Staff Authentication Required' });
        return null;
      }
      return mockGuardStaffResult;
    },
    guardManager: async (_req, res) => mockGuardStaffResult,
  };
});

describe('2. POST /api/commander/dealer/device-token (claim_table & exclusive QR redeem)', () => {
  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'test-secret-for-tablet-quick-claim-2026';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid';
    mockGuardStaffResult = { id: 'staff-1', venue_id: 1996, role: 'floor', user_id: 'user-1' };
  });

  it('claims an open table position, registers online display row, and returns a signed device credential', async () => {
    const upsertedDisplays = [];
    mockFromHandler = (table) => {
      if (table === 'commander_tables') {
        return makeQueryBuilder({ data: { id: 'tbl-1', table_number: 1, table_name: 'Table 1' }, error: null });
      }
      if (table === 'commander_venue_settings') {
        return makeQueryBuilder({
          data: { venue_id: 1996, updated_at: '2026-12-14T00:00:00Z', desk_customization: { tc_config: { device_credential_version: 1, paired_devices: [] } } },
          error: null,
        });
      }
      if (table === 'commander_table_displays') {
        const b = makeQueryBuilder({ data: [], error: null });
        b.upsert = vi.fn((payload) => { upsertedDisplays.push(payload); return makeQueryBuilder({ data: payload, error: null }); });
        return b;
      }
      return makeQueryBuilder({ data: null, error: null });
    };

    const { default: handler } = await import('../../pages/api/dealer/device-token.js');
    const req = { method: 'POST', headers: {}, body: { action: 'claim_table', table_number: 1, venue_id: 1996 } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.table_number).toBe(1);
    expect(typeof res.body?.data?.token).toBe('string');
    expect(res.body?.data?.device_id).toContain('paired-1996-table-1-v1-');
    expect(upsertedDisplays).toHaveLength(1);
    expect(upsertedDisplays[0]).toMatchObject({ venue_id: 1996, device_type: 'tablet', is_online: true });
  });

  it('rejects claim_table with 409 TABLE_ALREADY_TAKEN when another active tablet already holds Table 1', async () => {
    const now = Date.now();
    mockFromHandler = (table) => {
      if (table === 'commander_tables') {
        return makeQueryBuilder({ data: { id: 'tbl-1', table_number: 1, table_name: 'Table 1' }, error: null });
      }
      if (table === 'commander_venue_settings') {
        return makeQueryBuilder({
          data: { venue_id: 1996, desk_customization: { tc_config: { device_credential_version: 1, paired_devices: [] } } },
          error: null,
        });
      }
      if (table === 'commander_table_displays') {
        return makeQueryBuilder({
          data: [{
            device_id: `paired-1996-table-1-v1-aaaa1111bbbb2222-${now}`,
            device_name: 'Table 1 Tablet',
            is_online: true,
            last_heartbeat: new Date(now).toISOString(),
            config: { table_number: 1 },
          }],
          error: null,
        });
      }
      return makeQueryBuilder({ data: null, error: null });
    };

    const { default: handler } = await import('../../pages/api/dealer/device-token.js');
    const req = { method: 'POST', headers: {}, body: { action: 'claim_table', table_number: 1, venue_id: 1996 } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body?.success).toBe(false);
    expect(res.body?.error?.code).toBe('TABLE_ALREADY_TAKEN');
    expect(res.body?.error?.pairing_label).toBe('BBBB2222');
  });

  it('allows claim_table when the caller presents its own verified x-device-credential for Table 1', async () => {
    const now = Date.now();
    const ownToken = signDeviceCredential({
      kind: 'tablet',
      venue_id: 1996,
      table_number: 1,
      version: 1,
      issued_at: now,
      pairing_id: 'aaaa1111bbbb2222',
    });

    mockFromHandler = (table) => {
      if (table === 'commander_tables') {
        return makeQueryBuilder({ data: { id: 'tbl-1', table_number: 1, table_name: 'Table 1' }, error: null });
      }
      if (table === 'commander_venue_settings') {
        return makeQueryBuilder({
          data: { venue_id: 1996, updated_at: '2026-12-14T00:00:00Z', desk_customization: { tc_config: { device_credential_version: 1, paired_devices: [] } } },
          error: null,
        });
      }
      if (table === 'commander_table_displays') {
        return makeQueryBuilder({
          data: [{
            id: 'disp-1',
            device_id: `paired-1996-table-1-v1-aaaa1111bbbb2222-${now}`,
            device_name: 'Table 1 Tablet',
            is_online: true,
            last_heartbeat: new Date(now).toISOString(),
            config: { table_number: 1 },
          }],
          error: null,
        });
      }
      return makeQueryBuilder({ data: null, error: null });
    };

    const { default: handler } = await import('../../pages/api/dealer/device-token.js');
    const req = {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: ownToken },
      body: { action: 'claim_table', table_number: 1, venue_id: 1996 },
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.pairing_id).toBe('aaaa1111bbbb2222');
  });
});

// ── 3. UI & PWA Chromeless Fullscreen Contracts ────────────────────────

describe('3. TabletQuickPairModal, table-tablets.js & PWA Chromeless Contracts', () => {
  it('TabletQuickPairModal renders 1-tap open claim button, disables taken tables, and has zero em dashes or emojis', () => {
    const html = renderToStaticMarkup(
      React.createElement(TabletQuickPairModal, {
        open: true,
        initialMode: 'pick',
        tables: [
          { id: 't1', table_number: 1, max_seats: 9 },
          { id: 't2', table_number: 2, max_seats: 9 },
        ],
        venueId: 1996,
        venueName: 'Club JAQK',
        displayStatus: {
          1: [],
          2: [{ device_id: 'paired-1996-table-2-v1-1234abcd-1765370000000', pairing_id: '1234abcd', pairing_label: '1234ABCD', is_online: true }],
        },
        registryError: false,
        onClose: () => {},
      })
    );

    expect(html).toContain('Assign This Tablet To A Table');
    expect(html).toContain('This Device Is Table 1');
    expect(html).toContain('Table 2 · Taken');
    expect(html).toContain('Scan Pairing QR With Camera');
    expect(html).not.toContain('—');
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('table-tablets.js unmounts CommanderLayout while fullscreen or locked, and manifest/login preserve standalone PWA scope', () => {
    const pageSrc = read('pages/commander/table-tablets.js');
    expect(pageSrc).toContain('const isTableScreenActive = Boolean(lockedTable || fullscreenTable);');
    expect(pageSrc).toContain('if (isTableScreenActive) {');
    expect(pageSrc).toContain('Assign This Tablet');
    expect(pageSrc).toContain('Scan Pairing QR');
    expect(pageSrc).toContain('claimTableForThisDevice');
    expect(pageSrc).toContain('redeemQrPairingForThisDevice');
    expect(pageSrc).toContain('requestTabletFullscreen');

    const manifest = JSON.parse(read('public/manifest.json'));
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.display_override).toEqual(['fullscreen', 'standalone']);

    const loginSrc = read('pages/commander/login.js');
    expect(loginSrc).toContain('window.navigator?.standalone === true');
    expect(loginSrc).toContain('(display-mode: standalone)');

    const powerHostSrc = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(powerHostSrc).toContain('tablet_locked_table');
    expect(powerHostSrc).toContain('if (tabletKioskLocked) return null;');
  });
});
