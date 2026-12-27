/**
 * Native Apple Wallet (.pkpass) & Google Wallet (RS256 Save JWT) Pass Builder
 * (Server-Only - imports node:crypto & node:zlib; NEVER import in client pages)
 *
 * Security & Privacy Invariants:
 *  - Encodes ONLY static `getMemberCardQrPayload(member)` (`qr_code` or `member_number`)
 *    into the Wallet QR barcode (NEVER 60-second rotating `CMDV2` tokens).
 *  - Zero sensitive PII (no email, phone, DOB, address, or government ID numbers).
 *  - Apple `.pkpass` uses pure-Node ASN.1 DER CMS/PKCS#7 detached `SignedData`
 *    over `manifest.json` (SHA-1 file hashes + RSA-SHA256 CMS signature + signer
 *    & WWDR certificates) packed via `buildZipArchive`.
 *  - Google Wallet Save link uses pure-Node RS256 JWT (`typ: 'savetowallet'`).
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { buildZipArchive, crc32 } from './zipBuilder';
import { getMemberCardQrPayload } from './memberCardQr';

const DEFAULT_PUBLIC_ORIGIN = 'https://commander.smarter.poker';

function readEnvPem(env, pemKey, b64Key) {
  const safeEnv = env || {};
  const rawPem = typeof safeEnv[pemKey] === 'string' ? safeEnv[pemKey].trim() : '';
  if (rawPem) {
    return rawPem.replace(/\\n/g, '\n');
  }
  const rawB64 = typeof safeEnv[b64Key] === 'string' ? safeEnv[b64Key].trim() : '';
  if (rawB64) {
    try {
      const decoded = Buffer.from(rawB64, 'base64').toString('utf8').trim();
      if (decoded) return decoded;
    } catch {
      return '';
    }
  }
  return '';
}

function trimEnvVal(env, key) {
  return typeof env?.[key] === 'string' ? env[key].trim() : '';
}

export function getAppleWalletConfig(env = process.env) {
  const passTypeId = trimEnvVal(env, 'APPLE_WALLET_PASS_TYPE_ID');
  const teamId = trimEnvVal(env, 'APPLE_WALLET_TEAM_ID');
  const signerCertPem = readEnvPem(env, 'APPLE_WALLET_SIGNER_CERT_PEM', 'APPLE_WALLET_SIGNER_CERT_B64');
  const signerKeyPem = readEnvPem(env, 'APPLE_WALLET_SIGNER_KEY_PEM', 'APPLE_WALLET_SIGNER_KEY_B64');
  const wwdrCertPem = readEnvPem(env, 'APPLE_WALLET_WWDR_CERT_PEM', 'APPLE_WALLET_WWDR_CERT_B64');

  if (!passTypeId || !teamId || !signerCertPem || !signerKeyPem || !wwdrCertPem) {
    return null;
  }

  return {
    passTypeId,
    teamId,
    signerCertPem,
    signerKeyPem,
    wwdrCertPem,
  };
}

export function getGoogleWalletConfig(env = process.env) {
  const issuerId = trimEnvVal(env, 'GOOGLE_WALLET_ISSUER_ID');
  const serviceAccountEmail = trimEnvVal(env, 'GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL');
  const privateKeyPem = readEnvPem(env, 'GOOGLE_WALLET_PRIVATE_KEY', 'GOOGLE_WALLET_PRIVATE_KEY_B64');

  if (!issuerId || !serviceAccountEmail || !privateKeyPem) {
    return null;
  }

  return {
    issuerId,
    serviceAccountEmail,
    privateKeyPem,
  };
}

export function getWalletCapabilities(env = process.env) {
  return {
    appleConfigured: Boolean(getAppleWalletConfig(env)),
    googleConfigured: Boolean(getGoogleWalletConfig(env)),
  };
}

/**
 * Derive a deterministic >= 32-char Apple PassKit `authenticationToken` for a member.
 * Apple PassKit requires `authenticationToken` to be at least 16 characters.
 */
export function deriveWalletPassAuthToken(memberId, secret) {
  const cleanMemberId = String(memberId || '').trim();
  const cleanSecret = String(secret || '').trim();
  if (!cleanMemberId) {
    throw new Error('Member ID Is Required To Derive Wallet Pass Authentication Token');
  }
  if (!cleanSecret || cleanSecret.length < 8) {
    throw new Error('Wallet Pass Secret Must Be At Least 8 Characters');
  }
  return crypto
    .createHmac('sha256', cleanSecret)
    .update(`commander-wallet-pass-v1:${cleanMemberId}`, 'utf8')
    .digest('hex');
}

/**
 * Compute SHA-256 hex digest of an Apple PassKit `authenticationToken` for DB storage
 * in `commander_wallet_pass_registrations.auth_token_hash` (never store raw tokens).
 */
export function hashWalletPassAuthToken(token) {
  const clean = String(token || '').trim();
  if (!clean) {
    throw new Error('Authentication Token Is Required For Hashing');
  }
  return crypto.createHash('sha256').update(clean, 'utf8').digest('hex');
}

export function normalizeWalletWebServiceUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  try {
    const parsed = new URL(s);
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalHttp) return null;
    return s.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function normalizeWalletVenueLocation(venueLocation, fallbackVenueName = 'Club Commander') {
  if (!venueLocation || typeof venueLocation !== 'object') return null;
  const rawLat = venueLocation.latitude ?? venueLocation.lat;
  const rawLng = venueLocation.longitude ?? venueLocation.lng;
  if (rawLat === null || rawLat === undefined || rawLat === '' || rawLng === null || rawLng === undefined || rawLng === '') {
    return null;
  }
  const latitude = Number(rawLat);
  const longitude = Number(rawLng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  if (latitude === 0 && longitude === 0) return null;

  const relevantText = String(
    venueLocation.relevantText || `Welcome To ${String(fallbackVenueName || 'Club Commander').trim()} - Tap For Fast Floor Check-In`
  )
    .trim()
    .slice(0, 140);

  const out = {
    latitude,
    longitude,
    relevantText,
  };
  const maxDist = Number(venueLocation.maxDistance);
  if (Number.isFinite(maxDist) && maxDist > 0 && maxDist <= 5000) {
    out.maxDistance = Math.round(maxDist);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Minimal Pure-Node Solid PNG Generator (for Apple Wallet icon / logo assets)
// ---------------------------------------------------------------------------

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildSolidPngBuffer(width, height, r, g, b, a = 255) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter type None
    for (let x = 0; x < width; x += 1) {
      const px = rowOff + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

let _cachedWalletAssets = null;
function getBundledWalletPngAssets(theme = 'light') {
  const key = theme === 'dark' ? 'dark' : 'light';
  if (!_cachedWalletAssets) _cachedWalletAssets = {};
  if (!_cachedWalletAssets[key]) {
    // Smarter.Poker key blue #2D53D3 on both themes.
    const [r, g, b] = [45, 83, 211];
    _cachedWalletAssets[key] = {
      'icon.png': buildSolidPngBuffer(29, 29, r, g, b, 255),
      'icon@2x.png': buildSolidPngBuffer(58, 58, r, g, b, 255),
      'logo.png': buildSolidPngBuffer(32, 32, r, g, b, 255),
      'logo@2x.png': buildSolidPngBuffer(64, 64, r, g, b, 255),
    };
  }
  return _cachedWalletAssets[key];
}

// ---------------------------------------------------------------------------
// Pure-Node ASN.1 DER Encoder & X.509 TBSCertificate Issuer/Serial Extractor
// ---------------------------------------------------------------------------

function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const body = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

function derSequence(items) {
  return derTag(0x30, items);
}

function derSet(items) {
  const sorted = [...items].sort((a, b) => Buffer.compare(a, b));
  return derTag(0x31, sorted);
}

function derIntegerSmall(n) {
  return derTag(0x02, Buffer.from([n & 0xff]));
}

function derOctetString(buf) {
  return derTag(0x04, buf);
}

function derNull() {
  return Buffer.from([0x05, 0x00]);
}

function derOid(dotString) {
  const parts = String(dotString).split('.').map((p) => Number(p));
  if (parts.length < 2) throw new Error('Invalid OID');
  const bytes = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i];
    if (val === 0) {
      bytes.push(0);
      continue;
    }
    const enc = [];
    enc.unshift(val & 0x7f);
    val = Math.floor(val / 128);
    while (val > 0) {
      enc.unshift((val & 0x7f) | 0x80);
      val = Math.floor(val / 128);
    }
    bytes.push(...enc);
  }
  return derTag(0x06, Buffer.from(bytes));
}

function derUtcTime(date = new Date()) {
  const d = date instanceof Date ? date : new Date();
  const yy = String(d.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function readDerTlv(buf, offset) {
  if (offset >= buf.length) {
    throw new Error('Unexpected End Of ASN.1 DER Stream');
  }
  const tag = buf[offset];
  const lenByte = buf[offset + 1];
  let length = 0;
  let headerLen = 2;
  if ((lenByte & 0x80) === 0) {
    length = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || offset + 2 + numOctets > buf.length) {
      throw new Error('Unsupported ASN.1 DER Length Encoding');
    }
    for (let i = 0; i < numOctets; i += 1) {
      length = (length << 8) | buf[offset + 2 + i];
    }
    headerLen = 2 + numOctets;
  }
  const valueStart = offset + headerLen;
  const end = valueStart + length;
  if (end > buf.length) {
    throw new Error('Truncated ASN.1 DER Element');
  }
  return {
    tag,
    start: offset,
    valueStart,
    end,
    raw: buf.subarray(offset, end),
    value: buf.subarray(valueStart, end),
  };
}

function pemToDer(pem) {
  const clean = String(pem || '').trim();
  const match = clean.match(/-----BEGIN [A-Z0-9 ]+-----([\s\S]*?)-----END [A-Z0-9 ]+-----/);
  if (!match) {
    throw new Error('Invalid PEM Certificate Format');
  }
  const b64 = match[1].replace(/\s+/g, '');
  return Buffer.from(b64, 'base64');
}

function extractCertIssuerAndSerialDer(certDer) {
  // Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signatureValue }
  const certSeq = readDerTlv(certDer, 0);
  if (certSeq.tag !== 0x30) throw new Error('Invalid X.509 Certificate SEQUENCE');

  const tbsSeq = readDerTlv(certDer, certSeq.valueStart);
  if (tbsSeq.tag !== 0x30) throw new Error('Invalid X.509 TBSCertificate SEQUENCE');

  let pos = tbsSeq.valueStart;
  const firstField = readDerTlv(certDer, pos);
  let serialTlv;
  if (firstField.tag === 0xa0) {
    // X.509 v2/v3 explicit [0] version present -> next is serialNumber
    pos = firstField.end;
    serialTlv = readDerTlv(certDer, pos);
  } else {
    // X.509 v1 -> first field is serialNumber
    serialTlv = firstField;
  }
  if (serialTlv.tag !== 0x02) throw new Error('Invalid X.509 Certificate SerialNumber');

  // Skip signature AlgorithmIdentifier SEQUENCE
  const sigAlgTlv = readDerTlv(certDer, serialTlv.end);
  if (sigAlgTlv.tag !== 0x30) throw new Error('Invalid X.509 Signature AlgorithmIdentifier');

  // Next element is issuer Name SEQUENCE
  const issuerTlv = readDerTlv(certDer, sigAlgTlv.end);
  if (issuerTlv.tag !== 0x30) throw new Error('Invalid X.509 Certificate Issuer Name');

  return {
    issuerDer: issuerTlv.raw,
    serialDer: serialTlv.raw,
  };
}

// OIDs per RFC 5652 & PKCS#7
const OID_ID_DATA = '1.2.840.113549.1.7.1';
const OID_ID_SIGNED_DATA = '1.2.840.113549.1.7.2';
const OID_CONTENT_TYPE = '1.2.840.113549.1.9.3';
const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';
const OID_SHA256 = '2.16.840.1.101.3.4.2.1';
const OID_SHA256_WITH_RSA = '1.2.840.113549.1.1.11';

/**
 * Build a detached CMS/PKCS#7 DER `SignedData` signature over `manifestBytes`
 * using `signerCertPem`, `signerKeyPem`, and `wwdrCertPem`.
 */
export function buildCmsDetachedSignature({
  contentBuffer,
  signerCertPem,
  signerKeyPem,
  wwdrCertPem,
  signingDate = new Date(),
}) {
  const signerCertDer = pemToDer(signerCertPem);
  const wwdrCertDer = pemToDer(wwdrCertPem);
  const { issuerDer, serialDer } = extractCertIssuerAndSerialDer(signerCertDer);

  const contentHash = crypto.createHash('sha256').update(contentBuffer).digest();

  const sha256AlgId = derSequence([derOid(OID_SHA256), derNull()]);
  const rsaSha256AlgId = derSequence([derOid(OID_SHA256_WITH_RSA), derNull()]);

  const attrContentType = derSequence([
    derOid(OID_CONTENT_TYPE),
    derSet([derOid(OID_ID_DATA)]),
  ]);
  const attrSigningTime = derSequence([
    derOid(OID_SIGNING_TIME),
    derSet([derUtcTime(signingDate)]),
  ]);
  const attrMessageDigest = derSequence([
    derOid(OID_MESSAGE_DIGEST),
    derSet([derOctetString(contentHash)]),
  ]);

  // RFC 5652 §5.4: DER-sorted SET OF Attribute with tag 0x31 for signing,
  // and tag [0] IMPLICIT (0xA0) when embedded in SignerInfo.
  const sortedAttrs = [attrContentType, attrSigningTime, attrMessageDigest].sort((a, b) => Buffer.compare(a, b));
  const signedAttrsForDigest = derTag(0x31, sortedAttrs);
  const signedAttrsImplicit = derTag(0xa0, sortedAttrs);

  const rawSignature = crypto.sign('sha256', signedAttrsForDigest, signerKeyPem);

  const issuerAndSerial = derSequence([issuerDer, serialDer]);

  const signerInfo = derSequence([
    derIntegerSmall(1),
    issuerAndSerial,
    sha256AlgId,
    signedAttrsImplicit,
    rsaSha256AlgId,
    derOctetString(rawSignature),
  ]);

  const encapContentInfo = derSequence([derOid(OID_ID_DATA)]);

  // certificates [0] IMPLICIT CertificateSet
  const certificatesImplicit = derTag(0xa0, [signerCertDer, wwdrCertDer]);

  const signedData = derSequence([
    derIntegerSmall(1),
    derSet([sha256AlgId]),
    encapContentInfo,
    certificatesImplicit,
    derSet([signerInfo]),
  ]);

  // ContentInfo ::= SEQUENCE { contentType id-signedData, content [0] EXPLICIT SignedData }
  return derSequence([
    derOid(OID_ID_SIGNED_DATA),
    derTag(0xa0, signedData),
  ]);
}

function safeDisplayName(member) {
  return `${member?.first_name || ''} ${member?.last_name || ''}`.trim() || 'Member';
}

function safeTierLabel(member) {
  return String(member?.membership_tier || 'Member').replace(/_/g, ' ').toUpperCase();
}

function resolveQrForWallet(member, explicitQrPayload) {
  const qr = String(explicitQrPayload || getMemberCardQrPayload(member) || '').trim();
  if (!qr || qr.toUpperCase().startsWith('CMDV2.')) {
    const fallback = getMemberCardQrPayload(member);
    if (!fallback) {
      throw new Error('Member Has No Static QR Code Or Member Number For Wallet Pass');
    }
    return fallback;
  }
  return qr;
}

/**
 * Build a signed RS256 Google Wallet Save URL (`https://pay.google.com/gp/v/save/<jwt>`).
 * Strictly zero contact/ID PII; embeds only static club QR code and card-face metadata.
 */
export function buildGoogleWalletSaveUrl({
  member,
  venueName = 'Club Commander',
  qrPayload = null,
  theme = 'light',
  env = process.env,
} = {}) {
  const cfg = getGoogleWalletConfig(env);
  if (!cfg) {
    const err = new Error('Google Wallet Signing Is Not Configured');
    err.code = 'WALLET_SIGNING_NOT_CONFIGURED';
    throw err;
  }
  if (!member || typeof member !== 'object') {
    throw new Error('Valid Member Record Is Required');
  }

  const staticQr = resolveQrForWallet(member, qrPayload);
  const cleanVenue = String(venueName || 'Club Commander').trim().slice(0, 120);
  const fullName = safeDisplayName(member).slice(0, 120);
  const tierLabel = safeTierLabel(member).slice(0, 40);
  const memberNum = String(member.member_number || staticQr).trim().slice(0, 64);
  const cardVersion = Math.max(1, Number(member.card_version) || 1);
  const safeVenueId = String(member.venue_id || '0').replace(/[^A-Za-z0-9_-]/g, '');
  const safeMemberId = String(member.id || 'member').replace(/[^A-Za-z0-9_.-]/g, '');

  const origin = (
    trimEnvVal(env, 'COMMANDER_PUBLIC_ORIGIN') ||
    trimEnvVal(env, 'NEXT_PUBLIC_COMMANDER_ORIGIN') ||
    trimEnvVal(env, 'NEXT_PUBLIC_COMMANDER_URL') ||
    DEFAULT_PUBLIC_ORIGIN
  ).replace(/\/+$/, '');

  const objectId = `${cfg.issuerId}.cmd_${safeVenueId}_${safeMemberId}_v${cardVersion}`;
  const classId = `${cfg.issuerId}.commander_member_pass`;

  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: cfg.serviceAccountEmail,
    aud: 'google',
    typ: 'savetowallet',
    iat: Math.floor(Date.now() / 1000),
    origins: [origin],
    payload: {
      // The class is sent with the object so the first save creates it; an
      // issuer needs no separate class-insert call before go-live.
      genericClasses: [{ id: classId }],
      genericObjects: [
        {
          id: objectId,
          classId,
          genericType: 'GENERIC_TYPE_UNSPECIFIED',
          state: 'ACTIVE',
          hexBackgroundColor: theme === 'dark' ? '#000000' : '#2D53D3',
          cardTitle: {
            defaultValue: { language: 'en-US', value: cleanVenue },
          },
          subheader: {
            defaultValue: { language: 'en-US', value: tierLabel },
          },
          header: {
            defaultValue: { language: 'en-US', value: fullName },
          },
          barcode: {
            type: 'QR_CODE',
            value: staticQr,
            alternateText: memberNum,
          },
          textModulesData: [
            { id: 'member_number', header: 'MEMBER ID', body: memberNum },
            { id: 'tier', header: 'MEMBERSHIP TIER', body: tierLabel },
          ],
        },
      ],
    },
  };

  const headerB64 = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigB64 = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), cfg.privateKeyPem).toString('base64url');

  return `https://pay.google.com/gp/v/save/${signingInput}.${sigB64}`;
}

/**
 * Build a complete signed Apple Wallet `.pkpass` ZIP Buffer containing:
 *   - `pass.json`
 *   - `icon.png`, `icon@2x.png`, `logo.png`, `logo@2x.png`
 *   - `manifest.json` (SHA-1 hex digest of every bundled pass file)
 *   - `signature` (DER CMS/PKCS#7 detached SignedData over `manifest.json`)
 */
export function buildApplePkpassBuffer({
  member,
  venueName = 'Club Commander',
  qrPayload = null,
  theme = 'light',
  webServiceUrl = null,
  authenticationToken = null,
  venueLocation = null,
  env = process.env,
} = {}) {
  const cfg = getAppleWalletConfig(env);
  if (!cfg) {
    const err = new Error('Apple Wallet Signing Is Not Configured');
    err.code = 'WALLET_SIGNING_NOT_CONFIGURED';
    throw err;
  }
  if (!member || typeof member !== 'object') {
    throw new Error('Valid Member Record Is Required');
  }

  const staticQr = resolveQrForWallet(member, qrPayload);
  const cleanVenue = String(venueName || 'Club Commander').trim().slice(0, 120);
  const fullName = safeDisplayName(member).slice(0, 120);
  const tierLabel = safeTierLabel(member).slice(0, 40);
  const memberNum = String(member.member_number || staticQr).trim().slice(0, 64);
  const cardVersion = Math.max(1, Number(member.card_version) || 1);
  const isDark = theme === 'dark';

  const cleanWebServiceUrl = normalizeWalletWebServiceUrl(webServiceUrl);
  const cleanAuthToken = typeof authenticationToken === 'string' ? authenticationToken.trim() : '';
  const cleanVenueLocation = normalizeWalletVenueLocation(venueLocation, cleanVenue);

  const auxiliaryFields = [];
  if (member.comp_balance !== undefined && member.comp_balance !== null && Number.isFinite(Number(member.comp_balance))) {
    const comps = Math.max(0, Number(member.comp_balance));
    auxiliaryFields.push({
      key: 'comps',
      label: 'COMPS',
      value: `$${comps.toFixed(2)}`,
    });
  }
  if (member.time_balance_minutes !== undefined && member.time_balance_minutes !== null && Number.isFinite(Number(member.time_balance_minutes))) {
    const mins = Math.max(0, Math.trunc(Number(member.time_balance_minutes)));
    auxiliaryFields.push({
      key: 'time_bank',
      label: 'CARD TIME',
      value: `${mins}m`,
    });
  }

  const passJsonObj = {
    formatVersion: 1,
    passTypeIdentifier: cfg.passTypeId,
    serialNumber: `${member.venue_id}-${member.id}-v${cardVersion}`,
    teamIdentifier: cfg.teamId,
    organizationName: cleanVenue,
    description: `${cleanVenue} Digital Member Pass`,
    backgroundColor: isDark ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)',
    foregroundColor: isDark ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)',
    labelColor: isDark ? 'rgb(189, 208, 226)' : 'rgb(45, 83, 211)',
    // A membership pass belongs to one person: no AirDrop / share sheet.
    sharingProhibited: true,
    logoText: cleanVenue,
    ...(cleanWebServiceUrl && cleanAuthToken.length >= 16
      ? {
          webServiceURL: cleanWebServiceUrl,
          authenticationToken: cleanAuthToken,
        }
      : {}),
    ...(cleanVenueLocation
      ? {
          locations: [cleanVenueLocation],
        }
      : {}),
    barcodes: [
      {
        format: 'PKBarcodeFormatQR',
        message: staticQr,
        messageEncoding: 'iso-8859-1',
        altText: memberNum,
      },
    ],
    barcode: {
      format: 'PKBarcodeFormatQR',
      message: staticQr,
      messageEncoding: 'iso-8859-1',
      altText: memberNum,
    },
    generic: {
      primaryFields: [
        { key: 'member', label: 'MEMBER', value: fullName },
      ],
      secondaryFields: [
        { key: 'tier', label: 'TIER', value: tierLabel },
        { key: 'number', label: 'MEMBER ID', value: memberNum },
      ],
      ...(auxiliaryFields.length > 0 ? { auxiliaryFields } : {}),
    },
  };

  const passJsonBuf = Buffer.from(JSON.stringify(passJsonObj, null, 2), 'utf8');
  const assets = getBundledWalletPngAssets(isDark ? 'dark' : 'light');

  const files = [
    { name: 'pass.json', content: passJsonBuf },
    { name: 'icon.png', content: assets['icon.png'] },
    { name: 'icon@2x.png', content: assets['icon@2x.png'] },
    { name: 'logo.png', content: assets['logo.png'] },
    { name: 'logo@2x.png', content: assets['logo@2x.png'] },
  ];

  // Apple PassKit manifest.json maps each bundled filename to its SHA-1 hex digest
  const manifest = {};
  for (const file of files) {
    manifest[file.name] = crypto.createHash('sha1').update(file.content).digest('hex');
  }
  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');

  const signatureBuf = buildCmsDetachedSignature({
    contentBuffer: manifestBuf,
    signerCertPem: cfg.signerCertPem,
    signerKeyPem: cfg.signerKeyPem,
    wwdrCertPem: cfg.wwdrCertPem,
  });

  return buildZipArchive([
    ...files,
    { name: 'manifest.json', content: manifestBuf },
    { name: 'signature', content: signatureBuf },
  ]);
}
