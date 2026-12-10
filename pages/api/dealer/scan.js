/**
 * Dealer Scan API
 * POST /api/commander/dealer/scan
 * 
 * Scans a member QR code and returns:
 * - Member profile
 * - membership_active status
 * - time_balance_minutes remaining on their card
 * 
 * Used by dealer tablet when scanning player into a seat
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/scan');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Auth guard: require staff auth
    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { qr_code } = body;

    if (!qr_code || typeof qr_code !== 'string') {
      return res.status(400).json({ success: false, error: 'QR Code Is Required' });
    }

    try {
      // Look up member by QR code, member_number, or phone (strictly scoped to staff venue)
      let lookupCode = qr_code.trim();

      // If it's a URL, extract the code portion
      if (lookupCode.includes('/check-in/')) {
        const parts = lookupCode.split('/');
        lookupCode = (parts[parts.length - 1] || '').split('?')[0].trim();
      }

      if (!lookupCode || lookupCode.length > 128 || !/^[A-Za-z0-9._@+\-\s()]+$/.test(lookupCode)) {
        return res.status(400).json({ success: false, error: 'Invalid QR Code Format' });
      }

      const cardVenue = /^CMD-(\d+)-/i.exec(lookupCode)?.[1];
      if (cardVenue && cardVenue !== String(_staff.venue_id)) {
        return res.status(403).json({ success: false, code: 'CARD_OTHER_VENUE', error: 'This Card Belongs To A Different Club' });
      }

      // Parameterized sequential equality lookups (ZERO .or() template interpolation)
      let member = null;
      {
        const { data: byQr, error: qrErr } = await getSupabase()
          .from('commander_members')
          .select('*')
          .eq('venue_id', _staff.venue_id)
          .eq('qr_code', lookupCode)
          .limit(1);
        if (qrErr) throw qrErr;
        member = byQr?.[0] || null;
      }

      if (!member) {
        const { data: byNumber, error: numErr } = await getSupabase()
          .from('commander_members')
          .select('*')
          .eq('venue_id', _staff.venue_id)
          .eq('member_number', lookupCode)
          .limit(2);
        if (numErr) throw numErr;
        if (byNumber?.length > 1) return res.status(409).json({ success: false, error: 'Multiple Cards Match This Number' });
        member = byNumber?.[0] || null;
      }

      if (!member) {
        const digits = lookupCode.replace(/\D/g, '');
        if (/^[+()\d -]+$/.test(lookupCode) && digits.length >= 10 && digits.length <= 15) {
          const { data: byPhone, error: phoneErr } = await getSupabase()
            .from('commander_members')
            .select('*')
            .eq('venue_id', _staff.venue_id)
            .eq('phone', digits)
            .limit(2);
          if (phoneErr) throw phoneErr;
          if (byPhone?.length > 1) return res.status(409).json({ success: false, error: 'Multiple Members Share This Phone Number. Scan Their Card.' });
          member = byPhone?.[0] || null;
        }
      }

      if (!member) {
        return res.status(404).json({ success: false, error: 'Member Not Found. QR Code Not Recognized.' });
      }

      // Check membership status
      const membershipActive =
        member.membership_status !== 'suspended' &&
        member.membership_status !== 'banned' &&
        member.membership_status !== 'expired' &&
        member.membership_status !== 'inactive';

      // Check if membership has expired by date
      const isExpiredByDate = member.membership_expires &&
        new Date(member.membership_expires) < new Date();

      // Check if already seated at another table (include paused & meal_break)
      const { data: existingSessions, error: sessErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('table_number, seat_number, status')
        .eq('member_id', member.id)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(1);
      if (sessErr) throw sessErr;

      const alreadySeated = existingSessions?.[0] || null;

      // Time balance (minutes pre-paid on their card)
      const timeBalance = member.time_balance_minutes || 0;

      return res.status(200).json({
        success: true,
        data: {
          member: {
            id: member.id,
            first_name: member.first_name,
            last_name: member.last_name,
            member_number: member.member_number,
            membership_tier: member.membership_tier || 'standard',
            membership_status: member.membership_status,
            photo_url: member.photo_url,
            total_visits: member.total_visits || 0,
            qr_code: member.qr_code
          },
          membership_active: membershipActive && !isExpiredByDate,
          membership_expires: member.membership_expires,
          time_balance_minutes: timeBalance,
          already_seated: alreadySeated
        }
      });
    } catch (err) {
      console.warn('Dealer scan error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed To Scan Member Card' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
