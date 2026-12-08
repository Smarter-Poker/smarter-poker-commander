/**
 * Escrow Release API
 * POST /api/commander/escrow/[id]/release - Release escrowed funds to host
 *
 * Security & Financial Hardening (Round 2A):
 *  - Uses `guardUser` (player home-game escrow, not venue staff session)
 *  - Only allows releasing funded `'held'` escrows (never unpaid `'pending'`)
 *  - Atomic conditional `.eq('status', 'held')` update prevents TOCTOU double-release
 *  - Applies `LIMITS.financial` and sets `Cache-Control: private, no-store`
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('escrow/[id]/release');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.financial)) return;

    const user = await guardUser(req, res);
    if (!user) return;

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_ID', message: 'Escrow ID Required' },
      });
    }

    try {
      // Get escrow transaction
      const { data: escrow, error: escrowError } = await getSupabase()
        .from('commander_escrow_transactions')
        .select(`
          *,
          commander_home_games:home_game_id (id, host_id)
        `)
        .eq('id', id)
        .maybeSingle();

      if (escrowError) throw escrowError;
      if (!escrow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Escrow Transaction Not Found' },
        });
      }

      // Only the player who deposited can release to host
      if (String(escrow.player_id) !== String(user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only The Depositor Can Release Funds' },
        });
      }

      // Only funded 'held' escrows can be released (never unpaid 'pending')
      if (escrow.status !== 'held') {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_STATUS', message: 'Only Held Escrow Funds Can Be Released' },
        });
      }

      const hostId = escrow.commander_home_games?.host_id;

      // Atomic conditional update guarded by .eq('status', 'held')
      const { data: updated, error } = await getSupabase()
        .from('commander_escrow_transactions')
        .update({
          status: 'released',
          released_at: new Date().toISOString(),
          released_to: hostId,
        })
        .eq('id', id)
        .eq('player_id', user.id)
        .eq('status', 'held')
        .select()
        .maybeSingle();

      if (error) throw error;
      if (!updated) {
        return res.status(409).json({
          success: false,
          error: { code: 'CONFLICT', message: 'Escrow Already Released Or Status Changed' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { escrow: updated },
      });
    } catch (error) {
      console.warn('Escrow release error:', error?.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Release Escrow' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
