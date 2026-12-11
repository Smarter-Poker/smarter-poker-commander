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

const VALID_ACTIONS = ['deposit', 'withdraw', 'close'];
const MIN_BOX_AMOUNT = 0.01;
const MAX_BOX_AMOUNT = 500000;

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

    return {
      ...(mirror || {}),
      id: idStr,
      box_number: String(row.box_number || mirror?.box_number || ''),
      player_name: row.holder_name || mirror?.player_name || '',
      member_id: row.member_id || mirror?.member_id || null,
      balance: roundMoney(fromCents(row.deposit_balance_cents)),
      status: row.status || mirror?.status || 'active',
      opened_at: row.opened_at || mirror?.opened_at || null,
      updated_at: row.updated_at || mirror?.updated_at || null,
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

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Player Boxes')) return;
    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; 2026-12-11, security lane X3).
    if (req.method !== 'GET' && !(await guardCageSecondFactor(req, res, staff))) return;

    const venue_id = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Player Chip Vault')) return;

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
    const nextBoxes = [...currentBoxes];
    let updatedBox = null;
    let loggedAmount = parsedAmount;

    if (action === 'deposit') {
      if (matchIndex >= 0) {
        const existing = nextBoxes[matchIndex];
        const nextBalance = roundMoney((Number(existing.balance) || 0) + parsedAmount);
        const entry = {
          at: nowIso,
          action: 'deposit',
          amount: parsedAmount,
          actor,
          note: cleanNote,
          chips_breakdown: cleanBreakdown,
        };
        updatedBox = {
          ...existing,
          player_name: cleanPlayerName || existing.player_name,
          member_id: member_id !== undefined ? (member_id || null) : (existing.member_id || null),
          balance: nextBalance,
          status: 'active',
          chips_breakdown: cleanBreakdown || existing.chips_breakdown || null,
          updated_at: nowIso,
          updated_by: actor,
          history: [...(Array.isArray(existing.history) ? existing.history : []), entry],
        };
        nextBoxes[matchIndex] = updatedBox;
      } else {
        if (!cleanBoxNumber || !cleanPlayerName) {
          return res.status(400).json({
            success: false,
            error: 'Box Number And Player Name Are Required',
          });
        }
        const entry = {
          at: nowIso,
          action: 'deposit',
          amount: parsedAmount,
          actor,
          note: cleanNote,
          chips_breakdown: cleanBreakdown,
        };
        updatedBox = {
          id: crypto.randomUUID(),
          box_number: cleanBoxNumber,
          player_name: cleanPlayerName,
          member_id: member_id || null,
          balance: parsedAmount,
          status: 'active',
          chips_breakdown: cleanBreakdown,
          updated_at: nowIso,
          updated_by: actor,
          history: [entry],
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
      const entry = {
        at: nowIso,
        action: 'withdraw',
        amount: parsedAmount,
        actor,
        note: cleanNote,
        chips_breakdown: cleanBreakdown,
      };
      updatedBox = {
        ...existing,
        balance: nextBalance,
        chips_breakdown: cleanBreakdown || existing.chips_breakdown || null,
        updated_at: nowIso,
        updated_by: actor,
        history: [...(Array.isArray(existing.history) ? existing.history : []), entry],
      };
      nextBoxes[matchIndex] = updatedBox;
    } else if (action === 'close') {
      if (matchIndex < 0) {
        return res.status(404).json({ success: false, error: 'Player Box Not Found' });
      }
      const existing = nextBoxes[matchIndex];
      const releaseAmount = roundMoney(Number(existing.balance) || 0);
      loggedAmount = releaseAmount;
      const entry = {
        at: nowIso,
        action: 'close',
        amount: releaseAmount,
        actor,
        note: cleanNote || 'Box Closed',
        chips_breakdown: cleanBreakdown,
      };
      updatedBox = {
        ...existing,
        balance: 0,
        status: 'closed',
        closed_at: nowIso,
        updated_at: nowIso,
        updated_by: actor,
        history: [...(Array.isArray(existing.history) ? existing.history : []), entry],
      };
      nextBoxes[matchIndex] = updatedBox;
    }

    // Dual-write to dedicated indexed SQL table when installed (fallback-safe)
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
          updated_at: nowIso,
        }
      );
      if (updRes.available && !updRes.matched) {
        await insertDedicatedRow(supabase, 'player_boxes', dedicatedBoxPayload, {
          onConflict: 'venue_id,box_number',
        });
      }
    } else {
      await insertDedicatedRow(supabase, 'player_boxes', dedicatedBoxPayload, {
        onConflict: 'venue_id,box_number',
      });
    }

    // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
    // version read (the new value was computed from it; 409 when another save
    // landed in between). The rest of desk_customization is not rewritten.
    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId: venue_id,
      readRow: settingsRow || null,
      path: ['tc_config', 'player_boxes'],
      value: nextBoxes,
      updatedBy: staff.id || null,
    });
    if (deskSave.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    const upsertErr = deskSave.error || null;

    if (upsertErr) {
      console.warn('Player boxes upsert error:', upsertErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Player Chip Vault' });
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
