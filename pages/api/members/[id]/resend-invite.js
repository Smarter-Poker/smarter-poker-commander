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
import { sendMemberInviteSms, reserveMemberInviteSms, failMemberInviteSmsPreparation } from '../../../../src/lib/commander/memberInviteSms';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HUB_BASE_URL = (process.env.NEXT_PUBLIC_HUB_URL || 'https://smarter.poker').replace(/\/+$/, '');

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
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Member ID Is Required' },
      });
    }

    const sb = getSupabase();
    const { data: member, error: memberErr } = await sb
      .from('commander_members')
      .select('id, venue_id, first_name, last_name, email, phone, user_id, photo_url, date_of_birth, membership_status, notes, member_number, membership_tier, membership_expires')
      .eq('id', id)
      .maybeSingle();

    if (memberErr) {
      console.warn('[members/[id]/resend-invite] member lookup error:', memberErr.message || memberErr);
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
    if (statusLower === 'banned' || statusLower === 'suspended') {
      return res.status(403).json({
        success: false,
        error: { code: 'MEMBER_RESTRICTED', message: 'Cannot Send Smarter.Poker Invites To A Suspended Or Banned Member' },
      });
    }

    if (member.user_id) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_LINKED', message: 'Member Is Already Linked To A Smarter.Poker Account' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const sendSms = body.send_sms !== false && body.send_sms !== 'false';

    const trimmedEmail = String(member.email || '').trim().toLowerCase();
    const hasValidEmail = Boolean(trimmedEmail && trimmedEmail.length <= 254 && EMAIL_RE.test(trimmedEmail));
    const trimmedPhone = String(member.phone || '').trim();
    const phoneDigitsLen = trimmedPhone.replace(/\D/g, '').length;
    const hasDeliverableSms = sendSms && phoneDigitsLen >= 10 && phoneDigitsLen <= 15;

    if (!hasValidEmail && !hasDeliverableSms) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'CONTACT_REQUIRED',
          message: 'Member Needs A Valid Email Or Phone Number To Send An Invite',
        },
      });
    }

    const { data: venue, error: venueErr } = await sb
      .from('poker_venues')
      .select('id, name, city, state')
      .eq('id', member.venue_id)
      .maybeSingle();
    if (venueErr) {
      console.warn('[members/[id]/resend-invite] venue lookup warning:', venueErr.message || venueErr);
    }

    const venueName = venue?.name || 'Club Commander';
    const firstName = String(member.first_name || '').trim() || 'Player';
    const venueNum = Number(member.venue_id);

    // Check if the member's email now belongs to an existing Smarter.Poker user
    let existingUser = null;
    if (hasValidEmail) {
      const found = await findExistingSmarterPokerUserByEmail(sb, trimmedEmail);
      if (found?.profile?.id) {
        existingUser = found.profile;
      }
    }

    if (existingUser) {
      let linked = false;
      let updatedMember = member;
      let linkedProfile = buildLinkedProfileDto(existingUser, member.date_of_birth ?? null);

      const { data: dupLinks, error: dupErr } = await sb
        .from('commander_members')
        .select('id')
        .eq('venue_id', member.venue_id)
        .eq('user_id', existingUser.id)
        .neq('id', member.id)
        .limit(1);

      if (dupErr) {
        console.warn('[members/[id]/resend-invite] duplicate link check error:', dupErr.message || dupErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Player Account Link' },
        });
      }

      if (!Array.isArray(dupLinks) || dupLinks.length === 0) {
        const { data: savedRow, error: linkErr } = await sb
          .from('commander_members')
          .update({
            user_id: existingUser.id,
            updated_at: new Date().toISOString(),
          })
          .eq('id', member.id)
          .eq('venue_id', member.venue_id)
          .is('user_id', null)
          .select('id, venue_id, first_name, last_name, email, phone, user_id, photo_url, date_of_birth, membership_status, member_number, membership_tier, membership_expires')
          .maybeSingle();

        if (linkErr) {
          if (String(linkErr.code) !== '23505') {
            console.warn('[members/[id]/resend-invite] member link update error:', linkErr.message || linkErr);
            return res.status(500).json({
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Link Smarter.Poker Account' },
            });
          }
          linkedProfile = null;
        } else if (savedRow) {
          linked = true;
          updatedMember = savedRow;
        }
      } else {
        linkedProfile = null;
      }

      const clubConn = await connectUserToClub(sb, {
        userId: existingUser.id,
        venueId: venueNum,
        venueName,
        dateOfBirth: member.date_of_birth ?? null,
      });
      const clubConnected = Boolean(
        clubConn.venueFollower || clubConn.pageFollower || clubConn.socialPageFollower || clubConn.nearMeFavorite
      );
      const clubUrl = clubConn.socialPageSlug
        ? `${HUB_BASE_URL}/hub/social-pages/${encodeURIComponent(clubConn.socialPageSlug)}`
        : `${HUB_BASE_URL}/hub/social-pages?tab=following`;

      const [emailRes, smsRes] = await Promise.all([
        sendMemberClubEmail({
          email: trimmedEmail,
          firstName,
          venueName,
          venueCity: venue?.city || '',
          venueState: venue?.state || '',
          mode: 'connected',
          clubUrl,
          profileEditUrl: `${HUB_BASE_URL}/hub/profile-edit`,
        }),
        hasDeliverableSms
          ? sendMemberInviteSms({
              supabase: sb,
              venueId: venueNum,
              memberId: member.id,
              phone: trimmedPhone,
              userId: existingUser.id,
              venueName,
              mode: 'connected',
              clubUrl,
            })
          : Promise.resolve({
              sent: false,
              reason: sendSms ? 'missing_phone' : 'skipped_by_staff',
            }),
      ]);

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
          linked,
          club_connected: clubConnected,
          email_sent: Boolean(emailRes.sent),
          sms_sent: Boolean(smsRes.sent),
          sms_suppressed: Boolean(smsRes.suppressed),
        },
        detail: `linked=${linked}; email_sent=${Boolean(emailRes.sent)}; sms_sent=${Boolean(smsRes.sent)}`,
        message: 'Linked Existing Smarter.Poker Account & Notified Member',
      });

      const effectivePhotoUrl = resolveEffectiveMemberPhoto(
        linkedProfile?.avatar_url || null,
        updatedMember.photo_url || null,
      );

      return res.status(200).json({
        success: true,
        data: {
          mode: 'linked_existing',
          linked,
          club_connected: clubConnected,
          email_sent: Boolean(emailRes.sent),
          email_reason: emailRes.reason || null,
          sms_sent: Boolean(smsRes.sent),
          sms_reason: smsRes.reason || null,
          sms_suppressed: Boolean(smsRes.suppressed),
          member: {
            ...memberRowFor(staff, updatedMember),
            effective_photo_url: effectivePhotoUrl,
          },
          ...(linkedProfile ? { linked_profile: linkedProfile } : {}),
        },
        message: 'Smarter.Poker Account Connected & Notified',
      });
    }

    // New invite flow requires email because commander_member_invites.email is NOT NULL
    if (!hasValidEmail) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'EMAIL_REQUIRED',
          message: 'Member Needs A Valid Email Address To Send An Invite',
        },
      });
    }

    const smsReservation = await reserveMemberInviteSms({supabase:sb,venueId:venueNum,memberId:member.id,phone:trimmedPhone,mode:'invite'});
    if (smsReservation && !smsReservation.ok) return res.status(409).json({success:false,error:{code:'SMS_OUTCOME_UNRESOLVED',message:'The Previous Invite Text Is Still Unresolved. Its Signup Link Has Been Preserved.'}});

    const invite = await createMemberInviteToken(sb, {
      venueId: venueNum,
      memberId: member.id,
      email: trimmedEmail,
      invitedByStaffId: staff?.id || null,
    });

    if (!invite.ok) {
      await failMemberInviteSmsPreparation(sb,smsReservation,'Could Not Create Member Invite');
      return res.status(500).json({
        success: false,
        error: { code: 'INVITE_ERROR', message: 'Could Not Create Member Invite' },
      });
    }

    const [emailRes, smsRes] = await Promise.all([
      sendMemberClubEmail({
        email: trimmedEmail,
        firstName,
        venueName,
        venueCity: venue?.city || '',
        venueState: venue?.state || '',
        mode: 'invite',
        inviteUrl: invite.inviteUrl,
        profileEditUrl: `${HUB_BASE_URL}/hub/profile-edit`,
      }),
      hasDeliverableSms
        ? sendMemberInviteSms({
            supabase: sb,
            venueId: venueNum,
            memberId: member.id,
            reservation: smsReservation,
            phone: trimmedPhone,
            userId: null,
            venueName,
            mode: 'invite',
            inviteUrl: invite.inviteUrl,
          })
        : Promise.resolve({
            sent: false,
            reason: sendSms ? 'missing_phone' : 'skipped_by_staff',
          }),
    ]);

    if (!hasDeliverableSms) {
      const prepared=await failMemberInviteSmsPreparation(sb,smsReservation,smsRes.reason || 'SMS Was Not Requested');
      if (!prepared.confirmed) smsRes.reason='sms_notice_unconfirmed';
    }
    const mode = (emailRes.sent || smsRes.sent) ? 'invite_sent' : 'invite_created';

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
        email_reason: emailRes.reason || null,
        sms_sent: Boolean(smsRes.sent),
        sms_reason: smsRes.reason || null,
        sms_suppressed: Boolean(smsRes.suppressed),
        invite_expires_at: invite.expiresAt,
      },
      message: mode === 'invite_sent'
        ? 'Smarter.Poker Invite Sent'
        : 'Invite Created, Delivery Providers Unavailable',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[members/[id]/resend-invite] error reporting failed:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] members/[id]/resend-invite:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
