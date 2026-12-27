/**
 * Denomination-Level Physical Chip Inventory & Counterfeit Street-Float Detector API (P2-09)
 * GET  /api/commander/cashier/chip-inventory - Summarize chip counts & USD values across vault, drawer, table_tray, street_float, retired
 * POST /api/commander/cashier/chip-inventory - Record chip movements or run counterfeit street-float redemption check
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_ROLES, SUPERVISOR_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { refuseWithoutDualCustody, resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import {
  STANDARD_CHIP_DENOMINATIONS_CENTS,
  normalizeChipDenominations,
} from '../../../src/lib/commander/ratholeGuard';
import { logAudit } from '../../../src/lib/commander/audit';

const CHIP_INVENTORY_ROLES = [...new Set([...SUPERVISOR_ROLES, ...CASHIER_ROLES])];
const LOCATIONS = Object.freeze(['vault', 'drawer', 'table_tray', 'street_float', 'retired']);

export const VALID_CHIP_MOVEMENT_EVENTS = Object.freeze([
  'vault_to_drawer',
  'drawer_to_vault',
  'drawer_to_street_buyin',
  'street_to_drawer_cashout',
  'table_fill',
  'table_credit',
  'new_shipment',
  'retire_damaged',
]);

const DUAL_CUSTODY_REQUIRED_EVENTS = new Set(['new_shipment', 'retire_damaged']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/chip-inventory');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function formatDenomLabel(cents) {
  const dollars = cents / 100;
  return Number.isInteger(dollars)
    ? `$${dollars.toLocaleString('en-US')}`
    : `$${dollars.toFixed(2)}`;
}

export function summarizeChipInventoryRows(rows = []) {
  const denomsSet = new Set(STANDARD_CHIP_DENOMINATIONS_CENTS);
  for (const r of Array.isArray(rows) ? rows : []) {
    const c = Number(r?.denomination_cents);
    if (Number.isInteger(c) && c > 0) denomsSet.add(c);
  }
  const sortedDenoms = [...denomsSet].sort((a, b) => a - b);

  const byLocation = {};
  for (const loc of LOCATIONS) {
    byLocation[loc] = {
      total_chips: 0,
      total_cents: 0,
      total_usd: 0,
      denominations: {},
    };
    for (const d of sortedDenoms) {
      byLocation[loc].denominations[String(d)] = {
        denomination_cents: d,
        label: formatDenomLabel(d),
        count: 0,
        value_cents: 0,
        value_usd: 0,
      };
    }
  }

  for (const r of Array.isArray(rows) ? rows : []) {
    const loc = String(r?.location_type || '');
    const denom = Number(r?.denomination_cents);
    const delta = Math.trunc(Number(r?.delta_count) || 0);
    if (!byLocation[loc] || !Number.isInteger(denom) || denom <= 0 || delta === 0) continue;
    const slot = byLocation[loc].denominations[String(denom)];
    slot.count += delta;
  }

  const byDenomination = [];
  for (const d of sortedDenoms) {
    const denomRow = {
      denomination_cents: d,
      label: formatDenomLabel(d),
      vault_count: 0,
      drawer_count: 0,
      table_tray_count: 0,
      street_float_count: 0,
      retired_count: 0,
      active_house_count: 0,
      active_house_usd: 0,
    };
    for (const loc of LOCATIONS) {
      const slot = byLocation[loc].denominations[String(d)];
      slot.value_cents = slot.count * d;
      slot.value_usd = Math.round(slot.value_cents) / 100;
      byLocation[loc].total_chips += slot.count;
      byLocation[loc].total_cents += slot.value_cents;
      denomRow[`${loc}_count`] = slot.count;
    }
    denomRow.active_house_count =
      denomRow.vault_count + denomRow.drawer_count + denomRow.table_tray_count + denomRow.street_float_count;
    denomRow.active_house_usd = Math.round(denomRow.active_house_count * d) / 100;
    byDenomination.push(denomRow);
  }

  for (const loc of LOCATIONS) {
    byLocation[loc].total_usd = Math.round(byLocation[loc].total_cents) / 100;
  }

  return {
    locations: byLocation,
    denominations: byDenomination,
    totals: {
      vault_usd: byLocation.vault.total_usd,
      drawer_usd: byLocation.drawer.total_usd,
      table_tray_usd: byLocation.table_tray.total_usd,
      street_float_usd: byLocation.street_float.total_usd,
      retired_usd: byLocation.retired.total_usd,
      total_active_inventory_usd:
        Math.round(
          (byLocation.vault.total_cents
            + byLocation.drawer.total_cents
            + byLocation.table_tray.total_cents
            + byLocation.street_float.total_cents),
        ) / 100,
    },
  };
}

function buildMovementEntries({ venueId, eventType, denominations, tableNumber, sourceLocation, actorStaffId, dualCustodyStaffId, notes }) {
  const entries = [];
  const tableRef = tableNumber ? `table_${tableNumber}` : 'table_1';

  for (const item of denominations) {
    const base = {
      venue_id: venueId,
      denomination_cents: item.denomination_cents,
      event_type: eventType,
      actor_staff_id: actorStaffId,
      dual_custody_staff_id: dualCustodyStaffId,
      notes: notes || null,
    };

    switch (eventType) {
      case 'vault_to_drawer':
        entries.push(
          { ...base, location_type: 'vault', location_ref: 'main_vault', delta_count: -item.count },
          { ...base, location_type: 'drawer', location_ref: 'main_drawer', delta_count: item.count },
        );
        break;
      case 'drawer_to_vault':
        entries.push(
          { ...base, location_type: 'drawer', location_ref: 'main_drawer', delta_count: -item.count },
          { ...base, location_type: 'vault', location_ref: 'main_vault', delta_count: item.count },
        );
        break;
      case 'drawer_to_street_buyin':
        entries.push(
          { ...base, location_type: 'drawer', location_ref: 'main_drawer', delta_count: -item.count },
          { ...base, location_type: 'street_float', location_ref: 'floor', delta_count: item.count },
        );
        break;
      case 'street_to_drawer_cashout':
        entries.push(
          { ...base, location_type: 'street_float', location_ref: 'floor', delta_count: -item.count },
          { ...base, location_type: 'drawer', location_ref: 'main_drawer', delta_count: item.count },
        );
        break;
      case 'table_fill':
        entries.push(
          { ...base, location_type: 'drawer', location_ref: 'main_drawer', delta_count: -item.count },
          { ...base, location_type: 'table_tray', location_ref: tableRef, delta_count: item.count },
        );
        break;
      case 'table_credit':
        entries.push(
          { ...base, location_type: 'table_tray', location_ref: tableRef, delta_count: -item.count },
          { ...base, location_type: 'drawer', location_ref: 'main_drawer', delta_count: item.count },
        );
        break;
      case 'new_shipment':
        entries.push(
          { ...base, location_type: 'vault', location_ref: 'main_vault', delta_count: item.count },
        );
        break;
      case 'retire_damaged': {
        const fromLoc = sourceLocation === 'drawer' ? 'drawer' : 'vault';
        entries.push(
          { ...base, location_type: fromLoc, location_ref: fromLoc === 'drawer' ? 'main_drawer' : 'main_vault', delta_count: -item.count },
          { ...base, location_type: 'retired', location_ref: 'destruction_vault', delta_count: item.count },
        );
        break;
      }
      default:
        break;
    }
  }
  return entries;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CHIP_INVENTORY_ROLES, 'Chip Inventory')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const venueId = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Chip Inventory')) return;

      const allRows = [];
      for (let offset = 0; offset < 50000; offset += 1000) {
        const { data: chunk, error } = await supabase
          .from('commander_chip_inventory_ledger')
          .select('id, venue_id, location_type, location_ref, denomination_cents, delta_count, event_type, actor_staff_id, dual_custody_staff_id, notes, created_at')
          .eq('venue_id', venueId)
          .order('created_at', { ascending: false })
          .range(offset, offset + 999);
        if (error) throw error;
        const page = Array.isArray(chunk) ? chunk : [];
        allRows.push(...page);
        if (page.length < 1000) break;
      }

      const summary = summarizeChipInventoryRows(allRows);
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          ...summary,
          recent_movements: allRows.slice(0, 50),
        },
      });
    }

    // POST
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Chip Inventory')) return;

    const denominations = normalizeChipDenominations(body.denominations || body.chip_denominations);
    if (denominations.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'At Least One Positive Chip Denomination Count Is Required' },
      });
    }

    // Dedicated counterfeit / excess street-float check action
    if (body.action === 'check_float_redemption') {
      const { data: checkResult, error: rpcErr } = await supabase.rpc('commander_check_chip_float_redemption', {
        p_venue_id: venueId,
        p_denominations: denominations,
      });
      if (rpcErr) throw rpcErr;
      return res.status(200).json({
        success: true,
        data: checkResult || { ok: true, counterfeit_or_excess_float: false, anomalies: [] },
      });
    }

    const eventType = String(body.event_type || '').trim().toLowerCase();
    if (!VALID_CHIP_MOVEMENT_EVENTS.includes(eventType)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Invalid Chip Movement Type. Allowed: ${VALID_CHIP_MOVEMENT_EVENTS.join(', ')}`,
        },
      });
    }

    const resolvedActor = await resolveApprovingStaff(req, staff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({
        success: false,
        error: { code: 'INVALID_OVERRIDE', message: resolvedActor.error.message },
      });
    }
    const actorStaff = resolvedActor.staff || staff;

    const totalCents = denominations.reduce((s, d) => s + d.denomination_cents * d.count, 0);
    const totalUsd = Math.round(totalCents) / 100;
    const approvalMeta = {};

    if (DUAL_CUSTODY_REQUIRED_EVENTS.has(eventType)) {
      const refused = await refuseWithoutDualCustody(supabase, res, {
        venueId,
        amount: totalUsd,
        actorStaff,
        terminalStaff: staff,
        req,
        forceDualCustody: true,
        what: eventType === 'new_shipment' ? 'Receiving A New Chip Shipment' : 'Retiring Damaged Chips',
        approvalOut: approvalMeta,
      });
      if (refused) return;
    }

    if (eventType === 'street_to_drawer_cashout') {
      const { data: floatCheck, error: floatErr } = await supabase.rpc('commander_check_chip_float_redemption', {
        p_venue_id: venueId,
        p_denominations: denominations,
      });
      if (floatErr) throw floatErr;
      if (floatCheck?.counterfeit_or_excess_float === true) {
        const hasDualPin = Boolean(body.dual_custody_pin || body.second_manager_pin || req.headers?.['x-approver-pin']);
        if (!hasDualPin) {
          return res.status(409).json({
            success: false,
            code: 'CHIP_FLOAT_ANOMALY',
            error: {
              code: 'CHIP_FLOAT_ANOMALY',
              message: 'Presented Chips Exceed Active Street Float. Two-Person Supervisor Verification Required.',
              anomalies: floatCheck.anomalies || [],
            },
            anomalies: floatCheck.anomalies || [],
          });
        }
        const refused = await refuseWithoutDualCustody(supabase, res, {
          venueId,
          amount: totalUsd,
          actorStaff,
          terminalStaff: staff,
          req,
          forceDualCustody: true,
          what: 'A Street-Float Chip Anomaly Override',
          approvalOut: approvalMeta,
        });
        if (refused) return;
      }
    }

    const actorStaffId = actorStaff?.id && UUID_RE.test(String(actorStaff.id)) ? String(actorStaff.id) : null;
    const dualStaffId = approvalMeta.approver_id && UUID_RE.test(String(approvalMeta.approver_id))
      ? String(approvalMeta.approver_id)
      : null;

    const entries = buildMovementEntries({
      venueId,
      eventType,
      denominations,
      tableNumber: body.table_number ? parseInt(body.table_number, 10) : null,
      sourceLocation: body.source_location,
      actorStaffId,
      dualCustodyStaffId: dualStaffId,
      notes: body.notes ? String(body.notes).trim().slice(0, 500) : null,
    });

    const { data: inserted, error: insertErr } = await supabase
      .from('commander_chip_inventory_ledger')
      .insert(entries)
      .select('*');

    if (insertErr) throw insertErr;

    await logAudit({
      venueId,
      staffId: actorStaffId,
      userId: actorStaff?.user_id || actorStaff?.linked_user_id || null,
      actorType: 'staff',
      action: `chip_inventory_${eventType}`,
      actionCategory: 'cashier',
      targetType: 'commander_chip_inventory_ledger',
      targetId: String(venueId),
      changes: {
        event_type: eventType,
        total_usd: totalUsd,
        denominations,
        dual_custody_approver_id: dualStaffId,
      },
      req,
    });

    return res.status(201).json({
      success: true,
      data: {
        event_type: eventType,
        total_usd: totalUsd,
        entries: inserted || [],
        dual_custody_verified: Boolean(approvalMeta.dual_custody_verified),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.warn('[cashier/chip-inventory] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process Chip Inventory Request' },
      });
    }
  }
}
