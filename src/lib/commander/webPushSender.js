/**
 * Server-Only Native WebPush (RFC 8292 VAPID ES256 + RFC 8291 AES-128-GCM) Sender
 *
 * Zero external npm dependencies — uses only Node.js built-in `crypto` and `fetch`.
 * NEVER import this module from any browser/client component (server API routes only).
 *
 * Subscription stores supported (matching Commander schema):
 *  1. `commander_venue_settings.desk_customization.tc_config.push_subscriptions`
 *     (written by `pages/api/notifications/push-subscribe.js` for waitlist & floor staff)
 *  2. `commander_push_subscriptions` table
 *     (`id, user_id, venue_id, endpoint, subscription_data, is_active`)
 *
 * Expired endpoints (HTTP 404 / 410 from push service) are automatically pruned.
 * When VAPID keys are absent, returns `{ sent: 0, skipped: 'vapid_unconfigured' }` cleanly.
 */
import crypto from 'crypto';
import { isBrowserPushEndpoint } from './pushEndpoint';
import { patchDeskKeyIfUnchanged } from './deskCustomizationWrite';

const DEFAULT_VAPID_SUBJECT = 'mailto:support@smarter.poker';
const DEFAULT_TTL_SECONDS = 3600;
const RECORD_SIZE = 4096;

function base64UrlEncode(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  const safe = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!safe) return Buffer.alloc(0);
  const pad = '='.repeat((4 - (safe.length % 4)) % 4);
  return Buffer.from(safe + pad, 'base64');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

/**
 * Returns true when both VAPID keys are present in env (or explicit override).
 */
export function isWebPushConfigured(env = process.env) {
  const pub = String(env?.NEXT_PUBLIC_VAPID_PUBLIC_KEY || env?.VAPID_PUBLIC_KEY || '').trim();
  const priv = String(env?.VAPID_PRIVATE_KEY || '').trim();
  return Boolean(pub && priv);
}

/**
 * Resolve EC P-256 signing KeyObject from either:
 *  - Raw base64url 32-byte private key + 65-byte uncompressed public key (standard VAPID format)
 *  - PEM private key string
 */
function importVapidPrivateKey(privateKeyStr, publicKeyStr) {
  const trimmedPriv = String(privateKeyStr || '').trim();
  if (trimmedPriv.includes('BEGIN')) {
    return crypto.createPrivateKey(trimmedPriv);
  }
  const pubBuf = base64UrlDecode(publicKeyStr);
  const privBuf = base64UrlDecode(trimmedPriv);
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
    throw new Error('Invalid VAPID Public Key: Expected 65-Byte Uncompressed P-256 Point');
  }
  if (privBuf.length !== 32) {
    throw new Error('Invalid VAPID Private Key: Expected 32-Byte P-256 Scalar');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: base64UrlEncode(pubBuf.subarray(1, 33)),
    y: base64UrlEncode(pubBuf.subarray(33, 65)),
    d: base64UrlEncode(privBuf),
  };
  return crypto.createPrivateKey({ key: jwk, format: 'jwk' });
}

/**
 * Build RFC 8292 VAPID ES256 Authorization header (`vapid t=<jwt>, k=<publicKey>`).
 */
export function buildVapidAuthHeader({
  endpoint,
  publicKey,
  privateKey,
  subject = DEFAULT_VAPID_SUBJECT,
  expirationSeconds = 12 * 3600,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
}) {
  const url = new URL(String(endpoint));
  const aud = url.origin;
  const exp = nowEpochSeconds + Math.min(Math.max(60, Number(expirationSeconds) || 3600), 24 * 3600);

  const headerB64 = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payloadB64 = base64UrlEncode(JSON.stringify({ aud, exp, sub: subject }));
  const signingInput = `${headerB64}.${payloadB64}`;

  const keyObj = importVapidPrivateKey(privateKey, publicKey);
  const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: keyObj,
    dsaEncoding: 'ieee-p1363',
  });

  const jwt = `${signingInput}.${base64UrlEncode(sig)}`;
  const cleanPub = base64UrlEncode(base64UrlDecode(publicKey));
  return {
    authorization: `vapid t=${jwt}, k=${cleanPub}`,
    jwt,
    publicKey: cleanPub,
  };
}

/**
 * Encrypt JSON/text payload according to RFC 8291 (`aes128gcm` content coding).
 *
 * Wire format:
 *   salt (16) || rs (4, big-endian uint32) || idlen (1 = 65) || as_public (65) || ciphertext + authTag (16)
 */
export function encryptWebPushPayload(payload, keys) {
  const p256dhStr = keys?.p256dh;
  const authStr = keys?.auth;
  if (!p256dhStr || !authStr) {
    throw new Error('Subscription Keys.p256dh And Keys.auth Are Required For RFC 8291 Encryption');
  }

  const uaPublic = base64UrlDecode(p256dhStr);
  const authSecret = base64UrlDecode(authStr);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid Subscriber p256dh Key');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid Subscriber Auth Secret');
  }

  const plaintext = Buffer.from(
    typeof payload === 'string' ? payload : JSON.stringify(payload || {}),
    'utf8'
  );

  // Ephemeral application server ECDH P-256 keypair
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // 65 bytes uncompressed
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const salt = crypto.randomBytes(16);

  // RFC 8291 Section 3.3: Key derivation
  const prkKey = hmacSha256(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    uaPublic,
    asPublic,
    Buffer.from([0x01]),
  ]);
  const ikm = hmacSha256(prkKey, keyInfo);

  // RFC 8188 Section 2.2-2.3: Content-Encryption Key (16 bytes) & Nonce (12 bytes)
  const prk = hmacSha256(salt, ikm);
  const cek = hmacSha256(
    prk,
    Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), Buffer.from([0x01])])
  ).subarray(0, 16);
  const nonce = hmacSha256(
    prk,
    Buffer.concat([Buffer.from('Content-Encoding: nonce\0', 'utf8'), Buffer.from([0x01])])
  ).subarray(0, 12);

  // Delimiter 0x02 marks final record per RFC 8188
  const paddedPlaintext = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(paddedPlaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const header = Buffer.alloc(16 + 4 + 1 + 65);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  const body = Buffer.concat([header, encrypted, authTag]);
  return {
    body,
    salt,
    serverPublicKey: asPublic,
    contentEncoding: 'aes128gcm',
  };
}

/**
 * Send a single WebPush notification to one subscription object `{ endpoint, keys: { p256dh, auth } }`.
 */
export async function sendWebPushNotification(subscription, payload, options = {}) {
  const env = options.env || process.env;
  const publicKey = String(options.publicKey || env?.NEXT_PUBLIC_VAPID_PUBLIC_KEY || env?.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = String(options.privateKey || env?.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(options.subject || env?.VAPID_SUBJECT || DEFAULT_VAPID_SUBJECT).trim();
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  if (!publicKey || !privateKey) {
    return { ok: false, sent: 0, skipped: 'vapid_unconfigured' };
  }

  const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint.trim() : '';
  // CMD-G 2026-12-10: never post to an address that is not a browser push
  // service, whatever is already stored (registration now refuses them).
  if (!endpoint || !isBrowserPushEndpoint(endpoint)) {
    return { ok: false, sent: 0, error: 'invalid_endpoint' };
  }

  if (typeof fetchImpl !== 'function') {
    return { ok: false, sent: 0, error: 'fetch_unavailable' };
  }

  const { authorization } = buildVapidAuthHeader({
    endpoint,
    publicKey,
    privateKey,
    subject,
  });

  const headers = {
    Authorization: authorization,
    TTL: String(options.ttl ?? DEFAULT_TTL_SECONDS),
    Urgency: options.urgency || 'high',
  };

  let body;
  if (subscription?.keys?.p256dh && subscription?.keys?.auth) {
    const encrypted = encryptWebPushPayload(payload, subscription.keys);
    headers['Content-Encoding'] = 'aes128gcm';
    headers['Content-Type'] = 'application/octet-stream';
    headers['Content-Length'] = String(encrypted.body.length);
    body = encrypted.body;
  } else {
    headers['Content-Length'] = '0';
  }

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body,
  });

  if (res.status === 404 || res.status === 410) {
    return { ok: false, sent: 0, expired: true, status: res.status };
  }
  if (!res.ok) {
    return { ok: false, sent: 0, expired: false, status: res.status };
  }
  return { ok: true, sent: 1, expired: false, status: res.status };
}

function normalizeTableSub(row) {
  if (!row) return null;
  const subData = row.subscription_data && typeof row.subscription_data === 'object' ? row.subscription_data : {};
  const endpoint = String(row.endpoint || subData.endpoint || '').trim();
  if (!endpoint) return null;
  return {
    source: 'table',
    id: row.id,
    endpoint,
    keys: subData.keys && typeof subData.keys === 'object' ? subData.keys : {},
  };
}

export async function pruneExpiredVenueSettingsSubs(supabase, venueId, expiredHashes) {
  if (!supabase || !venueId || expiredHashes.size === 0) return;
  try {
    const { data: settingsRow, error: readErr } = await supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization, updated_at')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (readErr || !settingsRow) return;
    const desk = settingsRow.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
    const subs = Array.isArray(tcConfig.push_subscriptions) ? tcConfig.push_subscriptions : [];
    const remaining = subs.filter((s) => !expiredHashes.has(s?.endpoint_hash) && !expiredHashes.has(s?.endpoint));
    if (remaining.length === subs.length) return;
    // 2026-12-10 (lane CMD-RPC): only push_subscriptions, under the row lock
    // and onto the version read; when another save landed in between the
    // prune is skipped (the next send prunes again) rather than rewriting the
    // whole value from a stale copy.
    const pruned = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRow,
      path: ['tc_config', 'push_subscriptions'],
      value: remaining,
    });
    const updErr = pruned.conflict ? null : pruned.error || null;
    if (updErr) {
      console.warn('[webPushSender] Failed to prune expired venue push subscriptions:', updErr.message || updErr);
    }
  } catch (err) {
    console.warn('[webPushSender] Prune settings subs warning:', err?.message || err);
  }
}

export async function pruneExpiredTableSubs(supabase, expiredIds) {
  if (!supabase || expiredIds.length === 0) return;
  try {
    const { error } = await supabase
      .from('commander_push_subscriptions')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .in('id', expiredIds);
    if (error) {
      console.warn('[webPushSender] Failed to deactivate expired push rows:', error.message || error);
    }
  } catch (err) {
    console.warn('[webPushSender] Prune table subs warning:', err?.message || err);
  }
}

/**
 * Send WebPush to a specific player (by `waitlistEntryId` and/or `playerId`) within a venue.
 * Non-blocking and safe: never throws; returns `{ sent, failed, expired_removed, skipped? }`.
 */
export async function sendWebPushToPlayer(supabase, {
  venueId = null,
  playerId = null,
  waitlistEntryId = null,
  payload = {},
  options = {},
} = {}) {
  try {
    if (!isWebPushConfigured(options.env || process.env) && !(options.publicKey && options.privateKey)) {
      return { sent: 0, skipped: 'vapid_unconfigured' };
    }
    if (!supabase || (!playerId && !waitlistEntryId)) {
      return { sent: 0, skipped: 'no_target' };
    }

    const targets = [];
    const seenEndpoints = new Set();

    // 1. Check `commander_venue_settings.desk_customization.tc_config.push_subscriptions`
    if (venueId && waitlistEntryId) {
      const { data: settingsRow, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle();
      if (settingsErr) {
        console.warn('[webPushSender] Settings lookup warning:', settingsErr.message || settingsErr);
      } else {
        const subs = settingsRow?.desk_customization?.tc_config?.push_subscriptions;
        if (Array.isArray(subs)) {
          for (const s of subs) {
            if (s?.waitlist_entry_id && String(s.waitlist_entry_id) === String(waitlistEntryId) && s.endpoint) {
              if (!seenEndpoints.has(s.endpoint)) {
                seenEndpoints.add(s.endpoint);
                targets.push({
                  source: 'settings',
                  endpoint_hash: s.endpoint_hash,
                  endpoint: s.endpoint,
                  keys: s.keys || {},
                });
              }
            }
          }
        }
      }
    }

    // 2. Check `commander_push_subscriptions` for playerId
    if (playerId) {
      const { data: rows, error: rowsErr } = await supabase
        .from('commander_push_subscriptions')
        .select('id, endpoint, subscription_data, is_active')
        .eq('user_id', playerId)
        .eq('is_active', true)
        .limit(20);
      if (rowsErr) {
        console.warn('[webPushSender] Table lookup warning:', rowsErr.message || rowsErr);
      } else if (Array.isArray(rows)) {
        for (const r of rows) {
          const norm = normalizeTableSub(r);
          if (norm && !seenEndpoints.has(norm.endpoint)) {
            seenEndpoints.add(norm.endpoint);
            targets.push(norm);
          }
        }
      }
    }

    if (targets.length === 0) {
      return { sent: 0, failed: 0, expired_removed: 0 };
    }

    let sent = 0;
    let failed = 0;
    const expiredSettings = new Set();
    const expiredTableIds = [];

    const results = await Promise.allSettled(
      targets.map((sub) => sendWebPushNotification(sub, payload, options))
    );

    results.forEach((res, idx) => {
      const sub = targets[idx];
      if (res.status === 'fulfilled' && res.value?.ok) {
        sent += 1;
      } else {
        failed += 1;
        if (res.status === 'fulfilled' && res.value?.expired) {
          if (sub.source === 'settings') {
            expiredSettings.add(sub.endpoint_hash || sub.endpoint);
          } else if (sub.source === 'table' && sub.id) {
            expiredTableIds.push(sub.id);
          }
        }
      }
    });

    if (expiredSettings.size > 0 && venueId) {
      await pruneExpiredVenueSettingsSubs(supabase, venueId, expiredSettings);
    }
    if (expiredTableIds.length > 0) {
      await pruneExpiredTableSubs(supabase, expiredTableIds);
    }

    return {
      sent,
      failed,
      expired_removed: expiredSettings.size + expiredTableIds.length,
    };
  } catch (err) {
    console.warn('[webPushSender] sendWebPushToPlayer warning:', err?.message || err);
    return { sent: 0, failed: 1, error: 'send_failed' };
  }
}

/**
 * Broadcast WebPush to subscribed endpoints for a venue (optionally filtered by scope or playerIds).
 * Non-blocking and safe: never throws; returns `{ sent, failed, expired_removed, skipped? }`.
 */
export async function sendWebPushToVenue(supabase, {
  venueId,
  scope = null,
  playerIds = null,
  excludePlayerIds = null,
  payload = {},
  options = {},
} = {}) {
  try {
    if (!isWebPushConfigured(options.env || process.env) && !(options.publicKey && options.privateKey)) {
      return { sent: 0, skipped: 'vapid_unconfigured' };
    }
    if (!supabase || !venueId) {
      return { sent: 0, skipped: 'no_venue' };
    }

    const excludedSet = new Set(
      Array.isArray(excludePlayerIds) ? excludePlayerIds.map((id) => String(id)) : []
    );
    const targets = [];
    const seenEndpoints = new Set();

    // 1. Venue settings push registry
    if (!Array.isArray(playerIds)) {
      const { data: settingsRow, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle();
      if (settingsErr) {
        console.warn('[webPushSender] Venue settings lookup warning:', settingsErr.message || settingsErr);
      } else {
        const subs = settingsRow?.desk_customization?.tc_config?.push_subscriptions;
        if (Array.isArray(subs)) {
          for (const s of subs) {
            if (!s?.endpoint) continue;
            if (scope && s.scope !== scope) continue;
            if (s.player_id && excludedSet.has(String(s.player_id))) continue;
            if (!seenEndpoints.has(s.endpoint)) {
              seenEndpoints.add(s.endpoint);
              targets.push({
                source: 'settings',
                endpoint_hash: s.endpoint_hash,
                endpoint: s.endpoint,
                keys: s.keys || {},
              });
            }
          }
        }
      }
    }

    // 2. `commander_push_subscriptions` rows for venue (or explicit playerIds)
    let tableQuery = supabase
      .from('commander_push_subscriptions')
      .select('id, user_id, venue_id, endpoint, subscription_data, is_active')
      .eq('is_active', true)
      .limit(500);

    if (Array.isArray(playerIds) && playerIds.length > 0) {
      const allowedIds = playerIds.filter((id) => !excludedSet.has(String(id)));
      if (allowedIds.length === 0) {
        return { sent: 0, failed: 0, expired_removed: 0, excluded_filtered: playerIds.length };
      }
      tableQuery = tableQuery.in('user_id', allowedIds);
    } else {
      tableQuery = tableQuery.eq('venue_id', venueId);
    }

    const { data: rows, error: rowsErr } = await tableQuery;
    if (rowsErr) {
      console.warn('[webPushSender] Venue table lookup warning:', rowsErr.message || rowsErr);
    } else if (Array.isArray(rows)) {
      for (const r of rows) {
        if (r.user_id && excludedSet.has(String(r.user_id))) continue;
        const norm = normalizeTableSub(r);
        if (norm && !seenEndpoints.has(norm.endpoint)) {
          seenEndpoints.add(norm.endpoint);
          targets.push(norm);
        }
      }
    }

    if (targets.length === 0) {
      return { sent: 0, failed: 0, expired_removed: 0 };
    }

    let sent = 0;
    let failed = 0;
    const expiredSettings = new Set();
    const expiredTableIds = [];

    const results = await Promise.allSettled(
      targets.map((sub) => sendWebPushNotification(sub, payload, options))
    );

    results.forEach((res, idx) => {
      const sub = targets[idx];
      if (res.status === 'fulfilled' && res.value?.ok) {
        sent += 1;
      } else {
        failed += 1;
        if (res.status === 'fulfilled' && res.value?.expired) {
          if (sub.source === 'settings') {
            expiredSettings.add(sub.endpoint_hash || sub.endpoint);
          } else if (sub.source === 'table' && sub.id) {
            expiredTableIds.push(sub.id);
          }
        }
      }
    });

    if (expiredSettings.size > 0) {
      await pruneExpiredVenueSettingsSubs(supabase, venueId, expiredSettings);
    }
    if (expiredTableIds.length > 0) {
      await pruneExpiredTableSubs(supabase, expiredTableIds);
    }

    return {
      sent,
      failed,
      expired_removed: expiredSettings.size + expiredTableIds.length,
    };
  } catch (err) {
    console.warn('[webPushSender] sendWebPushToVenue warning:', err?.message || err);
    return { sent: 0, failed: 1, error: 'send_failed' };
  }
}

export default {
  isWebPushConfigured,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  sendWebPushNotification,
  sendWebPushToPlayer,
  sendWebPushToVenue,
};
