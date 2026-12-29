// @ts-check
/**
 * Player Safety Boxes / Front-Money Chip Vault API
 * GET  /api/commander/cashier/player-boxes?venue_id=...
 * POST /api/commander/cashier/player-boxes  { action: 'deposit' | 'withdraw' | 'close', ... }
 *
 * Persists vault boxes in commander_venue_settings.desk_customization.tc_config.player_boxes
 * with immutable per-box custody history and commander_activity_log audit entries.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardCageSecondFactor, guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  readDedicatedRows,
  insertDedicatedRow,
  updateDedicatedRow,
  toCents,
  fromCents,
  toUuidOrNull,
  toVenueIdInt,
} from '../../../src/lib/commander/dedicatedLedgerAdapter';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../src/lib/commander/dualCustody';

const VALID_ACTIONS = ['deposit', 'withdraw', 'close'];
const MIN_BOX_AMOUNT = 0.01;
const MAX_BOX_AMOUNT = 500000;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{4,200}$/;

function readPlayerBoxIdempotencyKey(req) {
  const raw =
    req?.headers?.['x-idempotency-key'] ??
    req?.headers?.['idempotency-key'] ??
    req?.headers?.['X-Idempotency-Key'] ??
    req?.body?.idempotency_key;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === null || value === '') {
    return { key: null, invalid: false };
  }
  if (typeof value !== 'string') {
    return { key: null, invalid: true };
  }
  const trimmed = value.trim();
  if (!trimmed) return { key: null, invalid: false };
  if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    return { key: null, invalid: true };
  }
  return { key: trimmed, invalid: false };
}

function findIdempotentBoxEntry(boxes, idempotencyKey) {
  if (!idempotencyKey || !Array.isArray(boxes)) return null;
  for (const box of boxes) {
    const history = Array.isArray(box?.history) ? box.history : [];
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const entry = history[i];
      if (entry && entry.idempotency_key === idempotencyKey) {
        return { box, entry };
      }
    }
  }
  return null;
}

function matchesIdempotentRequest(hit, { action, parsedAmount, box_id, cleanBoxNumber }) {
  if (!hit?.entry || !hit?.box) return false;
  if (String(hit.entry.action || '') !== String(action || '')) return false;
  if (action === 'deposit' || action === 'withdraw') {
    if (roundMoney(hit.entry.amount) !== roundMoney(parsedAmount)) return false;
  }
  if (box_id && String(hit.box.id) !== String(box_id)) return false;
  if (
    cleanBoxNumber &&
    String(hit.box.box_number || '').trim().toLowerCase() !== cleanBoxNumber.toLowerCase()
  ) {
    return false;
  }
  return true;
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/player-boxes');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function sanitizeBreakdown(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    const num = Number(v);
    if (Number.isFinite(num) && num > 0) {
      clean[String(k).slice(0, 24)] = Math.round(num);
    }
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

function computeTotalVaultBalance(boxes) {
  return roundMoney(
    (Array.isArray(boxes) ? boxes : []).reduce((sum, b) => sum + (Number(b?.balance) || 0), 0)
  );
}

function mergeDedicatedPlayerBoxes(dedicatedRows, jsonbBoxes) {
  const byId = new Map();
  const byNumber = new Map();
  for (const box of jsonbBoxes) {
    if (box?.id) byId.set(String(box.id), box);
    const numKey = String(box?.box_number || '').trim().toLowerCase();
    if (numKey) byNumber.set(numKey, box);
  }

  const matchedIds = new Set();
  const matchedNumbers = new Set();
  const merged = dedicatedRows.map((row) => {
    const idStr = String(row.id);
    const numKey = String(row.box_number || '').trim().toLowerCase();
    const mirror = byId.get(idStr) || byNumber.get(numKey) || null;
    matchedIds.add(idStr);
    if (numKey) matchedNumbers.add(numKey);
    if (mirror?.id) matchedIds.add(String(mirror.id));

    const rowUpdatedMs = row.updated_at ? Date.parse(row.updated_at) : NaN;
    const mirrorUpdatedMs = mirror?.updated_at ? Date.parse(mirror.updated_at) : NaN;
    const mirrorIsNewer =
      Number.isFinite(mirrorUpdatedMs) &&
      (!Number.isFinite(rowUpdatedMs) || mirrorUpdatedMs > rowUpdatedMs);

    return {
      ...(mirror || {}),
      id: idStr,
      box_number: String((mirrorIsNewer ? mirror?.box_number : row.box_number) || row.box_number || mirror?.box_number || ''),
      player_name: (mirrorIsNewer ? mirror?.player_name : row.holder_name) || row.holder_name || mirror?.player_name || '',
      member_id: mirrorIsNewer ? (mirror?.member_id ?? row.member_id ?? null) : (row.member_id || mirror?.member_id || null),
      balance: mirrorIsNewer
        ? roundMoney(Number(mirror?.balance) || 0)
        : roundMoney(fromCents(row.deposit_balance_cents)),
      status: (mirrorIsNewer ? mirror?.status : row.status) || row.status || mirror?.status || 'active',
      opened_at: row.opened_at || mirror?.opened_at || null,
      updated_at: (mirrorIsNewer ? mirror?.updated_at : row.updated_at) || row.updated_at || mirror?.updated_at || null,
      history: Array.isArray(mirror?.history) ? [...mirror.history] : [],
    };
  });

  for (const box of jsonbBoxes) {
    const idStr = box?.id ? String(box.id) : '';
    const numKey = String(box?.box_number || '').trim().toLowerCase();
    if ((idStr && matchedIds.has(idStr)) || (numKey && matchedNumbers.has(numKey))) {
      continue;
    }
    merged.push(box);
  }

  return merged;
}

// Auth: STAFF - requires valid staff session (Owner JWT or PIN terminal)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const terminalStaff = await guardStaff(req, res);
    if (!terminalStaff) return;
    let staff = terminalStaff;
    if (req.method !== 'GET') {
      const resolved = await resolveApprovingStaff(req, terminalStaff);
      if (resolved.error) {
        return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
      }
      staff = resolved.staff;
    }
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Player Boxes')) return;
    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; 2026-12-11, security lane X3).
    if (req.method !== 'GET' && !(await guardCageSecondFactor(req, res, staff))) return;

    const venue_id = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || terminalStaff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, terminalStaff, { venue_id }, 'Player Chip Vault')) return;

    const supabase = getSupabase();

    const { data: settingsRow, error: fetchErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (fetchErr) {
      console.warn('Player boxes fetch error:', fetchErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Player Chip Vault' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};
    const jsonbBoxes = Array.isArray(currentTcConfig.player_boxes)
      ? currentTcConfig.player_boxes.map((b) => ({
          ...b,
          history: Array.isArray(b?.history) ? [...b.history] : [],
        }))
      : [];

    const dedicatedRead = await readDedicatedRows(supabase, 'player_boxes', venue_id);
    const currentBoxes =
      dedicatedRead.available && dedicatedRead.rows.length > 0
        ? mergeDedicatedPlayerBoxes(dedicatedRead.rows, jsonbBoxes)
        : jsonbBoxes;

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          boxes: currentBoxes,
          total_vault_balance: computeTotalVaultBalance(currentBoxes),
        },
      });
    }

    // POST - Deposit, Withdraw, or Close a player safety box
    const {
      action,
      box_id,
      box_number,
      player_name,
      member_id,
      amount,
      chips_breakdown,
      note,
    } = req.body || {};

    if (!VALID_ACTIONS.includes(action)) {
      return res.status(400).json({ success: false, error: 'Invalid Vault Action' });
    }

    const { key: idempotencyKey, invalid: invalidIdempotencyKey } = readPlayerBoxIdempotencyKey(req);
    if (invalidIdempotencyKey) {
      return res.status(400).json({ success: false, error: 'Invalid Idempotency Key Format' });
    }

    const cleanBoxNumber = box_number !== undefined && box_number !== null
      ? String(box_number).trim().slice(0, 32)
      : '';
    const cleanPlayerName = typeof player_name === 'string'
      ? player_name.trim().slice(0, 120)
      : '';
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
    const cleanBreakdown = sanitizeBreakdown(chips_breakdown);

    let parsedAmount = 0;
    if (action === 'deposit' || action === 'withdraw') {
      parsedAmount = Number(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount < MIN_BOX_AMOUNT || parsedAmount > MAX_BOX_AMOUNT) {
        return res.status(400).json({
          success: false,
          error: 'Amount Must Be Between $0.01 And $500,000',
        });
      }
      parsedAmount = roundMoney(parsedAmount);
    }

    // Idempotency replay check BEFORE closed-day check or any DB mutation:
    // a retry with the same idempotency_key returns the committed receipt cleanly
    // without double-debiting or double-crediting the player's vault box.
    if (idempotencyKey) {
      const existingReplay = findIdempotentBoxEntry(currentBoxes, idempotencyKey);
      if (existingReplay) {
        if (!matchesIdempotentRequest(existingReplay, { action, parsedAmount, box_id, cleanBoxNumber })) {
          return res.status(409).json({
            success: false,
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            error: 'Idempotency Key Was Already Used For A Different Vault Transaction',
          });
        }
        return res.status(200).json({
          success: true,
          replayed: true,
          data: {
            box: existingReplay.box,
            boxes: currentBoxes,
            total_vault_balance: computeTotalVaultBalance(currentBoxes),
            replayed: true,
            idempotency_key: idempotencyKey,
            receipt: existingReplay.entry,
          },
        });
      }
    }

    if (await refuseIfDayClosed(supabase, res, venue_id)) return;

    // Locate existing box by id or case-insensitive box_number
    const matchIndex = currentBoxes.findIndex((b) => {
      if (box_id && String(b.id) === String(box_id)) return true;
      if (cleanBoxNumber && String(b.box_number || '').trim().toLowerCase() === cleanBoxNumber.toLowerCase()) {
        return true;
      }
      return false;
    });

    const actor = staff.display_name || staff.name || staff.email || 'Staff';
    const nowIso = new Date().toISOString();

    // Whose box (2026-12-17). A box is found by its id or number, never by a
    // name. The member a box belongs to is written once, from a member of this
    // venue, and a later request cannot change or clear it. A box with no
    // member carries a name only: money leaves it, and a member is attached to
    // it, only after the cashier says they confirmed whose box it is.
    //
    // A closed box belongs to nobody (2026-12-23). Its last holder was paid out,
    // so a deposit opens it again for the player named in THIS request; it used
    // to credit the previous holder.
    const foundBox = matchIndex >= 0 ? currentBoxes[matchIndex] : null;
    const reopening = action === 'deposit' && String(foundBox?.status || '').toLowerCase() === 'closed';
    if (reopening && !cleanPlayerName) {
      return res.status(400).json({ success: false, code: 'BOX_CLOSED', error: 'This Box Is Closed. Enter The New Holder\'s Name To Open It' });
    }
    const existingBox = reopening ? null : foundBox;
    const existingMemberId = toUuidOrNull(existingBox?.member_id);
    const identityConfirmed = req.body?.identity_confirmed === true;
    const offeredMember = member_id !== undefined && member_id !== null && String(member_id).trim() !== '';
    let requestMemberId = null;
    if (action === 'deposit' && offeredMember) {
      requestMemberId = toUuidOrNull(String(member_id).trim());
      if (!requestMemberId) {
        return res.status(400).json({ success: false, code: 'INVALID_MEMBER', error: 'Invalid Member Card' });
      }
      const { data: memberRow, error: memberErr } = await supabase
        .from('commander_members')
        .select('id, venue_id')
        .eq('id', requestMemberId)
        .eq('venue_id', venue_id)
        .maybeSingle();
      if (memberErr) {
        console.error('[Player Boxes] Member lookup error:', memberErr.message || memberErr);
        return res.status(503).json({ success: false, code: 'MEMBER_LOOKUP_UNAVAILABLE', error: 'Could Not Verify Member Record - Please Try Again' });
      }
      if (!memberRow) {
        return res.status(404).json({ success: false, code: 'MEMBER_NOT_FOUND', error: 'Member Not Found At This Venue' });
      }
      requestMemberId = String(memberRow.id).toLowerCase();
    }
    if (existingBox && existingMemberId && requestMemberId && existingMemberId.toLowerCase() !== requestMemberId) {
      return res.status(409).json({
        success: false,
        code: 'BOX_BELONGS_TO_ANOTHER_MEMBER',
        error: 'This Box Belongs To Another Member. Check The Box Number.',
      });
    }
    const nameOnlyBox = Boolean(existingBox) && !existingMemberId;
    const movesMoneyOut = action === 'withdraw' || action === 'close';
    const attachesMember = action === 'deposit' && nameOnlyBox && Boolean(requestMemberId);
    if (nameOnlyBox && (movesMoneyOut || attachesMember) && !identityConfirmed) {
      return res.status(409).json({
        success: false,
        code: 'IDENTITY_CONFIRMATION_REQUIRED',
        error: 'This Box Has A Name Only. Confirm The Player\'s Identity First.',
      });
    }
    if ((action === 'withdraw' || action === 'close') && matchIndex < 0) {
      return res.status(404).json({ success: false, error: 'Player Box Not Found' });
    }

    const mutationAmountForApproval = action === 'close'
      ? roundMoney(Number(foundBox?.balance) || 0)
      : parsedAmount;
    const boxApproval = {};
    if (await refuseWithoutDualCustody(supabase, res, {
      venueId: venue_id,
      amount: mutationAmountForApproval,
      actorStaff: staff,
      terminalStaff,
      req,
      what: action === 'withdraw'
        ? 'A Player Box Withdrawal'
        : action === 'close'
        ? 'A Player Box Closeout'
        : 'A Player Box Deposit',
      inclusive: true,
      approvalOut: boxApproval,
    })) return;

    const confirmedIdentityTag = {
      ...(nameOnlyBox && identityConfirmed && (movesMoneyOut || attachesMember)
        ? { identity_confirmed_by: actor }
        : {}),
      ...(boxApproval.solo_owner_self_approval ? { solo_owner_self_approval: true } : {}),
      ...(boxApproval.approver_id ? { dual_custody_approver_id: boxApproval.approver_id } : {}),
    };
    const nextBoxes = [...currentBoxes];
    let updatedBox = null;
    let newEntry = null;
    let loggedAmount = parsedAmount;

    if (action === 'deposit') {
      if (matchIndex >= 0) {
        const existing = nextBoxes[matchIndex];
        const nextBalance = roundMoney((reopening ? 0 : Number(existing.balance) || 0) + parsedAmount);
        newEntry = {
          at: nowIso,
          action: 'deposit',
          ...(reopening ? { reopened_for: cleanPlayerName, previous_holder: existing.player_name || null } : {}),
          amount: parsedAmount,
          actor,
          note: cleanNote,
          chips_breakdown: cleanBreakdown,
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
          ...confirmedIdentityTag,
        };
        updatedBox = {
          ...existing,
          player_name: existingMemberId ? existing.player_name : (cleanPlayerName || existing.player_name),
          member_id: existingMemberId || requestMemberId || null,
          balance: nextBalance,
          status: 'active',
          ...(reopening ? { opened_at: nowIso, closed_at: null } : {}),
          chips_breakdown: cleanBreakdown || existing.chips_breakdown || null,
          updated_at: nowIso,
          updated_by: actor,
          history: [...(Array.isArray(existing.history) ? existing.history : []), newEntry],
        };
        nextBoxes[matchIndex] = updatedBox;
      } else {
        if (!cleanBoxNumber || !cleanPlayerName) {
          return res.status(400).json({
            success: false,
            error: 'Box Number And Player Name Are Required',
          });
        }
        newEntry = {
          at: nowIso,
          action: 'deposit',
          amount: parsedAmount,
          actor,
          note: cleanNote,
          chips_breakdown: cleanBreakdown,
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
          ...confirmedIdentityTag,
        };
        updatedBox = {
          id: crypto.randomUUID(),
          box_number: cleanBoxNumber,
          player_name: cleanPlayerName,
          member_id: requestMemberId || null,
          balance: parsedAmount,
          status: 'active',
          opened_at: nowIso,
          chips_breakdown: cleanBreakdown,
          updated_at: nowIso,
          updated_by: actor,
          history: [newEntry],
        };
        nextBoxes.push(updatedBox);
      }
    } else if (action === 'withdraw') {
      if (matchIndex < 0) {
        return res.status(404).json({ success: false, error: 'Player Box Not Found' });
      }
      const existing = nextBoxes[matchIndex];
      const currentBalance = roundMoney(Number(existing.balance) || 0);
      if (parsedAmount > currentBalance) {
        return res.status(400).json({ success: false, error: 'Insufficient Box Balance' });
      }
      const nextBalance = roundMoney(currentBalance - parsedAmount);
      newEntry = {
        at: nowIso,
        action: 'withdraw',
        amount: parsedAmount,
        actor,
        note: cleanNote,
        chips_breakdown: cleanBreakdown,
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
        ...confirmedIdentityTag,
      };
      updatedBox = {
        ...existing,
        balance: nextBalance,
        chips_breakdown: cleanBreakdown || existing.chips_breakdown || null,
        updated_at: nowIso,
        updated_by: actor,
        history: [...(Array.isArray(existing.history) ? existing.history : []), newEntry],
      };
      nextBoxes[matchIndex] = updatedBox;
    } else if (action === 'close') {
      if (matchIndex < 0) {
        return res.status(404).json({ success: false, error: 'Player Box Not Found' });
      }
      const existing = nextBoxes[matchIndex];
      const releaseAmount = roundMoney(Number(existing.balance) || 0);
      loggedAmount = releaseAmount;
      newEntry = {
        at: nowIso,
        action: 'close',
        amount: releaseAmount,
        actor,
        note: cleanNote || 'Box Closed',
        chips_breakdown: cleanBreakdown,
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
        ...confirmedIdentityTag,
      };
      updatedBox = {
        ...existing,
        balance: 0,
        status: 'closed',
        closed_at: nowIso,
        updated_at: nowIso,
        updated_by: actor,
        history: [...(Array.isArray(existing.history) ? existing.history : []), newEntry],
      };
      nextBoxes[matchIndex] = updatedBox;
    }

    // 2026-12-10 (lane CMD-RPC) + R6-1 CAS-first fix: acquire the optimistic row
    // lock on commander_venue_settings FIRST before touching the dedicated
    // commander_player_boxes table. A losing 409 request must NEVER mutate
    // commander_player_boxes (which would cause split-brain balance corruption).
    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId: venue_id,
      readRow: settingsRow || null,
      path: ['tc_config', 'player_boxes'],
      value: nextBoxes,
      updatedBy: staff.id || null,
    });
    if (deskSave.conflict) {
      if (idempotencyKey) {
        const { data: latestRow, error: latestErr } = await supabase
          .from('commander_venue_settings')
          .select(DESK_VERSION_COLUMNS)
          .eq('venue_id', venue_id)
          .maybeSingle();
        if (latestErr) {
          console.warn('Player boxes conflict replay lookup error:', latestErr.message || latestErr);
        } else if (latestRow) {
          const latestBoxes = Array.isArray(latestRow?.desk_customization?.tc_config?.player_boxes)
            ? latestRow.desk_customization.tc_config.player_boxes
            : [];
          const replayHit = findIdempotentBoxEntry(latestBoxes, idempotencyKey);
          if (replayHit && matchesIdempotentRequest(replayHit, { action, parsedAmount, box_id, cleanBoxNumber })) {
            return res.status(200).json({
              success: true,
              replayed: true,
              data: {
                box: replayHit.box,
                boxes: latestBoxes,
                total_vault_balance: computeTotalVaultBalance(latestBoxes),
                replayed: true,
                idempotency_key: idempotencyKey,
                receipt: replayHit.entry,
              },
            });
          }
        }
      }
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    const upsertErr = deskSave.error || null;

    if (upsertErr) {
      console.warn('Player boxes upsert error:', upsertErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Player Chip Vault' });
    }

    // Dual-write to dedicated indexed SQL table ONLY AFTER the CAS lock succeeded.
    // Check and report any dedicated-table write error honestly without corrupting
    // the already-committed primary ledger.
    let dedicatedSyncWarning = null;
    const dedicatedBoxPayload = {
      id: toUuidOrNull(updatedBox.id) || crypto.randomUUID(),
      venue_id: toVenueIdInt(venue_id),
      member_id: toUuidOrNull(updatedBox.member_id),
      box_number: updatedBox.box_number,
      holder_name: updatedBox.player_name,
      deposit_balance_cents: toCents(updatedBox.balance),
      status: updatedBox.status || 'active',
      opened_at: updatedBox.opened_at || nowIso,
      updated_at: nowIso,
    };

    if (matchIndex >= 0) {
      const updRes = await updateDedicatedRow(
        supabase,
        'player_boxes',
        updatedBox.id,
        venue_id,
        {
          member_id: dedicatedBoxPayload.member_id,
          holder_name: dedicatedBoxPayload.holder_name,
          deposit_balance_cents: dedicatedBoxPayload.deposit_balance_cents,
          status: dedicatedBoxPayload.status,
          ...(reopening ? { opened_at: nowIso } : {}),
          updated_at: nowIso,
        }
      );
      if (updRes.error) {
        dedicatedSyncWarning = 'Dedicated Player Box Mirror Sync Failed';
        console.error('[Player Boxes] Dedicated update sync error:', updRes.error?.message || updRes.error);
        try { reportApiError(updRes.error, req); } catch { /* ignore */ }
      } else if (updRes.available && !updRes.matched) {
        const insRes = await insertDedicatedRow(supabase, 'player_boxes', dedicatedBoxPayload, {
          onConflict: 'venue_id,box_number',
        });
        if (insRes.error) {
          dedicatedSyncWarning = 'Dedicated Player Box Mirror Sync Failed';
          console.error('[Player Boxes] Dedicated upsert sync error:', insRes.error?.message || insRes.error);
          try { reportApiError(insRes.error, req); } catch { /* ignore */ }
        }
      }
    } else {
      const insRes = await insertDedicatedRow(supabase, 'player_boxes', dedicatedBoxPayload, {
        onConflict: 'venue_id,box_number',
      });
      if (insRes.error) {
        dedicatedSyncWarning = 'Dedicated Player Box Mirror Sync Failed';
        console.error('[Player Boxes] Dedicated insert sync error:', insRes.error?.message || insRes.error);
        try { reportApiError(insRes.error, req); } catch { /* ignore */ }
      }
    }

    // Best-effort activity audit log
    try {
      const actionTitle = action === 'deposit' ? 'Deposit' : action === 'withdraw' ? 'Withdrawal' : 'Close';
      const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
        venue_id,
        event_type: `player_box_${action}`,
        message: `Player Chip Vault ${actionTitle}: Box #${updatedBox.box_number} (${updatedBox.player_name}) - $${loggedAmount.toFixed(2)}`,
        detail: cleanNote || `Remaining Balance: $${Number(updatedBox.balance || 0).toFixed(2)}`,
        actor_id: staff.id || null,
        actor_name: actor,
        member_id: updatedBox.member_id || null,
        metadata: {
          box_id: updatedBox.id,
          box_number: updatedBox.box_number,
          action,
          amount: loggedAmount,
          balance_after: updatedBox.balance,
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
          ...(boxApproval.solo_owner_self_approval ? { solo_owner_self_approval: true } : {}),
          ...(boxApproval.approver_id ? { dual_custody_approver_id: boxApproval.approver_id } : {}),
        },
      });
      if (logInsertErr) {
        console.warn('Player boxes activity log insert warning:', logInsertErr?.message || logInsertErr);
      }
    } catch (logErr) {
      console.warn('Player boxes activity log warning:', logErr?.message || logErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        box: updatedBox,
        boxes: nextBoxes,
        total_vault_balance: computeTotalVaultBalance(nextBoxes),
        ...(idempotencyKey ? { idempotency_key: idempotencyKey, receipt: newEntry } : {}),
        ...(dedicatedSyncWarning
          ? { sync_warning: dedicatedSyncWarning, warnings: [dedicatedSyncWarning] }
          : {}),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Player Boxes:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
