/**
 * Tournament Mystery Bounty Pool & Live Draw API
 * GET  /api/commander/tournaments/[id]/mystery-bounty - Read pool summary & draw history
 * POST /api/commander/tournaments/[id]/mystery-bounty - Configure envelopes or execute atomic draw
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../src/lib/commander/audit';
import {
  normalizeEnvelopeTiers,
  summarizeMysteryBountyPool,
  drawMysteryBountyEnvelope,
} from '../../../../src/lib/commander/mysteryBounty';
import {
  createServerTimer,
  checkExpectedUpdatedAt,
  extractIdempotencyKey,
  lookupIdempotentResponse,
  storeIdempotentResponse,
} from '../../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/mystery-bounty');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const staff = await timer.time('auth', () =>
      req.method === 'POST' ? guardManager(req, res) : guardStaff(req, res)
    );
    if (!staff) return;

    const tournamentId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    if (!tournamentId) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required' },
      });
    }

    const supabase = getSupabase();
    const { data: tournament, error: readErr } = await timer.time('db', () =>
      supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, settings, updated_at')
        .eq('id', tournamentId)
        .maybeSingle()
    );

    if (readErr) {
      console.error('[mystery-bounty] read failed', { tournamentId, code: readErr.code });
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' },
      });
    }
    if (!tournament) {
      timer.flush();
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const existingSettings =
      tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings)
        ? tournament.settings
        : {};
    const currentConfig =
      existingSettings.mystery_bounty && typeof existingSettings.mystery_bounty === 'object'
        ? existingSettings.mystery_bounty
        : { enabled: false, active_from_level: 1, tiers: [], draws: [] };

    if (req.method === 'GET') {
      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournament.id,
          tournament_name: tournament.name,
          updated_at: tournament.updated_at || currentConfig.updated_at || null,
          mystery_bounty: summarizeMysteryBountyPool(currentConfig),
        },
      });
    }

    // POST — check idempotency key & optimistic concurrency
    const idempotencyKey = extractIdempotencyKey(req);
    const idempScope = `mystery_bounty:${tournament.id}`;
    if (idempotencyKey) {
      const cached = lookupIdempotentResponse(idempScope, idempotencyKey);
      if (cached) {
        res.setHeader('X-Idempotent-Replay', 'true');
        timer.flush();
        return res.status(cached.status).json(cached.payload);
      }
    }

    if (!checkExpectedUpdatedAt(req, tournament.updated_at || currentConfig.updated_at, res, summarizeMysteryBountyPool(currentConfig))) {
      timer.flush();
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();

    let nextConfig = null;
    let drawRecord = null;
    let latestMysteryReveal = null;
    const actorName = staff?.display_name || staff?.name || 'Tournament Director';

    if (action === 'configure') {
      const tiers = normalizeEnvelopeTiers(body.tiers || []);
      if (tiers.length === 0) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'At Least One Valid Envelope Tier Is Required' },
        });
      }
      nextConfig = {
        enabled: body.enabled !== false,
        active_from_level: Math.max(1, Math.floor(Number(body.active_from_level) || 1)),
        tiers,
        draws: body.preserve_draws === true && Array.isArray(currentConfig.draws) ? currentConfig.draws : [],
        updated_at: new Date().toISOString(),
        updated_by: actorName,
      };
    } else if (action === 'draw') {
      const winnerName = typeof body.winner_name === 'string' ? body.winner_name.trim() : '';
      if (!winnerName) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Winner Name Is Required For Mystery Bounty Draw' },
        });
      }
      const result = drawMysteryBountyEnvelope(currentConfig, {
        winnerName,
        winnerEntryId: body.winner_entry_id || null,
        eliminatedPlayerName: body.eliminated_player_name || '',
        tierId: typeof body.tier_id === 'string' && body.tier_id.trim() ? body.tier_id.trim() : null,
        tableNumber: body.table_number ?? null,
        drawnBy: actorName,
      });
      if (!result.ok) {
        timer.flush();
        return res.status(409).json({
          success: false,
          error: { code: 'POOL_EMPTY', message: result.error },
        });
      }
      nextConfig = result.config;
      drawRecord = result.draw;
      const drawSummary = result.summary || summarizeMysteryBountyPool(nextConfig);
      latestMysteryReveal = {
        amount: drawRecord.amount_usd,
        label: drawRecord.label,
        player_name: drawRecord.winner_name,
        remaining_envelopes: drawSummary.remaining_envelopes,
        top_remaining: drawSummary.top_remaining_usd,
        revealed_at: drawRecord.drawn_at || new Date().toISOString(),
      };
    } else {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Mystery Bounty Action' },
      });
    }

    const updatedAt = new Date().toISOString();
    const { data: updatedRow, error: writeErr } = await timer.time('db_write', () => {
      let query = supabase
        .from('commander_tournaments')
        .update({
          settings: {
            ...existingSettings,
            mystery_bounty: nextConfig,
            ...(latestMysteryReveal ? { latest_mystery_reveal: latestMysteryReveal } : {}),
          },
          updated_at: updatedAt,
        })
        .eq('id', tournament.id)
        .eq('venue_id', tournament.venue_id);

      // Atomic SQL Compare-And-Swap prevents concurrent TDs from double-drawing
      // the same envelope snapshot when two requests pass JS checkExpectedUpdatedAt together.
      if (tournament.updated_at) {
        query = query.eq('updated_at', tournament.updated_at);
      }

      return query.select('id, updated_at').maybeSingle();
    });

    if (writeErr) {
      console.error('[mystery-bounty] update failed', { tournamentId, code: writeErr.code });
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Save Mystery Bounty State' },
      });
    }

    if (!updatedRow) {
      timer.flush();
      return res.status(409).json({
        success: false,
        error: {
          code: 'CONFLICT',
          message: 'Mystery Bounty Pool Was Updated By Another Device — Please Refresh And Retry',
        },
        server_state: summarizeMysteryBountyPool(currentConfig),
      });
    }

    // 2026-12-07 wave 2: a draw only wrote the envelope into the tournament
    // settings. The winner's entry never got the money, so the cage's Pay
    // (which pays payout_amount plus bounty_winnings) could not pay it and the
    // reconciliation never saw it. The envelope is now credited to the
    // winning entry's bounty_winnings once (keyed on the draw id).
    let credited = null;
    if (drawRecord?.winner_entry_id && Number(drawRecord.amount_usd) > 0) {
      try {
        const { data: winner, error: wErr } = await supabase
          .from('commander_tournament_entries')
          .select('id, bounty_winnings, metadata')
          .eq('id', drawRecord.winner_entry_id)
          .eq('tournament_id', tournament.id)
          .maybeSingle();
        if (wErr) throw wErr;
        const meta = (winner?.metadata && typeof winner.metadata === 'object') ? winner.metadata : {};
        const seen = Array.isArray(meta.mystery_bounty_draw_ids) ? meta.mystery_bounty_draw_ids : [];
        if (winner && !seen.includes(drawRecord.id)) {
          const next = Math.round(((Number(winner.bounty_winnings) || 0) + Number(drawRecord.amount_usd)) * 100) / 100;
          const { error: cErr } = await supabase
            .from('commander_tournament_entries')
            .update({
              bounty_winnings: next,
              metadata: { ...meta, mystery_bounty_draw_ids: [...seen, drawRecord.id] },
            })
            .eq('id', winner.id)
            .eq('tournament_id', tournament.id);
          if (cErr) throw cErr;
          credited = { entry_id: winner.id, amount: Number(drawRecord.amount_usd), bounty_winnings: next };
        }
      } catch (creditErr) {
        console.error('[mystery-bounty] crediting the winner failed', { tournamentId, code: creditErr?.code, message: creditErr?.message });
      }
    }

    try {
      await logAction(
        {
          action: action === 'draw' ? 'mystery_bounty_draw' : 'mystery_bounty_configure',
          category: 'tournament',
        },
        {
          venueId: tournament.venue_id,
          staffId: staff.id,
          targetType: 'commander_tournaments',
          targetId: String(tournament.id),
          targetName: tournament.name || 'Tournament',
          metadata: drawRecord
            ? { winner_name: drawRecord.winner_name, amount_usd: drawRecord.amount_usd, tier_id: drawRecord.tier_id }
            : { tier_count: nextConfig.tiers.length },
          req,
        }
      );
    } catch (auditErr) {
      console.warn('[mystery-bounty] audit log warning:', auditErr?.message || auditErr);
    }

    const payload = {
      success: true,
      data: {
        tournament_id: tournament.id,
        updated_at: updatedAt,
        draw: drawRecord,
        credited,
        mystery_bounty: summarizeMysteryBountyPool(nextConfig),
      },
    };
    if (idempotencyKey) {
      storeIdempotentResponse(idempScope, idempotencyKey, 200, payload);
    }

    timer.flush();
    return res.status(200).json(payload);
  } catch (err) {
    reportApiError(err, req);
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
