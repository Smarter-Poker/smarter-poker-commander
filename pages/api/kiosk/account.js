/** Card-scoped kiosk account access. A staff terminal plus the actual QR card
 * are required; predictable member numbers and UUIDs are never account keys.
 * Only contact/name fields can be updated. No paid/compliance fields or notes.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { isPendingKioskMembership } from '../../../src/lib/commander/kioskMembership';
import { parseScanPayload, lookupVenueMemberByScan, checkMemberScanEligibility } from '../../../src/lib/commander/memberQrLookup';
import { emitBlockedScanSecurityAlert } from '../../../src/lib/commander/blockedScanAlert';
import { checkRgSuppression, stripRewardsEncouragement } from '../../../src/lib/commander/rgSuppression';

function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  return (
    String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
    (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
  );
}

const MEMBER_FIELDS = 'id,venue_id,first_name,last_name,phone,email,address,member_number,membership_status,membership_active,membership_expires,total_visits,total_hours_played,last_visit,time_balance_minutes,comp_balance,created_at';
function publicMember(row) {
  const fields = Object.fromEntries(MEMBER_FIELDS.split(',').filter(key => Object.prototype.hasOwnProperty.call(row, key)).map(key => [key, row[key]]));
  // The paid cashier flow owns status + expiry; the legacy stored boolean is
  // not updated by that transaction. Match the dealer/check-in read contract.
  const expired = row.membership_expires && Date.parse(row.membership_expires) < Date.now();
  const status = row.membership_status === 'active' && expired ? 'expired' : row.membership_status;
  return { ...fields, membership_status: status, membership_active: status === 'active', membership_payment_required: isPendingKioskMembership(row) };
}
const PROFILE_FIELDS = ['first_name', 'last_name', 'phone', 'email', 'address'];
let client;
function db() {
  if (!client) client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co', requireServiceRoleKey('kiosk/account'));
  return client;
}
export function cleanKioskProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !PROFILE_FIELDS.includes(key))) return { error: 'Only Personal Contact Details May Be Changed Here' };
  const first_name = String(raw.first_name || '').trim();
  const last_name = String(raw.last_name || '').trim();
  const phone = String(raw.phone || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const email = String(raw.email || '').trim();
  if (!first_name || !last_name || first_name.length > 60 || last_name.length > 60) return { error: 'Enter Your First And Last Name (Up To 60 Characters Each)' };
  if (!/^\d{10}$/.test(phone)) return { error: 'Enter A 10-Digit Mobile Phone Number' };
  if (email.length > 200 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return { error: 'Enter A Valid Email Address' };
  const address = raw.address || {};
  if (typeof address !== 'object' || Array.isArray(address)) return { error: 'Enter A Valid Address' };
  const cleanAddress = {};
  for (const [key, max] of Object.entries({ street: 200, city: 100, state: 32, zip: 20 })) {
    if (typeof (address[key] ?? '') !== 'string' || String(address[key] || '').length > max) return { error: 'Address Is Too Long' };
    cleanAddress[key] = String(address[key] || '').trim();
  }
  return { value: { first_name, last_name, phone, email: email || null, address: cleanAddress } };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  const staff = await guardStaff(req, res);
  if (!staff) return;
  const venueId = Number(req.body?.venue_id ?? staff.venue_id);
  if (!Number.isInteger(venueId) || venueId <= 0) return res.status(400).json({ success: false, error: 'Venue Is Required' });
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Account')) return;
  const token = parseScanPayload(req.body?.qr_code);
  if (!token || token.length > 300) return res.status(400).json({ success: false, error: 'Scan Your Player QR Card' });
  if (!['read', 'update'].includes(req.body?.action || 'read')) return res.status(400).json({ success: false, error: 'Unknown Account Action' });
  try {
    const sb = db();
    // Card-only lookup (allowMemberNumber: false, allowUuid: false, allowPhone: false)
    // supports static CMD-... cards AND signed rotating CMDV2. mobile passes, while
    // preserving zero cross-club oracle (other-club cards return 404 on self-service kiosks).
    const lookup = await lookupVenueMemberByScan(sb, {
      venueId,
      rawInput: req.body?.qr_code,
      allowMemberNumber: false,
      allowUuid: false,
      allowPhone: false,
      detectOtherClubQr: false,
    });
    if (!lookup.ok) {
      if (lookup.code === 'CARD_REVOKED' || lookup.code === 'CARD_REPLACED') {
        await emitBlockedScanSecurityAlert(sb, {
          venueId,
          code: lookup.code,
          tableNumber: 0,
          doorLabel: 'Player Kiosk',
        });
      }
      if (
        (lookup.status === 403 && lookup.code !== 'CARD_OTHER_VENUE') ||
        (lookup.status === 409 && lookup.code === 'CARD_REPLACED') ||
        lookup.status === 503 ||
        lookup.status === 400
      ) {
        return res.status(lookup.status).json({
          success: false,
          ...(lookup.code ? { code: lookup.code } : {}),
          error: lookup.error,
        });
      }
      return res.status(404).json({ success: false, error: 'QR Card Not Recognized At This Venue. Please Scan Your Card Or See The Desk.' });
    }
    const member = lookup.member;
    if (isLawfullyErasedMember(member)) {
      return res.status(403).json({
        success: false,
        code: 'ALREADY_ERASED',
        error: 'This Member Account Is Closed. Please See The Desk.',
      });
    }

    // Fail-closed responsible gaming & ban gate BEFORE BOTH read and update:
    // banned, suspended, and self-excluded players must never read or overwrite
    // their own PII on a self-service kiosk, and exclusion DB outages return 503.
    const elig = await checkMemberScanEligibility(sb, { member, venueId });
    if (!elig.ok && elig.code !== 'MEMBERSHIP_PAYMENT_REQUIRED') {
      if (elig.code === 'MEMBER_BANNED' || elig.code === 'SELF_EXCLUDED') {
        const displayName = [member.first_name, member.last_name].filter(Boolean).join(' ').trim();
        await emitBlockedScanSecurityAlert(sb, {
          venueId,
          code: elig.code,
          memberName: displayName,
          memberId: member.id,
          tableNumber: 0,
          doorLabel: 'Player Kiosk',
        });
      }
      return res.status(elig.status).json({
        success: false,
        code: elig.code,
        error: elig.error,
      });
    }
    if (req.body?.action === 'update') {
      const clean = cleanKioskProfile(req.body?.profile);
      if (clean.error) return res.status(400).json({ success: false, error: clean.error });
      // Guard update against member.qr_code (works for both static cards and CMDV2 rotating passes)
      let updateQuery = sb
        .from('commander_members')
        .update({ ...clean.value, updated_at: new Date().toISOString() })
        .eq('id', member.id)
        .eq('venue_id', venueId);
      if (member.qr_code) {
        updateQuery = updateQuery.eq('qr_code', member.qr_code);
      }
      const saved = await updateQuery.select(MEMBER_FIELDS).maybeSingle();
      if (saved.error) throw saved.error;
      if (!saved.data) return res.status(409).json({ success: false, error: 'Card Changed. Please Scan Again.' });
      // Return only the persisted row. History reads cannot turn a committed save into an apparent failed write.
      return res.status(200).json({ success: true, data: { member: publicMember(saved.data) } });
    }
    const [visits, sessions, credits, linkedCredits, rewards, payments, preferences] = await Promise.all([
      sb.from('commander_checkins').select('id,checked_in_at').eq('venue_id', venueId).eq('member_id', member.id).order('checked_in_at', { ascending: false }).limit(50),
      sb.from('commander_table_sessions').select('id,table_number,seat_number,status,started_at,ended_at,duration_minutes,time_allocated_minutes,time_added_minutes,paused_at,total_paused_minutes').eq('venue_id', venueId).eq('member_id', member.id).order('started_at', { ascending: false }).limit(50),
      sb.from('commander_member_comp_log').select('id,type,amount,created_at').eq('venue_id', venueId).eq('member_id', member.id).order('created_at', { ascending: false }).limit(50),
      member.user_id
        ? sb.from('commander_comp_transactions').select('id,transaction_type,amount,balance_after,created_at').eq('venue_id', venueId).eq('player_id', member.user_id).order('created_at', { ascending: false }).limit(50)
        : { data: [], error: null },
      sb.rpc('commander_member_play_rewards', { p_venue: venueId, p_member: member.id }),
      sb.from('commander_time_purchases').select('id,minutes_purchased,created_at').eq('venue_id', venueId).eq('member_id', member.id).eq('payment_method', 'cash_at_table').order('created_at', { ascending: false }).limit(50),
      member.user_id
        ? sb.from('commander_player_preferences').select('notification_preferences').eq('venue_id', venueId).eq('player_id', member.user_id).order('updated_at', { ascending: false }).limit(1)
        : { data: [], error: null },
    ]);
    // Responsible Gaming (Phase 5): no next-tier nudge or promo for a member who
    // may not be encouraged. Fails closed.
    const rgSuppressed = rewards.error ? false : (await checkRgSuppression(sb, { venueId, memberId: member.id, member })).suppressed;
    const unavailable = [['Visit History', visits], ['Table Sessions', sessions], ['Member Credit History', credits], ['Linked Player Credit History', linkedCredits], ['Reward Points', rewards], ['Time Payments', payments], ['Preferences', preferences]]
      .filter(([, result]) => result.error).map(([label]) => label);
    // Expose only explicitly stored flags. Preference JSON may also contain private contact details.
    const stored = preferences.data?.[0]?.notification_preferences || {};
    const flags = {};
    for (const key of ['promotions', 'big_wins', 'high_hands', 'sms', 'email', 'push']) {
      const value = typeof stored[key] === 'boolean' ? stored[key] : stored[key + '_enabled'];
      if (typeof value === 'boolean') flags[key] = value;
    }
    return res.status(200).json({ success: true, data: {
      member: publicMember(member),
      rewards: rewards.error ? null : (rgSuppressed ? stripRewardsEncouragement(rewards.data) : rewards.data),
      visits: visits.error ? null : visits.data || [],
      sessions: sessions.error ? null : sessions.data || [],
      // Local member entries record a signed credit amount without a balance-after snapshot.
      points: credits.error ? null : (credits.data || []).map(row => ({
        id: row.id, transaction_type: row.type, amount: row.amount, created_at: row.created_at,
      })),
      linkedCredits: linkedCredits.error ? null : linkedCredits.data || [],
      payments: payments.error ? null : payments.data || [],
      preferences: preferences.error ? null : flags,
      unavailable,
    } });
  } catch (err) {
    console.warn('[kiosk/account]', err?.code || 'read-failed');
    return res.status(503).json({ success: false, error: 'Account Service Is Unavailable. Please Try Again Or See The Desk.' });
  }
}
