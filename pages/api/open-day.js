/**
 * Open Day Morning Pre-Flight API
 * GET  /api/commander/open-day - Structured readiness checklist for opening the poker room
 * POST /api/commander/open-day - Atomic open-day launch, optional preset apply, settings update & audit log
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { randomUUID } from 'node:crypto';
import { guardStaff, guardWriteStaff } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { isForgottenShift } from '../../src/lib/commander/staffShift';
import { logAction } from '../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDateKey, zonedTimeToDate } from '../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { runInBatches } from '../../src/lib/commander/batchAsync';

const OPEN_ROOM_ROLES = ['owner', 'manager', 'dualrate', 'floor', 'admin'];
// 2026-12-10 (lane CMD-C): who is sent the cage bank and the jackpot pools on
// the checklist. The wizard that reads this sits on the dashboard every role
// opens, and the route sent those figures to a dealer or security session.
const OPEN_DAY_MONEY_ROLES = ['owner', 'manager', 'dualrate', 'floor', 'admin', 'cashier'];
const DEVICE_ONLINE_WINDOW_MS = 2 * 60 * 1000;
const MAX_OPENING_BANK = 10000000;
const OPENING_ROLLBACK_CODES = new Set(['23502', '23503', '23505', '23514', '22023', '42501', '40001', 'PT409', '40P01', '57014']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('open-day');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeGameType(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'nlh';
  if (
    s === "no limit hold'em" ||
    s === "no-limit hold'em" ||
    s === 'no limit holdem' ||
    s === 'holdem' ||
    s === 'nlhe'
  ) {
    return 'nlh';
  }
  if (s === 'pot limit omaha' || s === 'pot-limit omaha' || s === 'omaha') return 'plo';
  if (s === 'plo hi-lo' || s === 'plo8' || s === 'omaha hi-lo' || s === 'o8') return 'plo8';
  if (s === "limit hold'em" || s === 'limit holdem' || s === 'lhe') return 'limit';
  if (s === 'big o' || s === 'bigo') return 'big_o';
  if (s === 'mixed game' || s === 'mixed') return 'mixed';
  if (s === 'stud' || s === '7 card stud') return 'stud';
  return s.replace(/\s+/g, '_');
}

function normalizePreset(row) {
  if (!row || typeof row !== 'object') return null;
  const config = row.tables || {};
  const isStructured =
    Array.isArray(config?.tables) ||
    Array.isArray(config?.promotions) ||
    Array.isArray(config?.tournaments);
  const tables = isStructured ? (config.tables || []) : (Array.isArray(config) ? config : []);
  const promotions = isStructured ? (config.promotions || []) : [];
  const tournaments = isStructured ? (config.tournaments || []) : [];
  const tableCount = tables.reduce((sum, t) => {
    const pinned = Array.isArray(t?.table_numbers) ? t.table_numbers.length : 0;
    return sum + (pinned > 0 ? pinned : Math.max(1, parseInt(t?.count, 10) || 1));
  }, 0);

  return {
    id: row.id,
    name: row.name || 'Unnamed Preset',
    description: row.description || '',
    tables,
    promotions,
    tournaments,
    table_count: tableCount,
    promotion_count: promotions.length,
    tournament_count: tournaments.length,
    auto_apply_schedule: row.auto_apply_schedule || null,
  };
}

function extractLastOpenDay(settingsRow) {
  if (!settingsRow || typeof settingsRow !== 'object') return null;
  if (settingsRow.last_open_day && typeof settingsRow.last_open_day === 'object') {
    return settingsRow.last_open_day;
  }
  if (typeof settingsRow.last_open_day === 'string' && settingsRow.last_open_day.trim()) {
    return { business_date: settingsRow.last_open_day.slice(0, 10), opened_at: settingsRow.last_open_day };
  }
  const tcConfig =
    settingsRow.desk_customization &&
    typeof settingsRow.desk_customization === 'object' &&
    settingsRow.desk_customization.tc_config &&
    typeof settingsRow.desk_customization.tc_config === 'object'
      ? settingsRow.desk_customization.tc_config
      : null;
  if (tcConfig?.last_open_day && typeof tcConfig.last_open_day === 'object') {
    return tcConfig.last_open_day;
  }
  const nestedSettings =
    settingsRow.settings && typeof settingsRow.settings === 'object' ? settingsRow.settings : null;
  if (nestedSettings?.last_open_day && typeof nestedSettings.last_open_day === 'object') {
    return nestedSettings.last_open_day;
  }
  return null;
}

function resolveRoomStatus(settingsRow) {
  if (!settingsRow || typeof settingsRow !== 'object') return 'closed';
  // Close/reopen and the room toggle update this column, so a stale legacy
  // alias must never override an explicit false (or true).
  if (typeof settingsRow.room_open === 'boolean') {
    return settingsRow.room_open ? 'open' : 'closed';
  }
  if (typeof settingsRow.room_status === 'string' && settingsRow.room_status.trim()) {
    return settingsRow.room_status.trim().toLowerCase();
  }
  const tcStatus = settingsRow.desk_customization?.tc_config?.room_status;
  if (typeof tcStatus === 'string' && tcStatus.trim()) {
    return tcStatus.trim().toLowerCase();
  }
  const nestedStatus = settingsRow.settings?.room_status;
  if (typeof nestedStatus === 'string' && nestedStatus.trim()) {
    return nestedStatus.trim().toLowerCase();
  }
  return 'closed';
}

function isMissingColumnError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('column') ||
    msg.includes('schema cache')
  );
}

async function applySelectedPreset(supabase, venueId, rawPreset, timeZone, staffName) {
  const preset = normalizePreset(rawPreset);
  const summary = {
    id: preset.id,
    name: preset.name,
    tables_requested: 0,
    games_opened: 0,
    tables_skipped: 0,
    promotions_activated: 0,
    tournaments_created: 0,
    warnings: [],
  };

  // 1. Open configured tables
  const tableConfigs = preset.tables || [];
  if (tableConfigs.length > 0) {
    const { data: allTables, error: tablesErr } = await supabase
      .from('commander_tables')
      .select('id, table_number, status, mode, game_type, stakes')
      .eq('venue_id', venueId)
      .order('table_number', { ascending: true })
      .limit(200);

    if (tablesErr) {
      summary.warnings.push('Could Not Load Venue Tables For Preset Launch');
    } else {
      const tableByNumber = new Map();
      const availableQueue = [];
      for (const t of (allTables || [])) {
        tableByNumber.set(Number(t.table_number), t);
        if (t.status === 'available') {
          availableQueue.push(t);
        }
      }
      const claimedIds = new Set();
      const claimNextAvailable = () => {
        while (availableQueue.length > 0) {
          const candidate = availableQueue.shift();
          if (!claimedIds.has(candidate.id)) {
            claimedIds.add(candidate.id);
            return candidate;
          }
        }
        return null;
      };

      // Reserve target tables synchronously first so two configs can never claim the same table
      const tableLaunches = [];
      for (const config of tableConfigs) {
        const pinnedNumbers = Array.isArray(config.table_numbers)
          ? config.table_numbers.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
          : [];
        const targetCount = pinnedNumbers.length > 0
          ? pinnedNumbers.length
          : Math.max(1, parseInt(config.count, 10) || 1);
        summary.tables_requested += targetCount;

        const canonicalGameType = normalizeGameType(
          config.short_code || config.game_type || config.game_type_name || 'nlh'
        );
        const stakesStr = config.stakes || '';

        if (pinnedNumbers.length > 0) {
          for (const num of pinnedNumbers) {
            const found = tableByNumber.get(num);
            if (!found || found.status !== 'available' || claimedIds.has(found.id)) {
              summary.tables_skipped += 1;
            } else {
              claimedIds.add(found.id);
              tableLaunches.push({ table: found, config, canonicalGameType, stakesStr });
            }
          }
        } else {
          for (let i = 0; i < targetCount; i += 1) {
            const nextAvail = claimNextAvailable();
            if (!nextAvail) {
              summary.tables_skipped += 1;
              break;
            }
            tableLaunches.push({ table: nextAvail, config, canonicalGameType, stakesStr });
          }
        }
      }

      const tableOutcomes = await runInBatches(tableLaunches, 10, async ({ table, config, canonicalGameType, stakesStr }) => {
        const { data: createdGame, error: gameErr } = await supabase
          .from('commander_games')
          .insert({
            venue_id: venueId,
            table_id: table.id,
            game_type: canonicalGameType,
            stakes: stakesStr,
            min_buyin: config.min_buyin || 100,
            max_buyin: config.max_buyin || 0,
            max_players: config.max_players || 9,
            status: 'waiting',
            started_at: new Date().toISOString(),
          })
          .select('id')
          .maybeSingle();

        if (gameErr || !createdGame?.id) {
          return { skipped: true, opened: false, warning: `Failed To Open Game On Table ${table.table_number}` };
        }

        const { error: tblUpdateErr } = await supabase
          .from('commander_tables')
          .update({
            status: 'in_use',
            mode: 'cash',
            current_game_id: createdGame.id,
            game_type: canonicalGameType,
            stakes: stakesStr,
          })
          .eq('id', table.id)
          .eq('venue_id', venueId);

        if (tblUpdateErr) {
          return { skipped: false, opened: false, warning: `Game Created But Failed To Update Table ${table.table_number}` };
        }

        return { skipped: false, opened: true, warning: null };
      });

      for (const outcome of tableOutcomes) {
        if (outcome.skipped) summary.tables_skipped += 1;
        if (outcome.opened) summary.games_opened += 1;
        if (outcome.warning) summary.warnings.push(outcome.warning);
      }
    }
  }

  // 2. Activate configured promotions
  const promotionIds = preset.promotions || [];
  if (promotionIds.length > 0) {
    const { data: updatedPromos, error: promoErr } = await supabase
      .from('commander_promotions')
      .update({ is_active: true, status: 'active' })
      .in('id', promotionIds)
      .eq('venue_id', venueId)
      .select('id');

    if (promoErr) {
      summary.warnings.push('Some Preset Promotions Could Not Be Activated');
    } else {
      summary.promotions_activated = (updatedPromos || []).length;
    }
  }

  // 3. Create configured tournament instances
  const tournamentTemplates = preset.tournaments || [];
  if (tournamentTemplates.length > 0) {
    const now = new Date();
    const todayKey = businessDateKey(now, timeZone);

    const tournamentOutcomes = await runInBatches(tournamentTemplates, 10, async (tmpl) => {
      let scheduledStart;
      if (tmpl.start_time && /^\d{1,2}:\d{2}/.test(String(tmpl.start_time))) {
        const [h, m] = String(tmpl.start_time).split(':').map(Number);
        scheduledStart = zonedTimeToDate(todayKey, timeZone, h, m) || new Date(now.getTime() + 3600000);
      } else if (tmpl.start_time_offset_minutes) {
        scheduledStart = new Date(now.getTime() + Number(tmpl.start_time_offset_minutes) * 60000);
      } else {
        scheduledStart = new Date(now.getTime() + 3600000);
      }

      const { error: tErr } = await supabase.from('commander_tournaments').insert({
        venue_id: venueId,
        name: tmpl.name || `${preset.name} Tournament`,
        tournament_type: tmpl.tournament_type || 'freezeout',
        buyin_amount: tmpl.buyin_amount || 100,
        buyin_fee: tmpl.buyin_fee || 20,
        starting_chips: tmpl.starting_chips || 15000,
        guaranteed_pool: tmpl.guaranteed_pool || null,
        max_entries: tmpl.max_entries || null,
        allows_rebuys: Boolean(tmpl.allows_rebuys),
        allows_addon: Boolean(tmpl.allows_addon),
        scheduled_start: scheduledStart.toISOString(),
        status: 'scheduled',
        settings: { created_from_open_day: preset.id, opened_by: staffName },
      });

      if (tErr) {
        return { created: false, warning: `Failed To Schedule Tournament ${tmpl.name || 'Event'}` };
      }
      return { created: true, warning: null };
    });

    for (const outcome of tournamentOutcomes) {
      if (outcome.created) summary.tournaments_created += 1;
      if (outcome.warning) summary.warnings.push(outcome.warning);
    }
  }

  return { presetApplied: summary };
}

async function handleGet(req, res, staff) {
  const requestedVenue = req.query?.venue_id;
  const venueId = requestedVenue !== undefined && requestedVenue !== ''
    ? requestedVenue
    : staff.venue_id;

  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Open Day')) return;

  const supabase = getSupabase();
  const now = new Date();
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const businessDate = businessDateKey(now, timeZone, rolloverHour);

  const [
    settingsRes,
    presetsRes,
    devicesRes,
    promosRes,
    clockRes,
    lastCloseRes,
  ] = await Promise.all([
    supabase
      .from('commander_venue_settings')
      .select('*')
      .eq('venue_id', venueId)
      .maybeSingle(),
    supabase
      .from('commander_room_presets')
      .select('*')
      .eq('venue_id', venueId)
      .order('name', { ascending: true })
      .limit(100),
    supabase
      .from('commander_table_displays')
      .select('device_id, device_name, device_type, display_mode, is_online, last_heartbeat')
      .eq('venue_id', venueId)
      .order('device_name', { ascending: true })
      .limit(100),
    supabase
      .from('commander_promotions')
      .select('id, name, promotion_type, prize_value, prize_description, status, is_active, start_date, end_date')
      .eq('venue_id', venueId)
      .eq('status', 'active')
      .limit(100),
    supabase
      .from('commander_time_clock')
      .select('id, staff_id, clock_in')
      .eq('venue_id', venueId)
      .is('clock_out', null)
      .limit(100),
    supabase
      .from('commander_day_closes')
      .select('*')
      .eq('venue_id', venueId)
      .order('close_date', { ascending: false })
      .limit(1),
  ]);

  if (settingsRes.error) {
    console.warn('[open-day] settings query warning:', settingsRes.error.message || settingsRes.error);
  }
  if (presetsRes.error) {
    console.warn('[open-day] presets query warning:', presetsRes.error.message || presetsRes.error);
  }
  if (devicesRes.error) {
    console.warn('[open-day] devices query warning:', devicesRes.error.message || devicesRes.error);
  }
  if (promosRes.error) {
    console.warn('[open-day] promotions query warning:', promosRes.error.message || promosRes.error);
  }
  if (clockRes.error) {
    console.warn('[open-day] time clock query warning:', clockRes.error.message || clockRes.error);
  }
  if (lastCloseRes.error) {
    console.warn('[open-day] day closes query warning:', lastCloseRes.error.message || lastCloseRes.error);
  }

  const settingsRow = settingsRes.error ? null : settingsRes.data;
  const lastOpenDay = extractLastOpenDay(settingsRow);
  const roomStatus = resolveRoomStatus(settingsRow);
  const roomOpen = roomStatus === 'open';
  const alreadyOpenedToday = Boolean(
    lastOpenDay?.business_date && String(lastOpenDay.business_date) === String(businessDate)
  );

  // Active presets (safe fallback [])
  const activePresets = presetsRes.error
    ? []
    : (presetsRes.data || []).map(normalizePreset).filter(Boolean);

  // Fleet devices health
  const rawDevices = devicesRes.error ? [] : (devicesRes.data || []);
  const nowMs = now.getTime();
  const devices = rawDevices.map((d) => {
    const hbMs = d.last_heartbeat ? new Date(d.last_heartbeat).getTime() : NaN;
    const online = Boolean(
      d.is_online && Number.isFinite(hbMs) && (nowMs - hbMs) < DEVICE_ONLINE_WINDOW_MS
    );
    return {
      device_id: d.device_id,
      device_name: d.device_name || 'Display Device',
      device_type: d.device_type || 'tablet',
      display_mode: d.display_mode || 'standard',
      is_online: online,
      last_heartbeat: d.last_heartbeat || null,
    };
  });
  const devicesTotal = devices.length;
  const devicesOnline = devices.filter((d) => d.is_online).length;

  // Active promotions filtered to today's business date window
  const rawPromos = promosRes.error ? [] : (promosRes.data || []);
  const activePromotions = rawPromos
    .filter((p) => {
      if (p.is_active === false) return false;
      if (p.start_date && String(p.start_date).slice(0, 10) > businessDate) return false;
      if (p.end_date && String(p.end_date).slice(0, 10) < businessDate) return false;
      return true;
    })
    .map((p) => ({
      id: p.id,
      name: p.name || 'Active Promotion',
      promotion_type: p.promotion_type || 'promotion',
      prize_value: p.prize_value ?? null,
      prize_description: p.prize_description || '',
    }));

  // Jackpot pools snapshot from extended venue settings
  const jackpotPools =
    settingsRow?.desk_customization?.tc_config?.jackpot_pools &&
    typeof settingsRow.desk_customization.tc_config.jackpot_pools === 'object'
      ? settingsRow.desk_customization.tc_config.jackpot_pools
      : null;

  // Clocked-in staff with names
  const openClocks = clockRes.error ? [] : (clockRes.data || []).filter((c) => !isForgottenShift(c));
  let staffMap = {};
  if (openClocks.length > 0) {
    const staffIds = [...new Set(openClocks.map((c) => c.staff_id).filter(Boolean))];
    if (staffIds.length > 0) {
      const { data: staffRows, error: staffErr } = await supabase
        .from('commander_staff')
        .select('id, display_name, role')
        .in('id', staffIds)
        .limit(100);
      if (staffErr) {
        console.warn('[open-day] staff lookup warning:', staffErr.message || staffErr);
      } else if (Array.isArray(staffRows)) {
        staffMap = Object.fromEntries(staffRows.map((s) => [s.id, s]));
      }
    }
  }
  const clockedInStaff = openClocks.map((c) => ({
    id: c.id,
    staff_id: c.staff_id,
    clock_in: c.clock_in,
    staff_name: staffMap[c.staff_id]?.display_name || 'Staff Member',
    staff_role: staffMap[c.staff_id]?.role || 'staff',
  }));

  // Opening bank status
  const lastClose =
    !lastCloseRes.error && Array.isArray(lastCloseRes.data) && lastCloseRes.data.length > 0
      ? lastCloseRes.data[0]
      : null;
  const recordedAmount =
    alreadyOpenedToday && Number.isFinite(Number(lastOpenDay?.opening_bank))
      ? roundMoney(lastOpenDay.opening_bank)
      : null;
  const priorBankCandidate =
    lastClose?.ending_bank ??
    lastClose?.closing_cash ??
    lastClose?.opening_bank ??
    lastOpenDay?.opening_bank ??
    null;
  const suggestedAmount =
    priorBankCandidate !== null && Number.isFinite(Number(priorBankCandidate))
      ? roundMoney(priorBankCandidate)
      : null;

  const openingBankStatus = {
    recorded: recordedAmount !== null,
    amount: recordedAmount,
    suggested_amount: suggestedAmount,
    previous_close_date: lastClose?.close_date || null,
    status: recordedAmount !== null ? 'recorded' : 'pending',
  };

  const seesMoney = OPEN_DAY_MONEY_ROLES.includes(String(staff.role || '').toLowerCase());
  const visibleLastOpenDay = seesMoney || !lastOpenDay
    ? lastOpenDay
    : (({ opening_bank: _bank, ...rest }) => rest)(lastOpenDay);
  const visibleBankStatus = seesMoney
    ? openingBankStatus
    : { ...openingBankStatus, amount: null, suggested_amount: null };

  return res.status(200).json({
    success: true,
    data: {
      venue_id: venueId,
      business_date: businessDate,
      time_zone: timeZone,
      room_open: roomOpen,
      room_status: roomStatus,
      already_opened_today: alreadyOpenedToday,
      last_open_day: visibleLastOpenDay,
      opening_bank_status: visibleBankStatus,
      active_presets: activePresets,
      devices_online: devicesOnline,
      devices_total: devicesTotal,
      devices,
      active_promotions_count: activePromotions.length,
      active_promotions: activePromotions,
      jackpot_pools: seesMoney ? jackpotPools : null,
      clocked_in_staff_count: clockedInStaff.length,
      clocked_in_staff: clockedInStaff,
    },
  });
}

async function handlePost(req, res, staff) {
  const staffRole = String(staff.role || '').toLowerCase();
  if (!OPEN_ROOM_ROLES.includes(staffRole)) {
    return res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Floor Or Manager Role Required To Open Room' },
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const venueId = body.venue_id !== undefined && body.venue_id !== ''
    ? body.venue_id
    : staff.venue_id;

  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Open Day')) return;

  const rawBank = body.opening_bank;
  if (rawBank === undefined || rawBank === null || rawBank === '') {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_INPUT', message: 'Opening Cage Bank Amount Required' },
    });
  }
  const parsedBank = Number(rawBank);
  if (!Number.isFinite(parsedBank) || parsedBank < 0 || parsedBank > MAX_OPENING_BANK) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_INPUT', message: 'Opening Bank Must Be A Valid Non-Negative Amount' },
    });
  }
  const openingBank = roundMoney(parsedBank);
  const presetId = body.preset_id ? String(body.preset_id).trim() : null;
  const verifiedDevices = Boolean(body.verified_devices);
  const verifiedPromos = Boolean(body.verified_promos);
  const verifiedStaff = Boolean(body.verified_staff);
  const cleanNotes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 1000) : '';

  const supabase = getSupabase();
  const now = new Date();
  const openedAt = now.toISOString();
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const businessDate = businessDateKey(now, timeZone, rolloverHour);
  const staffId = staff.id || staff.user_id || staff.linked_user_id || null;
  const staffName = staff.display_name || staff.name || 'Floor Manager';

  // Verify selection without creating any games before opening is committed.
  let presetApplied = null;
  let selectedPreset = null;
  if (presetId) {
    const { data, error } = await supabase.from('commander_room_presets')
      .select('*').eq('id', presetId).eq('venue_id', venueId).maybeSingle();
    if (error) throw error;
    if (!data) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Selected Room Preset Not Found' },
      });
    }
    selectedPreset = data;
  }

  const openDayRecord = {
    operation_id: randomUUID(),
    opened_at: openedAt,
    business_date: businessDate,
    opening_bank: openingBank,
    preset_id: presetId,
    preset_name: selectedPreset?.name || null,
    verified_devices: verifiedDevices,
    verified_promos: verifiedPromos,
    verified_staff: verifiedStaff,
    notes: cleanNotes,
    opened_by: staffId,
    opened_by_name: staffName,
  };

  // Both desk keys and the flag commit under the existing desk owner's row
  // lock in one transaction. A failure cannot leave a partially opened room.
  let savedOpening;
  let openingError;
  try {
    ({ data: savedOpening, error: openingError } = await supabase.rpc('fn_commander_open_day', {
      p_venue_id: venueId, p_opening_record: openDayRecord, p_updated_by: staffId,
    }));
  } catch (error) {
    openingError = error;
  }
  if (openingError || savedOpening?.ok !== true) {
    // A returned SQL rejection rolls back the transaction. A transport failure
    // can instead be a lost post-commit reply, so never infer rollback from it.
    if (OPENING_ROLLBACK_CODES.has(String(openingError?.code || ''))) {
      console.warn('[open-day] opening transaction rolled back:', openingError.message);
      return res.status(500).json({ success: false,
        error: { code: 'SETTINGS_UPDATE_FAILED', outcome: 'rolled_back', message: 'Failed To Update Room Open Status' } });
    }
    let confirmed = false;
    try {
      const { data: current, error: readError } = await supabase.from('commander_venue_settings')
        .select('room_open, desk_customization').eq('venue_id', venueId).maybeSingle();
      const record = current?.desk_customization?.tc_config?.last_open_day;
      confirmed = !readError && current?.room_open === true && Boolean(record)
        && Object.entries(openDayRecord).every(([key, value]) => record[key] === value);
      if (readError) console.warn('[open-day] opening readback unavailable:', readError.message);
    } catch (error) {
      console.warn('[open-day] opening readback unavailable:', error?.message || error);
    }
    if (!confirmed) {
      console.warn('[open-day] opening outcome unconfirmed:', openingError?.message || savedOpening?.reason || 'Reply Not Confirmed');
      return res.status(503).json({ success: false,
        error: { code: 'OPEN_DAY_OUTCOME_UNCONFIRMED', outcome: 'unconfirmed',
          message: 'Opening Result Could Not Be Confirmed. Refresh Room State Before Trying Again.' } });
    }
    console.warn('[open-day] lost opening reply confirmed by authoritative readback');
  }

  // Opening is committed. Existing preset operations report partial results as
  // warnings; a transport error must not falsely report that the room stayed
  // closed or invite an automatic repeat of already-created games.
  if (selectedPreset) {
    try {
      presetApplied = (await applySelectedPreset(supabase, venueId, selectedPreset, timeZone, staffName)).presetApplied || null;
    } catch (error) {
      console.warn('[open-day] preset launch could not be confirmed:', error?.message || error);
      presetApplied = { id: presetId, name: selectedPreset.name, unconfirmed: true,
        warnings: ['Room Opened. Preset Launch Could Not Be Confirmed. Check Tables And Events Before Launching It Again.'] };
    }
  }

  try {
    await logAction(
      { action: 'open_day', category: 'settings' },
      {
        venueId,
        staffId,
        actorType: 'staff',
        targetType: 'commander_venue_settings',
        targetId: String(venueId),
        targetName: `Open Day ${businessDate}`,
        metadata: {
          opened_at: openedAt,
          business_date: businessDate,
          opening_bank: openingBank,
          preset_id: presetApplied ? presetApplied.id : presetId,
          preset_applied: presetApplied,
          verified_devices: verifiedDevices,
          verified_promos: verifiedPromos,
          verified_staff: verifiedStaff,
          notes: cleanNotes,
        },
        req,
      }
    );
  } catch (auditErr) {
    console.warn('[open-day] audit log warning:', auditErr?.message || auditErr);
  }

  const summary = {
    room_open: true,
    room_status: 'open',
    opening_bank: openingBank,
    verified_devices: verifiedDevices,
    verified_promos: verifiedPromos,
    verified_staff: verifiedStaff,
    notes: cleanNotes,
    games_opened: presetApplied?.unconfirmed ? null : presetApplied ? presetApplied.games_opened : 0,
    preset_application_unconfirmed: presetApplied?.unconfirmed === true,
    promotions_activated: presetApplied ? presetApplied.promotions_activated : 0,
    tournaments_created: presetApplied ? presetApplied.tournaments_created : 0,
    warnings: presetApplied ? presetApplied.warnings : [],
  };

  return res.status(200).json({
    success: true,
    data: {
      opened_at: openedAt,
      business_date: businessDate,
      opening_bank: openingBank,
      preset_applied: presetApplied,
      summary,
    },
  });
}

// Auth: GET requires authenticated staff (guardStaff); POST requires write staff (guardWriteStaff) + floor/manager role.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;
      return await handleGet(req, res, staff);
    }

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const staff = await guardWriteStaff(req, res);
      if (!staff || staff === true) return;
      return await handlePost(req, res, staff);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[open-day] API Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
