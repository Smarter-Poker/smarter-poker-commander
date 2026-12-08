/**
 * Waitlist Entry Player Self-Action API
 * POST /api/commander/waitlist/[id]/self-action
 *
 * Allows walk-in SMS waitlist players on /commander/waitlist/status/[id] to
 * persist self-service actions directly in `commander_waitlist`:
 *  - `on_my_way`: records arrival hold timestamp (`checked_in_at`) and appends
 *    `[On My Way - 10m Hold]` idempotently to `notes`.
 *  - `pass`: enforces a max of 2 player self-passes, reverts `'called'` to
 *    `'waiting'`, increments `call_count`, and appends `[Player Self-Pass]` to `notes`.
 *
 * Auth: PUBLIC (public player self-action scoped strictly by unguessable
 * waitlist UUID `id` + matching `venue_id`).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { verifyWaitlistSelfToken } from '../../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOLD_MINUTES = 10;
const MAX_SELF_PASSES = 2;
const ON_MY_WAY_MARKER = '[On My Way - 10m Hold]';
const SELF_PASS_MARKER = '[Player Self-Pass]';
const TERMINAL_STATUSES = new Set(['seated', 'cancelled', 'removed', 'no_show']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/[id]/self-action');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: PUBLIC
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const rawId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const entryId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!entryId || !UUID_RE.test(entryId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Waitlist Entry ID Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }

    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    if (action !== 'on_my_way' && action !== 'pass') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Self-Action Required' },
      });
    }

    // The entry id alone is not authorization: public feeds publish it. The
    // caller must hold the capability minted into the holder's own status link.
    if (!verifyWaitlistSelfToken(entryId, typeof body.k === 'string' ? body.k.trim() : '')) {
      return res.status(403).json({
        success: false,
        error: { code: 'LINK_REQUIRED', message: 'Open Your Waitlist Link From The Kiosk Or Text Message To Do This' },
      });
    }

    const supabase = getSupabase();

    const { data: entry, error: fetchError } = await supabase
      .from('commander_waitlist')
      .select('id, venue_id, status, checked_in_at, call_count, notes')
      .eq('id', entryId)
      .maybeSingle();

    if (fetchError) {
      console.error('[WaitlistSelfAction] Lookup error:', fetchError);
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

    if (Number(entry.venue_id) !== venueId) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Venue Mismatch For Waitlist Entry' },
      });
    }

    const currentStatus = String(entry.status || '').trim().toLowerCase();
    if (TERMINAL_STATUSES.has(currentStatus) || (currentStatus && currentStatus !== 'waiting' && currentStatus !== 'called')) {
      return res.status(409).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: 'Waitlist Entry Is No Longer Active' },
      });
    }

    const existingNotes = typeof entry.notes === 'string' ? entry.notes.trim() : '';

    if (action === 'on_my_way') {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const holdExpiresAt = new Date(nowMs + HOLD_MINUTES * 60 * 1000).toISOString();
      const nextNotes = existingNotes.includes(ON_MY_WAY_MARKER)
        ? existingNotes
        : (existingNotes ? `${existingNotes} ${ON_MY_WAY_MARKER}` : ON_MY_WAY_MARKER);

      const { data: updated, error: updateError } = await supabase
        .from('commander_waitlist')
        .update({
          checked_in_at: nowIso,
          notes: nextNotes,
        })
        .eq('id', entryId)
        .eq('venue_id', venueId)
        .select('id, venue_id, status, checked_in_at, call_count, notes')
        .maybeSingle();

      if (updateError) {
        console.error('[WaitlistSelfAction] On My Way update error:', updateError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Record Arrival Hold' },
        });
      }

      if (!updated) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          id: updated.id,
          action: 'on_my_way',
          hold_minutes: HOLD_MINUTES,
          hold_expires_at: holdExpiresAt,
          checked_in_at: updated.checked_in_at || nowIso,
        },
      });
    }

    // action === 'pass'
    const passMarkerMatches = existingNotes.match(/\[Player Self-Pass\]/g);
    const selfPassCount = passMarkerMatches ? passMarkerMatches.length : 0;
    const currentCallCount = Number.isFinite(Number(entry.call_count)) ? Number(entry.call_count) : 0;

    if (selfPassCount >= MAX_SELF_PASSES || currentCallCount >= MAX_SELF_PASSES) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'MAX_PASSES_REACHED',
          message: 'Maximum Self-Passes Reached. Please Check With The Front Desk.',
        },
      });
    }

    const nextCallCount = currentCallCount + 1;
    const nextStatus = currentStatus === 'called' ? 'waiting' : (currentStatus || 'waiting');
    const nextNotes = existingNotes ? `${existingNotes} ${SELF_PASS_MARKER}` : SELF_PASS_MARKER;

    const { data: updated, error: updateError } = await supabase
      .from('commander_waitlist')
      .update({
        status: nextStatus,
        call_count: nextCallCount,
        notes: nextNotes,
      })
      .eq('id', entryId)
      .eq('venue_id', venueId)
      .select('id, venue_id, status, checked_in_at, call_count, notes')
      .maybeSingle();

    if (updateError) {
      console.error('[WaitlistSelfAction] Pass update error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Record Pass Request' },
      });
    }

    if (!updated) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' },
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        id: updated.id,
        action: 'pass',
        status: updated.status || 'waiting',
        call_count: updated.call_count ?? nextCallCount,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.error('[WaitlistSelfAction] Error reporter failed:', _loggingErr?.message || _loggingErr);
    }
    console.error('[WaitlistSelfAction] Unhandled error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
