/**
 * Waitlist Priority Reorder API
 * POST /api/commander/waitlist/reorder
 * Moves a waiting entry up, down, or to the top within its same-game queue.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_DESK_KEYS } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/reorder');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_DIRECTIONS = new Set(['up', 'down', 'top']);

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function toTimestampMs(value) {
  const ms = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(ms) ? ms : Date.now();
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    // 2026-12-10 route audit (CMD-F): only the waitlist desk reorders the list.
    if (denyUnlessAnyPermission(res, staff, WAITLIST_DESK_KEYS, 'Reordering The Waitlist')) return;

    try {
      const { entry_id, direction } = req.body || {};

      if (!entry_id || !VALID_DIRECTIONS.has(direction)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Entry ID And Valid Direction Are Required',
          },
        });
      }

      // 1. Fetch target waitlist entry
      const { data: entry, error: entryError } = await getSupabase()
        .from('commander_waitlist')
        .select('id, venue_id, game_type, stakes, status, position, created_at, player_name')
        .eq('id', entry_id)
        .maybeSingle();

      if (entryError) {
        console.warn('Waitlist reorder lookup error:', entryError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Waitlist Entry' },
        });
      }

      if (!entry) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' },
        });
      }

      // 2. Fail-closed cross-venue check
      if (denyCrossVenue(res, staff, entry, 'Waitlist Entry')) return;

      if (entry.status !== 'waiting') {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Only Waiting Entries Can Be Reordered',
          },
        });
      }

      // 3. Query sibling waiting entries for the same venue_id, game_type, and stakes ordered by created_at ASC
      const { data: rawSiblings, error: sibError } = await getSupabase()
        .from('commander_waitlist')
        .select('id, venue_id, game_type, stakes, status, position, created_at')
        .eq('venue_id', entry.venue_id)
        .ilike('game_type', entry.game_type || '')
        .eq('status', 'waiting')
        .order('created_at', { ascending: true })
        .limit(500);

      if (sibError) {
        console.warn('Waitlist reorder siblings lookup error:', sibError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Waitlist Queue' },
        });
      }

      const targetStakes = normalizeStakes(entry.stakes);
      const siblings = (Array.isArray(rawSiblings) ? rawSiblings : [])
        .filter((row) => row && (row.stakes === undefined || normalizeStakes(row.stakes) === targetStakes));

      // Keep ordering consistent with desk display (position ASC when set, then created_at ASC)
      const hasDistinctPositions = new Set(
        siblings.map((s) => (Number.isFinite(Number(s.position)) ? Number(s.position) : null))
      ).size > 1;

      if (hasDistinctPositions) {
        siblings.sort((a, b) => {
          const posA = Number.isFinite(Number(a.position)) ? Number(a.position) : 9999;
          const posB = Number.isFinite(Number(b.position)) ? Number(b.position) : 9999;
          if (posA !== posB) return posA - posB;
          return toTimestampMs(a.created_at) - toTimestampMs(b.created_at);
        });
      }

      const idx = siblings.findIndex((s) => String(s.id) === String(entry.id));
      if (idx < 0) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found In Queue' },
        });
      }

      if (direction === 'top') {
        if (idx === 0) {
          return res.status(200).json({
            success: true,
            data: { entry_id, direction, reordered: true },
          });
        }

        const earliestMs = Math.min(...siblings.map((s) => toTimestampMs(s.created_at)));
        const newCreatedAt = new Date(earliestMs - 1000).toISOString();
        const entryUpdates = { created_at: newCreatedAt };

        const numericPositions = siblings
          .map((s) => Number(s.position))
          .filter((n) => Number.isFinite(n));
        if (numericPositions.length > 0) {
          const minPos = Math.min(...numericPositions);
          entryUpdates.position = Math.max(0, minPos - 1);
        }

        const { error: topErr } = await getSupabase()
          .from('commander_waitlist')
          .update(entryUpdates)
          .eq('id', entry.id)
          .eq('venue_id', entry.venue_id);

        if (topErr) {
          console.warn('Waitlist reorder top update error:', topErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Reorder Waitlist Entry' },
          });
        }
      } else {
        const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (swapIdx < 0 || swapIdx >= siblings.length) {
          return res.status(200).json({
            success: true,
            data: { entry_id, direction, reordered: true },
          });
        }

        const neighbor = siblings[swapIdx];
        const entryMs = toTimestampMs(entry.created_at);
        const neighborMs = toTimestampMs(neighbor.created_at);

        let nextEntryCreatedAt = neighbor.created_at || new Date(neighborMs).toISOString();
        let nextNeighborCreatedAt = entry.created_at || new Date(entryMs).toISOString();

        if (entryMs === neighborMs) {
          nextEntryCreatedAt = new Date(
            direction === 'up' ? neighborMs - 1000 : neighborMs + 1000
          ).toISOString();
          nextNeighborCreatedAt = new Date(neighborMs).toISOString();
        }

        const entryUpdates = { created_at: nextEntryCreatedAt };
        const neighborUpdates = { created_at: nextNeighborCreatedAt };

        const entryPos = Number.isFinite(Number(entry.position)) ? Number(entry.position) : null;
        const neighborPos = Number.isFinite(Number(neighbor.position)) ? Number(neighbor.position) : null;
        if (entryPos !== null || neighborPos !== null) {
          if (entryPos !== null && neighborPos !== null && entryPos !== neighborPos) {
            entryUpdates.position = neighborPos;
            neighborUpdates.position = entryPos;
          } else {
            entryUpdates.position = swapIdx + 1;
            neighborUpdates.position = idx + 1;
          }
        }

        const { error: updEntryErr } = await getSupabase()
          .from('commander_waitlist')
          .update(entryUpdates)
          .eq('id', entry.id)
          .eq('venue_id', entry.venue_id);

        if (updEntryErr) {
          console.warn('Waitlist reorder entry update error:', updEntryErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Reorder Waitlist Entry' },
          });
        }

        const { error: updNeighborErr } = await getSupabase()
          .from('commander_waitlist')
          .update(neighborUpdates)
          .eq('id', neighbor.id)
          .eq('venue_id', entry.venue_id);

        if (updNeighborErr) {
          console.warn('Waitlist reorder neighbor update error:', updNeighborErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Reorder Adjacent Waitlist Entry' },
          });
        }
      }

      if (staff?.id) {
        try {
          await logAction({ action: 'reorder', category: 'waitlist' }, {
            venueId: entry.venue_id,
            staffId: staff.id,
            targetId: entry.id,
            targetType: 'commander_waitlist',
            targetName: entry.player_name || 'Player',
            metadata: { direction, game_type: entry.game_type, stakes: entry.stakes },
            req,
          });
        } catch {
          // audit log non-blocking
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          entry_id,
          direction,
          reordered: true,
        },
      });
    } catch (err) {
      console.warn('Waitlist reorder error:', err);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
