// The real caller of a Home Games join-code lookup relayed by smarter.poker.
// HG-RELAY-CLIENT-ADDRESS-1
//
// smarter.poker relays /api/commander/home-games/join/<code> to this site
// (World Hub pages/api/commander/home-games/join/[code].js). Every relayed
// request reaches this site from smarter.poker's own address, so counting
// wrong codes by "the address this site sees" put every signed-out guesser on
// smarter.poker into ONE bucket: 30 wrong codes from anyone there locked the
// lookup for everyone there for 15 minutes.
//
// The relay now sends the address it saw, signed. The key is derived from
// SUPABASE_JWT_SECRET, which both sites hold for the same Supabase project,
// under a label used for nothing else. A signature binds the address to the
// code and to a 60-second window, so it cannot be replayed for other codes or
// later. Anything that does not verify is ignored and the request is counted
// on the address this site sees, exactly as before: a guess is never let
// through uncounted. The World Hub copy of this file is
// src/lib/commander/relayClientAddress.mjs; the two must sign and verify the
// same bytes (tests/unit/relayClientAddress.law.test.js and the World Hub law
// both check a fixed vector).
import crypto from 'node:crypto';

export const RELAY_CLIENT_HEADER = 'x-sp-relay-client';
export const RELAY_KEY_LABEL = 'smarter-poker/home-games-relay-client-address/v1';
export const RELAY_MAX_AGE_SECONDS = 60;

function relayKey(secret) {
  if (typeof secret !== 'string' || secret.length < 16) return null;
  return crypto.createHmac('sha256', secret).update(RELAY_KEY_LABEL).digest();
}

function signature(key, seconds, address, code) {
  return crypto.createHmac('sha256', key).update(`v1|${seconds}|${address}|${code}`).digest('hex');
}

export function signRelayClient({ address, code, nowMs = Date.now(), secret = process.env.SUPABASE_JWT_SECRET } = {}) {
  const key = relayKey(secret);
  if (!key || typeof address !== 'string' || !address || address.length > 64 || typeof code !== 'string' || !code) return null;
  const seconds = Math.floor(nowMs / 1000);
  return `v1.${seconds}.${Buffer.from(address, 'utf8').toString('base64url')}.${signature(key, seconds, address, code)}`;
}

// The address the relay vouches for, or null when the header is absent,
// malformed, stale, for another code, or signed with another key.
export function verifiedRelayClient(req, { nowMs = Date.now(), secret = process.env.SUPABASE_JWT_SECRET } = {}) {
  try {
    const raw = req?.headers?.[RELAY_CLIENT_HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string' || value.length > 300) return null;
    const parts = value.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1' || !/^\d{1,12}$/.test(parts[1]) || !/^[0-9a-f]{64}$/.test(parts[3])) return null;
    const seconds = Number(parts[1]);
    if (Math.abs(Math.floor(nowMs / 1000) - seconds) > RELAY_MAX_AGE_SECONDS) return null;
    const address = Buffer.from(parts[2], 'base64url').toString('utf8');
    if (!address || address.length > 64 || !/^[0-9A-Fa-f:.]+$/.test(address)) return null;
    const rawCode = Array.isArray(req?.query?.code) ? req.query.code[0] : req?.query?.code;
    const code = typeof rawCode === 'string' ? rawCode : '';
    const key = relayKey(secret);
    if (!key || !code) return null;
    const expected = Buffer.from(signature(key, seconds, address, code), 'hex');
    const given = Buffer.from(parts[3], 'hex');
    return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? address : null;
  } catch {
    return null;
  }
}

// The request as the limiter should count it (LOAD-MODEL-CARD-ROOM-1,
// 2026-12-21). The in-memory lookup cap counted every relayed signed-out
// lookup on the address this site sees, which for a relayed request is
// smarter.poker's own: everyone looking up a club code through smarter.poker
// shared one allowance per relay address. When the relay vouches for the
// caller's address, the limiter now sees that address instead; anything that
// does not verify is counted exactly as before. The handler keeps the real
// request.
export function requestAsRelayedClient(req, opts) {
  const address = verifiedRelayClient(req, opts);
  if (!address) return req;
  const { 'x-forwarded-for': _hops, ...headers } = req.headers || {};
  const request = Object.create(req);
  request.headers = { ...headers, 'x-real-ip': address };
  return request;
}
