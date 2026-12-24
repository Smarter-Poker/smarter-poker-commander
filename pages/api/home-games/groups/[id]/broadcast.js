/**
 * BROADCAST API (phase40)
 * POST /api/commander/home-games/groups/[id]/broadcast
 *
 * Fan-out an announcement to a home group's members and/or followers.
 * Calls `commander_home_announce(p_group_id, p_caller_user_id,
 *        p_title, p_body, p_include_members, p_include_followers, p_link_path, p_request_key, p_push)`.
 *
 * Security Hardening (Round 2A):
 *  - Rejects protocol-relative `//` and backslash `\` paths in `link_path`
 *  - Sets `Cache-Control: private, no-store`
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { respondToTrustDbError } from '../../../../../src/lib/home-games/trustDbError';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { respondToHomeGamesDbError } from '../../../../../src/lib/home-games/homeGamesDbError';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY not configured');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const user = await guardUser(req, res);
    if (!user) return;

    const { id: groupId } = req.query;
    if (!groupId || typeof groupId !== 'string' || !UUID_RE.test(groupId)) {
      return res.status(400).json({ success: false, error: 'Invalid Group ID' });
    }

    const {
      message_text,
      title = typeof message_text === 'string' ? 'Announcement' : undefined,
      body = message_text,
      push = false,
      include_members = true,
      include_followers = true,
      link_path = null,
    } = req.body || {};

    const requestKey = req.headers?.['x-idempotency-key'];
    if (typeof requestKey !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(requestKey) || typeof push !== 'boolean') {
      return res.status(400).json({ success: false, error: 'Invalid Request Key Or Push Option' });
    }
    if (typeof title !== 'string' || typeof body !== 'string') {
      return res.status(400).json({ success: false, error: 'Title And Body Are Required' });
    }
    const trimmedTitle = title.trim();
    const trimmedBody = body.trim();
    if (trimmedTitle.length === 0 || trimmedBody.length === 0) {
      return res.status(400).json({ success: false, error: 'Title And Body Cannot Be Empty' });
    }
    if (trimmedTitle.length > 200) {
      return res.status(400).json({ success: false, error: 'Title Exceeds 200 Characters' });
    }
    if (trimmedBody.length > 2000) {
      return res.status(400).json({ success: false, error: 'Body Exceeds 2000 Characters' });
    }
    if (typeof include_members !== 'boolean' || typeof include_followers !== 'boolean') {
      return res.status(400).json({ success: false, error: 'Audience Flags Must Be Boolean' });
    }
    if (!include_members && !include_followers) {
      return res.status(400).json({ success: false, error: 'At Least One Audience Must Be Selected' });
    }
    if (
      link_path != null &&
      (typeof link_path !== 'string' ||
        link_path.length > 500 ||
        !link_path.startsWith('/') ||
        link_path.startsWith('//') ||
        link_path.includes('\\') ||
        /[\r\n]/.test(link_path))
    ) {
      return res.status(400).json({ success: false, error: 'Link Path Must Be A Relative Path' });
    }

    const { data: result, error } = await getSupabase().rpc('commander_home_announce', {
      p_group_id: groupId,
      p_caller_user_id: user.id,
      p_title: trimmedTitle,
      p_body: trimmedBody,
      p_include_members: include_members,
      p_include_followers: include_followers,
      p_link_path: link_path,
      p_request_key: requestKey,
      p_push: push,
    });

    if (error) {
      // The announcement quota trigger raises RATE_LIMITED inside the RPC
      // (trust migration 20261217152914). As a 500 the World Hub composer said
      // "Delivery unconfirmed" and invited a retry; it is a 429 refusal.
      if (respondToTrustDbError(res, error)) return;
      console.warn('[broadcast] RPC error:', error.message);
      if (respondToHomeGamesDbError(res, respondToTrustDbError) || respondToHomeGamesDbError(res, error)) return;
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

    if (result && result.success === false) {
      const code = result.error || 'UNKNOWN';
      const status =
        code === 'REQUEST_CONFLICT' ? 409 :
        code === 'RATE_LIMIT_EXCEEDED' ? 429 :
        code === 'AUTH_MISMATCH' ? 401 :
        code === 'NOT_GROUP_STAFF' ? 403 :
        code === 'GROUP_NOT_FOUND' ? 404 :
        code === 'MISSING_TITLE_OR_BODY' ? 400 :
        code === 'CONTENT_TOO_LONG' ? 400 :
        code === 'NO_AUDIENCE' ? 400 : 400;
      return res.status(status).json({ success: false, error: code });
    }

    if (result?.success !== true ||
        ![result.members_notified, result.followers_notified, result.total].every(n => Number.isSafeInteger(n) && n >= 0) ||
        result.members_notified + result.followers_notified !== result.total) {
      return res.status(502).json({ success: false, error: 'Announcement Receipt Unavailable' });
    }
    const { members_notified, followers_notified, total } = result;
    const receipt = { success: true, members_notified, followers_notified, total };
    return res.status(200).json({ ...receipt, result: receipt });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[broadcast]', err?.message || err);
    if (!res.headersSent) {
      if (respondToHomeGamesDbError(res, err)) return;
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
