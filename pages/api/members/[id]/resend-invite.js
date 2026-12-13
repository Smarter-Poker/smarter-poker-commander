/**
 * Commander Member Smarter.Poker Invite Resend & Auto-Link API
 * POST /api/commander/members/[id]/resend-invite
 *
 * Allows Front Desk / Cashier / Floor / Managers / Owners to:
 *   - Auto-link an unlinked member if their email now belongs to an existing
 *     Smarter.Poker account (and connect them to the club + notify via Email/SMS).
 *   - Otherwise mint a fresh single-use hashed invite token and dispatch the
 *     exact same `/club-invite/<token>` link via Email and optional SMS.
 *
 * Never exposes the raw token or invite URL in JSON responses or audit metadata.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { memberRowFor } from '../../../../src/lib/commander/memberPrivacy';
import { buildMemberDigitalPassUrl } from '../../../../src/lib/commander/memberPassToken';
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  findExistingSmarterPokerUserByEmail,
  connectUserToClub,
  formatBirthMonthYear,
  resolveProfileFullName,
  normalizeHubAvatarUrl,
  resolveEffectiveMemberPhoto,
} from '../../../../src/lib/commander/clubAccountLink';
import {
  createMemberInviteToken,
  sendMemberClubEmail,
} from '../../../../src/lib/commander/memberInviteEmail';
import {
  sendMemberInviteSms,
  formatInviteSmsPhoneE164,
} from '../../../../src/lib/commander/memberInviteSms';
import {
  evaluateMemberExclusionRecord,
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../../src/lib/commander/selfExclusionGuard';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HUB_BASE_URL = (process.env.NEXT_PUBLIC_HUB_URL || 'https://smarter.poker').replace(/\/+$/, '');
const MEMBER_EMAIL_RATE_LIMIT_MAX_PER_HOUR = 10;

const SAFE_EMAIL_REASONS = new Set([
  'missing_email',
  'email_unconfigured',
  'email_send_failed',
  'email_network_error',
  'email_rate_limited',
  'rate_limit_unavailable',
]);

function sanitizeEmailReason(reason) {
  if (!reason) return null;
  const normalized = String(reason).trim();
  return SAFE_EMAIL_REASONS.has(normalized) ? normalized : 'email_send_failed';
}

function parseBooleanFlag(value, defaultValue = true) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const norm = String(value).trim().toLowerCase();
  if (norm === 'false' || norm === '0' || norm === 'no' || norm === 'off') return false;
  if (norm === 'true' || norm === '1' || norm === 'yes' || norm === 'on') return true;
  return defaultValue;
}

async function checkMemberEmailRateLimit(sb, memberId) {
  try {
    const { data, error } = await sb.rpc('fn_rate_limit_hit', {
      p_identifier: `member-invite-email:${memberId}`,
      p_identifier_type: 'member',
      p_endpoint: 'commander/member-invite-email:member',
      p_max_requests: MEMBER_EMAIL_RATE_LIMIT_MAX_PER_HOUR,
      p_window_minutes: 60,
      p_lockout_minutes: 60,
    });
    if (error) {
      console.warn('[members/[id]/resend-invite] email rate limit check error:', error.message || 'unknown');
      return { allowed: false, reason: 'rate_limit_unavailable' };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.allowed !== 'boolean') {
      console.warn('[members/[id]/resend-invite] email rate limit returned unexpected shape');
      return { allowed: false, reason: 'rate_limit_unavailable' };
    }
    if (!row.allowed) {
      return { allowed: false, reason: 'email_rate_limited' };
    }
    return { allowed: true, reason: null };
  } catch (err) {
    console.warn('[members/[id]/resend-invite] email rate limit threw:', err?.message || 'unknown');
    return { allowed: false, reason: 'rate_limit_unavailable' };
  }
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/[id]/resend-invite');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  return (
    String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
    (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
  );
}

function memberDisplayName(member) {
  return [member?.first_name, member?.last_name].filter(Boolean).join(' ').trim() || String(member?.id || 'Member');
}

function buildLinkedProfileDto(prof, fallbackDob = null) {
  if (!prof?.id) return null;
  return {
    id: prof.id,
    username: prof.username || null,
    display_name: prof.display_name || null,
    full_name: prof.full_name || null,
    display_full_name: resolveProfileFullName(prof),
    avatar_url: normalizeHubAvatarUrl(prof.avatar_url),
    birth_month_year: formatBirthMonthYear(prof.birthday || fallbackDob, prof.birth_year),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Resending Member Invites')) return;

    const id = typeof req.query?.id === 'string' ? req.query.id.trim() : String(req.query?.id || '').trim();
    if (!id || !UUID_RE.test(id)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Member ID Is Required' },
      });
    }

    const sb = getSupabase();
    let { data: member, error: memberErr } = await sb
      .from('commander_members')
      .select('id, venue_id, first_name, last_name, email, phone, user_id, photo_url, date_of_birth, membership_status, notes, member_number, membership_tier, membership_expires, card_version')
      .eq('id', id)
      .maybeSingle();

    if (memberErr && String(memberErr.code || '') === '42703') {
      const retry = await sb
        .from('commander_members')
        .select('id, venue_id, first_name, last_name, email, phone, user_id, photo_url, date_of_birth, membership_status, notes, member_number, membership_tier, membership_expires')
        .eq('id', id)
        .maybeSingle();
      member = retry.data;
      memberErr = retry.error;
    }

    if (memberErr) {
      console.warn('[members/[id]/resend-invite] member lookup error:', memberErr.message || 'unknown');
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
    if (!member) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Member Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, member, 'Member')) return;

    if (isLawfullyErasedMember(member)) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_ERASED', message: 'Cannot Send Invites For A Lawfully Erased Member Record' },
      });
    }

    const statusLower = String(member.membership_status || '').trim().toLowerCase();
    if (statusLower === 'banned' || statusLower === 'suspended' || statusLower === 'self_excluded') {
      return res.status(403).json({
        success: false,
        error: { code: 'MEMBER_RESTRICTED', message: 'Cannot Send Smarter.Poker Invites To A Restricted Or Self-Excluded Member' },
      });
    }

    const recordExclusion = evaluateMemberExclusionRecord({ member });
    if (recordExclusion.excluded) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'MEMBER_RESTRICTED',
          message: 'Cannot Send Smarter.Poker Invites To A Self-Excluded Or Restricted Member',
        },
      });
    }

    if (member.user_id) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_LINKED', message: 'Member Is Already Linked To A Smarter.Poker Account' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const sendSms = parseBooleanFlag(body.send_sms, true);

    const trimmedEmail = String(member.email || '').trim().toLowerCase();
    const hasValidEmail = Boolean(trimmedEmail && trimmedEmail.length <= 254 && EMAIL_RE.test(trimmedEmail));
    if (!hasValidEmail) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'EMAIL_REQUIRED',
          message: 'Member Needs A Valid Email Address To Send An Invite',
        },
      });
    }

    const trimmedPhone = String(member.phone || '').trim();
    const normalizedPhoneE164 = trimmedPhone ? formatInviteSmsPhoneE164(trimmedPhone) : null;
    const venueNum = Number(member.venue_id);

    const rgCheck = await checkPlayerSelfExclusion(sb, {
      venueId: venueNum,
      playerId: member.id,
      memberId: member.id,
      playerPhone: trimmedPhone || null,
      playerEmail: trimmedEmail,
    });
    if (rgCheck?.unavailable) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        },
      });
    }
    if (rgCheck?.excluded) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'MEMBER_RESTRICTED',
          message: 'Cannot Send Smarter.Poker Invites To A Self-Excluded Member',
        },
      });
    }

    const { data: venue, error: venueErr } = await sb
      .from('poker_venues')
      .select('id, name, city, state')
      .eq('id', member.venue_id)
      .maybeSingle();
    if (venueErr) {
      console.warn('[members/[id]/resend-invite] venue lookup warning:', venueErr.message || 'unknown');
    }

    const venueName = venue?.name || 'Club Commander';
    const firstName = String(member.first_name || '').trim() || 'Player';

    const digitalPassUrl = buildMemberDigitalPassUrl(member) || '';

    const dispatchEmail = async (params) => {
      const rl = await checkMemberEmailRateLimit(sb, member.id);
      if (!rl.allowed) {
        return { sent: false, reason: rl.reason };
      }
      return sendMemberClubEmail(params);
    };

    const dispatchSms = async ({ userId, mode, clubUrl, inviteUrl, digitalPassUrl: passUrl = '' }) => {
      if (!sendSms) {
        return { sent: false, reason: 'skipped_by_staff' };
      }
      if (!trimmedPhone) {
        return { sent: false, reason: 'missing_phone' };
      }
      if (!normalizedPhoneE164) {
        return { sent: false, reason: 'invalid_phone' };
      }
      return sendMemberInviteSms({
        supabase: sb,
        venueId: venueNum,
        phone: trimmedPhone,
        userId,
        venueName,
        mode,
        clubUrl,
        inviteUrl,
        digitalPassUrl: passUrl,
      });
    };

    // Check if the member's email now belongs to an existing Smarter.Poker user (fail closed on lookup error)
    let existingUser = null;
    const found = await findExistingSmarterPokerUserByEmail(sb, trimmedEmail);
    if (found?.error) {
      console.warn('[members/[id]/resend-invite] account lookup failed:', found.error?.message || 'unknown');
      return res.status(503).json({
        success: false,
        error: {
          code: 'ACCOUNT_LOOKUP_UNAVAILABLE',
          message: 'Could Not Verify Smarter.Poker Account Right Now. Please Try Again.',
        },
      });
    }
    if (found?.profile?.id) {
      existingUser = found.profile;
    }

    if (existingUser) {
      const existingUserRg = await checkPlayerSelfExclusion(sb, {
        venueId: venueNum,
        playerId: existingUser.id,
        memberId: member.id,
        playerPhone: trimmedPhone || null,
        playerEmail: trimmedEmail,
      });
      if (existingUserRg?.unavailable) {
        return res.status(503).json({
          success: false,
          error: {
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          },
        });
      }
      if (existingUserRg?.excluded) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'MEMBER_RESTRICTED',
            message: 'Cannot Link Or Notify A Self-Excluded Smarter.Poker Account',
          },
        });
      }

      const { data: dupLinks, error: dupErr } = await sb
        .from('commander_members')
        .select('id')
        .eq('venue_id', member.venue_id)
        .eq('user_id', existingUser.id)
        .neq('id', member.id)
        .limit(1);

      if (dupErr) {
        console.warn('[members/[id]/resend-invite] duplicate link check error:', dupErr.message || 'unknown');
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Player Account Link' },
        });
      }

      if (Array.isArray(dupLinks) && dupLinks.length > 0) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'ALREADY_LINKED',
            message: 'That Smarter.Poker Account Is Already Linked To Another Member At This Venue',
          },
        });
      }

      const nowIso = new Date().toISOString();
      const { data: savedRow, error: linkErr } = await sb
        .from('commander_members')
        .update({
          user_id: existingUser.id,
          updated_at: nowIso,
          last_edited_at: nowIso,
          last_edited_by: staff.display_name || staff.email || 'Staff',
          last_edited_by_staff_id: staff.id || null,
        })
        .eq('id', member.id)
        .eq('venue_id', member.venue_id)
        .is('user_id', null)
        .select('*')
        .maybeSingle();

      if (linkErr) {
        if (String(linkErr.code) === '23505') {
          return res.status(409).json({
            success: false,
            error: {
              code: 'ALREADY_LINKED',
              message: 'That Smarter.Poker Account Is Already Linked To Another Member At This Venue',
            },
          });
        }
        console.warn('[members/[id]/resend-invite] member link update error:', linkErr.message || 'unknown');
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Link Smarter.Poker Account' },
        });
      }

      if (!savedRow) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'ALREADY_LINKED',
            message: 'Member Is Already Linked To A Smarter.Poker Account',
          },
        });
      }

      const updatedMember = savedRow;
      const linkedProfile = buildLinkedProfileDto(existingUser, member.date_of_birth ?? null);

      const clubConn = await connectUserToClub(sb, {
        userId: existingUser.id,
        venueId: venueNum,
        venueName,
        dateOfBirth: member.date_of_birth ?? null,
      });
      const clubConnected = Boolean(
        clubConn.venueFollower || clubConn.pageFollower || clubConn.socialPageFollower || clubConn.nearMeFavorite
      );
      const clubUrl = clubConn.socialPagePath
        ? `${HUB_BASE_URL}${clubConn.socialPagePath}`
        : clubConn.socialPageSlug
          ? `${HUB_BASE_URL}/hub/social-pages/${encodeURIComponent(clubConn.socialPageSlug)}`
          : `${HUB_BASE_URL}/hub/social-pages?tab=following`;

      const connectedPassUrl = buildMemberDigitalPassUrl(updatedMember) || digitalPassUrl;
      const [emailRes, smsRes] = await Promise.all([
        dispatchEmail({
          email: trimmedEmail,
          firstName,
          venueName,
          venueCity: venue?.city || '',
          venueState: venue?.state || '',
          mode: 'connected',
          clubUrl,
          digitalPassUrl: connectedPassUrl,
          profileEditUrl: `${HUB_BASE_URL}/hub/profile-edit`,
        }),
        dispatchSms({
          userId: existingUser.id,
          mode: 'connected',
          clubUrl,
          digitalPassUrl: connectedPassUrl,
        }),
      ]);

      const safeEmailReason = sanitizeEmailReason(emailRes.reason);
      const responseMessage = (emailRes.sent || smsRes.sent)
        ? 'Smarter.Poker Account Connected & Notified'
        : 'Smarter.Poker Account Linked, Notification Delivery Unavailable';

      await recordStaffAction({
        staff,
        req,
        category: 'members',
        action: 'member_invite_resent',
        targetType: 'member',
        targetId: member.id,
        targetName: memberDisplayName(member),
        changes: {
          mode: 'linked_existing',
          linked: true,
          club_connected: clubConnected,
          email_sent: Boolean(emailRes.sent),
          sms_sent: Boolean(smsRes.sent),
          sms_suppressed: Boolean(smsRes.suppressed),
          sms_opted_out: Boolean(smsRes.optedOut || smsRes.reason === 'sms_opted_out'),
        },
        detail: `linked=true; email_sent=${Boolean(emailRes.sent)}; sms_sent=${Boolean(smsRes.sent)}`,
        message: responseMessage,
      });

      const effectivePhotoUrl = resolveEffectiveMemberPhoto(
        linkedProfile?.avatar_url || null,
        updatedMember.photo_url || null,
      );

      return res.status(200).json({
        success: true,
        data: {
          mode: 'linked_existing',
          linked: true,
          club_connected: clubConnected,
          email_sent: Boolean(emailRes.sent),
          email_reason: safeEmailReason,
          sms_sent: Boolean(smsRes.sent),
          sms_reason: smsRes.reason || null,
          sms_suppressed: Boolean(smsRes.suppressed),
          sms_opted_out: Boolean(smsRes.optedOut || smsRes.reason === 'sms_opted_out'),
          member: {
            ...memberRowFor(staff, updatedMember),
            effective_photo_url: effectivePhotoUrl,
          },
          ...(linkedProfile ? { linked_profile: linkedProfile } : {}),
        },
        message: responseMessage,
      });
    }

    // Order-safe token rotation: expire any prior unclaimed invites bound to a DIFFERENT email first.
    try {
      const { error: staleEmailErr } = await sb
        .from('commander_member_invites')
        .update({ expires_at: new Date().toISOString() })
        .eq('member_id', member.id)
        .neq('email', trimmedEmail)
        .is('claimed_at', null);
      if (staleEmailErr) {
        console.warn('[members/[id]/resend-invite] stale-email invite cleanup warning:', staleEmailErr.message || 'unknown');
      }
    } catch (cleanErr) {
      console.warn('[members/[id]/resend-invite] stale-email invite cleanup warning:', cleanErr?.message || 'unknown');
    }

    const invite = await createMemberInviteToken(sb, {
      venueId: venueNum,
      memberId: member.id,
      email: trimmedEmail,
      invitedByStaffId: staff?.id || null,
    });

    if (!invite.ok) {
      return res.status(500).json({
        success: false,
        error: { code: 'INVITE_ERROR', message: 'Could Not Create Member Invite' },
      });
    }

    const [emailRes, smsRes] = await Promise.all([
      dispatchEmail({
        email: trimmedEmail,
        firstName,
        venueName,
        venueCity: venue?.city || '',
        venueState: venue?.state || '',
        mode: 'invite',
        inviteUrl: invite.inviteUrl,
        digitalPassUrl,
        profileEditUrl: `${HUB_BASE_URL}/hub/profile-edit`,
      }),
      dispatchSms({
        userId: null,
        mode: 'invite',
        inviteUrl: invite.inviteUrl,
        digitalPassUrl,
      }),
    ]);

    const delivered = Boolean(emailRes.sent || smsRes.sent);
    const mode = delivered ? 'invite_sent' : 'invite_created';

    // Order-safe invite rotation:
    // - If delivery succeeded on at least one channel, expire prior unclaimed invites for this member.
    // - If BOTH channels failed, immediately expire this undelivered token so prior valid invites remain usable
    //   and no dead unclaimed token stays open.
    if (invite.inviteId) {
      try {
        if (delivered) {
          const { error: rotErr } = await sb
            .from('commander_member_invites')
            .update({ expires_at: new Date().toISOString() })
            .eq('member_id', member.id)
            .neq('id', invite.inviteId)
            .is('claimed_at', null);
          if (rotErr) {
            console.warn('[members/[id]/resend-invite] prior invite expiration warning:', rotErr.message || 'unknown');
          }
        } else {
          const { error: revokeErr } = await sb
            .from('commander_member_invites')
            .update({ expires_at: new Date().toISOString() })
            .eq('id', invite.inviteId)
            .is('claimed_at', null);
          if (revokeErr) {
            console.warn('[members/[id]/resend-invite] undelivered invite rollback warning:', revokeErr.message || 'unknown');
          }
        }
      } catch (rotCatchErr) {
        console.warn('[members/[id]/resend-invite] invite rotation cleanup warning:', rotCatchErr?.message || 'unknown');
      }
    }

    const safeEmailReason = sanitizeEmailReason(emailRes.reason);

    await recordStaffAction({
      staff,
      req,
      category: 'members',
      action: 'member_invite_resent',
      targetType: 'member',
      targetId: member.id,
      targetName: memberDisplayName(member),
      changes: {
        mode,
        email_sent: Boolean(emailRes.sent),
        sms_sent: Boolean(smsRes.sent),
        sms_suppressed: Boolean(smsRes.suppressed),
        sms_opted_out: Boolean(smsRes.optedOut || smsRes.reason === 'sms_opted_out'),
      },
      detail: `mode=${mode}; email_sent=${Boolean(emailRes.sent)}; sms_sent=${Boolean(smsRes.sent)}`,
      message: mode === 'invite_sent'
        ? 'Smarter.Poker Member Invite Sent'
        : 'Smarter.Poker Member Invite Created',
    });

    return res.status(200).json({
      success: true,
      data: {
        mode,
        email_sent: Boolean(emailRes.sent),
        email_reason: safeEmailReason,
        sms_sent: Boolean(smsRes.sent),
        sms_reason: smsRes.reason || null,
        sms_suppressed: Boolean(smsRes.suppressed),
        sms_opted_out: Boolean(smsRes.optedOut || smsRes.reason === 'sms_opted_out'),
        invite_expires_at: delivered ? invite.expiresAt : null,
      },
      message: mode === 'invite_sent'
        ? 'Smarter.Poker Invite Sent'
        : 'Invite Delivery Providers Unavailable',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[members/[id]/resend-invite] error reporting failed:', _loggingErr?.message || 'unknown'); }
    console.warn('[API Error] members/[id]/resend-invite:', err?.message || 'unknown');
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
