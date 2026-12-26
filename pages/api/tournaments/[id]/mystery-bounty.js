/**
 * Tournament Mystery Bounty Pool & Live Draw API
 * GET  /api/commander/tournaments/[id]/mystery-bounty - Read pool summary & draw history
 * POST /api/commander/tournaments/[id]/mystery-bounty - Configure envelopes or execute atomic draw
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager, verifyPin } from '../../../../src/lib/commander/auth';
import { resolveApprovingStaff } from '../../../../src/lib/commander/dualCustody';
import { hasRole, MANAGER_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../src/lib/commander/audit';
import {
  normalizeEnvelopeTiers,
  summarizeMysteryBountyPool,
  drawMysteryBountyEnvelope,
} from '../../../../src/lib/commander/mysteryBounty';
import { buildMysteryVaultState, isVaultUnlockedByDirector } from '../../../../src/lib/commander/mysteryVaultState';
import {
  createServerTimer,
  checkExpectedUpdatedAt,
  extractIdempotencyKey,
  lookupIdempotentResponse,
  storeIdempotentResponse,
} from '../../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { extractBountyEnvelopeToken } from '../../../../src/lib/commander/hardwareWedge';
import { verifyBountyEnvelopeToken } from '../../../../src/lib/commander/receiptVerification';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/mystery-bounty');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** Locking takes the "Bounties Are Live" announcement down with it. */
function withoutUnlockAnnouncement(settings) {
  const isUnlockNote = (m) => String(m?.id || '').startsWith('mb_unlock_');
  const clock = settings.clock_state;
  return {
    mystery_bounty_unlocked: false,
    ...(isUnlockNote(settings.current_message) ? { current_message: null } : {}),
    ...(isUnlockNote(clock?.current_message) ? { clock_state: { ...clock, current_message: null } } : {}),
  };
}

// An event configured before activation modes existed carries only
// active_from_level, so its envelope draw is gated by level. The clock feed and
// the chest payout default to In The Money; Lock Vault answers by that rule.
function buildVaultSummary(tournament, settings, config, defaultMode = 'level') {
  return buildMysteryVaultState(
    { ...tournament, settings: { ...settings, mystery_bounty: config } },
    { currentLevel: (Number(tournament?.current_level) || 0) + 1, defaultMode }
  );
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
        .select('id, venue_id, name, status, current_level, current_day, players_remaining, paying_places, settings, updated_at')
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

    const currentPullQueue = Array.isArray(existingSettings.mystery_bounty_pull_queue)
      ? existingSettings.mystery_bounty_pull_queue
      : [];

    if (req.method === 'GET') {
      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournament.id,
          tournament_name: tournament.name,
          updated_at: tournament.updated_at || currentConfig.updated_at || null,
          mystery_bounty: summarizeMysteryBountyPool(currentConfig),
          vault: buildVaultSummary(tournament, existingSettings, currentConfig),
          pull_queue: currentPullQueue,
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
    let nextPullQueue = currentPullQueue;
    let nextUnlocked = Boolean(existingSettings.mystery_bounty_unlocked);
    let nextAnnouncement = null;
    const actorName = staff?.display_name || staff?.name || 'Tournament Director';
    const nowIso = new Date().toISOString();

    if (action === 'configure') {
      const tiers = normalizeEnvelopeTiers(body.tiers || []);
      if (tiers.length === 0) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'At Least One Valid Envelope Tier Is Required' },
        });
      }
      const validActivationModes = new Set(['itm', 'day2', 'level', 'always']);
      const reqActivationMode = typeof body.activation_mode === 'string' && validActivationModes.has(body.activation_mode.trim().toLowerCase())
        ? body.activation_mode.trim().toLowerCase()
        : (currentConfig.activation_mode || null);
      if (currentConfig.last_chest_id) {
        // A resubmitted setup form may omit drawn_count. A tier cannot
        // disappear or decrease below the physical awards already paid.
        const used = normalizeEnvelopeTiers(currentConfig.tiers).filter(t => t.drawn_count > 0);
        for (const prior of used) {
          const replacement = tiers.find(t => t.id === prior.id && t.amount === prior.amount)
            || tiers.find(t => t.amount === prior.amount && !t.assigned);
          if (!replacement || replacement.assigned || replacement.total_count < prior.drawn_count) {
            timer.flush();
            return res.status(409).json({ success: false, error: {
              code: 'MYSTERY_PRIZE_SETTLED', message: 'Keep All Awarded Prizes In The Pool History.'
            } });
          }
          replacement.assigned = true;
          replacement.drawn_count = prior.drawn_count;
          replacement.remaining_count = replacement.total_count - prior.drawn_count;
        }
        for (const tier of tiers) delete tier.assigned;
      }
      nextConfig = {
        ...(currentConfig.last_chest_id ? { last_chest_id: currentConfig.last_chest_id } : {}),
        enabled: body.enabled !== false,
        active_from_level: Math.max(1, Math.floor(Number(body.active_from_level) || 1)),
        ...(reqActivationMode ? { activation_mode: reqActivationMode } : {}),
        tiers,
        draws: (currentConfig.last_chest_id || body.preserve_draws === true) && Array.isArray(currentConfig.draws) ? currentConfig.draws : [],
        updated_at: nowIso,
        updated_by: actorName,
      };
    } else if (action === 'draw') {
      if (currentConfig.last_chest_id) {
        timer.flush();
        return res.status(409).json({ success: false, error: {
          code: 'CHEST_DRAW_REQUIRED', message: 'Use The Three Chests For This Tournament’s Knockout Prizes.'
        } });
      }
      const currentVault = buildVaultSummary(tournament, existingSettings, currentConfig);
      if (!currentVault.isActivated && body.override_activation !== true) {
        timer.flush();
        return res.status(409).json({
          success: false,
          error: {
            code: 'VAULT_LOCKED',
            message: currentVault.activationLabel || 'Mystery Bounty Vault Is Locked Until Activation',
          },
          vault: currentVault,
        });
      }
      const rawEnvelopeToken = typeof body.envelope_token === 'string' ? body.envelope_token.trim() : '';
      const extractedEnvelope = rawEnvelopeToken ? extractBountyEnvelopeToken(rawEnvelopeToken) : '';
      if (rawEnvelopeToken && !extractedEnvelope) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_BOUNTY_ENVELOPE', message: 'Invalid Mystery Bounty Envelope QR Code' },
        });
      }
      let resolvedEnvelopeCode = '';
      let signedTierId = null;
      if (extractedEnvelope) {
        if (extractedEnvelope.startsWith('BOUNTY1.')) {
          const verified = verifyBountyEnvelopeToken(extractedEnvelope);
          if (!verified.valid) {
            timer.flush();
            return res.status(400).json({
              success: false,
              error: {
                code: 'INVALID_BOUNTY_SIGNATURE',
                message: 'Mystery Bounty Envelope Signature Is Invalid Or Tampered',
              },
            });
          }
          if (
            String(verified.payload.v) !== String(tournament.venue_id)
            || String(verified.payload.t) !== String(tournamentId)
          ) {
            timer.flush();
            return res.status(403).json({
              success: false,
              error: {
                code: 'WRONG_BOUNTY_TOURNAMENT',
                message: 'Bounty Envelope Belongs To A Different Tournament Or Venue',
              },
            });
          }
          resolvedEnvelopeCode = verified.payload.c;
          if (verified.payload.ti !== undefined && verified.payload.ti !== null) {
            const normTiers = normalizeEnvelopeTiers(currentConfig.tiers || []);
            if (!normTiers[verified.payload.ti]?.id) {
              timer.flush();
              return res.status(400).json({
                success: false,
                error: {
                  code: 'INVALID_BOUNTY_TIER',
                  message: 'Signed Bounty Envelope References An Invalid Prize Tier',
                },
              });
            }
            signedTierId = normTiers[verified.payload.ti].id;
          }
        } else {
          resolvedEnvelopeCode = extractedEnvelope.toUpperCase();
        }
        const priorDraws = Array.isArray(currentConfig.draws) ? currentConfig.draws : [];
        if (priorDraws.some((d) => String(d?.envelope_code || '').toUpperCase() === resolvedEnvelopeCode)) {
          timer.flush();
          return res.status(409).json({
            success: false,
            error: {
              code: 'ENVELOPE_ALREADY_DRAWN',
              message: `Mystery Bounty Envelope ${resolvedEnvelopeCode} Has Already Been Revealed`,
            },
          });
        }
      }
      const winnerName = typeof body.winner_name === 'string' ? body.winner_name.trim() : '';
      if (!winnerName) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Winner Name Is Required For Mystery Bounty Draw' },
        });
      }
      const requestedTierId = typeof body.tier_id === 'string' && body.tier_id.trim()
        ? body.tier_id.trim()
        : null;
      if (signedTierId && requestedTierId && requestedTierId !== signedTierId) {
        timer.flush();
        return res.status(409).json({
          success: false,
          error: {
            code: 'BOUNTY_TIER_MISMATCH',
            message: 'Requested Tier Does Not Match Cryptographically Signed Bounty Envelope',
          },
        });
      }
      let manualOverrideAudit = null;
      if (requestedTierId && !signedTierId) {
        if (body.manual_override !== true) {
          timer.flush();
          return res.status(403).json({
            success: false,
            error: {
              code: 'BOUNTY_ENVELOPE_REQUIRED',
              message: 'Direct tier_id Selection Requires A Signed BOUNTY1. Envelope Or Explicit Manager Dual-Custody Override',
            },
          });
        }
        const managerRoles = [...MANAGER_ROLES, 'gm'];
        let overrideApprover = null;
        const approving = await resolveApprovingStaff(req, staff);
        if (
          !approving.error
          && approving.overrideUsed
          && approving.staff?.id
          && String(approving.staff.id) !== String(staff.id)
          && hasRole(approving.staff, managerRoles)
        ) {
          overrideApprover = approving.staff;
        }
        if (!overrideApprover) {
          const rawSecondPin =
            body.second_manager_pin
            ?? body.approver_pin
            ?? body.manager_pin
            ?? body.second_staff_pin
            ?? null;
          const cleanPin = rawSecondPin != null ? String(rawSecondPin).trim() : '';
          if (/^\d{4,12}$/.test(cleanPin)) {
            const pinStaff = await verifyPin(tournament.venue_id, cleanPin);
            if (
              pinStaff
              && pinStaff.is_active !== false
              && pinStaff.id
              && String(pinStaff.id) !== String(staff.id)
              && hasRole(pinStaff, managerRoles)
            ) {
              overrideApprover = pinStaff;
            }
          }
        }
        if (!overrideApprover) {
          timer.flush();
          return res.status(403).json({
            success: false,
            error: {
              code: 'DUAL_CUSTODY_REQUIRED',
              message: 'A Verified Distinct Second Manager PIN Is Required For Manual Mystery Bounty Tier Override',
            },
          });
        }
        manualOverrideAudit = {
          manual_override: true,
          override_approved_by: overrideApprover.id,
          override_approver_name: overrideApprover.display_name || overrideApprover.name || 'Manager',
          override_reason:
            typeof body.override_reason === 'string' && body.override_reason.trim()
              ? body.override_reason.trim().slice(0, 240)
              : 'Manual Tier Override',
        };
      }
      const explicitTierId = signedTierId || requestedTierId;
      const result = drawMysteryBountyEnvelope(currentConfig, {
        winnerName,
        winnerEntryId: body.winner_entry_id || null,
        eliminatedPlayerName: body.eliminated_player_name || '',
        tierId: explicitTierId,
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
      const drawExtras = {
        ...(resolvedEnvelopeCode ? { envelope_code: resolvedEnvelopeCode } : {}),
        ...(manualOverrideAudit || {}),
      };
      drawRecord = Object.keys(drawExtras).length > 0
        ? { ...result.draw, ...drawExtras }
        : result.draw;
      nextConfig = Object.keys(drawExtras).length > 0 && Array.isArray(result.config?.draws)
        ? {
            ...result.config,
            draws: result.config.draws.map((d, i) => (
              (result.draw?.id ? d?.id === result.draw.id : i === 0)
                ? { ...d, ...drawExtras }
                : d
            )),
          }
        : result.config;
      const drawSummary = result.summary || summarizeMysteryBountyPool(nextConfig);
      latestMysteryReveal = {
        amount: drawRecord.amount_usd,
        label: drawRecord.label,
        player_name: drawRecord.winner_name,
        ...(resolvedEnvelopeCode ? { envelope_code: resolvedEnvelopeCode } : {}),
        remaining_envelopes: drawSummary.remaining_envelopes,
        top_remaining: drawSummary.top_remaining_usd,
        revealed_at: drawRecord.drawn_at || nowIso,
      };
      if (body.winner_entry_id && currentPullQueue.length > 0) {
        const idx = currentPullQueue.findIndex((t) => String(t?.entry_id || '') === String(body.winner_entry_id));
        if (idx >= 0) {
          nextPullQueue = [...currentPullQueue.slice(0, idx), ...currentPullQueue.slice(idx + 1)];
        }
      }
    } else if (action === 'earn_token') {
      const tokenEntryId = body.entry_id ? String(body.entry_id).trim() : null;
      const tokenPlayerName = typeof body.player_name === 'string' ? body.player_name.trim().slice(0, 120) : '';
      if (!tokenEntryId && !tokenPlayerName) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'entry_id Or player_name Is Required To Earn A Mystery Bounty Token' },
        });
      }
      const tokenEntry = {
        entry_id: tokenEntryId,
        player_name: tokenPlayerName || 'Player',
        earned_at: nowIso,
      };
      nextPullQueue = [...currentPullQueue, tokenEntry].slice(-500);
      nextConfig = { ...currentConfig, updated_at: nowIso };
    } else if (action === 'unlock_vault') {
      nextUnlocked = true;
      nextConfig = {
        ...currentConfig,
        enabled: true,
        unlocked: true,
        unlocked_at: nowIso,
        unlocked_by: actorName,
        updated_at: nowIso,
      };
      const unlockMsgText = (typeof body.message === 'string' && body.message.trim())
        ? body.message.trim().slice(0, 300)
        : 'Mystery Bounties are now LIVE! Bring your knockout bounty chips to the Mystery Vault stage on break.';
      nextAnnouncement = {
        id: `mb_unlock_${Date.now()}`,
        type: 'announcement',
        text: unlockMsgText,
        message: unlockMsgText,
        updated_at: nowIso,
        created_at: nowIso,
        expires_at: new Date(Date.now() + 120 * 1000).toISOString(),
      };
    } else if (action === 'lock_vault') {
      const vault = buildVaultSummary(tournament, existingSettings, currentConfig, 'itm');
      if (vault.openByRule) {
        // The knockout payout opens on the event's own rule too, so a lock that
        // only changed the screens would be a lie.
        timer.flush();
        return res.status(409).json({
          success: false,
          error: {
            code: 'VAULT_OPEN_BY_RULE',
            message: 'The Vault Opened By Its Own Activation Rule. Change The Activation Rule To Close It',
          },
          vault,
        });
      }
      if (!isVaultUnlockedByDirector(existingSettings)) {
        timer.flush();
        return res.status(200).json({
          success: true,
          data: {
            tournament_id: tournament.id,
            updated_at: tournament.updated_at || null,
            mystery_bounty: summarizeMysteryBountyPool(currentConfig),
            vault,
            pull_queue: currentPullQueue,
          },
        });
      }
      nextUnlocked = false;
      nextConfig = {
        ...currentConfig,
        unlocked: false,
        locked_at: nowIso,
        locked_by: actorName,
        updated_at: nowIso,
      };
    } else {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Mystery Bounty Action' },
      });
    }

    const updatedAt = new Date().toISOString();
    const nextSettings = {
      ...existingSettings,
      mystery_bounty: nextConfig,
      mystery_bounty_pull_queue: nextPullQueue,
      ...(nextUnlocked ? { mystery_bounty_unlocked: true } : {}),
      ...(action === 'lock_vault' ? withoutUnlockAnnouncement(existingSettings) : {}),
      ...(latestMysteryReveal ? { latest_mystery_reveal: latestMysteryReveal } : {}),
      ...(nextAnnouncement ? {
        current_message: nextAnnouncement,
        ...(existingSettings.clock_state && typeof existingSettings.clock_state === 'object'
          ? { clock_state: { ...existingSettings.clock_state, current_message: nextAnnouncement } }
          : {}),
      } : {}),
    };
    const { data: updatedRow, error: writeErr } = await timer.time('db_write', () => {
      let query = supabase
        .from('commander_tournaments')
        .update({
          settings: nextSettings,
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

    if (writeErr?.message === 'MYSTERY_DRAW_PENDING') {
      timer.flush();
      return res.status(409).json({ success: false, error: {
        code: 'MYSTERY_DRAW_PENDING', message: 'Finish The Pending Chest Draw Before Editing The Prize Pool.'
      } });
    }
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
          action: action === 'draw'
            ? 'mystery_bounty_draw'
            : (action === 'earn_token'
              ? 'mystery_bounty_earn_token'
              : ({ unlock_vault: 'mystery_bounty_unlock_vault', lock_vault: 'mystery_bounty_lock_vault' }[action] || 'mystery_bounty_configure')),
          category: 'tournament',
        },
        {
          venueId: tournament.venue_id,
          staffId: staff.id,
          targetType: 'commander_tournaments',
          targetId: String(tournament.id),
          targetName: tournament.name || 'Tournament',
          metadata: drawRecord
            ? {
                winner_name: drawRecord.winner_name,
                amount_usd: drawRecord.amount_usd,
                tier_id: drawRecord.tier_id,
                ...(drawRecord.manual_override
                  ? {
                      manual_override: true,
                      override_approved_by: drawRecord.override_approved_by || null,
                      override_approver_name: drawRecord.override_approver_name || null,
                      override_reason: drawRecord.override_reason || null,
                    }
                  : {}),
              }
            : { tier_count: Array.isArray(nextConfig.tiers) ? nextConfig.tiers.length : 0, pull_queue_size: nextPullQueue.length, unlocked: nextUnlocked },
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
        vault: buildVaultSummary(tournament, nextSettings, nextConfig, action === 'lock_vault' ? 'itm' : undefined),
        pull_queue: nextPullQueue,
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
