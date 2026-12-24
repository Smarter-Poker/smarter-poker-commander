/**
 * Staff Schedule Broadcast API - POST /api/commander/schedule/broadcast
 * Sends the week's schedule to all scheduled staff via SMS and/or email.
 * Security & Reliability:
 * - private, no-store cache header
 * - Lazy-initializes Twilio ONLY when sending SMS (never crashes email broadcasts if Twilio env is unset)
 * - Accurate unique staff notification counting (no double-counting when channel === 'both')
 * - Raised shift/staff query limit to 1000
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyManagerSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import twilio from 'twilio';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { addDaysToKey, formatDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { escapeHtml } from '../../../src/lib/commander/reportExport';
import { sendCommanderEmail, emailConfigured } from '../../../src/lib/commander/emailSender';
import { isSmsNumberSuppressed, smsStatusCallbackUrl } from '../../../src/lib/commander/smsSafety';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { sendSMS, smsTransport, twilioSenderOptions } from '../../../src/lib/commander/twilio';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('schedule/broadcast');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

let _twilioClient = null;
export function getTwilioClient() {
  if (_twilioClient) return _twilioClient;
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return null;
  _twilioClient = twilio(sid, token);
  return _twilioClient;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: { message: 'Method Not Allowed' } });
    }

    const { venue_id, week_start, channel = 'sms' } = req.body || {};

    if (!venue_id || !week_start) {
      return res.status(400).json({
        success: false,
        error: { message: 'Venue ID And Week Start Are Required' },
      });
    }

    if (!['sms', 'email', 'both'].includes(channel)) {
      return res.status(400).json({
        success: false,
        error: { message: 'Channel Must Be SMS, Email, Or Both' },
      });
    }

    // Auth: manager/owner only (works for both Owner JWT and signed PIN-terminal managers)
    const authResult = await verifyManagerSession(req, venue_id);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message },
      });
    }

    if (denyCrossVenue(res, authResult.staff, { venue_id }, 'Staff Schedule')) return;

    try {
      const endStr = addDaysToKey(String(week_start), 7);
      if (!endStr || !isDateKey(String(week_start))) {
        return res.status(400).json({
          success: false,
          error: { message: 'Week Start Must Be YYYY-MM-DD' },
        });
      }

      const [shiftsResult, staffResult, venueResult] = await Promise.all([
        getSupabase()
          .from('commander_staff_shifts')
          .select('*')
          .eq('venue_id', venue_id)
          .gte('shift_date', week_start)
          .lt('shift_date', endStr)
          .order('shift_date')
          .order('start_time')
          .limit(1000),
        getSupabase()
          .from('commander_staff')
          .select('id, display_name, phone, email, role')
          .eq('venue_id', venue_id)
          .eq('is_active', true)
          .limit(1000),
        getSupabase()
          .from('poker_venues')
          .select('name')
          .eq('id', venue_id)
          .maybeSingle(),
      ]);

      const { data: shifts, error: shiftsErr } = shiftsResult;
      const { data: allStaff, error: staffErr } = staffResult;

      if (shiftsErr) throw shiftsErr;

      if (!shifts || shifts.length === 0) {
        return res.status(400).json({
          success: false,
          error: { message: 'No Shifts Scheduled For This Week' },
        });
      }

      if (staffErr) throw staffErr;

      const wantSms = channel === 'sms' || channel === 'both';
      const wantEmail = channel === 'email' || channel === 'both';

      const smsMode = wantSms ? smsTransport() : null;
      const smsClient = smsMode === 'direct' ? getTwilioClient() : null;
      const twilioSender = smsMode === 'direct' ? twilioSenderOptions() : null;
      const smsReady = smsMode === 'relay' || Boolean(smsClient && twilioSender);
      const resendKey = emailConfigured();

      if (channel === 'sms' && !smsReady) {
        return res.status(503).json({
          success: false,
          error: { message: 'SMS Messaging Is Not Configured For This Environment' },
        });
      }

      if (channel === 'email' && !resendKey) {
        return res.status(503).json({
          success: false,
          error: { message: 'Email Delivery Is Not Configured For This Environment' },
        });
      }

      if (channel === 'both' && !smsReady && !resendKey) {
        return res.status(503).json({
          success: false,
          error: { message: 'Neither SMS Nor Email Delivery Is Configured For This Environment' },
        });
      }

      const venueName = venueResult.data?.name || 'Your Venue';

      const shiftsByStaff = {};
      for (const shift of shifts) {
        if (!shiftsByStaff[shift.staff_id]) shiftsByStaff[shift.staff_id] = [];
        shiftsByStaff[shift.staff_id].push(shift);
      }

      const weekLabel = formatDateKey(week_start, { month: 'short', day: 'numeric' });
      const weekEndLabel = formatDateKey(addDaysToKey(week_start, 6), { month: 'short', day: 'numeric' });

      const notifiedStaffIds = new Set();
      let sentSms = 0;
      let sentEmail = 0;
      let failed = 0;
      let skipped = 0;

      for (const member of allStaff || []) {
        const myShifts = shiftsByStaff[member.id];
        if (!myShifts || myShifts.length === 0) continue;

        const lines = myShifts.map((s) => {
          const day = formatDateKey(s.shift_date, { weekday: 'short', month: 'short', day: 'numeric' });
          return `${day}: ${formatTime12(s.start_time)} - ${formatTime12(s.end_time)}`;
        });

        const message = `${venueName} Schedule (${weekLabel} - ${weekEndLabel})\n\nHi ${member.display_name || 'Team Member'},\n\nYour shifts:\n${lines.join('\n')}\n\nQuestions? Contact your manager.`;

        let memberNotified = false;
        let memberAttempted = false;

        if (wantSms && member.phone && smsReady) {
          const phone = normalizePhone(member.phone);
          if (phone && !(await isSmsNumberSuppressed(getSupabase(), phone))) {
            memberAttempted = true;
            try {
              if (smsMode === 'relay') {
                const smsRes = await sendSMS(phone, message, { isSuppressed: async () => false });
                if (smsRes?.success) {
                  sentSms += 1;
                  memberNotified = true;
                } else {
                  console.warn(`[Broadcast] SMS failed for ${member.display_name}:`, smsRes?.reason || 'unknown');
                  failed += 1;
                }
              } else {
                await smsClient.messages.create({
                  body: message,
                  to: phone,
                  ...twilioSender,
                  statusCallback: smsStatusCallbackUrl(),
                });
                sentSms += 1;
                memberNotified = true;
              }
            } catch (smsErr) {
              console.warn(`[Broadcast] SMS failed for ${member.display_name}:`, smsErr.message);
              failed += 1;
            }
          }
        }

        if (wantEmail && member.email && resendKey) {
          memberAttempted = true;
          try {
            const safeMessage = escapeHtml(message);
            const htmlBody = `
              <div style="font-family: Inter, -apple-system, sans-serif; max-width: 600px; margin: 0 auto;">
                <div style="background: #1054AE; padding: 20px; text-align: center;">
                  <h1 style="color: white; margin: 0; font-size: 24px;">Club Commander</h1>
                </div>
                <div style="padding: 30px; background: #F9FAFB;">
                  <h2 style="color: #1F2937; margin-top: 0;">Your Schedule - ${escapeHtml(weekLabel)} To ${escapeHtml(weekEndLabel)}</h2>
                  <p style="color: #4B5563; font-size: 16px; line-height: 1.6; white-space: pre-line;">${safeMessage}</p>
                </div>
                <div style="padding: 20px; text-align: center; color: #9CA3AF; font-size: 12px;">
                  <p>Sent By Club Commander - Poker Room Management</p>
                </div>
              </div>`;

            const emailResult = await sendCommanderEmail({
              to: member.email,
              subject: `Your Schedule - ${weekLabel} To ${weekEndLabel}`,
              html: htmlBody,
            });
            if (emailResult.ok) {
              sentEmail += 1;
              memberNotified = true;
            } else {
              console.warn(`[Broadcast] Email failed for ${member.display_name}:`, emailResult.error);
              failed += 1;
            }
          } catch (emailErr) {
            console.warn(`[Broadcast] Email failed for ${member.display_name}:`, emailErr.message);
            failed += 1;
          }
        }

        if (memberNotified) {
          notifiedStaffIds.add(member.id);
        } else if (!memberAttempted) {
          skipped += 1;
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          sent: notifiedStaffIds.size,
          notified_staff: notifiedStaffIds.size,
          sent_sms: sentSms,
          sent_email: sentEmail,
          failed,
          skipped,
          total_staff: (allStaff || []).length,
          total_shifts: shifts.length,
        },
      });
    } catch (err) {
      console.warn('[Schedule Broadcast] Error:', err);
      return res.status(500).json({
        success: false,
        error: { message: 'Failed To Broadcast Schedule' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

function formatTime12(timeStr) {
  if (!timeStr) return '';
  const [h, m] = timeStr.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

function normalizePhone(phone) {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits;
  if (digits.length > 10) return '+' + digits;
  return null;
}
