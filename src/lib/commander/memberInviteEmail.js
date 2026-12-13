/**
 * Club Member Smarter.Poker Signup Invite & Club-Connected Email Sender
 *
 * Uses Commander's Resend HTTP API convention (RESEND_API_KEY + RESEND_FROM_EMAIL).
 * Stores ONLY the SHA-256 hash of each invite token in `commander_member_invites`.
 */
import crypto from 'crypto';

const HUB_BASE_URL = (process.env.NEXT_PUBLIC_HUB_URL || 'https://smarter.poker').replace(/\/+$/, '');
const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function hashInviteToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

/**
 * Create a single-use Smarter.Poker member signup invite token (hashed at rest).
 */
export async function createMemberInviteToken(supabase, {
  venueId,
  memberId,
  email,
  invitedByStaffId = null,
}) {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

  const { data, error } = await supabase
    .from('commander_member_invites')
    .insert({
      venue_id: Number(venueId),
      member_id: memberId,
      email: String(email).trim().toLowerCase(),
      token_hash: tokenHash,
      invited_by_staff_id: invitedByStaffId || null,
      expires_at: expiresAt,
    })
    .select('id, expires_at')
    .maybeSingle();

  if (error || !data) {
    console.warn('[memberInviteEmail] invite insert warning:', error?.message || error || 'empty result');
    return { ok: false, error: error || new Error('Failed To Create Invite Token') };
  }

  return {
    ok: true,
    inviteId: data.id,
    token: rawToken,
    expiresAt: data.expires_at || expiresAt,
    inviteUrl: `${HUB_BASE_URL}/club-invite/${encodeURIComponent(rawToken)}`,
  };
}

/**
 * Send either:
 *   - mode='invite':    link to create a Smarter.Poker account, auto-connect to the club,
 *                       and update their profile photo.
 *   - mode='connected': confirmation that the club has been added to their existing
 *                       Smarter.Poker account, with a link to update their profile photo.
 */
export async function sendMemberClubEmail({
  email,
  firstName,
  venueName,
  venueCity = '',
  venueState = '',
  mode = 'invite',
  inviteUrl = '',
  clubUrl = `${HUB_BASE_URL}/hub/social-pages?tab=following`,
  profileEditUrl = `${HUB_BASE_URL}/hub/profile-edit`,
}) {
  const toEmail = String(email || '').trim();
  if (!toEmail) {
    return { sent: false, reason: 'missing_email' };
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn('[memberInviteEmail] RESEND_API_KEY not configured; email skipped');
    return { sent: false, reason: 'resend_unconfigured' };
  }

  const fromEmail = process.env.RESEND_FROM_EMAIL || 'Club Commander <commander@smarter.poker>';
  const safeName = escapeHtml(firstName || 'Player');
  const safeClub = escapeHtml(venueName || 'Your Poker Club');
  const location = [venueCity, venueState].filter(Boolean).join(', ');
  const safeLocation = escapeHtml(location);

  const cleanVenueSubject = String(venueName || 'Your Club').replace(/[\r\n]+/g, ' ').trim();
  const isInvite = mode === 'invite';
  const subject = isInvite
    ? `Complete Your Smarter.Poker Account For ${cleanVenueSubject}`
    : `${cleanVenueSubject} Has Been Added To Your Smarter.Poker Account`;

  const ctaUrl = isInvite ? (inviteUrl || `${HUB_BASE_URL}/auth/signup`) : profileEditUrl;
  const ctaLabel = isInvite ? 'Create Smarter.Poker Account' : 'Update Your Profile Picture';
  const safeCtaUrl = escapeHtml(ctaUrl);
  const safeClubUrl = escapeHtml(clubUrl);
  const safeProfileUrl = escapeHtml(profileEditUrl);

  const bodyCopy = isInvite
    ? `Welcome to <strong>${safeClub}</strong>${safeLocation ? ` (${safeLocation})` : ''}! Your club membership is active. Create your free Smarter.Poker account using the link below to stay automatically connected to <strong>${safeClub}</strong>, receive live waitlist &amp; tournament alerts, and customize your profile picture anytime.`
    : `Welcome to <strong>${safeClub}</strong>${safeLocation ? ` (${safeLocation})` : ''}! Because you already have a Smarter.Poker account, <strong>${safeClub}</strong> has been automatically added to your account. You can update your profile picture anytime in Smarter.Poker and it will sync across your club profile.`;

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:0;background:#040D18;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#F2F7FF;">
  <div style="max-width:560px;margin:24px auto;background:#0A1829;border:1px solid #445E77;border-radius:14px;overflow:hidden;">
    <div style="background:#040D18;padding:24px 28px;border-bottom:1px solid #445E77;">
      <div style="font-size:12px;letter-spacing:1.4px;text-transform:uppercase;color:#BDD0E2;font-weight:700;">SMARTER.POKER &middot; CLUB COMMANDER</div>
      <h1 style="margin:8px 0 0;font-size:22px;color:#FFFFFF;line-height:1.3;">${isInvite ? `Welcome To ${safeClub}` : `${safeClub} Added To Your Account`}</h1>
    </div>
    <div style="padding:26px 28px;">
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#F2F7FF;">Hi ${safeName},</p>
      <p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#BDD0E2;">${bodyCopy}</p>
      <div style="margin:24px 0;text-align:center;">
        <a href="${safeCtaUrl}" style="display:inline-block;padding:13px 26px;background:#0C55C0;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:15px;border-radius:10px;">${ctaLabel}</a>
      </div>
      <div style="margin-top:18px;padding-top:16px;border-top:1px solid #445E77;font-size:13px;color:#9FB3C8;line-height:1.6;">
        ${isInvite
          ? `After Creating Your Account You Will Automatically Be Connected To <strong>${safeClub}</strong> And Can Change Your Profile Picture At <a href="${safeProfileUrl}" style="color:#F2F7FF;">Smarter.Poker Profile Settings</a>.`
          : `View Your Connected Clubs Anytime At <a href="${safeClubUrl}" style="color:#F2F7FF;">Your Smarter.Poker Clubs</a>.`}
      </div>
    </div>
    <div style="padding:14px 28px;background:#040D18;border-top:1px solid #445E77;font-size:11px;color:#9FB3C8;">
      Sent By Smarter.Poker Club Commander On Behalf Of ${safeClub}.
    </div>
  </div>
</body>
</html>`;

  const text = isInvite
    ? `Hi ${firstName || 'Player'},\n\nWelcome To ${venueName || 'Your Poker Club'}! Your Club Membership Is Active.\n\nCreate Your Free Smarter.Poker Account To Auto-Connect To ${venueName || 'Your Club'} And Update Your Profile Picture:\n${ctaUrl}\n`
    : `Hi ${firstName || 'Player'},\n\n${venueName || 'Your Poker Club'} Has Been Automatically Added To Your Smarter.Poker Account.\n\nUpdate Your Profile Picture: ${profileEditUrl}\nView Your Clubs: ${clubUrl}\n`;

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        subject,
        html,
        text,
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.warn('[memberInviteEmail] Resend HTTP error:', response.status, errText.slice(0, 200));
      return { sent: false, reason: `resend_http_${response.status}` };
    }

    const payload = await response.json().catch(() => ({}));
    return { sent: true, id: payload?.id || null };
  } catch (err) {
    console.warn('[memberInviteEmail] Resend request failed:', err?.message || err);
    return { sent: false, reason: 'resend_network_error' };
  }
}
