/**
 * Live Per-Table House Rules API
 * GET  /api/commander/tables/house-rules?venue_id=...(&table_number=...)
 * POST /api/commander/tables/house-rules
 *   - Toggle a single rule: { venue_id, table_number, rule_key, enabled? }
 *   - Or replace list:      { venue_id, table_number, rules: [...] }
 *
 * Persists active house rule keys per table_number inside
 * `commander_venue_settings.desk_customization.tc_config.table_house_rules`,
 * writes an immutable audit log entry, and propagates via Supabase Realtime
 * (`commander_venue_settings` -> `settings` sync entity).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyUnlessRole, TABLE_HOUSE_RULE_ROLES } from '../../../src/lib/commander/roleGuard';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';

export const TABLE_HOUSE_RULE_OPTIONS = {
  // The dealer and table tablet chips (QA wave 2, 2026-12-07: every chip
  // tap answered 400 because these keys were not accepted).
  straddle: 'Straddle',
  bomb_pots: 'Bomb Pots',
  run_it_twice: 'Run It Twice',
  kill_pot: 'Kill Pot',
  no_chop: 'No Chop',
  mississippi_straddle: 'Mississippi Straddle',
  double_board_bomb_pot: 'Double-Board Bomb Pot',
  seven_two_game: '7-2 Bounty Game',
  ante_rock: 'Button Ante Or Rock',
};

const VALID_RULE_KEYS = new Set(Object.keys(TABLE_HOUSE_RULE_OPTIONS));

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/house-rules');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function sanitizeHouseRuleKeys(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = String(item || '').trim().toLowerCase();
    if (VALID_RULE_KEYS.has(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

export function normalizeTableHouseRules(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const clean = {};
  for (const [rawKey, rawRules] of Object.entries(rawMap)) {
    const tableNum = Number(rawKey);
    if (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > 500) continue;
    const valid = sanitizeHouseRuleKeys(rawRules);
    if (valid.length > 0) {
      clean[String(tableNum)] = valid;
    }
  }
  return clean;
}

function extractTableHouseRules(deskCustomization) {
  const desk = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
  return normalizeTableHouseRules(tcConfig.table_house_rules);
}

async function writeHouseRulesAudit(supabase, { venueId, staff, caller, tableNumber, activeRules, toggledRule }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || staff?.linked_user_id || null;
    if (staff?.id) {
      const { data: staffRow, error: staffErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffErr) {
        console.warn('[HouseRules] Staff lookup warning:', staffErr.message || staffErr);
      }
      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: caller?.access === 'device' ? 'system' : 'staff',
      action: 'table_house_rules_updated',
      action_category: 'table',
      target_type: 'table_house_rules',
      target_id: String(tableNumber),
      metadata: {
        access: caller?.access === 'device' ? 'device' : 'staff',
        table_number: tableNumber,
        active_rules: activeRules,
        ...(toggledRule ? { toggled_rule: toggledRule } : {}),
        staff_role: caller?.role || staff?.role || 'staff',
      },
    });
    if (auditErr) {
      console.warn('[HouseRules] Audit insert warning:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.warn('[HouseRules] Audit insert exception:', err?.message || err);
  }
}

// Auth: STAFF (GET via guardStaff / POST via guardWriteStaff) OR table-locked paired device credential (resolveTableTabletCaller + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, {
      allowDevice: req.method === 'GET',
      // Live Tables on a paired room TV shows each table's rules.
      allowKiosk: req.method === 'GET',
    });
    if (!caller.ok) return;

    // Route audit 2026-12-10 (CMD-G): a table's live rules (straddle, bomb
    // pots, run it twice) are set from the dealer and table tablets and the
    // floor (staff session only). A cashier or security session cannot change them.
    if (req.method === 'POST') {
      if (denyUnlessRole(res, caller.staff, TABLE_HOUSE_RULE_ROLES, 'Changing Table House Rules')) return;
    }

    const rawVenueId = req.method === 'GET'
      ? req.query?.venue_id
      : (req.body?.venue_id ?? req.query?.venue_id);
    const venueId = rawVenueId || caller.venueId;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: venueId }, 'Table House Rules')) return;

    if (req.method === 'GET') {
      const rawTableNum = req.query?.table_number;
      const requestedTableNum = rawTableNum != null && rawTableNum !== ''
        ? Number(rawTableNum)
        : (caller.access === 'device' ? caller.tableNumber : null);
      if (caller.access === 'device' && requestedTableNum != null) {
        if (denyWrongDeviceTable(res, caller, requestedTableNum)) return;
      }

      const { data: settingsRow, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (settingsErr) {
        console.warn('[HouseRules] Settings fetch error:', settingsErr.message || settingsErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Table House Rules' });
      }

      const rulesByTable = extractTableHouseRules(settingsRow?.desk_customization);

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          options: TABLE_HOUSE_RULE_OPTIONS,
          rules_by_table: rulesByTable,
          ...(Number.isInteger(requestedTableNum) && requestedTableNum >= 1
            ? {
                table_number: requestedTableNum,
                active_rules: rulesByTable[String(requestedTableNum)] || [],
              }
            : {}),
        },
      });
    }

    // POST: Toggle or set active house rule keys for a table_number
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const tableNumber = Number(body.table_number ?? (caller.access === 'device' ? caller.tableNumber : null));
    if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 500) {
      return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
    }
    if (denyWrongDeviceTable(res, caller, tableNumber)) return;

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[HouseRules] Settings read error:', settingsErr.message || settingsErr);
      return res.status(500).json({ success: false, error: 'Failed To Read Venue Settings' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};
    const currentRulesByTable = extractTableHouseRules(currentDesk);
    const tableKey = String(tableNumber);
    const prevRules = currentRulesByTable[tableKey] || [];

    let nextRules;
    let toggledRule = null;

    // The tablets send the chip state as a map ({ straddle: true, ... });
    // the enabled keys of the map are the table's rule list.
    const ruleMap = [body.rules, body.house_rules].find((r) => r && typeof r === 'object' && !Array.isArray(r));
    if (!Array.isArray(body.rules) && !Array.isArray(body.active_rules) && ruleMap) {
      body.rules = Object.entries(ruleMap).filter(([, on]) => on === true).map(([k]) => k);
    }

    if (Array.isArray(body.rules) || Array.isArray(body.active_rules)) {
      const incoming = Array.isArray(body.rules) ? body.rules : body.active_rules;
      const invalidKey = incoming.find((k) => !VALID_RULE_KEYS.has(String(k || '').trim().toLowerCase()));
      if (invalidKey !== undefined) {
        return res.status(400).json({ success: false, error: 'Invalid House Rule Key' });
      }
      nextRules = sanitizeHouseRuleKeys(incoming);
    } else {
      const ruleKey = String(body.rule_key ?? body.rule ?? body.key ?? '').trim().toLowerCase();
      if (!VALID_RULE_KEYS.has(ruleKey)) {
        return res.status(400).json({ success: false, error: 'Valid House Rule Key Is Required' });
      }
      toggledRule = ruleKey;
      const hasRule = prevRules.includes(ruleKey);
      const shouldEnable = typeof body.enabled === 'boolean' ? body.enabled : !hasRule;
      nextRules = shouldEnable
        ? sanitizeHouseRuleKeys([...prevRules, ruleKey])
        : prevRules.filter((k) => k !== ruleKey);
    }

    const nextRulesByTable = { ...currentRulesByTable };
    if (nextRules.length > 0) {
      nextRulesByTable[tableKey] = nextRules;
    } else {
      delete nextRulesByTable[tableKey];
    }

    const nowIso = new Date().toISOString();
    // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
    // version read (the new value was computed from it; 409 when another save
    // landed in between). The rest of desk_customization is not rewritten.
    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId: venueId,
      readRow: settingsRow || null,
      path: ['tc_config', 'table_house_rules'],
      value: nextRulesByTable,
      updatedBy: caller.staffId || null,
    });
    if (deskSave.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    const upsertErr = deskSave.error || null;

    if (upsertErr) {
      console.warn('[HouseRules] Persist error:', upsertErr.message || upsertErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Table House Rules' });
    }

    await writeHouseRulesAudit(supabase, {
      venueId,
      staff: caller.staff,
      caller,
      tableNumber,
      activeRules: nextRules,
      toggledRule,
    });

    broadcastTableSync({
      venueId,
      tableNumber,
      reason: 'house_rules_updated',
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        table_number: tableNumber,
        active_rules: nextRules,
        active_rule_labels: nextRules.map((k) => TABLE_HOUSE_RULE_OPTIONS[k]),
        rules_by_table: nextRulesByTable,
        options: TABLE_HOUSE_RULE_OPTIONS,
        broadcast_entities: ['settings', 'tables'],
        updated_at: nowIso,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Table House Rules:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
