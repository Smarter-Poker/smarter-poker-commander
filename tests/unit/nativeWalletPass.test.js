/**
 * Native Apple Wallet (.pkpass) & Google Wallet member passes (2026-12-13).
 *
 * Signing is proven end to end with throwaway keys made at test time (never
 * committed): a fake "WWDR" CA and a signer certificate it issued, both made
 * with the openssl CLI in a temp folder, plus an RSA key pair for Google.
 *  - .pkpass: a valid zip, manifest.json SHA-1 of every file, and a detached
 *    CMS signature over manifest.json that `openssl cms -verify` accepts
 *    against the test CA (and rejects once the manifest is tampered with).
 *  - Google: RS256 JWT, typ 'savetowallet', verifies with the test public key.
 *  - Endpoint: 503 WALLET_SIGNING_NOT_CONFIGURED without credentials, invalid
 *    and revoked (card_version rotated) tokens rejected, no PII in any pass,
 *    and the web pass reports wallet capability flags.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { harness, call } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const {
  buildApplePkpassBuffer,
  buildGoogleWalletSaveUrl,
  getWalletCapabilities,
} = await import('../../src/lib/commander/nativeWalletPass.js');
const { crc32 } = await import('../../src/lib/commander/zipBuilder.js');
const { createMemberPassToken } = await import('../../src/lib/commander/memberPassToken.js');
const { default: walletHandler } = await import('../../pages/api/public/member-pass-wallet.js');
const { default: memberPassHandler } = await import('../../pages/api/public/member-pass.js');

const WALLET_ENV_KEYS = [
  'APPLE_WALLET_PASS_TYPE_ID', 'APPLE_WALLET_TEAM_ID',
  'APPLE_WALLET_SIGNER_CERT_PEM', 'APPLE_WALLET_SIGNER_CERT_B64',
  'APPLE_WALLET_SIGNER_KEY_PEM', 'APPLE_WALLET_SIGNER_KEY_B64',
  'APPLE_WALLET_WWDR_CERT_PEM', 'APPLE_WALLET_WWDR_CERT_B64',
  'GOOGLE_WALLET_ISSUER_ID', 'GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL',
  'GOOGLE_WALLET_PRIVATE_KEY', 'GOOGLE_WALLET_PRIVATE_KEY_B64',
];

const VENUE_ID = 1996;
const MEM_ACTIVE = '11111111-1111-4111-8111-111111111111';
const MEM_BANNED = '22222222-2222-4222-8222-222222222222';

// PII that must never reach a wallet pass.
const PII = {
  email: 'secret.player@example.com',
  phone: '+15555550123',
  date_of_birth: '1980-02-03',
  address: '742 Evergreen Terrace',
  id_number: 'DL-X9988776',
};

const MEMBER = {
  id: MEM_ACTIVE,
  venue_id: VENUE_ID,
  first_name: 'Ava',
  last_name: 'Holdem',
  member_number: 'JAQK-1001',
  qr_code: 'CMD-JAQK-1001',
  card_version: 3,
  membership_tier: 'monthly',
  ...PII,
};

let tmp;
let appleEnv;
let googleEnv;
let googlePublicKey;
let caPath;

function openssl(args) {
  return execFileSync('openssl', args, { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Minimal reader for the store-only zips zipBuilder writes, via the central directory. */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('bad local header');
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    expect(method).toBe(0);
    const content = buf.subarray(start, start + compSize);
    expect(crc32(content)).toBe(crc);
    files[name] = Buffer.from(content);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function isPng(buf) {
  return buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

function pngSize(buf) {
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

function cmsVerify(files, { tamper = false } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'verify-'));
  const sig = path.join(dir, 'signature');
  const manifest = path.join(dir, 'manifest.json');
  fs.writeFileSync(sig, files.signature);
  fs.writeFileSync(manifest, tamper ? Buffer.concat([files['manifest.json'], Buffer.from(' ')]) : files['manifest.json']);
  try {
    openssl(['cms', '-verify', '-binary', '-inform', 'DER', '-in', sig, '-content', manifest,
      '-CAfile', caPath, '-purpose', 'any', '-out', path.join(dir, 'out')]);
    return true;
  } catch {
    return false;
  }
}

function decodeJwt(saveUrl) {
  const prefix = 'https://pay.google.com/gp/v/save/';
  expect(saveUrl.startsWith(prefix)).toBe(true);
  const jwt = saveUrl.slice(prefix.length);
  const [h, p, s] = jwt.split('.');
  return {
    header: JSON.parse(Buffer.from(h, 'base64url').toString('utf8')),
    claims: JSON.parse(Buffer.from(p, 'base64url').toString('utf8')),
    signingInput: `${h}.${p}`,
    signature: Buffer.from(s, 'base64url'),
    raw: jwt,
  };
}

function setEnv(values) {
  for (const k of WALLET_ENV_KEYS) delete process.env[k];
  Object.assign(process.env, values);
}

const savedEnv = {};

beforeAll(() => {
  for (const k of WALLET_ENV_KEYS) savedEnv[k] = process.env[k];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-test-'));
  // Throwaway fake "WWDR" CA, then a signer cert it issues (made now, never committed).
  openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem',
    '-days', '2', '-subj', '/CN=Test WWDR CA/O=Wallet Test']);
  openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'signer.key', '-out', 'signer.csr',
    '-subj', '/UID=pass.test.member/CN=Pass Type ID: pass.test.member/OU=TESTTEAM01/O=Wallet Test']);
  openssl(['x509', '-req', '-in', 'signer.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
    '-out', 'signer.pem', '-days', '2']);
  caPath = path.join(tmp, 'ca.pem');
  const read = (f) => fs.readFileSync(path.join(tmp, f), 'utf8');
  appleEnv = {
    APPLE_WALLET_PASS_TYPE_ID: 'pass.test.member',
    APPLE_WALLET_TEAM_ID: 'TESTTEAM01',
    APPLE_WALLET_SIGNER_CERT_PEM: read('signer.pem'),
    // Exercise the base64 form and the escaped-newline form too.
    APPLE_WALLET_SIGNER_KEY_B64: Buffer.from(read('signer.key')).toString('base64'),
    APPLE_WALLET_WWDR_CERT_PEM: read('ca.pem').replace(/\n/g, '\\n'),
  };
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  googlePublicKey = publicKey;
  googleEnv = {
    GOOGLE_WALLET_ISSUER_ID: '3388000000000000000',
    GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: 'wallet-signer@test-project.iam.gserviceaccount.com',
    GOOGLE_WALLET_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n'),
  };
});

afterAll(() => {
  for (const k of WALLET_ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Apple Wallet .pkpass builder', () => {
  it('builds a valid zip with pass.json, icons, SHA-1 manifest and a CMS detached signature that verifies', () => {
    const buf = buildApplePkpassBuffer({ member: MEMBER, venueName: 'Club JAQK', env: appleEnv });
    const files = readZip(buf);
    expect(Object.keys(files).sort()).toEqual(
      ['icon.png', 'icon@2x.png', 'logo.png', 'logo@2x.png', 'manifest.json', 'pass.json', 'signature'],
    );

    // Icons Apple requires (29pt @1x / @2x) are real PNGs of the right size.
    expect(isPng(files['icon.png'])).toBe(true);
    expect(pngSize(files['icon.png'])).toEqual([29, 29]);
    expect(isPng(files['icon@2x.png'])).toBe(true);
    expect(pngSize(files['icon@2x.png'])).toEqual([58, 58]);

    // manifest.json: SHA-1 hex of every file except manifest and signature.
    const manifest = JSON.parse(files['manifest.json'].toString('utf8'));
    expect(Object.keys(manifest).sort()).toEqual(['icon.png', 'icon@2x.png', 'logo.png', 'logo@2x.png', 'pass.json']);
    for (const [name, hash] of Object.entries(manifest)) {
      expect(hash).toBe(crypto.createHash('sha1').update(files[name]).digest('hex'));
    }

    // Required pass.json keys.
    const pass = JSON.parse(files['pass.json'].toString('utf8'));
    expect(pass.formatVersion).toBe(1);
    expect(pass.passTypeIdentifier).toBe('pass.test.member');
    expect(pass.teamIdentifier).toBe('TESTTEAM01');
    expect(pass.serialNumber).toBe(`${VENUE_ID}-${MEM_ACTIVE}-v3`);
    expect(pass.organizationName).toBe('Club JAQK');
    expect(pass.description).toBeTruthy();
    expect(pass.barcodes).toEqual([
      { format: 'PKBarcodeFormatQR', message: 'CMD-JAQK-1001', messageEncoding: 'iso-8859-1', altText: 'JAQK-1001' },
    ]);
    expect(pass.generic.primaryFields[0].value).toBe('Ava Holdem');
    expect(pass.sharingProhibited).toBe(true);

    // The DER signature is a CMS SignedData that verifies against the CA ...
    expect(files.signature[0]).toBe(0x30);
    expect(cmsVerify(files)).toBe(true);
    // ... and fails once manifest.json is altered.
    expect(cmsVerify(files, { tamper: true })).toBe(false);
  });

  it('carries only card-face data: no email, phone, DOB, address or ID numbers, and never a rotating CMDV2 token', () => {
    const buf = buildApplePkpassBuffer({
      member: MEMBER, venueName: 'Club JAQK', qrPayload: 'CMDV2.1996.x.y', env: appleEnv,
    });
    const files = readZip(buf);
    const text = files['pass.json'].toString('utf8');
    for (const v of Object.values(PII)) expect(text).not.toContain(v);
    expect(text).not.toContain('CMDV2');
    expect(JSON.parse(text).barcodes[0].message).toBe('CMD-JAQK-1001');
  });

  it('throws WALLET_SIGNING_NOT_CONFIGURED with no credentials', () => {
    expect(() => buildApplePkpassBuffer({ member: MEMBER, env: {} })).toThrow(/Not Configured/);
    try { buildApplePkpassBuffer({ member: MEMBER, env: {} }); } catch (e) { expect(e.code).toBe('WALLET_SIGNING_NOT_CONFIGURED'); }
  });
});

describe('Google Wallet Save JWT builder', () => {
  it('signs an RS256 savetowallet JWT that verifies with the test public key and carries no PII', () => {
    const url = buildGoogleWalletSaveUrl({ member: MEMBER, venueName: 'Club JAQK', env: googleEnv });
    const jwt = decodeJwt(url);
    expect(jwt.header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(jwt.claims.typ).toBe('savetowallet');
    expect(jwt.claims.aud).toBe('google');
    expect(jwt.claims.iss).toBe(googleEnv.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL);
    expect(crypto.verify('sha256', Buffer.from(jwt.signingInput), googlePublicKey, jwt.signature)).toBe(true);
    // A different key must not verify it.
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
    expect(crypto.verify('sha256', Buffer.from(jwt.signingInput), other, jwt.signature)).toBe(false);

    const obj = jwt.claims.payload.genericObjects[0];
    expect(obj.barcode).toEqual({ type: 'QR_CODE', value: 'CMD-JAQK-1001', alternateText: 'JAQK-1001' });
    expect(obj.header.defaultValue.value).toBe('Ava Holdem');
    expect(obj.id).toBe(`3388000000000000000.cmd_${VENUE_ID}_${MEM_ACTIVE}_v3`);
    expect(jwt.claims.payload.genericClasses[0].id).toBe(obj.classId);
    const text = JSON.stringify(jwt.claims);
    for (const v of Object.values(PII)) expect(text).not.toContain(v);
  });

  it('reports capabilities per provider from env only', () => {
    expect(getWalletCapabilities({})).toEqual({ appleConfigured: false, googleConfigured: false });
    expect(getWalletCapabilities(appleEnv)).toEqual({ appleConfigured: true, googleConfigured: false });
    expect(getWalletCapabilities(googleEnv)).toEqual({ appleConfigured: false, googleConfigured: true });
    // Partial Apple config is not configured.
    expect(getWalletCapabilities({ ...appleEnv, APPLE_WALLET_WWDR_CERT_PEM: '' }).appleConfigured).toBe(false);
  });
});

describe('GET /api/public/member-pass-wallet', () => {
  beforeEach(() => {
    setEnv({});
    harness.reset({
      poker_venues: [{ id: VENUE_ID, name: 'Club JAQK', commander_enabled: true, is_active: true }],
      commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: {} }],
      commander_members: [
        { ...MEMBER, user_id: null, membership_status: 'active', membership_expires: '2028-01-01T00:00:00.000Z', notes: '' },
        {
          id: MEM_BANNED, venue_id: VENUE_ID, user_id: null, first_name: 'Ban', last_name: 'Ned',
          member_number: 'JAQK-2002', qr_code: 'CMD-JAQK-2002', card_version: 1, membership_tier: 'monthly',
          membership_status: 'banned', notes: '',
        },
      ],
      commander_self_exclusions: [],
    });
  });
  afterEach(() => setEnv({}));

  const tokenFor = (memberId, cardVersion) => createMemberPassToken({ memberId, venueId: VENUE_ID, cardVersion });

  it('fails closed with 503 WALLET_SIGNING_NOT_CONFIGURED for both providers when unconfigured (even with a valid token)', async () => {
    for (const provider of ['apple', 'google']) {
      const res = await call(walletHandler, { query: { token: tokenFor(MEM_ACTIVE, 3), provider } });
      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('WALLET_SIGNING_NOT_CONFIGURED');
      expect(JSON.stringify(res.body)).not.toContain('Holdem');
    }
    // Garbage token with no credentials: same 503, no lookup performed.
    const junk = await call(walletHandler, { query: { token: 'nope', provider: 'apple' } });
    expect(junk.statusCode).toBe(503);
    expect(junk.body.code).toBe('WALLET_SIGNING_NOT_CONFIGURED');
  });

  it('rejects bad provider and non-GET', async () => {
    const bad = await call(walletHandler, { query: { token: tokenFor(MEM_ACTIVE, 3), provider: 'samsung' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.body.code).toBe('INVALID_WALLET_PROVIDER');
    const post = await call(walletHandler, { method: 'POST', query: { provider: 'apple' } });
    expect(post.statusCode).toBe(405);
  });

  it('with credentials: issues a signed .pkpass and a Google save redirect for a live card', async () => {
    setEnv({ ...appleEnv, ...googleEnv });
    const apple = await call(walletHandler, { query: { token: tokenFor(MEM_ACTIVE, 3), provider: 'apple' } });
    expect(apple.statusCode).toBe(200);
    expect(apple.headers['content-type']).toBe('application/vnd.apple.pkpass');
    expect(apple.headers['content-disposition']).toContain('.pkpass');
    const files = readZip(apple.body);
    expect(cmsVerify(files)).toBe(true);
    const passText = files['pass.json'].toString('utf8');
    for (const v of Object.values(PII)) expect(passText).not.toContain(v);
    const pass = JSON.parse(passText);
    expect(pass.barcodes[0].message).toBe('CMD-JAQK-1001');
    // The in-memory DB does not resolve the poker_venues join, so the club
    // name falls back exactly as the web pass does.
    expect(pass.organizationName).toBe('Club Commander');
    expect(pass.generic.primaryFields[0].value).toBe('Ava Holdem');

    const google = await call(walletHandler, { query: { token: tokenFor(MEM_ACTIVE, 3), provider: 'google' } });
    expect(google.statusCode).toBe(302);
    const jwt = decodeJwt(google.headers.location);
    expect(jwt.claims.typ).toBe('savetowallet');
    expect(crypto.verify('sha256', Buffer.from(jwt.signingInput), googlePublicKey, jwt.signature)).toBe(true);
    for (const v of Object.values(PII)) expect(JSON.stringify(jwt.claims)).not.toContain(v);
  });

  it('with credentials: rejects invalid, forged, revoked (rotated card_version) and banned passes', async () => {
    setEnv({ ...appleEnv, ...googleEnv });
    const invalid = await call(walletHandler, { query: { token: 'mp1.abc.def', provider: 'apple' } });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body.code).toBe('INVALID_PASS_TOKEN');

    const good = tokenFor(MEM_ACTIVE, 3);
    const forged = `${good.slice(0, -4)}AAAA`;
    const forgedRes = await call(walletHandler, { query: { token: forged, provider: 'google' } });
    expect(forgedRes.statusCode).toBe(400);

    // Card rotated from v2 to v3: the old v2 link must not produce a pass.
    for (const provider of ['apple', 'google']) {
      const revoked = await call(walletHandler, { query: { token: tokenFor(MEM_ACTIVE, 2), provider } });
      expect(revoked.statusCode).toBe(409);
      expect(revoked.body.code).toBe('PASS_REPLACED');
      expect(revoked.headers.location).toBeUndefined();
    }

    const banned = await call(walletHandler, { query: { token: tokenFor(MEM_BANNED, 1), provider: 'apple' } });
    expect(banned.statusCode).toBe(409);
    expect(banned.body.code).toBe('PASS_INACTIVE');
  });

  it('web pass reports wallet flags: both false unconfigured, true per configured provider, false for revoked', async () => {
    const off = await call(memberPassHandler, { query: { t: tokenFor(MEM_ACTIVE, 3) } });
    expect(off.statusCode).toBe(200);
    expect(off.body.data.valid).toBe(true);
    expect(off.body.data.wallet).toEqual({ apple: false, google: false });

    setEnv({ ...appleEnv });
    const appleOnly = await call(memberPassHandler, { query: { t: tokenFor(MEM_ACTIVE, 3) } });
    expect(appleOnly.body.data.wallet).toEqual({ apple: true, google: false });

    setEnv({ ...appleEnv, ...googleEnv });
    const revoked = await call(memberPassHandler, { query: { t: tokenFor(MEM_ACTIVE, 2) } });
    expect(revoked.body.data.valid).toBe(false);
    expect(revoked.body.data.wallet).toEqual({ apple: false, google: false });
  });
});

describe('pass page wiring', () => {
  it('shows wallet buttons only from server capability flags and only for a valid pass', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'pages/commander/pass/[token].js'), 'utf8');
    expect(src).toContain('/api/commander/public/member-pass-wallet');
    expect(src).toContain('passData?.valid && passData?.wallet?.apple');
    expect(src).toContain('passData?.valid && passData?.wallet?.google');
    expect(src).not.toMatch(/[–—]/);
  });
});
