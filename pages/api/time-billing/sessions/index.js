/**
 * Time Billing Sessions API
 * GET /api/commander/time-billing/sessions - List sessions (supports member_id, status, table_number, limit)
 * POST /api/commander/time-billing/sessions - Start new session
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { effectiveVenueSettings, timeRateFor } from '../../../../src/lib/commander/venueSettings';
import { denyUnlessRole, TIME_BILLING_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { exclusionAppliesToVenue } from '../../../../src/lib/commander/selfExclusionGuard';
import { refuseIfDayClosed } from '../../../../src/lib/commander/closedDayGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('time-billing/sessions/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session (PIN or owner JWT)
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    try {
      if (req.method === 'GET') {
        // Time billing is a cage/floor record: a dealer or security session is
        // refused, like the screens that show it (wave-2 QA D-4).
        if (denyUnlessRole(res, staff, TIME_BILLING_VIEW_ROLES, 'Time Billing Sessions')) return;
        const { venue_id, member_id, status, table_number, limit: rawLimit } = req.query;

        // Enforce venue ownership if venue_id query param is supplied
        if (venue_id !== undefined && venue_id !== '' && denyCrossVenue(res, staff, { venue_id }, 'Venue')) {
          return;
        }

        const parsedLimit = Math.min(Math.max(parseInt(rawLimit, 10) || 100, 1), 200);

        let query = getSupabase()
          .from('commander_table_sessions')
          .select('*')
          .eq('venue_id', staff.venue_id)
          .order('started_at', { ascending: false })
          .limit(parsedLimit);

        // P0 Fix (MD-P0-1): Filter by member_id so member profiles never receive other patrons' sessions
        if (member_id && String(member_id).trim()) {
          query = query.eq('member_id', String(member_id).trim());
        }

        if (status && String(status).trim()) {
          const statuses = String(status).split(',').map(s => s.trim()).filter(Boolean);
          if (statuses.length === 1) {
            query = query.eq('status', statuses[0]);
          } else if (statuses.length > 1) {
            query = query.in('status', statuses);
          }
        }

        if (table_number !== undefined && table_number !== '') {
          const tNum = parseInt(table_number, 10);
          if (Number.isFinite(tNum)) {
            query = query.eq('table_number', tNum);
          }
        }

        const { data: sessions, error } = await query;

        if (error) {
          console.warn('Time sessions list error:', error);
          return res.status(500).json({ success: false, error: 'Failed To Load Time Billing Sessions' });
        }

        const rows = Array.isArray(sessions) ? sessions : [];

        // Enrich linked member sessions with live prepaid time & comp balances (non-fatal)
        const memberIds = [...new Set(rows.filter(s => s.member_id).map(s => s.member_id))];
        let memberMap = {};
        if (memberIds.length > 0) {
          try {
            const { data: members, error: membersErr } = await getSupabase()
              .from('commander_members')
              .select('id, time_balance_minutes, comp_balance, membership_tier, membership_status, member_number')
              .eq('venue_id', staff.venue_id)
              .in('id', memberIds);
            if (membersErr) console.error('[time-billing/sessions] members enrichment lookup failed:', membersErr.message || membersErr);
            if (Array.isArray(members)) {
              memberMap = Object.fromEntries(members.map(m => [m.id, m]));
            }
          } catch (enrichErr) {
            console.warn('Time sessions member enrich failed:', enrichErr?.message || enrichErr);
          }
        }

        const enriched = rows.map(s => {
          const m = s.member_id ? memberMap[s.member_id] : null;
          if (!m) return s;
          return {
            ...s,
            member_time_balance_minutes: m.time_balance_minutes ?? 0,
            member_comp_balance: m.comp_balance ?? 0,
            member_number: s.member_number || m.member_number || null,
            membership_tier: s.membership_tier || m.membership_tier || null,
            membership_status: m.membership_status || null,
          };
        });

        return res.status(200).json({ success: true, data: enriched });
      }

      if (req.method === 'POST') {
        // No time billing writes into a business day Close Day has filed (O-6).
        if (await refuseIfDayClosed(getSupabase(), res, staff.venue_id)) return;
        const {
          player_name,
          member_id,
          table_number,
          seat_number,
          rate_per_hour,
          time_allocated_minutes,
        } = req.body || {};

        const trimmedName = typeof player_name === 'string' ? player_name.trim() : '';
        if (!trimmedName) {
          return res.status(400).json({ success: false, error: 'Player Name Required' });
        }

        // Optional member verification scoped to staff's venue (banned, suspended, and self-excluded check)
        let resolvedMemberId = null;
        let memberNumber = null;
        let membershipTier = null;
        if (member_id) {
          if (String(member_id).startsWith('wl-')) {
            return res.status(400).json({ success: false, error: 'Waitlist Guest Must Be Registered As A Member First' });
          }
          const { data: memberRow, error: memberErr } = await getSupabase()
            .from('commander_members')
            .select('id, venue_id, member_number, membership_tier, membership_status, time_balance_minutes')
            .eq('id', member_id)
            .maybeSingle();

          if (memberErr) {
            console.warn('Time session member lookup error:', memberErr);
            return res.status(500).json({ success: false, error: 'Failed To Verify Member' });
          }
          if (!memberRow) {
            return res.status(404).json({ success: false, error: 'Member Not Found' });
          }
          if (denyCrossVenue(res, staff, memberRow, 'Member')) {
            return;
          }
          const statusLower = String(memberRow.membership_status || '').toLowerCase();
          if (statusLower === 'banned') {
            return res.status(403).json({ success: false, error: 'Member Is Banned - Cannot Start Session' });
          }
          if (statusLower === 'suspended') {
            return res.status(403).json({ success: false, error: 'Member Is Suspended - Cannot Start Session' });
          }

          // Fail-closed responsible gaming self-exclusion check (checks both member.id and user_id)
          const candidateIds = Array.from(new Set([memberRow.id, memberRow.user_id].filter(Boolean).map(String)));
          const { data: exclusions, error: exErr } = await getSupabase()
            .from('commander_self_exclusions')
            .select('id, venue_id, scope, expires_at, lifted_at, exclusion_status')
            .in('player_id', candidateIds)
            .is('lifted_at', null)
            .limit(20);

          if (exErr) {
            console.warn('Time session self-exclusion check error:', exErr);
            return res.status(500).json({ success: false, error: 'Failed To Verify Responsible Gaming Status' });
          }

          const nowMs = Date.now();
          const hasActiveExclusion = (exclusions || []).some((ex) => {
            if (!ex || ex.lifted_at) return false;
            if (ex.exclusion_status === 'lifted' || ex.exclusion_status === 'expired') return false;
            if (ex.expires_at) {
              const expMs = new Date(ex.expires_at).getTime();
              if (Number.isFinite(expMs) && expMs <= nowMs) return false;
            }
            return exclusionAppliesToVenue(ex, staff.venue_id);
          });

          if (hasActiveExclusion) {
            return res.status(403).json({ success: false, error: 'Member Is Self-Excluded - Cannot Start Session' });
          }

          resolvedMemberId = memberRow.id;
          memberNumber = memberRow.member_number || null;
          membershipTier = memberRow.membership_tier || null;
        }

        // If no valid rate provided, look up venue's saved time_billing_rate
        let finalRate = Number(rate_per_hour);
        if (!Number.isFinite(finalRate) || finalRate <= 0) {
          const { data: settings, error: settingsErr } = await getSupabase()
            .from('commander_venue_settings')
            .select('time_billing_rate, desk_customization')
            .eq('venue_id', staff.venue_id)
            .maybeSingle();
          if (settingsErr) {
            console.error('[time-billing/sessions] venue settings lookup failed:', settingsErr.message || settingsErr);
            return res.status(500).json({ success: false, error: 'Failed To Load Time Billing Rate' });
          }
          // Per-game rate overrides (Settings) win over the room rate for the
          // table's game and stakes (wave-2 QA D-8).
          let tableGame = req.body?.game_type || null;
          let tableStakes = req.body?.stakes || null;
          const tNumForRate = parseInt(table_number, 10);
          if (!tableGame && Number.isInteger(tNumForRate)) {
            const { data: tRow, error: tRowErr } = await getSupabase()
              .from('commander_tables')
              .select('game_type, stakes')
              .eq('venue_id', staff.venue_id)
              .eq('table_number', tNumForRate)
              .maybeSingle();
            if (tRowErr) console.warn('[time-billing/sessions] table game lookup warning:', tRowErr.message || tRowErr);
            tableGame = tRow?.game_type || null;
            tableStakes = tRow?.stakes || null;
          }
          const savedRate = timeRateFor(effectiveVenueSettings(settings), tableGame, tableStakes);
          finalRate = Number.isFinite(savedRate) && savedRate >= 0 ? savedRate : 0;
        }

        const parsedTable = table_number !== undefined && table_number !== null && table_number !== ''
          ? parseInt(table_number, 10)
          : null;
        const parsedSeat = seat_number !== undefined && seat_number !== null && seat_number !== ''
          ? parseInt(seat_number, 10)
          : null;
        // commander_table_sessions.table_number and seat_number are NOT NULL:
        // a missing seat used to reach the insert and come back as a 500.
        if (!Number.isInteger(parsedTable) || parsedTable <= 0) {
          return res.status(400).json({ success: false, error: 'Table Number Required' });
        }
        if (!Number.isInteger(parsedSeat) || parsedSeat <= 0) {
          return res.status(400).json({ success: false, error: 'Seat Number Required' });
        }
        const parsedAllocated = time_allocated_minutes !== undefined && time_allocated_minutes !== null && time_allocated_minutes !== ''
          ? parseInt(time_allocated_minutes, 10)
          : null;

        const insertPayload = {
          venue_id: staff.venue_id,
          player_name: trimmedName,
          table_number: Number.isFinite(parsedTable) ? parsedTable : null,
          seat_number: Number.isFinite(parsedSeat) ? parsedSeat : null,
          rate_per_hour: finalRate,
          status: 'active',
          started_at: new Date().toISOString(),
          started_by: staff.id,
          amount_paid: 0,
          total_charge: 0,
        };
        if (resolvedMemberId) {
          insertPayload.member_id = resolvedMemberId;
          if (memberNumber) insertPayload.member_number = memberNumber;
          if (membershipTier) insertPayload.membership_tier = membershipTier;
        }
        if (Number.isFinite(parsedAllocated) && parsedAllocated > 0) {
          insertPayload.time_allocated_minutes = parsedAllocated;
        }

        let deductedPrepaidMinutes = 0;
        if (resolvedMemberId && Number.isFinite(parsedAllocated) && parsedAllocated > 0 && req.body?.deduct_prepaid !== false) {
          const { error: deductErr } = await getSupabase().rpc('commander_adjust_member_balances', {
            p_member_id: resolvedMemberId,
            p_comp_delta: 0,
            p_time_delta: -parsedAllocated,
            p_earned_delta: 0,
            p_redeemed_delta: 0,
          });
          if (deductErr) {
            if (deductErr.code === 'P0001') {
              return res.status(400).json({ success: false, error: 'Insufficient Prepaid Time Balance' });
            }
            console.warn('Start session prepaid deduction error:', deductErr);
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          deductedPrepaidMinutes = parsedAllocated;
        }

        const { data: session, error } = await getSupabase()
          .from('commander_table_sessions')
          .insert(insertPayload)
          .select()
          .maybeSingle();

        if (error || !session) {
          if (deductedPrepaidMinutes > 0 && resolvedMemberId) {
            try {
              await getSupabase().rpc('commander_adjust_member_balances', {
                p_member_id: resolvedMemberId,
                p_comp_delta: 0,
                p_time_delta: deductedPrepaidMinutes,
                p_earned_delta: 0,
                p_redeemed_delta: 0,
              });
            } catch (rbErr) {
              console.warn('Start session prepaid rollback failed:', rbErr?.message || rbErr);
            }
          }
          if (error) {
            console.warn('Time session create error:', error);
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          return res.status(500).json({ success: false, error: 'Failed To Create Session' });
        }
        return res.status(201).json({
          success: true,
          data: session,
          deducted_prepaid_minutes: deductedPrepaidMinutes,
        });
      }

      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    } catch (err) {
      console.warn('Time billing error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
