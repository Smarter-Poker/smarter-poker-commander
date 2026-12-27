/**
 * Cryptographically Verified Social "Brag Card" Contract (P2-32).
 *
 * Shared by Club Commander and Smarter.Poker World Hub so tournament cashes,
 * high-hand jackpots, league podiums, and verified live sessions generate
 * tamper-proof signed tokens (`v1.<payloadB64Url>.<hmacB64Url>`) that any
 * viewer or social preview endpoint can verify before rendering an official
 * "Verified By Club Commander" badge and QR referral link.
 */
import crypto from 'node:crypto';

export const BRAG_CARD_KINDS = new Set([
  'tournament_finish',
  'high_hand',
  'league_standing',
  'verified_session',
]);

function toBase64Url(input) {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(b64url) {
  const padded = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

export function normalizeBragCardPayload(raw = {}) {
  const kind = String(raw.kind || '').trim();
  if (!BRAG_CARD_KINDS.has(kind)) {
    throw new Error(`Unsupported brag card kind: ${kind || 'empty'}`);
  }
  const venueId = Number(raw.venueId ?? raw.venue_id);
  if (!Number.isInteger(venueId) || venueId <= 0) {
    throw new Error('Brag card requires a positive integer venueId');
  }
  const venueName = String(raw.venueName ?? raw.venue_name ?? 'Poker Room').trim().slice(0, 120);
  const playerAlias = String(raw.playerAlias ?? raw.player_name ?? 'Player').trim().slice(0, 80);
  const headline = String(raw.headline || '').trim().slice(0, 140);
  const statPrimary = String(raw.statPrimary || '').trim().slice(0, 80);
  const statSecondary = String(raw.statSecondary || '').trim().slice(0, 80);
  const eventDate = String(raw.eventDate || new Date().toISOString().slice(0, 10)).trim().slice(0, 32);
  const referenceId = String(raw.referenceId || '').trim().slice(0, 96);
  const referralCode = raw.referralCode ? String(raw.referralCode).trim().slice(0, 48) : null;
  const issuedAt = Number.isFinite(Number(raw.issuedAt)) ? Math.trunc(Number(raw.issuedAt)) : Math.trunc(Date.now() / 1000);

  if (!headline || !statPrimary || !referenceId) {
    throw new Error('Brag card requires headline, statPrimary, and referenceId');
  }

  return {
    v: 1,
    kind,
    venueId,
    venueName,
    playerAlias,
    headline,
    statPrimary,
    statSecondary,
    eventDate,
    referenceId,
    referralCode,
    issuedAt,
  };
}

export function signBragCardPayload(rawPayload, secret) {
  if (!secret || typeof secret !== 'string' || secret.trim().length < 16) {
    throw new Error('Brag card signing secret must be at least 16 characters');
  }
  const normalized = normalizeBragCardPayload(rawPayload);
  const bodyB64 = toBase64Url(JSON.stringify(normalized));
  const mac = crypto
    .createHmac('sha256', secret.trim())
    .update(`v1.${bodyB64}`)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return {
    token: `v1.${bodyB64}.${mac}`,
    payload: normalized,
  };
}

export function verifyBragCardToken(token, secret) {
  if (!token || typeof token !== 'string' || !secret || typeof secret !== 'string' || secret.trim().length < 16) {
    return { valid: false, reason: 'missing_token_or_secret', payload: null };
  }
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    return { valid: false, reason: 'malformed_token', payload: null };
  }
  const [, bodyB64, providedMac] = parts;
  const expectedMac = crypto
    .createHmac('sha256', secret.trim())
    .update(`v1.${bodyB64}`)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  const a = Buffer.from(providedMac, 'utf8');
  const b = Buffer.from(expectedMac, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'invalid_signature', payload: null };
  }

  try {
    const parsed = JSON.parse(fromBase64Url(bodyB64));
    const normalized = normalizeBragCardPayload(parsed);
    return { valid: true, reason: null, payload: normalized };
  } catch {
    return { valid: false, reason: 'invalid_payload', payload: null };
  }
}

export function buildBragCardReferralUrl(baseOrigin = 'https://smarter.poker', payload = {}) {
  const origin = String(baseOrigin || 'https://smarter.poker').replace(/\/+$/, '');
  const venueId = encodeURIComponent(String(payload.venueId || ''));
  const params = new URLSearchParams({ src: 'brag_card', kind: String(payload.kind || 'verified') });
  if (payload.referralCode) params.set('ref', String(payload.referralCode));
  return `${origin}/hub/commander/venues/${venueId}?${params.toString()}`;
}

export default {
  BRAG_CARD_KINDS,
  normalizeBragCardPayload,
  signBragCardPayload,
  verifyBragCardToken,
  buildBragCardReferralUrl,
};
