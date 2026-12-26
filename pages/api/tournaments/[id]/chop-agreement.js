/**
 * Cryptographically Signed ICM / Chip-Chop Deal Consent API
 * GET  /api/commander/tournaments/[id]/chop-agreement
 * POST /api/commander/tournaments/[id]/chop-agreement
 *
 * Persists penny-exact payout vectors, deterministic SHA-256 agreement hashes,
 * and per-finalist consent timestamps / QR scans into
 * public.commander_tournament_chop_agreements + commander_audit_logs.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { logAction } from '../../../../src/lib/commander/audit';
import { broadcastTableSync } from '../../../../src/lib/commander/tableTabletAuth';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

const VALID_DEAL_METHODS = new Set(['icm', 'chip_chop', 'hybrid', 'custom']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/chop-agreement');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function toCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

export function normalizeChopPayoutVector(rawVector) {
  if (!Array.isArray(rawVector) || rawVector.length < 2) return null;
  const normalized = [];
  for (let i = 0; i < rawVector.length; i += 1) {
    const row = rawVector[i];
    if (!row || typeof row !== 'object') return null;
    const entryId = String(row.entry_id || row.id || `slot-${i + 1}`).trim();
    const playerName = String(row.player_name || row.name || `Player ${i + 1}`).trim().slice(0, 120);
    const amountCents = toCents(row.amount);
    const chips = Math.max(0, Math.round(Number(row.chips) || 0));
    if (!entryId || amountCents === null) return null;
    normalized.push({
      position: Number(row.position) || (i + 1),
      entry_id: entryId,
      player_id: row.player_id ? String(row.player_id) : null,
      player_name: playerName,
      chips,
      amount: fromCents(amountCents),
      amount_cents: amountCents,
    });
  }
  return normalized;
}

export function computeChopAgreementHash({
  tournamentId,
  venueId,
  dealMethod,
  distributablePoolCents,
  leftToPlayCents,
  payoutVector,
}) {
  const canonicalPayload = JSON.stringify({
    v: 1,
    tournament_id: String(tournamentId),
    venue_id: Number(venueId),
    deal_method: String(dealMethod),
    distributable_pool_cents: Number(distributablePoolCents),
    left_to_play_cents: Number(leftToPlayCents),
    payout_vector: payoutVector.map((p) => ({
      position: p.position,
      entry_id: p.entry_id,
      player_id: p.player_id,
      chips: p.chips,
      amount_cents: p.amount_cents,
    })),
  });
  return crypto.createHash('sha256').update(canonicalPayload).digest('hex');
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const tournamentId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required' },
      });
    }

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardWriteStaff(req, res);
    if (!staff) return;

    const sb = getSupabase();
    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read Tournament' },
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament Chop Agreements')) return;

    if (req.method === 'GET') {
      const { data: rows, error: listErr } = await sb
        .from('commander_tournament_chop_agreements')
        .select('*')
        .eq('tournament_id', tournamentId)
        .eq('venue_id', tournament.venue_id)
        .order('created_at', { ascending: false })
        .limit(25);
      if (listErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Load Chop Agreements' },
        });
      }
      const agreements = Array.isArray(rows) ? rows : [];
      const activeAgreement = agreements.find((a) => a.status === 'locked')
        || agreements.find((a) => a.status === 'pending')
        || null;
      return res.status(200).json({
        success: true,
        data: {
          agreements,
          active_agreement: activeAgreement,
        },
      });
    }

    if (denyNonDirector(res, staff)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'propose').trim().toLowerCase();
    const nowIso = new Date().toISOString();
    const staffUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(staff.id || ''))
      ? String(staff.id)
      : null;
    const staffName = String(staff.display_name || staff.name || staff.role || 'Director').slice(0, 120);

    if (action === 'propose' || action === 'create') {
      const rawMethod = String(body.deal_method || 'icm').trim().toLowerCase();
      const dealMethod = rawMethod === 'even' ? 'custom' : rawMethod;
      if (!VALID_DEAL_METHODS.has(dealMethod)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'deal_method Must Be icm, chip_chop, hybrid, Or custom' },
        });
      }
      const payoutVector = normalizeChopPayoutVector(body.payout_vector);
      if (!payoutVector) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'payout_vector Requires At Least 2 Valid Finalist Shares' },
        });
      }
      const vectorSumCents = payoutVector.reduce((sum, r) => sum + r.amount_cents, 0);
      const distributableCents = body.distributable_pool !== undefined
        ? toCents(body.distributable_pool)
        : vectorSumCents;
      const leftToPlayCents = toCents(body.left_to_play_amount ?? 0);
      if (distributableCents === null || leftToPlayCents === null || distributableCents <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Positive distributable_pool And Non-Negative left_to_play_amount Required' },
        });
      }
      if (vectorSumCents !== distributableCents) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'POOL_MISMATCH',
            message: `Payout Vector Sum ($${fromCents(vectorSumCents).toFixed(2)}) Must Match Distributable Pool ($${fromCents(distributableCents).toFixed(2)}) To The Penny`,
          },
        });
      }

      const agreementHash = computeChopAgreementHash({
        tournamentId,
        venueId: tournament.venue_id,
        dealMethod,
        distributablePoolCents: distributableCents,
        leftToPlayCents,
        payoutVector,
      });

      // Void prior pending drafts for this tournament so only one pending agreement is active at a time
      const { error: voidPrevErr } = await sb
        .from('commander_tournament_chop_agreements')
        .update({ status: 'voided' })
        .eq('tournament_id', tournamentId)
        .eq('venue_id', tournament.venue_id)
        .eq('status', 'pending');
      if (voidPrevErr) {
        console.warn('[chop-agreement] void prior pending warning:', voidPrevErr.message || voidPrevErr);
      }

      const storedVector = payoutVector.map(({ amount_cents: _cents, ...rest }) => rest);
      const initialConsents = Array.isArray(body.player_consents)
        ? body.player_consents
          .filter((c) => c && typeof c === 'object' && c.entry_id)
          .map((c) => ({
            entry_id: String(c.entry_id),
            player_name: String(c.player_name || '').slice(0, 120),
            method: c.qr_code ? 'qr_scan' : 'player_ack',
            consented_at: c.consented_at || nowIso,
            agreement_hash: agreementHash,
          }))
        : [];

      const { data: created, error: insErr } = await sb
        .from('commander_tournament_chop_agreements')
        .insert({
          venue_id: Number(tournament.venue_id),
          tournament_id: tournamentId,
          deal_method: dealMethod,
          distributable_pool: fromCents(distributableCents),
          left_to_play_amount: fromCents(leftToPlayCents),
          payout_vector: storedVector,
          player_consents: initialConsents,
          agreement_hash: agreementHash,
          status: 'pending',
          approved_by_staff_id: staffUuid,
          approved_by_name: staffName,
        })
        .select('*')
        .maybeSingle();

      if (insErr || !created) {
        console.error('[chop-agreement] insert failed:', insErr?.message || insErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Persist Chop Agreement Draft' },
        });
      }

      await logAction({ action: 'chop_agreement_proposed', category: 'tournament' }, {
        venueId: tournament.venue_id,
        staffId: staff.id || null,
        targetId: created.id,
        targetType: 'commander_tournament_chop_agreements',
        targetName: tournament.name || 'Tournament',
        metadata: {
          tournament_id: tournamentId,
          deal_method: dealMethod,
          distributable_pool: fromCents(distributableCents),
          left_to_play_amount: fromCents(leftToPlayCents),
          agreement_hash: agreementHash,
          finalist_count: storedVector.length,
        },
        req,
      });

      return res.status(201).json({
        success: true,
        data: { agreement: created },
      });
    }

    const agreementId = typeof body.agreement_id === 'string' ? body.agreement_id.trim() : '';
    if (!agreementId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'agreement_id Is Required' },
      });
    }

    const { data: existing, error: exErr } = await sb
      .from('commander_tournament_chop_agreements')
      .select('*')
      .eq('id', agreementId)
      .eq('tournament_id', tournamentId)
      .eq('venue_id', tournament.venue_id)
      .maybeSingle();

    if (exErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read Chop Agreement' },
      });
    }
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Chop Agreement Not Found' },
      });
    }

    if (action === 'consent') {
      if (existing.status !== 'pending') {
        return res.status(409).json({
          success: false,
          error: { code: 'AGREEMENT_NOT_PENDING', message: `Cannot Record Consent On A ${existing.status} Agreement` },
        });
      }
      if (body.expected_hash && String(body.expected_hash) !== String(existing.agreement_hash)) {
        return res.status(409).json({
          success: false,
          error: { code: 'HASH_MISMATCH', message: 'Agreement Terms Changed Since Player Reviewed Payouts' },
        });
      }
      const entryId = typeof body.entry_id === 'string' ? body.entry_id.trim() : '';
      const vector = Array.isArray(existing.payout_vector) ? existing.payout_vector : [];
      const targetSlot = vector.find((v) => String(v?.entry_id) === entryId);
      if (!entryId || !targetSlot) {
        return res.status(400).json({
          success: false,
          error: { code: 'FINALIST_NOT_IN_DEAL', message: 'Finalist entry_id Does Not Match Any Payout Vector Share' },
        });
      }

      let verifiedMemberId = null;
      const qrCode = typeof body.qr_code === 'string' ? body.qr_code.trim() : '';
      if (qrCode) {
        const { data: memberRow, error: memErr } = await sb
          .from('commander_members')
          .select('id, user_id, first_name, last_name, membership_status')
          .eq('venue_id', tournament.venue_id)
          .eq('qr_code', qrCode)
          .maybeSingle();
        if (memErr) {
          return res.status(503).json({
            success: false,
            error: { code: 'MEMBER_LOOKUP_UNAVAILABLE', message: 'Could Not Verify Member Card QR' },
          });
        }
        if (!memberRow) {
          return res.status(401).json({
            success: false,
            error: { code: 'INVALID_MEMBER_QR', message: 'Scanned Member Card QR Is Not Active At This Venue' },
          });
        }
        if (targetSlot.player_id && memberRow.user_id && String(memberRow.user_id) !== String(targetSlot.player_id)) {
          return res.status(403).json({
            success: false,
            error: { code: 'PLAYER_QR_MISMATCH', message: 'Scanned Member Card Belongs To A Different Player' },
          });
        }
        verifiedMemberId = memberRow.id;
      }

      const prevConsents = Array.isArray(existing.player_consents) ? existing.player_consents : [];
      const consentRecord = {
        entry_id: entryId,
        player_id: targetSlot.player_id || null,
        player_name: targetSlot.player_name,
        agreed_amount: targetSlot.amount,
        method: qrCode ? 'qr_scan' : 'player_ack',
        verified_member_id: verifiedMemberId,
        verified_by_staff_id: staffUuid,
        consented_at: nowIso,
        agreement_hash: existing.agreement_hash,
      };
      const nextConsents = [
        ...prevConsents.filter((c) => String(c?.entry_id) !== entryId),
        consentRecord,
      ];

      const { data: updated, error: updErr } = await sb
        .from('commander_tournament_chop_agreements')
        .update({ player_consents: nextConsents })
        .eq('id', existing.id)
        .eq('status', 'pending')
        .select('*')
        .maybeSingle();

      if (updErr || !updated) {
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Record Finalist Consent' },
        });
      }

      await logAction({ action: 'chop_agreement_consent', category: 'tournament' }, {
        venueId: tournament.venue_id,
        staffId: staff.id || null,
        targetId: existing.id,
        targetType: 'commander_tournament_chop_agreements',
        targetName: targetSlot.player_name || 'Finalist',
        metadata: {
          tournament_id: tournamentId,
          entry_id: entryId,
          agreed_amount: targetSlot.amount,
          method: consentRecord.method,
          agreement_hash: existing.agreement_hash,
        },
        req,
      });

      return res.status(200).json({
        success: true,
        data: {
          agreement: updated,
          consent: consentRecord,
          all_consented: vector.every((v) => nextConsents.some((c) => String(c?.entry_id) === String(v?.entry_id))),
        },
      });
    }

    if (action === 'lock') {
      if (existing.status === 'locked') {
        // Return idempotent 200 payload when deal agreement has already been locked by the director
        const alreadyLockedPayload = {
          success: true,
          data: {
            agreement: existing,
            already_locked: true,
          },
        };
        return res.status(200).json(alreadyLockedPayload);
      }
      if (existing.status !== 'pending') {
        return res.status(409).json({
          success: false,
          error: { code: 'AGREEMENT_VOIDED', message: 'Cannot Lock A Voided Chop Agreement' },
        });
      }

      const normalizedVector = normalizeChopPayoutVector(existing.payout_vector);
      const recomputedHash = normalizedVector
        ? computeChopAgreementHash({
            tournamentId,
            venueId: tournament.venue_id,
            dealMethod: existing.deal_method,
            distributablePoolCents: toCents(existing.distributable_pool),
            leftToPlayCents: toCents(existing.left_to_play_amount),
            payoutVector: normalizedVector,
          })
        : '';
      if (!normalizedVector || recomputedHash !== existing.agreement_hash) {
        return res.status(409).json({
          success: false,
          error: { code: 'INTEGRITY_CHECK_FAILED', message: 'Agreement Hash Verification Failed Against Stored Payout Vector' },
        });
      }
      if (body.expected_hash && String(body.expected_hash) !== String(existing.agreement_hash)) {
        return res.status(409).json({
          success: false,
          error: { code: 'HASH_MISMATCH', message: 'Client Agreement Hash Does Not Match Stored Agreement' },
        });
      }

      const consents = Array.isArray(existing.player_consents) ? existing.player_consents : [];
      const missing = normalizedVector.filter(
        (slot) => !consents.some(
          (c) => String(c?.entry_id) === String(slot.entry_id)
            && c?.consented_at
            && String(c?.agreement_hash || existing.agreement_hash) === String(existing.agreement_hash)
        )
      );
      if (missing.length > 0) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'UNANIMOUS_CONSENT_REQUIRED',
            message: `Unanimous Player Consent Required Before Locking (${missing.map((m) => m.player_name).join(', ')} Missing)`,
          },
        });
      }

      const { data: locked, error: lockErr } = await sb
        .from('commander_tournament_chop_agreements')
        .update({
          status: 'locked',
          locked_at: nowIso,
          approved_by_staff_id: staffUuid,
          approved_by_name: staffName,
        })
        .eq('id', existing.id)
        .eq('status', 'pending')
        .select('*')
        .maybeSingle();

      if (lockErr || !locked) {
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Lock Chop Agreement' },
        });
      }

      await logAction({ action: 'chop_agreement_locked', category: 'tournament' }, {
        venueId: tournament.venue_id,
        staffId: staff.id || null,
        targetId: locked.id,
        targetType: 'commander_tournament_chop_agreements',
        targetName: tournament.name || 'Tournament',
        metadata: {
          tournament_id: tournamentId,
          agreement_hash: locked.agreement_hash,
          deal_method: locked.deal_method,
          distributable_pool: locked.distributable_pool,
          left_to_play_amount: locked.left_to_play_amount,
          consents_count: consents.length,
        },
        req,
      });

      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: null,
        reason: 'chop_agreement_locked',
      });

      return res.status(200).json({
        success: true,
        data: { agreement: locked },
      });
    }

    if (action === 'void') {
      const { data: voided, error: voidErr } = await sb
        .from('commander_tournament_chop_agreements')
        .update({ status: 'voided' })
        .eq('id', existing.id)
        .select('*')
        .maybeSingle();
      if (voidErr || !voided) {
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Void Chop Agreement' },
        });
      }
      await logAction({ action: 'chop_agreement_voided', category: 'tournament' }, {
        venueId: tournament.venue_id,
        staffId: staff.id || null,
        targetId: existing.id,
        targetType: 'commander_tournament_chop_agreements',
        targetName: tournament.name || 'Tournament',
        metadata: { tournament_id: tournamentId, agreement_hash: existing.agreement_hash },
        req,
      });
      const voidedPayload = {
        success: true,
        data: { agreement: voided },
      };
      return res.status(200).json(voidedPayload);
    }

    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: `Unsupported Action "${action}"` },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.error('[chop-agreement] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
