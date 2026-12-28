/**
 * POST /api/auth/sso-exchange
 *
 * Commander-side SSO token exchange.
 *
 * Receives the one-time raw token + user ID from /auth/sso, verifies it
 * against the hashed record in Supabase, atomically consumes it once
 * (`.eq('used', false)`), then generates a magic-link OTP token for the
 * user's verified email so the page can complete sign-in.
 *
 * Security hardening (Round 2A):
 *  - Sets `Cache-Control: private, no-store`
 *  - Applies `applyRateLimit(req, res, LIMITS.auth)`
 *  - Validates UUID format for `uid` and 64-hex format for `token`
 *  - Looks up user email via `getUserById(uid)` BEFORE calling `generateLink`
 *    (eliminates the guaranteed-failing `generateLink({ email: uid })` call)
 *  - Atomically consumes token with `.eq('used', false)` + returned-row check
 *    to close the concurrent TOCTOU replay race
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Module-level admin client (server-only, never sent to browser)
let _adminClient = null;
function getAdminClient() {
  if (!_adminClient) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('auth/sso-exchange');
    _adminClient = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  }
  return _adminClient;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (!applyRateLimit(req, res, LIMITS.auth)) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { token, uid } = req.body || {};

  if (!token || !uid || typeof token !== 'string' || typeof uid !== 'string') {
    return res.status(400).json({ error: 'Missing Or Invalid Token Or User ID' });
  }

  // Sanity check token (64 hex chars = 32 bytes) and uid (UUID)
  if (!/^[0-9a-f]{64}$/.test(token) || !UUID_RE.test(uid)) {
    return res.status(400).json({ error: 'Invalid Token Format' });
  }

  try {
    const admin = getAdminClient();

    // Hash the incoming raw token to compare against the stored hash
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    // Look up the token row
    const { data: row, error: lookupError } = await admin
      .from('sso_bridge_tokens')
      .select('id, user_id, expires_at, used')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (lookupError || !row) {
      return res.status(401).json({ error: 'Invalid Or Expired SSO Token' });
    }

    if (row.used) {
      return res.status(401).json({ error: 'SSO Token Already Used' });
    }

    if (new Date(row.expires_at).getTime() < Date.now()) {
      return res.status(401).json({ error: 'SSO Token Expired. Please Sign In Again.' });
    }

    if (String(row.user_id) !== String(uid)) {
      return res.status(401).json({ error: 'Token User Mismatch' });
    }

    // Look up user email BEFORE consuming the token or calling generateLink
    const { data: userData, error: userErr } = await admin.auth.admin.getUserById(uid);
    const email = userData?.user?.email;
    if (userErr || !email) {
      return res.status(500).json({ error: 'Could Not Retrieve User Data' });
    }

    // Atomically mark token as used (single-use conditional update closes TOCTOU race)
    const { data: claimed, error: claimError } = await admin
      .from('sso_bridge_tokens')
      .update({ used: true })
      .eq('id', row.id)
      .eq('used', false)
      .select('id')
      .maybeSingle();

    if (claimError) {
      console.warn('[sso-exchange] atomic claim error:', claimError.message);
      return res.status(500).json({ error: 'Could Not Consume SSO Token' });
    }
    if (!claimed) {
      return res.status(401).json({ error: 'SSO Token Already Used' });
    }

    // Clean up expired tokens opportunistically (fire-and-forget)
    admin
      .from('sso_bridge_tokens')
      .delete()
      .lt('expires_at', new Date().toISOString())
      .then(() => {})
      .catch(() => {});

    // Generate magic-link OTP session using the verified user email (single GoTrue call)
    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email,
    });

    if (linkError || !linkData) {
      console.warn('[sso-exchange] generateLink failed:', linkError?.message);
      return res.status(500).json({ error: 'Could Not Generate Session Token' });
    }

    let hashed_token = null;
    let tokenType = 'magiclink';
    try {
      const actionLink = linkData.properties?.action_link;
      if (actionLink) {
        const parsed = new URL(actionLink);
        hashed_token = parsed.searchParams.get('token');
        tokenType = parsed.searchParams.get('type') || 'magiclink';
      }
    } catch {
      hashed_token = null;
    }

    if (!hashed_token) {
      return res.status(500).json({ error: 'Could Not Extract Token From Magic Link' });
    }

    return res.status(200).json({
      method: 'otp',
      email,
      token: hashed_token,
      type: tokenType,
    });
  } catch (err) {
    console.error('[sso-exchange] Unexpected error:', err?.message || err);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}
