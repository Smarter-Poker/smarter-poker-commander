/**
 * Private club database storage for member ID front/back photographs (2026-12-12).
 *
 * Verifies:
 *   1. memberIdStorage.js magic-byte verification, base64 normalization, size cap,
 *      path generation, and strict venue/member scoping (blocking path traversal).
 *   2. /api/members/[id]/id-images GET, POST, and DELETE with real auth.js,
 *      roleGuard.js, venueScope.js, and an in-memory database + Storage fake.
 *   3. /api/compliance/lawful-erasure redacts ID image metadata columns AND
 *      removes venue-scoped ID objects from the private `commander-member-ids` bucket.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
  AuditActions: {},
}));

const storageMod = await import('../../src/lib/commander/memberIdStorage.js');
const { default: idImagesHandler } = await import('../../pages/api/members/[id]/id-images.js');
const { default: lawfulErasureHandler } = await import('../../pages/api/compliance/lawful-erasure.js');

const JPEG_BYTES = Buffer.from('ffd8ffe000104a46494600010101004800480000ffd9', 'hex');
const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex');
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'latin1'),
  Buffer.from('VP8 ', 'latin1'),
  Buffer.from([0x0e, 0x00, 0x00, 0x00]),
]);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1');
const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
const HTML_BYTES = Buffer.from('<!doctype html><html><body>hi</body></html>', 'utf8');

const OWNER = staffRow('owner-12', 12, 'owner', { pin: '9911' });
const CASHIER = staffRow('cashier-12', 12, 'cashier');
const FLOOR = staffRow('floor-12', 12, 'floor');
const BRUSH = staffRow('brush-12', 12, 'brush');
const DEALER = staffRow('dealer-12', 12, 'dealer');
const SECURITY = staffRow('sec-12', 12, 'security');
const OTHER_OWNER = staffRow('owner-99', 99, 'owner', { pin: '8811' });

const MEMBER_UUID = '11111111-1111-4111-8111-111111111111';
const ERASED_UUID = '22222222-2222-4222-8222-222222222222';

function installMemoryStorage(db) {
  const objects = new Map();
  const uploaded = [];
  const removed = [];
  const state = { objects, uploaded, removed, uploadError: null, removeError: null };

  db.client.storage = {
    from: (bucket) => ({
      upload: async (path, body, opts) => {
        if (state.uploadError) return { data: null, error: { message: state.uploadError } };
        const key = `${bucket}/${path}`;
        if (objects.has(key) && !opts?.upsert) {
          return { data: null, error: { message: 'The resource already exists' } };
        }
        objects.set(key, { body: Buffer.from(body), contentType: opts?.contentType });
        uploaded.push(key);
        return { data: { path }, error: null };
      },
      download: async (path) => {
        const key = `${bucket}/${path}`;
        const entry = objects.get(key);
        if (!entry) return { data: null, error: { message: 'Object not found' } };
        return { data: new Blob([entry.body], { type: entry.contentType }), error: null };
      },
      remove: async (paths) => {
        if (state.removeError) return { data: null, error: { message: state.removeError } };
        for (const p of paths) {
          const key = `${bucket}/${p}`;
          removed.push(key);
          objects.delete(key);
        }
        return { data: paths.map((name) => ({ name })), error: null };
      },
    }),
  };

  return state;
}

let db;
let storage;

function resetFixture(extraMembers = []) {
  db = harness.reset({
    commander_staff: [OWNER, CASHIER, FLOOR, BRUSH, DEALER, SECURITY, OTHER_OWNER],
    commander_members: [
      {
        id: MEMBER_UUID,
        venue_id: 12,
        member_number: 'MEM-101',
        first_name: 'Elena',
        last_name: 'Ramirez',
        email: 'elena@example.test',
        phone: '555-0101',
        notes: null,
        membership_status: 'active',
        membership_active: true,
        id_front_storage_path: null,
        id_back_storage_path: null,
        id_images_captured_at: null,
      },
      {
        id: ERASED_UUID,
        venue_id: 12,
        member_number: 'MEM-102',
        first_name: 'REDACTED',
        last_name: 'ERASURE',
        notes: '[LAWFUL-ERASURE-TOMBSTONE: basis=ccpa; sha256=abcdef0123456789; at=2026-12-12T00:00:00.000Z]',
        membership_status: 'suspended',
        membership_active: false,
        id_front_storage_path: null,
        id_back_storage_path: null,
        id_images_captured_at: null,
      },
      ...extraMembers,
    ],
    commander_activity_log: [],
    commander_audit_logs: [],
  });
  installPinLimiter(db);
  storage = installMemoryStorage(db);
}

beforeEach(() => {
  vi.stubEnv('COMMANDER_PIN_SESSION_SECRET', 'test-lawful-erasure-witness-secret');
  resetFixture();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('memberIdStorage.js', () => {
  it('validates JPEG, PNG, and WebP magic bytes and rejects SVG, GIF, HTML, text, empty, and mismatched bytes', () => {
    expect(storageMod.idImageBytesMatchType(JPEG_BYTES, 'image/jpeg')).toBe(true);
    expect(storageMod.idImageBytesMatchType(PNG_BYTES, 'image/png')).toBe(true);
    expect(storageMod.idImageBytesMatchType(WEBP_BYTES, 'image/webp')).toBe(true);

    expect(storageMod.idImageBytesMatchType(SVG_BYTES, 'image/svg+xml')).toBe(false);
    expect(storageMod.idImageBytesMatchType(SVG_BYTES, 'image/jpeg')).toBe(false);
    expect(storageMod.idImageBytesMatchType(GIF_BYTES, 'image/gif')).toBe(false);
    expect(storageMod.idImageBytesMatchType(GIF_BYTES, 'image/png')).toBe(false);
    expect(storageMod.idImageBytesMatchType(HTML_BYTES, 'image/jpeg')).toBe(false);
    expect(storageMod.idImageBytesMatchType(Buffer.from('plain text', 'utf8'), 'image/webp')).toBe(false);
    expect(storageMod.idImageBytesMatchType(Buffer.alloc(0), 'image/jpeg')).toBe(false);
    expect(storageMod.idImageBytesMatchType(PNG_BYTES, 'image/jpeg')).toBe(false);
    expect(storageMod.idImageBytesMatchType(JPEG_BYTES, 'image/png')).toBe(false);
  });

  it('normalizes valid base64 and data URL inputs and rejects oversized, invalid MIME, or spoofed payloads', () => {
    const rawOk = storageMod.normalizeIdImageInput({
      data: JPEG_BYTES.toString('base64'),
      contentType: 'image/jpeg',
    });
    expect(rawOk.ok).toBe(true);
    expect(rawOk.ext).toBe('jpg');
    expect(rawOk.buffer.equals(JPEG_BYTES)).toBe(true);

    const dataUrlOk = storageMod.normalizeIdImageInput({
      data: `data:image/webp;base64,${WEBP_BYTES.toString('base64')}`,
      contentType: 'image/webp',
    });
    expect(dataUrlOk.ok).toBe(true);
    expect(dataUrlOk.ext).toBe('webp');
    expect(dataUrlOk.buffer.equals(WEBP_BYTES)).toBe(true);

    expect(storageMod.normalizeIdImageInput({ data: SVG_BYTES.toString('base64'), contentType: 'image/svg+xml' }).ok).toBe(false);
    expect(storageMod.normalizeIdImageInput({ data: GIF_BYTES.toString('base64'), contentType: 'image/gif' }).ok).toBe(false);
    expect(storageMod.normalizeIdImageInput({ data: SVG_BYTES.toString('base64'), contentType: 'image/jpeg' }).ok).toBe(false);
    expect(storageMod.normalizeIdImageInput({ data: '', contentType: 'image/png' }).ok).toBe(false);

    const oversized = Buffer.alloc(storageMod.MAX_ID_IMAGE_BYTES + 16, 0x00);
    JPEG_BYTES.copy(oversized, 0);
    expect(storageMod.normalizeIdImageInput({ data: oversized.toString('base64'), contentType: 'image/jpeg' }).ok).toBe(false);
  });

  it('builds safe venue/member object paths and blocks path traversal or cross-venue/cross-member escapes', () => {
    const uuidPath = storageMod.memberIdObjectPath(12, MEMBER_UUID, 'front', 'jpg');
    expect(uuidPath).toMatch(new RegExp(`^12/${MEMBER_UUID}/front-[0-9a-f-]{36}\\.jpg$`));
    expect(storageMod.isMemberIdObjectPathForVenue(uuidPath, 12, MEMBER_UUID)).toBe(true);
    expect(storageMod.isMemberIdObjectPathForVenue(uuidPath, 99, MEMBER_UUID)).toBe(false);
    expect(storageMod.isMemberIdObjectPathForVenue(uuidPath, 12, ERASED_UUID)).toBe(false);

    const shortIdPath = storageMod.memberIdObjectPath(12, 'm-1', 'back', 'png');
    expect(storageMod.isMemberIdObjectPathForVenue(shortIdPath, 12, 'm-1')).toBe(true);

    expect(() => storageMod.memberIdObjectPath(12, '../99', 'front', 'jpg')).toThrow();
    expect(() => storageMod.memberIdObjectPath(12, 'a/b', 'front', 'jpg')).toThrow();
    expect(() => storageMod.memberIdObjectPath(12, 'member.dot', 'front', 'jpg')).toThrow();
    expect(() => storageMod.memberIdObjectPath(0, MEMBER_UUID, 'front', 'jpg')).toThrow();
    expect(() => storageMod.memberIdObjectPath(12, MEMBER_UUID, 'other', 'jpg')).toThrow();
    expect(() => storageMod.memberIdObjectPath(12, MEMBER_UUID, 'front', 'svg')).toThrow();

    expect(storageMod.isMemberIdObjectPathForVenue(`12/../99/${MEMBER_UUID}/front-${MEMBER_UUID}.jpg`, 12, MEMBER_UUID)).toBe(false);
    expect(storageMod.isMemberIdObjectPathForVenue(`12/${MEMBER_UUID}/front-${MEMBER_UUID}.svg`, 12, MEMBER_UUID)).toBe(false);
    expect(storageMod.isMemberIdObjectPathForVenue(`12/${MEMBER_UUID}/front-notauuid.jpg`, 12, MEMBER_UUID)).toBe(false);
  });
});

describe('/api/members/[id]/id-images', () => {
  it('enforces 405, 401 unauth, 403 restricted roles, and 403 cross-venue with no-store + nosniff headers', async () => {
    const badMethod = await call(idImagesHandler, { method: 'PUT', query: { id: MEMBER_UUID } });
    expect(badMethod.statusCode).toBe(405);
    expect(badMethod.headers['cache-control']).toBe('private, no-store');
    expect(badMethod.headers['x-content-type-options']).toBe('nosniff');

    const unauth = await call(idImagesHandler, { method: 'GET', query: { id: MEMBER_UUID, side: 'front' } });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers['cache-control']).toBe('private, no-store');
    expect(unauth.headers['x-content-type-options']).toBe('nosniff');

    for (const restricted of [BRUSH, DEALER, SECURITY]) {
      const headers = await staffHeader(restricted);
      expect((await call(idImagesHandler, { method: 'GET', headers, query: { id: MEMBER_UUID, side: 'front' } })).statusCode).toBe(403);
      expect((await call(idImagesHandler, {
        method: 'POST',
        headers,
        query: { id: MEMBER_UUID },
        body: { front: { data: JPEG_BYTES.toString('base64'), contentType: 'image/jpeg' } },
      })).statusCode).toBe(403);
      expect((await call(idImagesHandler, { method: 'DELETE', headers, query: { id: MEMBER_UUID, side: 'all' } })).statusCode).toBe(403);
    }

    const crossVenue = await call(idImagesHandler, {
      method: 'POST',
      headers: await staffHeader(OTHER_OWNER),
      query: { id: MEMBER_UUID },
      body: { front: { data: JPEG_BYTES.toString('base64'), contentType: 'image/jpeg' } },
    });
    expect(crossVenue.statusCode).toBe(403);
    expect(storage.uploaded).toEqual([]);
  });

  it('refuses lawfully erased member tombstones with 409 ALREADY_ERASED and invalid uploads with 400', async () => {
    const headers = await staffHeader(CASHIER);

    const erased = await call(idImagesHandler, {
      method: 'POST',
      headers,
      query: { id: ERASED_UUID },
      body: { front: { data: JPEG_BYTES.toString('base64'), contentType: 'image/jpeg' } },
    });
    expect(erased.statusCode).toBe(409);
    expect(erased.body.code).toBe('ALREADY_ERASED');

    const svgUpload = await call(idImagesHandler, {
      method: 'POST',
      headers,
      query: { id: MEMBER_UUID },
      body: { front: { data: SVG_BYTES.toString('base64'), contentType: 'image/svg+xml' } },
    });
    expect(svgUpload.statusCode).toBe(400);

    const spoofed = await call(idImagesHandler, {
      method: 'POST',
      headers,
      query: { id: MEMBER_UUID },
      body: { front: { data: SVG_BYTES.toString('base64'), contentType: 'image/jpeg' } },
    });
    expect(spoofed.statusCode).toBe(400);

    const emptyBody = await call(idImagesHandler, {
      method: 'POST',
      headers,
      query: { id: MEMBER_UUID },
      body: {},
    });
    expect(emptyBody.statusCode).toBe(400);
    expect(storage.uploaded).toEqual([]);
  });

  it('uploads front and back privately, replaces old objects cleanly, streams inline binaries, and deletes on request', async () => {
    const headers = await staffHeader(CASHIER);

    // 1. POST both front (JPEG) and back (PNG)
    const saved = await call(idImagesHandler, {
      method: 'POST',
      headers,
      query: { id: MEMBER_UUID },
      body: {
        front: { data: JPEG_BYTES.toString('base64'), contentType: 'image/jpeg' },
        back: { data: PNG_BYTES.toString('base64'), contentType: 'image/png' },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.headers['cache-control']).toBe('private, no-store');
    expect(saved.headers['x-content-type-options']).toBe('nosniff');
    expect(saved.body.success).toBe(true);
    expect(saved.body.data.has_front).toBe(true);
    expect(saved.body.data.has_back).toBe(true);
    expect(saved.body.data.id_images_captured_at).toBeTruthy();
    expect(JSON.stringify(saved.body)).not.toContain('http://');
    expect(JSON.stringify(saved.body)).not.toContain('https://');
    expect(JSON.stringify(saved.body)).not.toContain('publicUrl');

    const firstFront = saved.body.data.id_front_storage_path;
    const firstBack = saved.body.data.id_back_storage_path;
    expect(storageMod.isMemberIdObjectPathForVenue(firstFront, 12, MEMBER_UUID)).toBe(true);
    expect(storageMod.isMemberIdObjectPathForVenue(firstBack, 12, MEMBER_UUID)).toBe(true);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${firstFront}`)).toBe(true);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${firstBack}`)).toBe(true);

    // Activity log was recorded with zero image bytes
    const activityStr = JSON.stringify(db.tables.commander_activity_log);
    expect(activityStr).toContain('member_id_images_saved');
    expect(activityStr).not.toContain(JPEG_BYTES.toString('base64'));
    expect(activityStr).not.toContain(PNG_BYTES.toString('base64'));

    // 2. GET streams raw binary bytes inline with strict headers
    const getFront = await call(idImagesHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR),
      query: { id: MEMBER_UUID, side: 'front' },
    });
    expect(getFront.statusCode).toBe(200);
    expect(getFront.headers['content-type']).toBe('image/jpeg');
    expect(getFront.headers['content-disposition']).toBe('inline');
    expect(getFront.headers['cache-control']).toBe('private, no-store');
    expect(getFront.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.isBuffer(getFront.body)).toBe(true);
    expect(getFront.body.equals(JPEG_BYTES)).toBe(true);

    const getBack = await call(idImagesHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR),
      query: { id: MEMBER_UUID, side: 'back' },
    });
    expect(getBack.statusCode).toBe(200);
    expect(getBack.headers['content-type']).toBe('image/png');
    expect(getBack.headers['content-disposition']).toBe('inline');
    expect(getBack.body.equals(PNG_BYTES)).toBe(true);

    // 3. POST single-side replacement ({ side, data, contentType }) removes replaced front object
    const replaced = await call(idImagesHandler, {
      method: 'POST',
      headers,
      query: { id: MEMBER_UUID },
      body: {
        side: 'front',
        data: `data:image/webp;base64,${WEBP_BYTES.toString('base64')}`,
        contentType: 'image/webp',
      },
    });
    expect(replaced.statusCode).toBe(200);
    const secondFront = replaced.body.data.id_front_storage_path;
    expect(secondFront).not.toBe(firstFront);
    expect(replaced.body.data.id_back_storage_path).toBe(firstBack);
    expect(storage.removed).toContain(`${storageMod.MEMBER_ID_BUCKET}/${firstFront}`);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${firstFront}`)).toBe(false);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${secondFront}`)).toBe(true);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${firstBack}`)).toBe(true);

    const getReplaced = await call(idImagesHandler, {
      method: 'GET',
      headers,
      query: { id: MEMBER_UUID, side: 'front' },
    });
    expect(getReplaced.statusCode).toBe(200);
    expect(getReplaced.headers['content-type']).toBe('image/webp');
    expect(getReplaced.body.equals(WEBP_BYTES)).toBe(true);

    // 4. DELETE ?side=front nulls only front and keeps back + captured timestamp
    const delFront = await call(idImagesHandler, {
      method: 'DELETE',
      headers,
      query: { id: MEMBER_UUID, side: 'front' },
    });
    expect(delFront.statusCode).toBe(200);
    expect(delFront.body.data.id_front_storage_path).toBeNull();
    expect(delFront.body.data.id_back_storage_path).toBe(firstBack);
    expect(delFront.body.data.id_images_captured_at).toBeTruthy();
    expect(delFront.body.data.has_front).toBe(false);
    expect(delFront.body.data.has_back).toBe(true);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${secondFront}`)).toBe(false);

    // Missing front now returns 404
    const missingFront = await call(idImagesHandler, {
      method: 'GET',
      headers,
      query: { id: MEMBER_UUID, side: 'front' },
    });
    expect(missingFront.statusCode).toBe(404);

    // 5. DELETE default (all) removes back and nulls id_images_captured_at
    const delAll = await call(idImagesHandler, {
      method: 'DELETE',
      headers,
      query: { id: MEMBER_UUID },
    });
    expect(delAll.statusCode).toBe(200);
    expect(delAll.body.data.id_front_storage_path).toBeNull();
    expect(delAll.body.data.id_back_storage_path).toBeNull();
    expect(delAll.body.data.id_images_captured_at).toBeNull();
    expect(delAll.body.data.has_front).toBe(false);
    expect(delAll.body.data.has_back).toBe(false);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${firstBack}`)).toBe(false);
  });

  it('refuses a poisoned cross-venue storage path on GET with 409 and rolls back orphaned uploads on DB update failure', async () => {
    const headers = await staffHeader(CASHIER);

    // Poisoned cross-venue path on member row must fail closed with 409
    db.tables.commander_members[0].id_front_storage_path = `99/${MEMBER_UUID}/front-${MEMBER_UUID}.jpg`;
    storage.objects.set(`${storageMod.MEMBER_ID_BUCKET}/99/${MEMBER_UUID}/front-${MEMBER_UUID}.jpg`, {
      body: JPEG_BYTES,
      contentType: 'image/jpeg',
    });
    const poisoned = await call(idImagesHandler, {
      method: 'GET',
      headers,
      query: { id: MEMBER_UUID, side: 'front' },
    });
    expect(poisoned.statusCode).toBe(409);

    // Force DB update failure after upload: uploaded object must be cleaned up
    db.tables.commander_members[0].id_front_storage_path = null;
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const b = baseFrom(name);
      if (name === 'commander_members') {
        const origUpdate = b.update;
        b.update = (payload) => {
          const inner = origUpdate(payload);
          inner.maybeSingle = async () => ({ data: null, error: { message: 'forced update failure' } });
          return inner;
        };
      }
      return b;
    };
    const failSave = await call(idImagesHandler, {
      method: 'POST',
      headers,
      query: { id: MEMBER_UUID },
      body: { front: { data: JPEG_BYTES.toString('base64'), contentType: 'image/jpeg' } },
    });
    expect(failSave.statusCode).toBe(500);
    expect(storage.uploaded).toHaveLength(1);
    expect(storage.removed).toContain(storage.uploaded[0]);
    expect(storage.objects.has(storage.uploaded[0])).toBe(false);
  });
});

describe('POST /api/compliance/lawful-erasure purges private ID images', () => {
  it('nulls ID image columns, includes them in tombstone redacted_fields, and deletes venue-scoped objects from storage', async () => {
    const frontPath = `12/${MEMBER_UUID}/front-33333333-3333-4333-8333-333333333333.jpg`;
    const backPath = `12/${MEMBER_UUID}/back-44444444-4444-4444-8444-444444444444.png`;
    db.tables.commander_members[0].id_front_storage_path = frontPath;
    db.tables.commander_members[0].id_back_storage_path = backPath;
    db.tables.commander_members[0].id_images_captured_at = '2026-12-12T20:15:00.000Z';
    storage.objects.set(`${storageMod.MEMBER_ID_BUCKET}/${frontPath}`, { body: JPEG_BYTES, contentType: 'image/jpeg' });
    storage.objects.set(`${storageMod.MEMBER_ID_BUCKET}/${backPath}`, { body: PNG_BYTES, contentType: 'image/png' });

    const res = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: 12,
        member_id: MEMBER_UUID,
        legal_basis: 'ccpa',
        reason: 'Verified CCPA deletion request including stored ID photographs',
        owner_pin: '9911',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.tombstone.redacted_fields).toEqual(
      expect.arrayContaining(['id_front_storage_path', 'id_back_storage_path', 'id_images_captured_at'])
    );

    const row = db.tables.commander_members[0];
    expect(row.id_front_storage_path).toBeNull();
    expect(row.id_back_storage_path).toBeNull();
    expect(row.id_images_captured_at).toBeNull();

    expect(storage.removed).toEqual(
      expect.arrayContaining([
        `${storageMod.MEMBER_ID_BUCKET}/${frontPath}`,
        `${storageMod.MEMBER_ID_BUCKET}/${backPath}`,
      ])
    );
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${frontPath}`)).toBe(false);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${backPath}`)).toBe(false);
  });

  it('never deletes a cross-venue path from storage during lawful erasure', async () => {
    const validFront = `12/${MEMBER_UUID}/front-55555555-5555-4555-8555-555555555555.jpg`;
    const foreignBack = `99/${MEMBER_UUID}/back-66666666-6666-4666-8666-666666666666.png`;
    db.tables.commander_members[0].id_front_storage_path = validFront;
    db.tables.commander_members[0].id_back_storage_path = foreignBack;
    storage.objects.set(`${storageMod.MEMBER_ID_BUCKET}/${validFront}`, { body: JPEG_BYTES, contentType: 'image/jpeg' });
    storage.objects.set(`${storageMod.MEMBER_ID_BUCKET}/${foreignBack}`, { body: PNG_BYTES, contentType: 'image/png' });

    const res = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: 12,
        member_id: MEMBER_UUID,
        legal_basis: 'gdpr',
        reason: 'Verified GDPR erasure request with foreign storage path guard',
        owner_pin: '9911',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(storage.removed).toEqual([`${storageMod.MEMBER_ID_BUCKET}/${validFront}`]);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${validFront}`)).toBe(false);
    expect(storage.objects.has(`${storageMod.MEMBER_ID_BUCKET}/${foreignBack}`)).toBe(true);
  });

  it('refuses DELETE /api/members/[id]/id-images on a lawfully erased tombstone with 409 ALREADY_ERASED', async () => {
    db.tables.commander_members[0].first_name = 'REDACTED';
    db.tables.commander_members[0].last_name = 'ERASURE';
    db.tables.commander_members[0].notes = '[LAWFUL-ERASURE-TOMBSTONE: basis=ccpa; sha256=abcdef1234567890; at=2026-12-12T20:00:00.000Z]';

    const beforeLogs = db.tables.commander_activity_log.length;
    const res = await call(idImagesHandler, {
      method: 'DELETE',
      headers: await staffHeader(FLOOR),
      query: { id: MEMBER_UUID, side: 'all' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ALREADY_ERASED');
    expect(db.tables.commander_activity_log.length).toBe(beforeLogs);
  });

  it('fails closed (500) without redacting DB or writing a tombstone if Storage deletion errors during lawful erasure', async () => {
    const frontPath = `12/${MEMBER_UUID}/front-77777777-7777-4777-8777-777777777777.jpg`;
    db.tables.commander_members[0].id_front_storage_path = frontPath;
    storage.objects.set(`${storageMod.MEMBER_ID_BUCKET}/${frontPath}`, { body: JPEG_BYTES, contentType: 'image/jpeg' });

    const origStorageFrom = db.client.storage.from;
    db.client.storage.from = (bucket) => {
      const api = origStorageFrom(bucket);
      return {
        ...api,
        remove: async () => ({ data: null, error: { message: 'storage unavailable' } }),
      };
    };

    const res = await call(lawfulErasureHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: 12,
        member_id: MEMBER_UUID,
        legal_basis: 'ccpa',
        reason: 'Verified CCPA request simulating transient storage failure',
        owner_pin: '9911',
      },
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.error?.code).toBe('STORAGE_ERASURE_FAILED');
    // Member row must remain untouched (still retryable, NOT permanently 409 ALREADY_ERASED)
    expect(db.tables.commander_members[0].first_name).toBe('Elena');
    expect(db.tables.commander_members[0].id_front_storage_path).toBe(frontPath);
    expect(db.tables.commander_audit_logs).toHaveLength(0);
  });
});
