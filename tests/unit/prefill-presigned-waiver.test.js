/**
 * Lobby Pre-Fill v2: pre-signed Club Rules & Waiver (2026-12-13).
 *
 * Real public + staff handlers over the in-memory DB: signature validation and
 * size limits, version-mismatch re-sign, the desk carry-through into Add
 * Member's waiver upload payload, and expiry/deletion with the pre-fill row.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { waiverVersionFor } from '../../src/lib/commander/clubWaiver';

const V2 = waiverVersionFor('v2', 'I agree to follow all Club JAQK house rules.');

const logAuditMock = vi.fn(async () => null);
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: logAuditMock,
  logAction: vi.fn(async () => null),
  AuditActions: { SETTINGS_UPDATE: { action: 'update', category: 'settings' } },
}));

const { default: publicPrefillHandler, config: publicPrefillConfig } = await import('../../pages/api/public/member-prefill.js');
const { default: staffPrefillHandler } = await import('../../pages/api/members/prefill.js');
const { validatePrefillSignature, deskWaiverFromPrefillRow } = await import('../../src/lib/commander/prefillWaiverServer.js');
const {
  PREFILL_WAIVER_MAX_DATA_URL,
  DEFAULT_WAIVER_SUMMARY,
  prefillSignerMatches,
  prefillWaiverToDeskPayload,
  resolveWaiverText,
} = await import('../../src/lib/commander/prefillWaiver.js');
const { MAX_SIGNATURE_DATA_URL } = await import('../../src/lib/commander/deskDisplayMirror.js');
const { normalizeIdImageInput } = await import('../../src/lib/commander/memberIdStorage.js');
const { isValidIdImagePayload } = await import('@smarter-poker/commander-shared/lib/idscan/ephemeralIdImage.mjs');

const VENUE_ID = 1996;
const OTHER_VENUE_ID = 2099;
const CASHIER = staffRow('10000000-0000-4000-8000-000000000004', VENUE_ID, 'cashier', { pin: '4321', display_name: 'Carl Cashier' });
const DEALER = staffRow('10000000-0000-4000-8000-000000000005', VENUE_ID, 'dealer', { pin: '2211' });
const OTHER_CASHIER = staffRow('10000000-0000-4000-8000-000000000099', OTHER_VENUE_ID, 'cashier', { pin: '7777' });

// ── Minimal real PNG encoder (white RGB image) ──────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function pngBuffer(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 3 + 1) * height, 0xff);
  for (let y = 0; y < height; y += 1) raw[y * (width * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const pngDataUrl = (w = 300, h = 120) => `data:image/png;base64,${pngBuffer(w, h).toString('base64')}`;
const SIG = pngDataUrl();

function settingsRow(overrides = {}) {
  return {
    venue_id: VENUE_ID,
    room_open: true,
    house_rules: 'No angle shooting.',
    desk_customization: {
      id_security: {
        minimum_age: 21,
        require_front_and_back: true,
        require_waiver_on_enroll: true,
        waiver_version: 'v2',
        waiver_text: 'I agree to follow all Club JAQK house rules.',
        ...overrides,
      },
    },
  };
}

function setupDb(extra = {}) {
  const db = harness.reset({
    commander_staff: [CASHIER, DEALER, OTHER_CASHIER],
    poker_venues: [
      { id: VENUE_ID, name: 'Club JAQK', commander_enabled: true, is_active: true },
      { id: OTHER_VENUE_ID, name: 'Other Club', commander_enabled: true, is_active: true },
    ],
    commander_venue_settings: [settingsRow()],
    commander_member_prefills: [],
    commander_audit_logs: [],
    commander_activity_log: [],
    staff_second_factor_policy: [],
    ...extra,
  });
  installPinLimiter(db);
  return db;
}

async function submit(body) {
  return call(publicPrefillHandler, {
    method: 'POST',
    body: { venue_id: VENUE_ID, email: 'lobby@example.com', phone: '(502) 555-0144', first_name: 'Taylor', last_name: 'Brooks', ...body },
  });
}

beforeEach(() => { logAuditMock.mockClear(); });

describe('Signature validation and size limits', () => {
  it('accepts a real PNG data URL within the counter iPad cap', () => {
    expect(PREFILL_WAIVER_MAX_DATA_URL).toBe(MAX_SIGNATURE_DATA_URL);
    const ok = validatePrefillSignature(SIG);
    expect(ok.ok).toBe(true);
    expect(ok.width).toBe(300);
    expect(ok.height).toBe(120);
  });

  it('rejects missing, oversized, non-PNG, disguised and odd-sized payloads', () => {
    expect(validatePrefillSignature(undefined).code).toBe('WAIVER_SIGNATURE_REQUIRED');
    expect(validatePrefillSignature({ data: SIG }).code).toBe('WAIVER_SIGNATURE_REQUIRED');
    const huge = `data:image/png;base64,${'A'.repeat(PREFILL_WAIVER_MAX_DATA_URL)}`;
    expect(validatePrefillSignature(huge).code).toBe('WAIVER_SIGNATURE_TOO_LARGE');
    expect(validatePrefillSignature(`data:image/jpeg;base64,${pngBuffer(100, 60).toString('base64')}`).code).toBe('WAIVER_SIGNATURE_INVALID');
    expect(validatePrefillSignature('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').code).toBe('WAIVER_SIGNATURE_INVALID');
    expect(validatePrefillSignature('javascript:alert(1)').code).toBe('WAIVER_SIGNATURE_INVALID');
    // PNG label, HTML bytes
    const html = Buffer.from('<html><script>alert(1)</script></html>________').toString('base64');
    expect(validatePrefillSignature(`data:image/png;base64,${html}`).code).toBe('WAIVER_SIGNATURE_INVALID');
    expect(validatePrefillSignature(pngDataUrl(10, 10)).code).toBe('WAIVER_SIGNATURE_INVALID');
    expect(validatePrefillSignature(pngDataUrl(5000, 41)).code).toBe('WAIVER_SIGNATURE_INVALID');
  });

  it('bounds the public request body', () => {
    expect(publicPrefillConfig).toEqual({ api: { bodyParser: { sizeLimit: '200kb' } } });
  });
});

describe('Public pre-fill page API with a pre-signed waiver', () => {
  it('GET shows the club waiver version and text (same source as Add Member), or none when not required', async () => {
    setupDb();
    const got = await call(publicPrefillHandler, { method: 'GET', query: { venue: String(VENUE_ID) } });
    expect(got.statusCode).toBe(200);
    expect(got.body.data.waiver).toEqual({ version: V2, text: 'I agree to follow all Club JAQK house rules.' });

    setupDb({ commander_venue_settings: [settingsRow({ waiver_text: '' })] });
    const rules = await call(publicPrefillHandler, { method: 'GET', query: { venue: String(VENUE_ID) } });
    expect(rules.body.data.waiver.text).toBe('No angle shooting.');
    expect(resolveWaiverText({ waiver_text: '' }, '')).toBe(DEFAULT_WAIVER_SUMMARY);

    setupDb({ commander_venue_settings: [settingsRow({ require_waiver_on_enroll: false })] });
    const off = await call(publicPrefillHandler, { method: 'GET', query: { venue: String(VENUE_ID) } });
    expect(off.body.data.waiver).toBeNull();
  });

  it('stores signature, version and server sign time on the row and never echoes the signature', async () => {
    const db = setupDb();
    const before = Date.now();
    const res = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: SIG, waiver_signed_at: '1999-01-01T00:00:00Z' });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.waiver_presigned).toBe(true);
    expect(res.body.data.waiver_version).toBe(V2);
    expect(JSON.stringify(res.body)).not.toContain('base64');
    const row = db.tables.commander_member_prefills[0];
    // Production's column names exactly: a row under any other name is refused there.
    const live = Object.keys(JSON.parse(readFileSync('scripts/ci/commander-schema-manifest.json', 'utf8')).tables.commander_member_prefills);
    expect(Object.keys(row).filter((k) => !live.includes(k))).toEqual([]);
    expect(row.waiver_accepted).toBe(true);
    expect(row.waiver_signer_name).toBe('Taylor Brooks');
    expect(row.waiver_signature_data).toBe(SIG);
    expect(row.waiver_version).toBe(V2);
    expect(Date.parse(row.waiver_signed_at)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(row.expires_at)).toBeGreaterThan(Date.parse(row.waiver_signed_at));
  });

  it('still works with no waiver (signing stays optional)', async () => {
    const db = setupDb();
    const res = await submit({});
    expect(res.statusCode).toBe(201);
    expect(res.body.data.waiver_presigned).toBe(false);
    expect(db.tables.commander_member_prefills[0].waiver_signature_data).toBeUndefined();
  });

  it('rejects bad waiver input without creating a row', async () => {
    const db = setupDb();
    expect((await submit({ waiver_accepted: false, waiver_version: V2, waiver_signature: SIG })).body.code).toBe('WAIVER_AGREEMENT_REQUIRED');
    expect((await submit({ waiver_accepted: true, waiver_signature: SIG })).body.code).toBe('WAIVER_VERSION_REQUIRED');
    const big = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: `data:image/png;base64,${'A'.repeat(PREFILL_WAIVER_MAX_DATA_URL)}` });
    expect(big.statusCode).toBe(413);
    const notImage = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: 'data:text/html;base64,PGh0bWw+' });
    expect(notImage.statusCode).toBe(400);
    expect(notImage.body.code).toBe('WAIVER_SIGNATURE_INVALID');
    expect(db.tables.commander_member_prefills).toHaveLength(0);
  });

  it('asks the player to re-sign when the club changed its waiver before they submitted', async () => {
    const db = setupDb();
    const res = await submit({ waiver_accepted: true, waiver_version: 'v1', waiver_signature: SIG });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('WAIVER_VERSION_CHANGED');
    expect(res.body.data.waiver.version).toBe(V2);
    expect(db.tables.commander_member_prefills).toHaveLength(0);
  });

  it('will not store a signature without the full name of the person who signed', async () => {
    const db = setupDb();
    for (const name of [{ first_name: undefined }, { last_name: '  ' }, { first_name: '', last_name: '' }]) {
      const res = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: SIG, ...name });
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('WAIVER_SIGNER_REQUIRED');
    }
    expect(db.tables.commander_member_prefills).toHaveLength(0);
  });

  it('refuses a waiver for a club that does not collect one', async () => {
    const db = setupDb({ commander_venue_settings: [settingsRow({ require_waiver_on_enroll: false })] });
    const res = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: SIG });
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('WAIVER_NOT_ENABLED');
    expect(db.tables.commander_member_prefills).toHaveLength(0);
  });

  it('keeps the durable per-IP limiter in front of the waiver path', async () => {
    setupDb();
    let last;
    for (let i = 0; i < 16; i += 1) {
      last = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: SIG });
    }
    expect(last.statusCode).toBe(429);
  });
});

describe('Desk carry-through (staff loads the code in Add Member)', () => {
  it('returns the signature only to staff of that club holding the code, audits it, and deletes the row', async () => {
    const db = setupDb();
    const created = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: SIG });
    const { code } = created.body.data;

    // Dealer role and another club's staff get nothing back.
    const dealer = await call(staffPrefillHandler, { method: 'POST', headers: await staffHeader(DEALER), body: { code } });
    expect(dealer.statusCode).toBe(403);
    const other = await call(staffPrefillHandler, { method: 'POST', headers: await staffHeader(OTHER_CASHIER), body: { code } });
    expect(other.statusCode).toBe(404);
    expect(JSON.stringify(other.body)).not.toContain('base64');
    const noAuth = await call(staffPrefillHandler, { method: 'POST', body: { code, venue_id: VENUE_ID } });
    expect(noAuth.statusCode).toBe(401);

    const res = await call(staffPrefillHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: { code } });
    expect(res.statusCode).toBe(200);
    const w = res.body.data.waiver;
    expect(w.status).toBe('signed');
    expect(w.version).toBe(V2);
    expect(w.signer_name).toBe('Taylor Brooks');
    expect(w.current_version).toBe(V2);
    expect(w.signature).toBe(SIG);
    expect(typeof w.signed_at).toBe('string');
    expect(db.tables.commander_member_prefills).toHaveLength(0);

    const audit = logAuditMock.mock.calls.map((c) => c[0]).find((a) => a.action === 'member_prefill_waiver_loaded');
    expect(audit).toBeTruthy();
    expect(audit.metadata.waiver_status).toBe('signed');
    expect(JSON.stringify(audit)).not.toContain('base64');
    // Not a member yet: the lasting audit log must not keep the name.
    expect(JSON.stringify(audit)).not.toContain('Brooks');

    // Add Member keeps it exactly like a desk-pad / counter-iPad signature,
    // and the id-images upload route accepts it as the waiver image.
    const payload = prefillWaiverToDeskPayload(w, V2);
    expect(payload).toEqual({ data: SIG, contentType: 'image/png' });
    expect(isValidIdImagePayload(payload)).toBe(true);
    const normalized = normalizeIdImageInput(payload);
    expect(normalized.ok).toBe(true);
    expect(normalized.contentType).toBe('image/png');

    const replay = await call(staffPrefillHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: { code } });
    expect(replay.statusCode).toBe(404);
  });

  it('asks for a fresh signature when the waiver version changed since the player signed', async () => {
    const db = setupDb();
    const created = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: SIG });
    db.tables.commander_venue_settings[0] = settingsRow({ waiver_version: 'v3', waiver_text: 'New rules.' });
    const res = await call(staffPrefillHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: { code: created.body.data.code } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.waiver).toMatchObject({ status: 'stale', version: V2, current_version: waiverVersionFor('v3', 'New rules.') });
    expect(res.body.data.waiver.signature).toBeUndefined();
    expect(res.body.data.email).toBe('lobby@example.com');
    // Even if a stale block were handed to the desk, it is never carried.
    expect(prefillWaiverToDeskPayload({ status: 'signed', version: 'v2', signature: SIG }, 'v3')).toBeNull();
    expect(prefillWaiverToDeskPayload({ status: 'stale', version: 'v2', signature: SIG }, 'v2')).toBeNull();
  });

  it('drops the signature when the club stopped requiring a waiver', () => {
    const row = { waiver_accepted: true, waiver_signer_name: 'Taylor Brooks', waiver_signature_data: SIG, waiver_version: V2, waiver_signed_at: new Date().toISOString() };
    const out = deskWaiverFromPrefillRow(row, settingsRow({ require_waiver_on_enroll: false }));
    expect(out.status).toBe('not_required');
    expect(out.signature).toBeUndefined();
    expect(deskWaiverFromPrefillRow({ waiver_accepted: false, waiver_signature_data: null }, settingsRow())).toBeNull();
    expect(deskWaiverFromPrefillRow({ ...row, waiver_accepted: false }, settingsRow())).toBeNull();
    expect(deskWaiverFromPrefillRow({ ...row, waiver_signer_name: null }, settingsRow())).toBeNull();
    const broken = deskWaiverFromPrefillRow({ ...row, waiver_signature_data: 'data:image/png;base64,AAAA' }, settingsRow());
    expect(broken.status).toBe('unverified');
    expect(broken.signature).toBeUndefined();
  });

  it('knows whether the member being added is the person who signed', () => {
    const same = [
      ['Taylor Brooks', 'TAYLOR', 'BROOKS'], ['taylor  brooks', 'Taylor Ann', 'Brooks'], ['Taylor A. Brooks', 'Taylor Ann', 'Brooks'],
      ['Jos\u00e9 O\u2019Brien', 'JOSE', "O'BRIEN"], ['Mary Smith-Jones', 'Mary', 'Smith Jones'], ['Ana de la Cruz', 'ANA', 'DE LA CRUZ'],
    ];
    const other = [
      ['Taylor Brooks', 'Jordan', 'Brooks'], ['Taylor Brooks', 'Taylor', 'Reed'], ['Taylor Ann Brooks', 'Taylor Lee', 'Brooks'],
      ['Sam Reed Jr', 'Sam', 'Reed'], ['Brooks', 'Taylor', 'Brooks'], ['Taylor Brooks', '', 'Brooks'], ['Taylor Brooks', 'Taylor', ''],
      ['', '', ''], [undefined, 'Taylor', 'Brooks'],
    ];
    for (const [signer, first, last] of same) expect([signer, prefillSignerMatches(signer, first, last)]).toEqual([signer, true]);
    for (const [signer, first, last] of other) expect([signer, first, last, prefillSignerMatches(signer, first, last)]).toEqual([signer, first, last, false]);
  });

  it('says the waiver could not be checked, and gives no signature, when the club settings do not load', async () => {
    const db = setupDb();
    const created = await submit({ waiver_accepted: true, waiver_version: V2, waiver_signature: SIG });
    const from = db.client.from;
    db.client.from = (name) => {
      if (name !== 'commander_venue_settings') return from(name);
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: { message: 'down' } }) };
      return q;
    };
    const res = await call(staffPrefillHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: { code: created.body.data.code } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.waiver.status).toBe('unverified');
    expect(JSON.stringify(res.body)).not.toContain('base64');
  });
});

describe('Expiry and deletion', () => {
  it('an expired pre-signed code cannot be loaded, and the next submit sweeps it (any club)', async () => {
    const db = setupDb();
    const old = new Date(Date.now() - 60_000).toISOString();
    db.tables.commander_member_prefills.push(
      { id: 'exp-a', venue_id: VENUE_ID, code: 'EXPD22', email: 'a@example.com', phone: '+15025550100', expires_at: old, consumed_at: null, waiver_accepted: true, waiver_signer_name: 'A B', waiver_signature_data: SIG, waiver_version: V2, waiver_signed_at: old },
      { id: 'exp-b', venue_id: OTHER_VENUE_ID, code: 'EXPD33', email: 'b@example.com', phone: '+15025550101', expires_at: old, consumed_at: null, waiver_accepted: true, waiver_signer_name: 'A B', waiver_signature_data: SIG, waiver_version: V2, waiver_signed_at: old },
    );
    const res = await call(staffPrefillHandler, { method: 'POST', headers: await staffHeader(CASHIER), body: { code: 'EXPD22' } });
    expect(res.statusCode).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('base64');

    await submit({});
    expect(db.tables.commander_member_prefills.some((r) => r.id === 'exp-a' || r.id === 'exp-b')).toBe(false);
  });

  it('the migration stores the signature only on the service-role-only row, bounds it, and sweeps expired rows every five minutes', () => {
    const sql = readFileSync('supabase/migrations/20261224174656_commander_prefill_presigned_waiver.sql', 'utf8');
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS waiver_signature_data text/);
    expect(sql).toMatch(/length\(waiver_signature_data\) <= 150000/);
    expect(sql).toMatch(/'data:image\/png;base64,'/);
    expect(sql).toMatch(/commander_member_prefills_waiver_complete_chk/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.commander_member_prefills FROM PUBLIC, anon, authenticated;/);
    expect(sql).toMatch(/WHERE expires_at < now\(\)/);
    expect(sql).toMatch(/cron\.schedule\(\s*'commander-purge-expired-member-prefills',\s*'\*\/5 \* \* \* \*'/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.commander_purge_expired_member_prefills\(\) FROM PUBLIC, anon, authenticated;/);
  });
});
