/**
 * Server-Only Multi-Channel Freeroll Delivery & Signed 1-Tap RSVP Token Helper
 *
 * - Generates & verifies HMAC-SHA256 signed 1-tap RSVP tokens (`rsvp_token`) so players
 *   can tap Confirm / Can't Make It directly from Web Push / SMS / Email deep links.
 * - Dispatches in-app `commander_notifications` + optional RFC 8292 Web Push (`sendWebPushToPlayer`)
 *   cleanly with zero crashes when push subscriptions or VAPID keys are absent.
 */
import crypto from 'crypto';
import { sendWebPushToPlayer, isWebPushConfigured } from './webPushSender';

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function getRsvpSigningKey() {
  const secret =
    process.env.FREEROLL_RSVP_SIGNING_SECRET ||
    process.env.CRON_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    '';
  if (!secret) return null;
  return crypto.createHash('sha256').update(`commander-freeroll-rsvp-v1:${secret}`).digest();
}

export function createSignedRsvpToken({ freerollId, qualificationId, playerId, venueId, status = 'confirmed' }) {
  const key = getRsvpSigningKey();
  if (!key || !freerollId || !qualificationId || !playerId) return null;
  const payloadObj = {
    f: String(freerollId),
    q: String(qualificationId),
    p: String(playerId),
    v: Number(venueId) || 0,
    s: status === 'declined' ? 'declined' : 'confirmed',
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySignedRsvpToken(token) {
  const key = getRsvpSigningKey();
  if (!key || !token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', key).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed || !parsed.f || !parsed.q || !parsed.p) return null;
    if (!Number.isFinite(Number(parsed.exp)) || Date.now() > Number(parsed.exp)) return null;
    return {
      freerollId: String(parsed.f),
      qualificationId: String(parsed.q),
      playerId: String(parsed.p),
      venueId: Number(parsed.v) || 0,
      status: parsed.s === 'declined' ? 'declined' : 'confirmed',
    };
  } catch {
    return null;
  }
}

export function buildRsvpDeepLink(token) {
  if (!token) return '/commander/my-promos';
  return `/commander/my-promos?rsvp_token=${encodeURIComponent(token)}`;
}

/**
 * Delivers freeroll notifications to in-app `commander_notifications` AND fans out
 * Web Push notifications when configured. Never throws on push delivery failure.
 */
export async function deliverFreerollNotifications(supabase, notifications = [], { pushTag = 'freeroll' } = {}) {
  if (!Array.isArray(notifications) || notifications.length === 0) {
    return { inAppCount: 0, pushSentCount: 0 };
  }

  let inAppCount = 0;
  const chunkSize = 200;
  for (let i = 0; i < notifications.length; i += chunkSize) {
    const chunk = notifications.slice(i, i + chunkSize);
    const { error } = await supabase.from('commander_notifications').insert(chunk);
    if (error) throw error;
    inAppCount += chunk.length;
  }

  let pushSentCount = 0;
  if (isWebPushConfigured()) {
    // Bounded concurrency fan-out so large blasts stay fast and polite
    const batchSize = 10;
    for (let i = 0; i < notifications.length; i += batchSize) {
      const slice = notifications.slice(i, i + batchSize);
      const results = await Promise.all(
        slice.map(async (n) => {
          if (!n.player_id) return 0;
          try {
            const r = await sendWebPushToPlayer(supabase, {
              venueId: n.venue_id,
              playerId: n.player_id,
              title: n.title || 'Club Commander Free Roll',
              body: n.message || '',
              url: n.metadata?.action_url || '/commander/my-promos',
              tag: `${pushTag}-${n.metadata?.freeroll_id || 'event'}`,
            });
            return Number(r?.sent) || 0;
          } catch {
            return 0;
          }
        })
      );
      pushSentCount += results.reduce((sum, c) => sum + c, 0);
    }
  }

  return { inAppCount, pushSentCount };
}
