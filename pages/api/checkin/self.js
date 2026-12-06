/**
 * Public Player Self-Check-In API
 * POST /api/checkin/self  { code }
 *
 * 2026-07-25 audit fix: the QR self-check-in page (/commander/check-in/[code])
 * previously called the staff-guarded /api/commander/dealer/scan and always
 * 401'd (players have no staff session). This endpoint is intentionally
 * PUBLIC (the QR code IS the authentication), IP rate-limited, and returns
 * only the minimum the page needs - no member PII beyond first name.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { signWaitlistSelfToken } from '../../../src/lib/commander/auth';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// How long before a repeat scan counts as a NEW check-in (the page polls every
// 30s - without this window every poll would inflate visit counts).
const CHECKIN_DEDUP_MS = 6 * 60 * 60 * 1000; // 6 hours

// Auth: PUBLIC - QR code is the credential; IP rate-limited.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // Rate limit: 15 requests per minute per IP (page polls every 30s)
    const fwd = req.headers['x-forwarded-for'];
    const ip = fwd ? fwd.split(',')[0].trim() : req.socket?.remoteAddress || '0';
    const rl = checkMemoryRateLimit(`selfcheckin:${ip}`, 15, 60000);
    if (!rl.allowed) { return res.status(429).json({ success: false, error: 'Too Many Requests' }); }

    const { code } = req.body || {};
    if (!code || typeof code !== 'string') {
      return res.status(400).json({ success: false, error: 'Code Is Required' });
    }

    // Same lookup as dealer/scan.js: accept raw code (CMD-XXXX-XXXXXXXX),
    // member number, phone, or a full check-in URL containing the code.
    let lookupCode = code.trim();
    if (lookupCode.includes('/check-in/')) {
      const parts = lookupCode.split('/');
      lookupCode = (parts[parts.length - 1] || '').split('?')[0].trim();
    }

    // Strict allowlist validation — eliminates PostgREST filter injection
    if (!lookupCode || lookupCode.length > 128 || !/^[A-Za-z0-9._@+\-\s()]+$/.test(lookupCode)) {
      return res.status(400).json({ success: false, error: 'Invalid Check-In Code Format' });
    }

    // Parameterized sequential equality lookups (ZERO .or() template interpolation)
    let member = null;
    {
      const { data: byQr, error: qrErr } = await getSupabase()
        .from('commander_members')
        .select('*')
        .eq('qr_code', lookupCode)
        .limit(1);
      if (qrErr) throw qrErr;
      member = byQr?.[0] || null;
    }

    if (!member) {
      const { data: byNumber, error: numErr } = await getSupabase()
        .from('commander_members')
        .select('*')
        .eq('member_number', lookupCode)
        .limit(1);
      if (numErr) throw numErr;
      member = byNumber?.[0] || null;
    }

    if (!member) {
      const digits = lookupCode.replace(/\D/g, '');
      if (digits.length >= 10 && digits.length <= 15) {
        const { data: byPhone, error: phoneErr } = await getSupabase()
          .from('commander_members')
          .select('*')
          .eq('phone', digits)
          .limit(1);
        if (phoneErr) throw phoneErr;
        member = byPhone?.[0] || null;
      }
    }

    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found. QR Code Not Recognized.' });
    }

    // Membership status (same rules as dealer/scan.js)
    const membershipActive =
      member.membership_status !== 'suspended' &&
      member.membership_status !== 'banned' &&
      member.membership_status !== 'expired' &&
      member.membership_status !== 'inactive';
    const isExpiredByDate = member.membership_expires &&
      new Date(member.membership_expires) < new Date();

    // Record the check-in (mirrors the staff flow in members/checkin.js),
    // deduped so the page's 30s polling doesn't inflate visit counts.
    // 2026-07-28 audit fix: last_checkin/visit_count are NOT columns of
    // commander_members (the real ones are last_visit/total_visits). Including
    // them made PostgREST reject the whole UPDATE, so self check-ins recorded
    // nothing at all. The error was also discarded - now surfaced.
    const now = new Date().toISOString();
    const lastVisitMs = member.last_visit ? new Date(member.last_visit).getTime() : 0;
    const isRestricted = member.membership_status === 'banned' || member.membership_status === 'suspended';
    if (!isRestricted && (!lastVisitMs || (Date.now() - lastVisitMs) > CHECKIN_DEDUP_MS)) {
      const { error: visitError } = await getSupabase()
        .from('commander_members')
        .update({
          last_visit: now,
          total_visits: (member.total_visits || 0) + 1,
          updated_at: now,
        })
        .eq('id', member.id);

      if (visitError) {
        console.error('[api/checkin/self] commander_members visit update failed', {
          member_id: member.id, code: visitError.code,
          message: visitError.message, details: visitError.details,
        });
        throw visitError;
      }

      try {
        const { error: checkinLogErr } = await getSupabase().from('commander_checkins').insert({
          member_id: member.id,
          venue_id: member.venue_id,
          checked_in_at: now,
        });
        if (checkinLogErr) console.warn('[api/checkin/self] check-in log warning:', checkinLogErr.message || checkinLogErr);
      } catch (e) {
        console.warn('[App] Handled promise rejection:', e?.message || e);
      }
    }

    // Already seated? Include active, paused, and meal_break sessions; return session_id
    // so client countdown ticks reliably and subtract paused time from elapsed seconds.
    const { data: existingSessions, error: sessionError } = await getSupabase()
      .from('commander_table_sessions')
      .select('id, table_number, seat_number, status, started_at, time_allocated_minutes, time_added_minutes, paused_at, total_paused_minutes')
      .eq('member_id', member.id)
      .in('status', ['active', 'paused', 'meal_break'])
      .limit(1);

    if (sessionError) {
      console.error('[api/checkin/self] commander_table_sessions read failed', {
        member_id: member.id, code: sessionError.code,
        message: sessionError.message, details: sessionError.details,
      });
      throw sessionError;
    }

    const seatedRow = existingSessions?.[0] || null;
    const nowMs = Date.now();
    const alreadySeated = seatedRow ? (() => {
      const totalAllocatedSeconds = ((seatedRow.time_allocated_minutes || 0) + (seatedRow.time_added_minutes || 0)) * 60;
      const pausedSeconds = (seatedRow.total_paused_minutes || 0) * 60
        + (seatedRow.paused_at ? Math.max(0, Math.floor((nowMs - new Date(seatedRow.paused_at).getTime()) / 1000)) : 0);
      const elapsedSeconds = Math.max(0, Math.floor((nowMs - new Date(seatedRow.started_at).getTime()) / 1000) - pausedSeconds);
      return {
        session_id: seatedRow.id,
        table_number: seatedRow.table_number,
        seat_number: seatedRow.seat_number,
        status: seatedRow.status || 'active',
        paused_at: seatedRow.paused_at || null,
        total_paused_minutes: seatedRow.total_paused_minutes || 0,
        time_remaining: Math.max(0, totalAllocatedSeconds - elapsedSeconds),
      };
    })() : null;

    // Venue name (public info)
    let venue = null;
    if (member.venue_id) {
      const { data: venueRow, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('id, name')
        .eq('id', member.venue_id)
        .maybeSingle();
      if (venueErr) console.error('[api/checkin/self] venue lookup error:', venueErr.message || venueErr);
      venue = venueRow || { id: member.venue_id, name: null };
    }

    // Active games at the venue (public board info)
    let activeGames = [];
    if (member.venue_id) {
      const { data: games, error: gamesErr } = await getSupabase()
        .from('commander_games')
        .select('id, game_type, stakes, status, current_players, max_players')
        .eq('venue_id', member.venue_id)
        .in('status', ['waiting', 'running'])
        .order('created_at', { ascending: true });
      if (gamesErr) console.error('[api/checkin/self] active games lookup error:', gamesErr.message || gamesErr);
      activeGames = games || [];
    }

    // Active waitlist entries for this member (match by player_id or exact full name at this venue)
    let waitlistEntries = [];
    if (member.venue_id) {
      try {
        const { data: venueWl, error: wlQueryErr } = await getSupabase()
          .from('commander_waitlist')
          .select('id, game_type, stakes, status, player_id, player_name, checked_in_at, estimated_wait_minutes, created_at')
          .eq('venue_id', member.venue_id)
          .in('status', ['waiting', 'called'])
          .order('created_at', { ascending: true })
          .limit(300);
        if (wlQueryErr) console.error('[api/checkin/self] waitlist query error:', wlQueryErr.message || wlQueryErr);
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim().toLowerCase();
        const mine = (venueWl || []).filter(w =>
          (member.user_id && w.player_id && String(w.player_id) === String(member.user_id))
          || (fullName && (w.player_name || '').trim().toLowerCase() === fullName)
        );
        waitlistEntries = mine.map(w => ({
          id: w.id,
          status_token: signWaitlistSelfToken(w.id),
          game_type: w.game_type,
          stakes: w.stakes,
          status: w.status,
          checked_in_at: w.checked_in_at || null,
          estimated_wait_minutes: w.estimated_wait_minutes ?? null,
        }));
      } catch (wlErr) {
        console.warn('[api/checkin/self] waitlist lookup warning:', wlErr?.message || wlErr);
      }
    }

    // Minimal, PII-free response: first name only, no member id/number/DOB/etc.
    return res.status(200).json({
      success: true,
      data: {
        member: {
          first_name: member.first_name || '',
          membership_tier: member.membership_tier || 'standard',
          membership_status: member.membership_status || 'active',
          total_visits: member.total_visits || 0,
          last_visit: member.last_visit || null,
        },
        membership_active: membershipActive && !isExpiredByDate,
        time_balance_minutes: member.time_balance_minutes || 0,
        comp_balance: Number(member.comp_balance || 0),
        already_seated: alreadySeated,
        venue,
        active_games: activeGames,
        waitlist_entries: waitlistEntries,
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[api/checkin/self]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
