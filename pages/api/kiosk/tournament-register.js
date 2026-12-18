/**
 * Kiosk Self-Service Tournament Registration API
 * GET  /api/commander/kiosk/tournament-register?venue_id=...
 *   Lists open / late-reg tournaments accepting kiosk self-registration.
 * POST /api/commander/kiosk/tournament-register
 *   Body: { tournament_id, member_id?, player_name, player_phone? }
 *   Enforces self-exclusion, late-reg window, max entries, and duplicate entry guard.
 *   Returns an instant confirmation receipt code for cage payment/seat slip.
 *
 * Auth: STAFF (kiosk device HMAC staff session via `guardStaff` + `denyCrossVenue`)
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { isLiveEntryIdentityConflict } from '../../../src/lib/commander/liveEntryIdentity';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('kiosk/tournament-register');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Database statuses (CHECK on commander_tournaments.status). 'registration' is
// the open-for-registration state; an earlier list used 'registering', which the
// database never stores, so open tournaments were hidden from the kiosk.
const REGISTERABLE_STATUSES = new Set(['scheduled', 'registration', 'running']);

/** Play-level number (breaks skipped) for a zero-based blind structure index. */
function playLevelNumber(blindStructure, currentLevelIdx) {
  const rows = Array.isArray(blindStructure) ? blindStructure : [];
  const idx = Number(currentLevelIdx) || 0;
  if (rows.length === 0) return idx + 1;
  let level = 0;
  for (let i = 0; i <= idx && i < rows.length; i++) {
    if (!rows[i]?.is_break) level += 1;
  }
  return level;
}

/**
 * Pure validator determining whether a tournament can accept a new kiosk registration.
 */
export function evaluateTournamentKioskEligibility(tournament) {
  if (!tournament || typeof tournament !== 'object') {
    return { eligible: false, reason: 'Tournament Not Found' };
  }
  const status = String(tournament.status || '').toLowerCase();
  if (!REGISTERABLE_STATUSES.has(status)) {
    return { eligible: false, reason: 'Registration Is Closed For This Tournament' };
  }
  if (status === 'running') {
    // Same cutoff the staff registration route enforces: late registration is
    // open while the current play level is within late_registration_levels.
    // (The late_reg_open column is never maintained, so it cannot be trusted.)
    const lateLevels = Number(tournament.late_registration_levels) || 0;
    const playLevel = playLevelNumber(tournament.blind_structure, tournament.current_level);
    if (playLevel > lateLevels) {
      return { eligible: false, reason: 'Late Registration Has Closed' };
    }
  }
  const maxEntries = Number(tournament.max_entries) || 0;
  const currentEntries = Number(tournament.current_entries) || 0;
  if (maxEntries > 0 && currentEntries >= maxEntries) {
    return { eligible: false, reason: 'Tournament Is At Full Capacity' };
  }
  return { eligible: true, reason: null };
}

export function generateKioskReceiptCode(tournamentId) {
  const prefix = String(tournamentId || 'TRN').slice(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, 'T');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `K-${prefix}-${rand}`;
}

// Auth: STAFF - kiosk devices present signed staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestedVenueId = req.method === 'GET' ? req.query.venue_id : body.venue_id;
    const venueId = requestedVenueId || (staff && staff !== true ? staff.venue_id : null);
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Kiosk Tournament Registration')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const { data: tournaments, error } = await supabase
        .from('commander_tournaments')
        .select(
          'id, venue_id, name, status, scheduled_start, buyin_amount, buyin_fee, starting_chips, guaranteed_pool, current_entries, max_entries, late_registration_levels, blind_structure, current_level, tournament_type, variant'
        )
        .eq('venue_id', venueId)
        .in('status', ['scheduled', 'registration', 'running'])
        .order('scheduled_start', { ascending: true })
        .limit(40);

      if (error) throw error;

      const openTournaments = (tournaments || []).filter(
        (t) => evaluateTournamentKioskEligibility(t).eligible
      );

      return res.status(200).json({
        success: true,
        data: { tournaments: openTournaments },
      });
    }

    // POST: Self-register member at kiosk
    const { tournament_id, member_id, player_name: rawName, player_phone: rawPhone } = body;
    if (!tournament_id) {
      return res.status(400).json({ success: false, error: 'Tournament ID Is Required' });
    }

    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .select(
        'id, venue_id, name, status, scheduled_start, buyin_amount, buyin_fee, starting_chips, current_entries, max_entries, late_registration_levels, blind_structure, current_level'
      )
      .eq('id', tournament_id)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: 'Tournament Not Found' });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const eligibility = evaluateTournamentKioskEligibility(tournament);
    if (!eligibility.eligible) {
      return res.status(409).json({ success: false, error: eligibility.reason });
    }

    let resolvedName = typeof rawName === 'string' ? rawName.trim().slice(0, 100) : '';
    let resolvedPhone = typeof rawPhone === 'string' ? rawPhone.trim().slice(0, 32) : '';

    if (member_id) {
      const { data: member, error: memberErr } = await supabase
        .from('commander_members')
        .select('id, venue_id, first_name, last_name, phone, membership_status')
        .eq('id', member_id)
        .eq('venue_id', tournament.venue_id)
        .maybeSingle();
      if (memberErr) {
        console.warn('[kiosk/tournament-register] member lookup warning:', memberErr.message || memberErr);
      }

      if (member) {
        const status = String(member.membership_status || '').toLowerCase();
        if (status === 'banned' || status === 'suspended' || status === 'self_excluded') {
          return res.status(403).json({
            success: false,
            error: 'Member Account Is Not Eligible For Tournament Registration',
            code: 'SELF_EXCLUDED',
          });
        }
        if (!resolvedName) {
          resolvedName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        }
        if (!resolvedPhone && member.phone) {
          resolvedPhone = member.phone;
        }
      }
    }

    if (!resolvedName) {
      return res.status(400).json({ success: false, error: 'Player Name Or Member Card Is Required' });
    }

    // Responsible-gaming self-exclusion check
    const excl = await checkPlayerSelfExclusion(supabase, {
      venueId: tournament.venue_id,
      memberId: member_id || null,
      playerPhone: resolvedPhone || null,
    });
    if (excl && excl.excluded) {
      return res.status(403).json({
        success: false,
        error: excl.reason || 'Player Is Currently Self-Excluded',
        code: 'SELF_EXCLUDED',
      });
    }
    // An exclusion record that cannot be read is a refusal, never a pass.
    if (!excl || excl.unavailable) {
      return res.status(503).json({
        success: false,
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
      });
    }

    // Duplicate active entry guard
    const { data: existing, error: existingErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, status')
      .eq('tournament_id', tournament.id)
      // Route audit 2026-12-10 (CMD-G): the name is typed at the kiosk. In a
      // pattern match `%` and `_` stand for any text, so "%" matched every
      // entry and "Jo_n" matched "John". They are matched as themselves.
      .ilike('player_name', String(resolvedName).replace(/[\\%_]/g, (c) => `\\${c}`))
      .in('status', ['registered', 'seated', 'active'])
      .limit(1);
    if (existingErr) throw existingErr;

    if (existing && existing.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'Player Is Already Registered For This Tournament',
      });
    }

    const receiptCode = generateKioskReceiptCode(tournament.id);
    const totalBuyin = (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0);

    const { data: entry, error: insErr } = await supabase
      .from('commander_tournament_entries')
      .insert({
        tournament_id: tournament.id,
        player_name: resolvedName,
        player_phone: resolvedPhone || null,
        status: 'registered',
        // 'kiosk' is not an allowed registration_method in the database; the
        // channel is kept in metadata.registration_channel instead.
        registration_method: 'walk_in',
        registered_at: new Date().toISOString(),
        current_chips: Number(tournament.starting_chips) || 0,
        total_invested: totalBuyin,
        metadata: {
          registration_channel: 'kiosk',
          kiosk_receipt_code: receiptCode,
          member_id: member_id || null,
          payment_pending_at_cage: true,
        },
      })
      .select('id, tournament_id, player_name, status, registered_at, current_chips, total_invested, metadata')
      .maybeSingle();

    if (insErr) {
      // The member card already holds a live entry: a second kiosk or the
      // cage registered them between the check above and this insert.
      if (isLiveEntryIdentityConflict(insErr)) {
        return res.status(409).json({
          success: false,
          error: 'Player Is Already Registered For This Tournament',
        });
      }
      throw insErr;
    }

    // Increment current_entries safely
    noteWrite(await supabase
      .from('commander_tournaments')
      .update({ current_entries: (Number(tournament.current_entries) || 0) + 1 })
      .eq('id', tournament.id)
      .eq('venue_id', tournament.venue_id), 'kiosk/tournament-register:commander_tournaments.update');

    return res.status(201).json({
      success: true,
      data: {
        entry,
        receipt_code: receiptCode,
        tournament_name: tournament.name,
        scheduled_start: tournament.scheduled_start,
        total_due_at_cage: totalBuyin,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /kiosk/tournament-register]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed To Complete Kiosk Tournament Registration' });
    }
  }
}
