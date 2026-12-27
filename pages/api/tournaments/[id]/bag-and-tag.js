/**
 * End Of Day / Bag And Tag API
 * POST /api/commander/tournaments/[id]/bag-and-tag
 *
 * Closes a day of a multi-day tournament:
 *  1. Every surviving player is set to status 'bagged'.
 *  2. Their chip count is recorded in commander_tournaments.day_end_chip_counts
 *     (jsonb object keyed by entry_id) together with the table and seat the
 *     stack was counted at, so the count can be verified in the morning.
 *  3. Their table_number / seat_number are cleared. Nobody is sitting anywhere
 *     overnight, and leaving a seat claimed would make every occupancy check
 *     (auto-break, balance, open-seat search) believe the chair is taken.
 *  4. The tournament is set to 'paused'. 'paused' is the only value in the
 *     commander_tournaments status CHECK that means "this event is alive but
 *     not playing" - there is no 'bagged' or 'day_end' status and inventing
 *     one would be rejected by the constraint.
 *  5. The tournament's commander_tables are released back to the room, using
 *     the same release shape as tournamentAutoBreak.js, because the room needs
 *     those tables for cash games overnight.
 *  6. A print job of bag tags is queued for the floor print station.
 *
 * Body: { entry_ids?: string[] }  (default: every seated/active player)
 *
 * IMPORTANT: current_chips is deliberately NOT cleared. A bagged player is
 * still in the tournament and their stack still counts toward total chips,
 * average stack and the chip counts board. Only the seat goes away.
 */
import crypto from 'node:crypto';
import { notifySeatTables } from '../../../../src/lib/commander/seatTableSync';
import { mintDay2BagSealToken } from '../../../../src/lib/commander/physicalPresenceCrypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, verifyPin } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { logAction } from '../../../../src/lib/commander/audit';
import { enqueuePrintJob } from '../../../../src/lib/commander/printQueue';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { rowConflict, countCollisions } from '../../../../src/lib/commander/dbErrors';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { frozenDayClockState } from '../../../../src/lib/commander/dayClock';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector, denyTableStaff, isTournamentDirector } from '../../../../src/lib/commander/tournamentRoles';
import { hasRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { resolveApprovingStaff } from '../../../../src/lib/commander/dualCustody';
import { runInBatches } from '../../../../src/lib/commander/batchAsync';
import { auditChipsInPlay } from '../../../../src/lib/commander/tournamentAnalytics';
import { LIVE_ENTRY_STATUSES } from '../../../../src/lib/commander/tournamentEntryStatus';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../../src/lib/commander/tableTabletAuth';
import { chipCountRefusal, overrideMarker } from '../../../../src/lib/commander/chipCountRefusal';
import { isEnterableStaffPin } from '../../../../src/lib/commander/staffPinRules';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/bag-and-tag');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function resolveBagSealSecret() {
  const raw = String(
    process.env.COMMANDER_PIN_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  ).trim();
  if (!raw) return '';
  return raw.length >= 16 ? raw : crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function isMissingBagSealColumnError(err) {
  if (!err) return false;
  const text = `${err.code || ''} ${err.message || ''}`;
  return /42703|PGRST204|column .* does not exist|could not find the .* column|unknown column/i.test(text);
}

/**
 * day_end_chip_counts shipped with a `'[]'::jsonb` default and the archived
 * design stored an array. We store an object keyed by entry_id so a second
 * day's bag never has to scan for and replace an earlier row for the same
 * player. Normalise whatever is already in the column before merging.
 */
function normalizeChipCounts(raw) {
  if (Array.isArray(raw)) {
    const out = {};
    for (const row of raw) {
      const key = row?.entry_id;
      if (!key) continue;
      out[String(key)] = {
        player_name: row.player_name ?? null,
        chips: Number(row.chips ?? row.chip_count) || 0,
        day: Number(row.day) || null,
        table_number: row.table_number ?? null,
        seat_number: row.seat_number ?? null,
        bagged_at: row.bagged_at ?? null
      };
    }
    return out;
  }
  if (raw && typeof raw === 'object') return { ...raw };
  return {};
}

function normalizeBagMatchName(name) {
  return String(name || '').trim().toLowerCase();
}

/**
 * Best-effort bridge: when Day 1 chip bags are saved on a tournament that is
 * linked to one or more `commander_freerolls` in the same venue, mirror each
 * bagged player's stack onto `commander_freeroll_qualifications.bagged_chips`.
 * Never throws so tournament bag-and-tag cannot be disrupted.
 */
async function syncLinkedFreerollBagsBestEffort(supabase, { venueId, tournamentId, toBag = [], bagged = [], baggedAt }) {
  try {
    if (!supabase || !venueId || !tournamentId || !Array.isArray(bagged) || bagged.length === 0) {
      return 0;
    }
    const { data: freerolls, error: frErr } = await supabase
      .from('commander_freerolls')
      .select('id, venue_id, settings')
      .eq('venue_id', venueId)
      .limit(50);
    if (frErr || !Array.isArray(freerolls) || freerolls.length === 0) return 0;

    const linkedFreerolls = freerolls.filter(
      (fr) => String(fr?.settings?.linked_tournament_id || '') === String(tournamentId)
    );
    if (linkedFreerolls.length === 0) return 0;

    const entryById = new Map();
    for (const e of Array.isArray(toBag) ? toBag : []) {
      if (e?.id) entryById.set(String(e.id), e);
    }

    const bagRecords = bagged.map((b) => {
      const fullEntry = entryById.get(String(b.entry_id)) || {};
      return {
        entry_id: String(b.entry_id || ''),
        qualification_id: fullEntry?.metadata?.qualification_id
          ? String(fullEntry.metadata.qualification_id)
          : null,
        player_id: fullEntry?.player_id ? String(fullEntry.player_id) : null,
        player_name_key: normalizeBagMatchName(b.player_name || fullEntry?.player_name),
        chips: Math.max(0, Math.round(Number(b.chips) || 0)),
      };
    });

    let syncedTotal = 0;
    for (const fr of linkedFreerolls) {
      const { data: quals, error: qErr } = await supabase
        .from('commander_freeroll_qualifications')
        .select('id, player_id, player_name, seeded_entry_id')
        .eq('freeroll_id', fr.id)
        .limit(1000);
      if (qErr || !Array.isArray(quals) || quals.length === 0) continue;

      for (const q of quals) {
        const qId = String(q.id);
        const qSeeded = q.seeded_entry_id ? String(q.seeded_entry_id) : null;
        const qPlayerId = q.player_id ? String(q.player_id) : null;
        const qNameKey = normalizeBagMatchName(q.player_name);

        const match =
          (qSeeded && bagRecords.find((r) => r.entry_id === qSeeded)) ||
          bagRecords.find((r) => r.qualification_id && r.qualification_id === qId) ||
          (qPlayerId && bagRecords.find((r) => r.player_id && r.player_id === qPlayerId)) ||
          (!qPlayerId && qNameKey && bagRecords.find((r) => !r.player_id && r.player_name_key === qNameKey)) ||
          null;

        if (!match) continue;
        const { error: updErr } = await supabase
          .from('commander_freeroll_qualifications')
          .update({
            bagged_chips: match.chips,
            updated_at: baggedAt || new Date().toISOString(),
          })
          .eq('id', q.id)
          .eq('freeroll_id', fr.id);
        if (!updErr) syncedTotal += 1;
      }
    }

    return syncedTotal;
  } catch (err) {
    console.warn('[bag-and-tag] freeroll bag sync skipped:', err?.message || err);
    return 0;
  }
}

function buildChipAudit(tournament, allEntries = [], countedStacks = []) {
  const nonCancelled = (Array.isArray(allEntries) ? allEntries : []).filter(
    (e) => e && e.status !== 'cancelled' && e.status !== 'alternate'
  );
  const startingChips = Math.max(0, Number(tournament?.starting_chips) || 0);
  const rebuyChipsPer = Math.max(0, Number(tournament?.rebuy_chips) || startingChips);
  const addonChipsPer = Math.max(0, Number(tournament?.addon_chips) || 0);
  const rebuyChipsTotal = nonCancelled.reduce((s, e) => s + (Math.max(0, Number(e.rebuy_count) || 0) * rebuyChipsPer), 0);
  const addonChipsTotal = nonCancelled.filter((e) => e.addon_taken).length * addonChipsPer;
  const defaultEarlyBird = Math.max(0, Number(tournament?.settings?.early_bird_bonus?.chips) || 0);
  const defaultDealerBonus = Math.max(0, Number(tournament?.settings?.dealer_bonus?.chips) || 0);
  const earlyBirdChipsTotal = nonCancelled.reduce(
    (s, e) => s + (e?.metadata?.early_bird_applied ? (Math.max(0, Number(e.metadata.early_bird_chips ?? defaultEarlyBird) || 0)) : 0),
    0
  );
  const dealerBonusChipsTotal = nonCancelled.reduce(
    (s, e) => s + (e?.metadata?.dealer_bonus_paid ? (Math.max(0, Number(e.metadata.dealer_bonus_chips ?? defaultDealerBonus) || 0)) : 0),
    0
  );

  return auditChipsInPlay({
    startingChips,
    totalEntries: nonCancelled.length,
    rebuyChipsTotal,
    addonChipsTotal,
    earlyBirdChipsTotal,
    dealerBonusChipsTotal,
    countedStacks,
  });
}

async function handleBagPhotoProof(req, res, tournamentId) {
  res.setHeader('Cache-Control', 'private, no-store');
  const caller = await resolveTableTabletCaller(req, res, getSupabase(), {
    allowDevice: true,
    guardStaffImpl: guardStaff,
  });
  if (!caller.ok) return;

  if (!tournamentId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
    });
  }

  const { data: tournament, error: tErr } = await getSupabase()
    .from('commander_tournaments')
    .select('id, venue_id, name, status, current_day')
    .eq('id', tournamentId)
    .maybeSingle();

  if (tErr) {
    console.error('[bag-and-tag] bag_photo_proof tournament read failed', {
      tournamentId, code: tErr.code, message: tErr.message,
    });
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Read The Tournament' },
    });
  }
  if (!tournament) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
    });
  }

  const venueScopeActor = caller.access === 'staff' ? caller.staff : { venue_id: caller.venueId };
  if (denyCrossVenue(res, venueScopeActor, tournament)) return;

  if (caller.access === 'staff' && denyTableStaff(res, caller.staff)) {
    return;
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const proofObj = (body.bag_photo_proof && typeof body.bag_photo_proof === 'object' && !Array.isArray(body.bag_photo_proof))
    ? body.bag_photo_proof
    : {};

  // Server-side verification of optional distinct second staff credential / PIN.
  // Client-supplied `dual_pin_verified` is NEVER trusted.
  let dualPinVerified = false;
  let secondApproverId = null;
  const hasOverrideCredential = Boolean(req?.headers?.['x-staff-override'] || body.override_staff_session);
  const rawSecondPin = body.second_staff_pin
    ?? proofObj.second_staff_pin
    ?? body.verifier_pin
    ?? proofObj.verifier_pin
    ?? body.manager_pin
    ?? proofObj.manager_pin;
  const hasSecondPin = rawSecondPin !== undefined && rawSecondPin !== null && String(rawSecondPin).trim() !== '';

  if (hasOverrideCredential) {
    const terminalContext = caller.access === 'staff' ? caller.staff : { venue_id: tournament.venue_id };
    const approving = await resolveApprovingStaff(req, terminalContext);
    if (approving.error || !approving.overrideUsed || !approving.staff || approving.staff.is_active === false) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'INVALID_SECOND_STAFF_PIN',
          message: approving.error?.message || 'Second Staff Override Session Could Not Be Verified',
        },
      });
    }
    if (String(approving.staff.venue_id) !== String(tournament.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_VENUE', message: 'Second Staff Member Is Not Authorized For This Venue' },
      });
    }
    const primaryIdentity = caller.access === 'staff' ? (caller.staff?.id || caller.staff?.user_id || null) : null;
    const secondaryIdentity = approving.staff.id || approving.staff.user_id || null;
    if (primaryIdentity && secondaryIdentity && String(primaryIdentity) === String(secondaryIdentity)) {
      return res.status(403).json({
        success: false,
        error: { code: 'DISTINCT_STAFF_REQUIRED', message: 'Dual Verification Requires A Distinct Second Staff Member' },
      });
    }
    if (['cashier', 'security'].includes(String(approving.staff.role || '').toLowerCase())) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Second Staff Verifier Must Hold Floor, Director, Or Table Authority' },
      });
    }
    dualPinVerified = true;
    secondApproverId = secondaryIdentity;
  } else if (hasSecondPin) {
    const cleanPin = String(rawSecondPin).trim();
    const pinStaff = /^\d{4,12}$/.test(cleanPin) ? await verifyPin(tournament.venue_id, cleanPin) : null;
    if (!pinStaff || pinStaff.is_active === false || String(pinStaff.venue_id) !== String(tournament.venue_id)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'INVALID_SECOND_STAFF_PIN',
          message: 'Second Staff PIN Did Not Match An Active Staff Member At This Venue',
        },
      });
    }
    if (caller.access === 'staff' && caller.staff?.id && String(pinStaff.id) === String(caller.staff.id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'DISTINCT_STAFF_REQUIRED', message: 'Dual Verification Requires A Distinct Second Staff Member' },
      });
    }
    if (['cashier', 'security'].includes(String(pinStaff.role || '').toLowerCase())) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Second Staff Verifier Must Hold Floor, Director, Or Table Authority' },
      });
    }
    dualPinVerified = true;
    secondApproverId = pinStaff.id || null;
  }

  const rawTableNum = body.table_number ?? proofObj.table_number;
  if (caller.access === 'device' && rawTableNum !== undefined && rawTableNum !== null && rawTableNum !== '') {
    if (denyWrongDeviceTable(res, caller, rawTableNum)) return;
  }

  const entryId = typeof body.entry_id === 'string' && body.entry_id.trim() ? body.entry_id.trim() : null;
  const playerId = typeof body.player_id === 'string' && body.player_id.trim() ? body.player_id.trim() : null;
  if (!entryId && !playerId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'entry_id Or player_id Is Required For bag_photo_proof' },
    });
  }

  let entryQuery = getSupabase()
    .from('commander_tournament_entries')
    .select('id, tournament_id, player_id, player_name, status, table_number, seat_number, current_chips, metadata')
    .eq('tournament_id', tournamentId);
  if (entryId) {
    entryQuery = entryQuery.eq('id', entryId);
  } else {
    entryQuery = entryQuery.eq('player_id', playerId).neq('status', 'cancelled').limit(1);
  }

  const { data: entryRows, error: eErr } = await entryQuery.limit(1);
  if (eErr) {
    console.error('[bag-and-tag] bag_photo_proof entry read failed', {
      tournamentId, entryId, playerId, code: eErr.code, message: eErr.message,
    });
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Entry' },
    });
  }
  const entry = Array.isArray(entryRows) ? entryRows[0] : entryRows;
  if (!entry) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Tournament Entry Not Found' },
    });
  }

  const entryTable = entry.table_number ?? entry.metadata?.bagged_from?.table ?? (rawTableNum != null && rawTableNum !== '' ? Number(rawTableNum) : null);
  if (caller.access === 'device' && denyWrongDeviceTable(res, caller, entryTable)) {
    return;
  }

  const rawSeal = body.bag_seal_number ?? proofObj.bag_seal_number ?? body.seal_number ?? proofObj.seal_number;
  const bagSealNumber = rawSeal !== undefined && rawSeal !== null && String(rawSeal).trim()
    ? String(rawSeal).trim().slice(0, 80)
    : null;
  const rawVerifiedChips = body.verified_chips
    ?? proofObj.verified_chips
    ?? body.chip_count
    ?? proofObj.chip_count
    ?? body.current_chips
    ?? proofObj.current_chips
    ?? body.chips
    ?? proofObj.chips;
  const hasExplicitChips = rawVerifiedChips !== undefined && rawVerifiedChips !== null && rawVerifiedChips !== '';

  const isDirectorCaller = caller.access === 'staff'
    && (isTournamentDirector(caller.staff) || hasRole(caller.staff, SUPERVISOR_ROLES));
  if (hasExplicitChips && !isDirectorCaller && !dualPinVerified) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'DUAL_PIN_REQUIRED',
        message: 'Updating Authoritative Bag Chip Counts Requires Tournament Director Authority Or A Paired Tablet With A Verified Second Staff PIN',
      },
    });
  }

  const parsedChips = hasExplicitChips ? Number(rawVerifiedChips) : Number(entry.current_chips || 0);
  if (hasExplicitChips && (!Number.isFinite(parsedChips) || parsedChips < 0)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'verified_chips Must Be A Non-Negative Number' },
    });
  }
  const verifiedChips = Math.max(0, Math.round(Number.isFinite(parsedChips) ? parsedChips : 0));

  const rawPhotoRef = body.photo_proof_ref ?? proofObj.photo_proof_ref ?? body.bag_photo_ref ?? proofObj.bag_photo_ref ?? body.photo_data_url ?? proofObj.photo_data_url ?? body.bag_photo_data_url ?? proofObj.bag_photo_data_url;
  const photoProofRef = rawPhotoRef !== undefined && rawPhotoRef !== null && String(rawPhotoRef).trim()
    ? String(rawPhotoRef).trim().slice(0, 500)
    : null;

  const rawDealerBadge = body.dealer_badge ?? proofObj.dealer_badge ?? body.dealer_verified_by ?? proofObj.dealer_verified_by;
  const dealerBadge = rawDealerBadge !== undefined && rawDealerBadge !== null && String(rawDealerBadge).trim()
    ? String(rawDealerBadge).trim().slice(0, 80)
    : null;

  const playerPinConfirm = Boolean(
    body.player_pin_confirm ?? proofObj.player_pin_confirm ?? body.player_confirmed ?? proofObj.player_confirmed
  );

  // Server-side staff/dealer PIN verification against commander_staff bcrypt hash (never trust client booleans or "0000")
  const rawStaffPin = String(
    body.dealer_pin ?? body.staff_pin ?? proofObj.dealer_pin ?? proofObj.staff_pin ?? ''
  ).trim();
  let verifiedPinStaff = null;
  if (rawStaffPin) {
    if (!isEnterableStaffPin(rawStaffPin) || rawStaffPin === '0000') {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_STAFF_PIN', message: 'Valid Active Venue Staff Or Dealer PIN Is Required' },
      });
    }
    const { data: verifiedStaffId, error: pinRpcErr } = await getSupabase()
      .rpc('fn_verify_staff_pin', {
        p_venue_id: String(tournament.venue_id),
        p_pin: rawStaffPin,
      });
    if (pinRpcErr) {
      console.error('[bag-and-tag] fn_verify_staff_pin error:', pinRpcErr.message || pinRpcErr);
      return res.status(503).json({
        success: false,
        error: { code: 'PIN_VERIFICATION_UNAVAILABLE', message: 'Staff PIN Verification Temporarily Unavailable' },
      });
    }
    if (!verifiedStaffId) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_STAFF_PIN', message: 'Invalid Dealer Or Staff PIN For This Venue' },
      });
    }
    const { data: staffRow, error: staffRowErr } = await getSupabase()
      .from('commander_staff')
      .select('id, venue_id, display_name, role, is_active')
      .eq('id', verifiedStaffId)
      .eq('venue_id', String(tournament.venue_id))
      .eq('is_active', true)
      .maybeSingle();
    if (staffRowErr) {
      return res.status(503).json({
        success: false,
        error: { code: 'PIN_VERIFICATION_UNAVAILABLE', message: 'Could Not Confirm Staff Record' },
      });
    }
    if (!staffRow) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_STAFF_PIN', message: 'Dealer Or Staff Account Is Not Active At This Venue' },
      });
    }
    verifiedPinStaff = staffRow;
  } else if (caller.access === 'device' && !dualPinVerified) {
    return res.status(401).json({
      success: false,
      error: { code: 'STAFF_PIN_REQUIRED', message: 'Dealer Or Staff PIN Is Required To Certify Bag Photo Proof From A Table Tablet' },
    });
  }

  const staffPinVerified = Boolean(verifiedPinStaff || dualPinVerified || (caller.access === 'staff' && caller.staff?.id));
  if (!dualPinVerified && verifiedPinStaff && playerPinConfirm) {
    const primaryStaffId = caller.access === 'staff' ? caller.staff?.id : null;
    if (!primaryStaffId || String(verifiedPinStaff.id) !== String(primaryStaffId)) {
      dualPinVerified = true;
    }
  }

  const capturedAt = new Date().toISOString();
  const prevMeta = (entry.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata))
    ? entry.metadata
    : {};
  const prevProof = (prevMeta.bag_photo_proof && typeof prevMeta.bag_photo_proof === 'object' && !Array.isArray(prevMeta.bag_photo_proof))
    ? prevMeta.bag_photo_proof
    : {};

  const resolvedDealerLabel = verifiedPinStaff?.display_name
    || dealerBadge
    || (caller.access === 'staff' ? (caller.staff?.display_name || caller.staff?.name || null) : null);

  const bagPhotoProof = {
    ...prevProof,
    bag_seal_number: bagSealNumber ?? prevProof.bag_seal_number ?? null,
    verified_chips: verifiedChips,
    photo_proof_ref: photoProofRef ?? prevProof.photo_proof_ref ?? prevProof.bag_photo_ref ?? null,
    bag_photo_ref: photoProofRef ?? prevProof.bag_photo_ref ?? prevProof.photo_proof_ref ?? null,
    dealer_badge: resolvedDealerLabel ?? prevProof.dealer_badge ?? prevProof.dealer_verified_by ?? null,
    dealer_verified_by: resolvedDealerLabel ?? prevProof.dealer_verified_by ?? prevProof.dealer_badge ?? null,
    verified_staff_id: verifiedPinStaff?.id || (caller.access === 'staff' ? (caller.staff?.id || null) : null),
    verified_staff_role: verifiedPinStaff?.role || (caller.access === 'staff' ? (caller.staff?.role || null) : null),
    staff_pin_verified: staffPinVerified,
    player_pin_confirm: playerPinConfirm,
    player_confirmed: playerPinConfirm,
    dual_pin_verified: dualPinVerified,
    ...(secondApproverId ? { second_verifier_staff_id: secondApproverId } : {}),
    captured_at: capturedAt,
    verified_by: verifiedPinStaff?.id
      ? `staff:${verifiedPinStaff.id}`
      : (caller.access === 'staff' ? (caller.staff?.id || 'staff') : `tablet:${caller.tableNumber}`),
  };

  const nextMetadata = {
    ...prevMeta,
    bag_seal_number: bagPhotoProof.bag_seal_number,
    verified_chips: verifiedChips,
    photo_proof_ref: bagPhotoProof.photo_proof_ref,
    dealer_badge: bagPhotoProof.dealer_badge,
    player_pin_confirm: playerPinConfirm,
    dual_pin_verified: dualPinVerified,
    bag_verified: Boolean(dualPinVerified || bagPhotoProof.dealer_badge),
    bag_photo_proof: bagPhotoProof,
    ...(hasExplicitChips ? { chip_updated_at: capturedAt } : {}),
    ...(caller.access === 'staff' ? overrideMarker(req.body?.override_reason, caller.staff?.id) : {}),
  };

  const updatePayload = {
    metadata: nextMetadata,
    ...(hasExplicitChips ? { current_chips: verifiedChips } : {}),
  };

  const { data: updatedEntry, error: updErr } = await getSupabase()
    .from('commander_tournament_entries')
    .update(updatePayload)
    .eq('id', entry.id)
    .eq('tournament_id', tournamentId)
    .select('id, player_id, player_name, current_chips, status, metadata')
    .maybeSingle();

  const refusal = updErr && chipCountRefusal(updErr, { mayGiveReason: caller.access === 'staff' });
  if (refusal) return res.status(409).json(refusal);
  if (updErr) {
    console.error('[bag-and-tag] bag_photo_proof update failed', {
      tournamentId, entryId: entry.id, code: updErr.code, message: updErr.message,
    });
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Persist Bag Photo Proof' },
    });
  }

  broadcastTableSync({
    venueId: tournament.venue_id,
    tournamentId,
    tableNumber: entryTable != null ? Number(entryTable) : null,
    reason: 'bag_photo_proof_recorded',
  });

  await logAction({ action: 'bag_photo_proof', category: 'tournament' }, {
    venueId: tournament.venue_id,
    staffId: caller.access === 'staff' ? (caller.staff?.id || null) : null,
    targetId: entry.id,
    targetType: 'commander_tournament_entries',
    targetName: entry.player_name || 'Player',
    metadata: {
      tournament_id: tournamentId,
      bag_seal_number: bagPhotoProof.bag_seal_number,
      verified_chips: verifiedChips,
      dual_pin_verified: dualPinVerified,
      caller_access: caller.access,
    },
    req,
  });

  return res.status(200).json({
    success: true,
    data: {
      entry_id: entry.id,
      player_id: entry.player_id || null,
      player_name: entry.player_name || null,
      bag_seal_number: bagPhotoProof.bag_seal_number,
      verified_chips: verifiedChips,
      photo_proof_ref: bagPhotoProof.photo_proof_ref,
      dealer_badge: bagPhotoProof.dealer_badge,
      player_pin_confirm: playerPinConfirm,
      dual_pin_verified: dualPinVerified,
      bag_photo_proof: bagPhotoProof,
      entry: updatedEntry || null,
    },
  });
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    if (req.method === 'POST') {
      const postBody = req.body && typeof req.body === 'object' ? req.body : {};
      const rawAction = typeof postBody.action === 'string' ? postBody.action.trim().toLowerCase() : '';
      if (rawAction === 'bag_photo_proof') {
        return handleBagPhotoProof(req, res, req.query?.id);
      }
      const PHOTO_PROOF_FIELDS = [
        'entry_id',
        'verified_chips',
        'chip_count',
        'photo_data_url',
        'bag_photo_data_url',
        'photo_proof_ref',
        'bag_photo_ref',
        'bag_photo_proof',
        'bag_seal_number',
        'seal_number',
        'player_pin_confirm',
        'player_confirmed',
        'dual_pin_verified',
        'dealer_pin',
        'staff_pin',
        'dealer_badge',
      ];
      const carriesPhotoProofFields = PHOTO_PROOF_FIELDS.some(
        (k) => Object.hasOwn(postBody, k) && postBody[k] !== undefined && postBody[k] !== null
      );
      const isExplicitCloseDay = rawAction === 'close_day';
      const isVerifiedLegacyCloseDay = rawAction === '' && !carriesPhotoProofFields;
      if (!isExplicitCloseDay && !isVerifiedLegacyCloseDay) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'AMBIGUOUS_BAG_ACTION',
            message: rawAction
              ? `Unsupported Bag-And-Tag Action "${rawAction}". Use "bag_photo_proof" Or "close_day".`
              : 'Single-Seat Bag Proof Payloads Must Specify action: "bag_photo_proof"; Full End-Of-Day Close Requires action: "close_day".',
          },
        });
      }
      if (isExplicitCloseDay && carriesPhotoProofFields) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'AMBIGUOUS_BAG_ACTION',
            message: 'action: "close_day" Cannot Carry Single-Seat Photo Proof Fields',
          },
        });
      }
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
    // (owner, manager, dual rate, floor). This route answered any staff session.
    if (req.method === 'POST' && denyNonDirector(res, staff)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { id: tournamentId } = req.query;
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' }
      });
    }

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, name, status, is_multi_day, total_days, current_day, flight_label, settings, resume_time, day_end_chip_counts, starting_chips, rebuy_chips, addon_chips')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.error('[bag-and-tag] tournament read failed', {
        tournamentId, code: tErr.code, message: tErr.message, details: tErr.details
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read The Tournament' }
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // Venue scope: a signed staff session for one room must never be able to
    // close the day on another room's event.
    // One shared check. This was one of three hand-written spellings, and
    // this one fell OPEN on a null or 0 venue_id.
    if (denyCrossVenue(res, staff, tournament)) return;

    const currentDay = Number(tournament.current_day) || 1;
    const totalDays = Number(tournament.total_days) || null;

    if (req.method === 'GET') {
      let allEntries = [];
      try {
        ({ rows: allEntries } = await readAllPages(
          () => getSupabase()
            .from('commander_tournament_entries')
            .select('id, player_id, player_name, status, table_number, seat_number, current_chips, rebuy_count, addon_taken, metadata')
            .eq('tournament_id', tournamentId)
            .neq('status', 'cancelled'),
          { maxRows: 50000 }
        ));
      } catch (eErr) {
        console.error('[bag-and-tag] GET entries read failed', {
          tournamentId, code: eErr.code, message: eErr.message
        });
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Entries' }
        });
      }

      const activeOrBagged = (allEntries || []).filter((e) =>
        LIVE_ENTRY_STATUSES.includes(e.status)
      );
      const chipAudit = buildChipAudit(tournament, allEntries, activeOrBagged);
      return res.status(200).json({
        success: true,
        data: {
          day: currentDay,
          total_days: totalDays,
          day_end_chip_counts: normalizeChipCounts(tournament.day_end_chip_counts),
          players: activeOrBagged,
          chip_audit: chipAudit,
        }
      });
    }

    if (!tournament.is_multi_day) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NOT_MULTI_DAY',
          message: 'This Is Not A Multi-Day Tournament. Bag And Tag Only Applies To An Event That Continues On Another Day.'
        }
      });
    }
    if (['completed', 'cancelled'].includes(tournament.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: 'This Tournament Has Already Finished' }
      });
    }

    // Optional subset. Anything that is not a non-empty string is dropped
    // rather than sent to PostgREST as a malformed uuid filter.
    const requestedIds = Array.isArray(req.body?.entry_ids)
      ? [...new Set(req.body.entry_ids.filter(v => typeof v === 'string' && v.trim().length > 0))]
      : null;
    if (requestedIds && requestedIds.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'entry_ids Was Sent But Held No Valid Entry.' }
      });
    }

    let entries;
    try {
      ({ rows: entries } = await readAllPages(
        () => {
          let entryQuery = getSupabase()
            .from('commander_tournament_entries')
            .select('id, player_id, player_name, status, table_number, seat_number, current_chips, metadata')
            .eq('tournament_id', tournamentId)
            // Everyone still ALIVE in the event gets bagged, and 'registered' is
            // alive: rooms run the day with players still in that status (52 such
            // rows in production hold a table and seat). Leaving them out meant a
            // player physically at a table at the end of Day 1 was never bagged -
            // no bagged_chips, missing from day_end_chip_counts, and still holding
            // their chair overnight so the room could not release the table.
            .in('status', LIVE_SEAT_STATUSES);
          if (requestedIds) entryQuery = entryQuery.in('id', requestedIds);
          return entryQuery;
        },
        { maxRows: 50000 }
      ));
    } catch (eErr) {
      console.error('[bag-and-tag] entries read failed', {
        tournamentId, code: eErr.code, message: eErr.message, details: eErr.details
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Entries' }
      });
    }

    const toBag = entries || [];
    if (toBag.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NO_PLAYERS_TO_BAG',
          message: 'No Seated Players To Bag. Everyone Is Already Bagged Or Eliminated.'
        }
      });
    }

    // ── Bag each player in bounded concurrent batches ──
    const baggedAt = new Date().toISOString();
    const chipCounts = normalizeChipCounts(tournament.day_end_chip_counts);
    const bagged = [];
    const errors = [];
    const {
      bag_photo_ref: topBagPhotoRef,
      dealer_verified_by: topDealerVerifiedBy,
      player_confirmed: topPlayerConfirmed,
      bag_proofs: perEntryBagProofs,
    } = req.body || {};

    const bagSealSecret = resolveBagSealSecret();

    const bagOutcomes = await runInBatches(toBag, 10, async (e) => {
      const chips = Number(e.current_chips) || 0;
      const bagSerial =
        e.bag_serial_number ||
        e.metadata?.bag_serial_number ||
        `BAG-D${currentDay}-${String(e.id).slice(0, 8).toUpperCase()}`;

      let mintedSeal = null;
      if (chips > 0 && bagSealSecret) {
        try {
          mintedSeal = mintDay2BagSealToken({
            tournamentId,
            entryId: String(e.id),
            chipCount: chips,
            bagSerial,
            dayNumber: currentDay,
            secret: bagSealSecret,
          });
        } catch (sealErr) {
          console.warn('[bag-and-tag] bag seal mint skipped:', sealErr?.message || sealErr);
        }
      }
      const effectiveBagSerial = mintedSeal?.bagSerial || bagSerial;
      const bagSealQrToken = mintedSeal?.token || null;
      const bagSealHmac = mintedSeal?.hmac || null;

      const entryProofOverride = (perEntryBagProofs && typeof perEntryBagProofs === 'object' && perEntryBagProofs[e.id])
        ? perEntryBagProofs[e.id]
        : null;
      const resolvedPhotoRef = entryProofOverride?.bag_photo_ref !== undefined
        ? entryProofOverride.bag_photo_ref
        : topBagPhotoRef;
      const resolvedDealerVerifier = entryProofOverride?.dealer_verified_by !== undefined
        ? entryProofOverride.dealer_verified_by
        : topDealerVerifiedBy;
      const resolvedPlayerConfirmed = entryProofOverride?.player_confirmed !== undefined
        ? entryProofOverride.player_confirmed
        : topPlayerConfirmed;
      const hasBagPhotoProof = resolvedPhotoRef !== undefined
        || resolvedDealerVerifier !== undefined
        || resolvedPlayerConfirmed !== undefined;
      const bagPhotoProof = hasBagPhotoProof
        ? {
            bag_photo_ref: resolvedPhotoRef ? String(resolvedPhotoRef).trim() : null,
            dealer_verified_by: resolvedDealerVerifier ? String(resolvedDealerVerifier).trim() : null,
            player_confirmed: Boolean(resolvedPlayerConfirmed),
            captured_at: baggedAt,
          }
        : null;

      const baseEntryUpdate = {
        status: 'bagged',
        // Nobody holds a chair overnight. Every occupancy check in the app
        // reads table_number/seat_number, so leaving these set would keep
        // the seat blocked for the whole break between days.
        table_number: null,
        seat_number: null,
        metadata: {
          ...(e.metadata || {}),
          bagged_at: baggedAt,
          bagged_day: currentDay,
          bagged_chips: chips,
          bagged_from: { table: e.table_number, seat: e.seat_number },
          bag_serial_number: effectiveBagSerial,
          ...(bagSealHmac ? { bag_seal_hmac: bagSealHmac } : {}),
          ...(bagSealQrToken ? { bag_seal_qr_token: bagSealQrToken } : {}),
          ...(bagPhotoProof ? { bag_photo_proof: bagPhotoProof } : {}),
        },
      };

      let { data: saved, error: uErr } = await getSupabase()
        .from('commander_tournament_entries')
        .update({
          ...baseEntryUpdate,
          bag_serial_number: effectiveBagSerial,
          bag_seal_hmac: bagSealHmac,
        })
        .eq('id', e.id)
        .eq('tournament_id', tournamentId)
        // Status predicate makes a double-tap safe: only a player who is still
        // in the event can be bagged, so a second request writes zero rows
        // instead of re-stamping a fresh bag time over the real one. Must
        // match the selection set above or the write silently skips rows the
        // read returned.
        .in('status', LIVE_SEAT_STATUSES)
        .select('id')
        .maybeSingle();

      if (uErr && isMissingBagSealColumnError(uErr)) {
        ({ data: saved, error: uErr } = await getSupabase()
          .from('commander_tournament_entries')
          .update(baseEntryUpdate)
          .eq('id', e.id)
          .eq('tournament_id', tournamentId)
          .in('status', LIVE_SEAT_STATUSES)
          .select('id')
          .maybeSingle());
      }

      if (uErr) {
        // This write NULLs the seat, so it sits outside both partial unique
        // indexes and cannot collide on a chair. The classifier is still used
        // so every batch route in the tournament path reports failures with the
        // same vocabulary, and so a future schema change cannot make this the
        // one route that hands the floor a raw Postgres string.
        const row = rowConflict(uErr, {
          entryId: e.id,
          playerName: e.player_name,
          action: 'Bag And Tag'
        });
        return { ok: false, errorRow: { ...row, message: row.error } };
      }
      if (!saved) {
        // Bagged or busted by another request since the read. Their bag tag and
        // chip count belong to that request, so this one prints nothing.
        const message = `${e.player_name || 'This Player'} Was Already Bagged Or Busted By Another Device`;
        return { ok: false, errorRow: { entry_id: e.id, player_name: e.player_name, code: 'ENTRY_CHANGED', error: message, message, collision: false } };
      }

      return {
        ok: true,
        entryKey: String(e.id),
        chipCountEntry: {
          player_name: e.player_name || null,
          chips,
          day: currentDay,
          table_number: e.table_number ?? null,
          seat_number: e.seat_number ?? null,
          bagged_at: baggedAt,
          bag_serial_number: effectiveBagSerial,
          bag_seal_qr_token: bagSealQrToken,
          ...(bagPhotoProof ? { bag_photo_proof: bagPhotoProof } : {}),
        },
        baggedEntry: {
          entry_id: e.id,
          player_name: e.player_name,
          table_number: e.table_number,
          seat_number: e.seat_number,
          chips,
          bag_serial_number: effectiveBagSerial,
          bag_seal_qr_token: bagSealQrToken,
          ...(bagPhotoProof ? { bag_photo_proof: bagPhotoProof } : {}),
        }
      };
    });

    for (const outcome of bagOutcomes) {
      if (outcome.ok) {
        chipCounts[outcome.entryKey] = outcome.chipCountEntry;
        bagged.push(outcome.baggedEntry);
      } else {
        errors.push(outcome.errorRow);
      }
    }

    if (bagged.length === 0 && errors.every(e => e.code === 'ENTRY_CHANGED')) {
      return res.status(409).json({
        success: false,
        error: { code: 'DAY_ALREADY_CLOSED', message: 'Another Device Already Bagged These Players. Reload The Table Map.' }
      });
    }
    if (bagged.length === 0) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'No Player Could Be Bagged. Nothing Was Changed.' }
      });
    }

    // ── Persist the chip counts and pause the event ──
    const { error: tUpdateErr } = await getSupabase()
      .from('commander_tournaments')
      .update({
        day_end_chip_counts: chipCounts,
        status: 'paused'
      })
      .eq('id', tournamentId);

    // 2026-12-07 QA sweep: keep the level clock in step with the day. See
    // src/lib/commander/dayClock.js for why.
    {
      const priorClock = (tournament.settings && tournament.settings.clock_state) || null;
      const { error: clockErr } = await getSupabase().rpc('commander_clock_write', {
        p_tournament_id: tournamentId,
        p_clock_state: frozenDayClockState(priorClock, Date.now())
      });
      if (clockErr) {
        console.error('[bag-and-tag.js] clock state write failed', { tournamentId, code: clockErr.code, message: clockErr.message });
      }
    }

    if (tUpdateErr) {
      // The entries are already bagged. Say so loudly rather than reporting a
      // clean close: without the stored counts the morning has no record of
      // what anybody bagged beyond the printed tags.
      console.error('[bag-and-tag] tournament update failed', {
        tournamentId, code: tUpdateErr.code, message: tUpdateErr.message, details: tUpdateErr.details
      });
      return res.status(500).json({
        success: false,
        error: {
          code: 'DB_ERROR',
          message: `${bagged.length} Players Were Bagged But The End Of Day Chip Counts Could Not Be Saved. Do Not Close The Room, Record The Counts Manually.`
        }
      });
    }

    // Best-effort bridge: sync Day 1 bagged stacks back onto any linked freeroll qualifications
    await syncLinkedFreerollBagsBestEffort(getSupabase(), {
      venueId: tournament.venue_id,
      tournamentId,
      toBag,
      bagged,
      baggedAt,
    });

    // ── Release the tables back to the room ──
    // Only when the whole field is down. If the TD bagged a subset (a single
    // flight finishing early, say) other players are still sitting and taking
    // their tables away would orphan them.
    let tablesReleased = 0;
    const { count: stillSeated, error: seatedErr } = await getSupabase()
      .from('commander_tournament_entries')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId)
      // Same set as the bag selection, so "any left to bag" agrees with it.
      .in('status', LIVE_SEAT_STATUSES);

    // A discarded error here reads as a count of null, which is falsy, and the
    // tables would be released out from under players who are still sitting.
    // On a read failure the safe answer is to leave the tables assigned.
    if (seatedErr) {
      console.error('[bag-and-tag] remaining-seated check failed', {
        tournamentId, code: seatedErr.code, message: seatedErr.message, details: seatedErr.details
      });
    } else if (!stillSeated) {
      // Same release shape as tournamentAutoBreak.js. commander_tables has NO
      // updated_at column - including one makes PostgREST reject the UPDATE
      // and the tables are never freed.
      const { data: released, error: relErr } = await getSupabase()
        .from('commander_tables')
        .update({
          mode: 'inactive',
          table_purpose: null,
          tournament_id: null,
          game_type: null,
          stakes: null,
          status: 'available',
          assigned_at: null,
          assigned_by: null
        })
        .eq('venue_id', tournament.venue_id)
        .eq('tournament_id', tournamentId)
        .select('id');

      if (relErr) {
        console.warn('[bag-and-tag] table release failed:', relErr.message);
      } else {
        tablesReleased = (released || []).length;
      }
    }

    notifySeatTables({
      venueId: tournament.venue_id,
      tournamentId,
      tables: bagged.map(b => b.table_number),
      reason: 'day_bagged',
    });

    // ── Queue the bag tags ──
    let venueName = '';
    let venueLogoUrl = null;
    let venueCity = null;
    let venueState = null;
    if (tournament.venue_id) {
      // poker_venues, not `venues`: commander_tournaments.venue_id is an
      // INTEGER FK to poker_venues.
      const { data: venueRow, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('name, logo_url, city, state')
        .eq('id', tournament.venue_id)
        .maybeSingle();
      if (venueErr) {
        console.error('[bag-and-tag] Venue lookup error:', venueErr.message || venueErr);
      }
      venueName = venueRow?.name || '';
      venueLogoUrl = venueRow?.logo_url || null;
      venueCity = venueRow?.city || null;
      venueState = venueRow?.state || null;
    }

    const receipts = bagged.map(b => ({
      receipt_kind: 'bag_tag',
      venue_name: venueName,
      venue_logo_url: venueLogoUrl,
      venue_city: venueCity,
      venue_state: venueState,
      tournament_name: tournament.name,
      flight_label: tournament.flight_label || null,
      day: currentDay,
      total_days: totalDays,
      player_name: b.player_name,
      table_number: b.table_number,
      seat_number: b.seat_number,
      chips: b.chips,
      bag_serial_number: b.bag_serial_number || null,
      bag_seal_qr_token: b.bag_seal_qr_token || null,
      resume_time: tournament.resume_time || null,
      timestamp: baggedAt
    }));

    // job_type 'custom': commander_print_jobs_job_type_check has no 'bag_tag'
    // value and inventing one would be rejected. receiptTemplates dispatches
    // on receipt_kind instead.
    const job = await enqueuePrintJob(getSupabase(), {
      venueId: tournament.venue_id,
      tournamentId,
      jobType: 'custom',
      receipts,
      title: `Chip Bag Tags, Day ${currentDay}, ${receipts.length} Player${receipts.length === 1 ? '' : 's'}`,
      source: 'bag_and_tag',
      createdBy: staff.id || null,
      meta: { day: currentDay, total_days: totalDays }
    });

    await logAction({ action: 'bag_and_tag', category: 'tournament' }, {
      venueId: tournament.venue_id,
      staffId: staff.id,
      targetId: tournamentId,
      targetType: 'commander_tournaments',
      targetName: tournament.name,
      metadata: {
        day: currentDay,
        players_bagged: bagged.length,
        tables_released: tablesReleased,
        total_chips: bagged.reduce((sum, b) => sum + (b.chips || 0), 0),
        errors: errors.length,
        write_collisions: countCollisions(errors)
      },
      req
    });

    // Compute chips-in-play audit across all tournament entries vs bagged/live stacks
    let chipAudit = null;
    try {
      const { rows: allAuditEntries } = await readAllPages(
        () => getSupabase()
          .from('commander_tournament_entries')
          .select('id, player_name, status, current_chips, rebuy_count, addon_taken, metadata')
          .eq('tournament_id', tournamentId)
          .neq('status', 'cancelled'),
        { maxRows: 50000 }
      );
      const countedStacks = (allAuditEntries || []).filter((e) =>
        LIVE_ENTRY_STATUSES.includes(e.status)
      );
      chipAudit = buildChipAudit(
        tournament,
        allAuditEntries && allAuditEntries.length > 0 ? allAuditEntries : toBag,
        countedStacks.length > 0 ? countedStacks : bagged
      );
    } catch (auditCalcErr) {
      console.warn('[bag-and-tag] chip audit computation fallback:', auditCalcErr?.message || auditCalcErr);
      chipAudit = buildChipAudit(tournament, toBag, bagged);
    }

    return res.status(200).json({
      // A partial bag is NOT a success: some players are still holding seats
      // and the TD has to see which ones failed.
      success: errors.length === 0,
      data: {
        day: currentDay,
        total_days: totalDays,
        players_bagged: bagged.length,
        tables_released: tablesReleased,
        total_chips: bagged.reduce((sum, b) => sum + (b.chips || 0), 0),
        bagged,
        chip_audit: chipAudit,
        print_job_id: job?.id || null,
        players_failed: errors.length,
        write_collisions: countCollisions(errors),
        errors: errors.length > 0 ? errors : undefined,
        message: errors.length === 0
          ? `Day ${currentDay} Closed. ${bagged.length} Player${bagged.length === 1 ? '' : 's'} Bagged, ${tablesReleased} Table${tablesReleased === 1 ? '' : 's'} Released. Bag Tags Are Waiting At The Print Station.`
          : `Day ${currentDay} Partially Closed. ${bagged.length} Bagged, ${errors.length} Failed. Check The Failures Before Releasing The Room.`
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[bag-and-tag] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Bag And Tag Failed' }
      });
    }
  }
}
