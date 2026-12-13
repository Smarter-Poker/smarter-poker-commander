/**
 * Club Member Smarter.Poker Signup Invite & Club-Connected Email Sender
 *
 * Routes all outbound emails through Commander's unified `sendCommanderEmail()`
 * transport (World Hub's Pro Resend relay `@mail.smarter.poker` in production,
 * or direct Resend when `RESEND_API_KEY` is configured).
 * Stores ONLY the SHA-256 hash of each invite token in `commander_member_invites`.
 */
import crypto from 'crypto';
import { sendCommanderEmail } from './emailSender';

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
  digitalPassUrl = '',
  clubUrl = `${HUB_BASE_URL}/hub/social-pages?tab=following`,
  profileEditUrl = `${HUB_BASE_URL}/hub/profile-edit`,
  sendEmailFn = sendCommanderEmail,
  env,
  fetchImpl,
}) {
  const toEmail = String(email || '').trim();
  if (!toEmail) {
    return { sent: false, reason: 'missing_email' };
  }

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
  const cleanDigitalPassUrl = typeof digitalPassUrl === 'string' && /^https?:\/\/[^\s<>'"]+$/i.test(digitalPassUrl.trim())
    ? digitalPassUrl.trim()
    : '';
  const safeDigitalPassUrl = cleanDigitalPassUrl ? escapeHtml(cleanDigitalPassUrl) : '';
  const passBlockHtml = safeDigitalPassUrl
    ? `\n      <div style="margin:18px 0 0;padding:14px 18px;background:#040D18;border:1px solid #445E77;border-radius:10px;text-align:center;">
        <div style="font-size:12px;letter-spacing:0.8px;text-transform:uppercase;color:#9FB3C8;font-weight:700;margin-bottom:8px;">DIGITAL CLUB MEMBER PASS</div>
        <a href="${safeDigitalPassUrl}" style="display:inline-block;padding:10px 20px;background:#1A365D;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:14px;border-radius:8px;border:1px solid #445E77;">Open Your Digital Member Pass</a>
      </div>`
    : '';

  const bodyCopy = isInvite
    ? `Welcome To <strong>${safeClub}</strong>${safeLocation ? ` (${safeLocation})` : ''}! Your Club Membership Is Active. Create Your Free Smarter.Poker Account Using The Link Below To Stay Automatically Connected To <strong>${safeClub}</strong>, Receive Live Waitlist &amp; Tournament Alerts, And Customize Your Profile Picture Anytime.`
    : `Welcome To <strong>${safeClub}</strong>${safeLocation ? ` (${safeLocation})` : ''}! Because You Already Have A Smarter.Poker Account, <strong>${safeClub}</strong> Has Been Automatically Added To Your Account. You Can Update Your Profile Picture Anytime In Smarter.Poker And It Will Sync Across Your Club Profile.`;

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
      </div>${passBlockHtml}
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

  const passLineText = cleanDigitalPassUrl ? `\nDigital Member Pass: ${cleanDigitalPassUrl}` : '';
  const text = isInvite
    ? `Hi ${firstName || 'Player'},\n\nWelcome To ${venueName || 'Your Poker Club'}! Your Club Membership Is Active.\n\nCreate Your Free Smarter.Poker Account To Auto-Connect To ${venueName || 'Your Club'} And Update Your Profile Picture:\n${ctaUrl}${passLineText}\n`
    : `Hi ${firstName || 'Player'},\n\n${venueName || 'Your Poker Club'} Has Been Automatically Added To Your Smarter.Poker Account.\n\nUpdate Your Profile Picture: ${profileEditUrl}\nView Your Clubs: ${clubUrl}${passLineText}\n`;

  try {
    const senderOptions = {};
    if (env !== undefined) senderOptions.env = env;
    if (fetchImpl !== undefined) senderOptions.fetchImpl = fetchImpl;

    const result = await sendEmailFn(
      {
        to: toEmail,
        subject,
        html,
        text,
        fromName: 'Club Commander',
      },
      Object.keys(senderOptions).length > 0 ? senderOptions : undefined,
    );

    if (result?.ok) {
      return { sent: true, id: result.id || null, transport: result.transport || null };
    }

    if (result?.transport === null) {
      console.warn('[memberInviteEmail] email provider not configured; email skipped');
      return { sent: false, reason: 'email_unconfigured' };
    }

    console.warn('[memberInviteEmail] email delivery failed:', result?.error || 'unknown error');
    return {
      sent: false,
      reason: result?.error || 'email_send_failed',
      transport: result?.transport || null,
    };
  } catch (err) {
    console.warn('[memberInviteEmail] email request failed:', err?.message || err);
    return { sent: false, reason: 'email_network_error' };
  }
}

export async function sendMemberWelcomeEmail(params = {}) {
  return sendMemberClubEmail({ ...params, mode: 'invite' });
}

export async function sendMemberAccountConnectedEmail(params = {}) {
  return sendMemberClubEmail({ ...params, mode: 'connected' });
}
