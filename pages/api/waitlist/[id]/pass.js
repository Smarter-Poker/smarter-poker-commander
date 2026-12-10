/**
 * Pass on Waitlist API
 * POST /api/commander/waitlist/:id/pass
 */
import { deadlineElapsed, matchWaitlistVersion, waitlistChanged } from '../../../../src/lib/commander/waitlistDeadline';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_DESK_KEYS } from '../../../../src/lib/commander/roleGuard';
import { logAction } from '../../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/[id]/pass');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

// Auth: STAFF_WRITE - requires staff write access
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardWriteStaff(req, res); if (!staff) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' }
      });
    }
    // 2026-12-10 route audit (CMD-F): only the waitlist desk records a pass.
    if (denyUnlessAnyPermission(res, staff, WAITLIST_DESK_KEYS, 'Passing A Player')) return;

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Waitlist Entry ID Required' }
      });
    }

    try {
      // Get current entry
      const { data: entry, error: getError } = await getSupabase()
        .from('commander_waitlist')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (getError || !entry) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' }
        });
      }

      // Fail-closed cross-venue ownership check (P0-7)
      if (denyCrossVenue(res, staff, entry, 'Waitlist Entry')) return;

      // Reject terminal statuses so seated/no_show/cancelled entries cannot be resurrected
      if (deadlineElapsed(entry)) return waitlistChanged(res);
      const entryStatus = entry.status ?? 'waiting';
      if (!['waiting', 'called'].includes(entryStatus)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Entry Is Not Eligible To Pass' }
        });
      }

      // Track pass count using post-increment value (P0-7 off-by-one fix)
      const maxPasses = 3;
      const currentPassCount = entry.pass_count || 0;
      const newPassCount = currentPassCount + 1;

      // Move player to bottom of list: get max position for same normalized game+stakes at this venue
      let newPosition = (entry.position || 0) + 1;
      try {
        const { data: sameGameEntries, error: listErr } = await getSupabase()
          .from('commander_waitlist')
          .select('position, stakes')
          .eq('venue_id', entry.venue_id)
          .ilike('game_type', entry.game_type || '')
          .in('status', ['waiting', 'called'])
          .order('position', { ascending: false })
          .limit(200);

        if (listErr) {
          console.warn('Waitlist pass position scan warning:', listErr?.message || listErr);
        } else {
          const targetStakes = normalizeStakes(entry.stakes);
          const matched = (sameGameEntries || []).filter(e => normalizeStakes(e.stakes) === targetStakes);
          if (matched.length > 0) {
            const maxPos = Math.max(...matched.map(e => Number(e.position) || 0));
            if (maxPos >= newPosition) newPosition = maxPos + 1;
          }
        }
      } catch { /* use fallback */ }

      // Set status back to waiting, move to bottom position
      const { data: updated, error } = await matchWaitlistVersion(getSupabase()
        .from('commander_waitlist')
        .update({
          last_called_at: new Date().toISOString(),
          status: 'waiting',
          pass_count: newPassCount,
          position: newPosition
        })
        .eq('id', id), entry)
        .select()
        .maybeSingle();

      if (error?.message === 'WAITLIST_DEADLINE_ELAPSED' || (!updated && !error)) return waitlistChanged(res);
      if (error) throw error;

      // Audit log
      try {
        await logAction({ action: 'pass', category: 'waitlist' }, {
          venueId: staff.venue_id,
          staffId: staff.id,
          targetId: id,
          targetType: 'commander_waitlist',
          targetName: entry.player_name || 'Player',
          metadata: { pass_count: newPassCount, new_position: newPosition },
          req
        });
      } catch { /* audit non-blocking */ }

      return res.status(200).json({
        success: true,
        data: {
          entry: updated,
          pass_count: newPassCount,
          passes_remaining: Math.max(0, maxPasses - newPassCount)
        }
      });
    } catch (error) {
      console.warn('Pass error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Record Pass' }
      });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
  }
}
