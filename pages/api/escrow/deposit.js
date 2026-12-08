/**
 * Escrow Deposit API
 * POST /api/commander/escrow/deposit - Create escrow deposit for home game
 *
 * Security & Financial Hardening (Round 2A):
 *  - Uses `guardUser` (player home-game escrow, not venue staff session)
 *  - Strictly rejects non-positive, NaN, or non-finite deposit amounts even
 *    when `game.buyin_min` is null
 *  - Checks `{ error }` on every Supabase query
 *  - Applies `LIMITS.financial` rate limit and sets `Cache-Control: private, no-store`
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('escrow/deposit');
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

    try {
      const { home_game_id, amount, payment_method, payment_reference } = req.body || {};

      if (!home_game_id) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_FIELDS', message: 'Home Game ID And Amount Required' },
        });
      }

      const parsedAmount = typeof amount === 'number' ? amount : Number(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_AMOUNT', message: 'Deposit Amount Must Be Greater Than Zero' },
        });
      }
      const normalizedAmount = Math.round(parsedAmount * 100) / 100;
      if (normalizedAmount <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_AMOUNT', message: 'Deposit Amount Must Be Greater Than Zero' },
        });
      }

      // Verify home game exists
      const { data: game, error: gameError } = await getSupabase()
        .from('commander_home_games')
        .select('id, host_id, buyin_min, buyin_max, status')
        .eq('id', home_game_id)
        .maybeSingle();

      if (gameError) throw gameError;
      if (!game) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Home Game Not Found' },
        });
      }

      if (game.status === 'cancelled' || game.status === 'completed') {
        return res.status(400).json({
          success: false,
          error: { code: 'GAME_CLOSED', message: 'This Game Is No Longer Accepting Deposits' },
        });
      }

      // Validate amount against game limits
      if (game.buyin_min != null && normalizedAmount < Number(game.buyin_min)) {
        return res.status(400).json({
          success: false,
          error: { code: 'AMOUNT_TOO_LOW', message: `Minimum Buy-In Is $${game.buyin_min}` },
        });
      }

      if (game.buyin_max != null && normalizedAmount > Number(game.buyin_max)) {
        return res.status(400).json({
          success: false,
          error: { code: 'AMOUNT_TOO_HIGH', message: `Maximum Buy-In Is $${game.buyin_max}` },
        });
      }

      // Check for existing pending deposit
      const { data: existing, error: existingError } = await getSupabase()
        .from('commander_escrow_transactions')
        .select('id')
        .eq('home_game_id', home_game_id)
        .eq('player_id', user.id)
        .eq('status', 'pending')
        .maybeSingle();

      if (existingError) throw existingError;

      if (existing) {
        return res.status(400).json({
          success: false,
          error: { code: 'EXISTING_DEPOSIT', message: 'You Already Have A Pending Deposit For This Game' },
        });
      }

      // Create escrow transaction with authoritative normalized amount
      const { data: escrow, error } = await getSupabase()
        .from('commander_escrow_transactions')
        .insert({
          home_game_id,
          player_id: user.id,
          amount: normalizedAmount,
          status: 'pending',
          payment_method: payment_method || 'pending',
          payment_reference: payment_reference || null,
        })
        .select()
        .maybeSingle();

      if (error) throw error;

      return res.status(201).json({
        success: true,
        data: { escrow },
      });
    } catch (error) {
      console.warn('Escrow deposit error:', error?.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Create Deposit' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
