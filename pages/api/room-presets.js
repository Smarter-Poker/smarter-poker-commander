/**
 * Daily Presets API (formerly Room Presets)
 * GET    /api/commander/room-presets - List presets for venue (owner, manager, dualrate, floor)
 * POST   /api/commander/room-presets - Create new preset (owner, manager)
 * PUT    /api/commander/room-presets?id=X - Update preset (owner, manager)
 * DELETE /api/commander/room-presets?id=X - Delete preset (owner, manager)
 * POST   /api/commander/room-presets?id=X&action=apply - Apply preset (owner, manager, dualrate, floor)
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { recordStaffAction } from '../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDateKey, zonedTimeToDate } from '../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../src/lib/commander/venueTimeZone';
import { noteWrite } from '../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { hasRecordedRoomOpening, OPEN_DAY_REQUIRED } from '../../src/lib/commander/roomOpening';
import { withScheduledBreaks } from '../../src/lib/commander/structureValidation';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('room-presets');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const READ_AND_APPLY_ROLES = ['owner', 'manager', 'dualrate', 'floor'];
const MANAGE_ROLES = ['owner', 'manager'];

/**
 * Normalize game type to canonical lowercase code (e.g. 'NLH' -> 'nlh', 'Pot Limit Omaha' -> 'plo').
 */
export function normalizeGameType(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'nlh';
  if (s === 'no limit hold\'em' || s === 'no-limit hold\'em' || s === 'no limit holdem' || s === 'holdem' || s === 'nlhe') return 'nlh';
  if (s === 'pot limit omaha' || s === 'pot-limit omaha' || s === 'omaha') return 'plo';
  if (s === 'plo hi-lo' || s === 'plo8' || s === 'omaha hi-lo' || s === 'o8') return 'plo8';
  if (s === 'limit hold\'em' || s === 'limit holdem' || s === 'lhe') return 'limit';
  if (s === 'big o' || s === 'bigo') return 'big_o';
  if (s === 'mixed game' || s === 'mixed') return 'mixed';
  if (s === 'stud' || s === '7 card stud') return 'stud';
  return s.replace(/\s+/g, '_');
}

function normalizePreset(row) {
  if (!row) return null;
  const config = row.tables || {};
  const isNewFormat =
    Array.isArray(config?.tables) ||
    Array.isArray(config?.promotions) ||
    Array.isArray(config?.tournaments);
  return {
    ...row,
    tables: isNewFormat ? (config.tables || []) : (Array.isArray(config) ? config : []),
    promotions: isNewFormat ? (config.promotions || []) : [],
    tournaments: isNewFormat ? (config.tournaments || []) : [],
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // RP-P0-1: Use guardStaff at top so floor & dualrate can GET and Apply (matching roleAccess.js)
    const _g = await guardStaff(req, res);
    if (!_g) return;

    try {
      let venueId = _g.venue_id;
      if (!venueId) {
        return res.status(403).json({ success: false, error: 'Could Not Determine Venue' });
      }

      if (req.query.venue_id !== undefined && req.query.venue_id !== '') {
        if (denyCrossVenue(res, _g, { venue_id: req.query.venue_id }, 'Venue')) return;
      }

      const staffRole = String(_g.role || '').toLowerCase();
      const staffName = _g.display_name || _g.name || 'Staff';
      const staffUserId = _g.user_id || _g.linked_user_id || _g.id || null;

      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method)) {
        res.setHeader('Allow', 'GET, POST, PUT, DELETE');
        return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // GET - List all presets (owner, manager, dualrate, floor)
      if (req.method === 'GET') {
        if (!READ_AND_APPLY_ROLES.includes(staffRole)) {
          return res.status(403).json({ success: false, error: 'Floor Or Manager Access Required' });
        }

        const { data, error } = await getSupabase()
          .from('commander_room_presets')
          .select('*')
          .eq('venue_id', venueId)
          .order('name', { ascending: true })
          .limit(100);

        if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
        return res.status(200).json({ success: true, data: (data || []).map(normalizePreset) });
      }

      // POST - Apply or Create
      if (req.method === 'POST') {
        // ═══════════════════════════════════════════════════════════════
        // APPLY PRESET - Opens tables, activates promotions, creates tournaments
        // ═══════════════════════════════════════════════════════════════
        if (req.query.action === 'apply' && req.query.id) {
          if (!READ_AND_APPLY_ROLES.includes(staffRole)) {
            return res.status(403).json({ success: false, error: 'Floor Or Manager Access Required' });
          }

          const supabase = getSupabase();
          const { data: rawPreset, error: fetchErr } = await supabase
            .from('commander_room_presets')
            .select('*')
            .eq('id', req.query.id)
            .eq('venue_id', venueId)
            .maybeSingle();

          if (fetchErr || !rawPreset) {
            return res.status(404).json({ success: false, error: 'Preset Not Found' });
          }

          const preset = normalizePreset(rawPreset);
          // Launching a preset must not bypass the opening-bank record or
          // undo an explicit close. Open Day already supports a chosen preset.
          if (preset.tables.length > 0 || preset.tournaments.length > 0) {
            const { data: room, error: roomError } = await supabase
              .from('commander_venue_settings').select('room_open, desk_customization')
              .eq('venue_id', venueId).maybeSingle();
            if (roomError) return res.status(500).json({ success: false, error: 'Failed To Load Room Opening' });
            if (room?.room_open !== true || !hasRecordedRoomOpening(room)) {
              return res.status(409).json(OPEN_DAY_REQUIRED);
            }
          }
          const results = {
            tables_requested: 0,
            games_opened: 0,
            tables_skipped: 0,
            opened_tables: [],
            conflicts: [],
            promotions_activated: 0,
            tournaments_created: 0,
            warnings: [],
          };

          // ── 1. OPEN TABLES (supports physical table_numbers mapping + auto-assign fallback) ──
          const tableConfigs = preset.tables || [];
          if (tableConfigs.length > 0) {
            const { data: allVenueTables, error: tblFetchErr } = await supabase
              .from('commander_tables')
              .select('id, table_number, status, mode, game_type, stakes')
              .eq('venue_id', venueId)
              .order('table_number', { ascending: true })
              .limit(200);

            if (tblFetchErr) {
              return res.status(500).json({ success: false, error: 'Failed To Load Venue Tables' });
            }

            const tableByNumber = new Map();
            const availableQueue = [];
            for (const t of (allVenueTables || [])) {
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

            for (const config of tableConfigs) {
              const pinnedNumbers = Array.isArray(config.table_numbers)
                ? config.table_numbers.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
                : [];
              const targetCount = pinnedNumbers.length > 0
                ? pinnedNumbers.length
                : Math.max(1, parseInt(config.count, 10) || 1);
              results.tables_requested += targetCount;

              const canonicalGameType = normalizeGameType(config.short_code || config.game_type || config.game_type_name || 'nlh');
              const stakesStr = config.stakes || '';

              const tablesToOpen = [];
              if (pinnedNumbers.length > 0) {
                for (const num of pinnedNumbers) {
                  const found = tableByNumber.get(num);
                  if (!found) {
                    results.conflicts.push({ table_number: num, reason: 'Table Does Not Exist' });
                    results.tables_skipped++;
                  } else if (found.status !== 'available' || claimedIds.has(found.id)) {
                    results.conflicts.push({
                      table_number: num,
                      reason: `Table ${num} Is Already ${found.status === 'in_use' ? 'In Use' : found.status}`,
                    });
                    results.tables_skipped++;
                  } else {
                    claimedIds.add(found.id);
                    tablesToOpen.push(found);
                  }
                }
              } else {
                for (let i = 0; i < targetCount; i++) {
                  const nextAvail = claimNextAvailable();
                  if (!nextAvail) {
                    results.tables_skipped++;
                    break;
                  }
                  tablesToOpen.push(nextAvail);
                }
              }

              for (const table of tablesToOpen) {
                // Atomic table claim: require status === 'available' in SQL so two
                // concurrent preset applies (or manual game opens) can never double-book
                // the same physical table or leave an orphaned commander_games row.
                const { data: claimedTable, error: claimErr } = await supabase
                  .from('commander_tables')
                  .update({
                    status: 'in_use',
                    mode: 'cash',
                    game_type: canonicalGameType,
                    stakes: stakesStr,
                  })
                  .eq('id', table.id)
                  .eq('venue_id', venueId)
                  .eq('status', 'available')
                  .select('id')
                  .maybeSingle();

                if (claimErr) {
                  results.warnings.push(`Failed To Claim Table ${table.table_number}`);
                  results.tables_skipped++;
                  continue;
                }
                if (!claimedTable?.id) {
                  results.conflicts.push({
                    table_number: table.table_number,
                    reason: `Table ${table.table_number} Was Claimed Concurrently`,
                  });
                  results.tables_skipped++;
                  continue;
                }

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
                  noteWrite(await supabase
                    .from('commander_tables')
                    .update({
                      status: 'available',
                      mode: null,
                      current_game_id: null,
                      game_type: null,
                      stakes: null,
                    })
                    .eq('id', table.id)
                    .eq('venue_id', venueId)
                    .eq('status', 'in_use')
                    .is('current_game_id', null), 'room-presets:commander_tables.rollback');
                  results.warnings.push(`Failed To Open Game On Table ${table.table_number}`);
                  results.tables_skipped++;
                  continue;
                }

                const { error: tblUpdateErr } = await supabase
                  .from('commander_tables')
                  .update({
                    current_game_id: createdGame.id,
                  })
                  .eq('id', table.id)
                  .eq('venue_id', venueId);

                if (tblUpdateErr) {
                  results.warnings.push(`Game Created But Failed To Update Table ${table.table_number}`);
                  continue;
                }

                results.games_opened++;
                results.opened_tables.push({
                  table_id: table.id,
                  table_number: table.table_number,
                  game_id: createdGame.id,
                  game_type: canonicalGameType,
                  stakes: stakesStr,
                });
              }
            }

            if (results.tables_requested > 0 && results.games_opened === 0) {
              results.warnings.push('No Available Tables Were Found To Open For This Preset');
            } else if (results.games_opened < results.tables_requested) {
              results.warnings.push(
                `Opened ${results.games_opened} Of ${results.tables_requested} Requested Tables (${results.tables_skipped} Unavailable Or Occupied)`
              );
            }
          }

          // ── 2. ACTIVATE PROMOTIONS (count actual rows updated) ──
          const promotionIds = preset.promotions || [];
          if (promotionIds.length > 0) {
            const { data: updatedPromos, error: promoErr } = await supabase
              .from('commander_promotions')
              .update({ is_active: true, status: 'active' })
              .in('id', promotionIds)
              .eq('venue_id', venueId)
              .select('id');

            if (promoErr) {
              results.warnings.push('Some Promotions Could Not Be Activated');
            } else {
              results.promotions_activated = (updatedPromos || []).length;
            }
          }

          // ── 3. CREATE TOURNAMENT INSTANCES (venue business context via businessDateKey + zonedTimeToDate) ──
          const tournamentTemplates = preset.tournaments || [];
          if (tournamentTemplates.length > 0) {
            const { timeZone: venueTz, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
            const now = new Date();
            const todayKey = businessDateKey(now, venueTz, rolloverHour);

            for (const tmpl of tournamentTemplates) {
              let scheduledStart;
              if (tmpl.start_time && /^\d{1,2}:\d{2}/.test(String(tmpl.start_time))) {
                const [h, m] = String(tmpl.start_time).split(':').map(Number);
                scheduledStart = zonedTimeToDate(todayKey, venueTz, h, m) || new Date(now.getTime() + 3600000);
              } else if (tmpl.start_time_offset_minutes) {
                scheduledStart = new Date(now.getTime() + Number(tmpl.start_time_offset_minutes) * 60000);
              } else {
                scheduledStart = new Date(now.getTime() + 3600000);
              }

              const { error: tErr } = await supabase.from('commander_tournaments').insert({
                venue_id: venueId,
                name: tmpl.name || 'Daily Tournament',
                description: tmpl.description || null,
                tournament_type: tmpl.tournament_type || 'freezeout',
                buyin_amount: tmpl.buyin_amount || 0,
                buyin_fee: tmpl.buyin_fee || 0,
                starting_chips: tmpl.starting_chips || 10000,
                scheduled_start: scheduledStart.toISOString(),
                registration_opens: now.toISOString(),
                late_registration_levels: tmpl.late_registration_levels || 6,
                max_entries: tmpl.max_entries || null,
                guaranteed_pool: tmpl.guaranteed_pool || 0,
                blind_structure: withScheduledBreaks(tmpl.blind_structure),
                break_schedule: tmpl.break_schedule || [],
                payout_structure: tmpl.payout_structure || [],
                allows_rebuys: tmpl.allows_rebuys || false,
                rebuy_amount: tmpl.rebuy_amount || null,
                rebuy_chips: tmpl.rebuy_chips || null,
                max_rebuys: tmpl.max_rebuys || null,
                allows_addon: tmpl.allows_addon || false,
                addon_amount: tmpl.addon_amount || null,
                addon_chips: tmpl.addon_chips || null,
                bounty_amount: tmpl.bounty_amount || null,
                broadcast_to_smarter: tmpl.broadcast_to_smarter !== false,
                status: 'scheduled',
                settings: tmpl.settings || {},
              });

              if (tErr) {
                results.warnings.push(`Failed To Create Tournament "${tmpl.name || 'Daily Tournament'}"`);
              } else {
                results.tournaments_created++;
              }
            }
          }

          // Update last_applied_at
          noteWrite(await supabase
            .from('commander_room_presets')
            .update({ last_applied_at: new Date().toISOString() })
            .eq('id', preset.id)
            .eq('venue_id', venueId), 'room-presets:commander_room_presets.update');

          // Log it (non-fatal)
          try {
            noteWrite(await supabase.from('commander_system_log').insert({
              venue_id: venueId,
              action: 'daily_preset_applied',
              details: {
                preset_id: preset.id,
                preset_name: preset.name,
                ...results,
              },
              performed_by: staffUserId,
              performed_by_name: staffName,
            }), 'room-presets:commander_system_log.insert');
          } catch (logErr) {
            console.warn('[room-presets] system log warning:', logErr?.message || logErr);
          }

          await recordStaffAction({
            staff: _g, req, category: 'room_preset', action: 'apply',
            targetType: 'commander_room_presets', targetId: preset.id, targetName: preset.name,
            changes: results, message: `Room Preset Applied: ${preset.name}`,
          });

          return res.status(200).json({
            success: true,
            data: { preset_name: preset.name, ...results },
          });
        }

        // ═══════════════════════════════════════════════════════════════
        // CREATE NEW PRESET (owner / manager only)
        // ═══════════════════════════════════════════════════════════════
        if (!MANAGE_ROLES.includes(staffRole)) {
          return res.status(403).json({ success: false, error: 'Manager Access Required' });
        }

        const {
          name,
          description,
          tables: tableConfigs,
          promotions,
          tournaments,
          is_default,
          start_time,
          day_of_week,
        } = req.body || {};

        if (!String(name || '').trim()) {
          return res.status(400).json({ success: false, error: 'Preset Name Required' });
        }

        const tablesJsonb = {
          tables: Array.isArray(tableConfigs) ? tableConfigs : [],
          promotions: Array.isArray(promotions) ? promotions : [],
          tournaments: Array.isArray(tournaments) ? tournaments : [],
        };

        const hasSchedule = Boolean(start_time && Array.isArray(day_of_week) && day_of_week.length > 0);

        const { data, error } = await getSupabase()
          .from('commander_room_presets')
          .insert({
            venue_id: venueId,
            name: String(name).trim(),
            description: description ? String(description).trim() : null,
            tables: tablesJsonb,
            is_default: Boolean(is_default),
            auto_apply_schedule: hasSchedule ? { start_time, day_of_week } : null,
            created_by: staffUserId,
          })
          .select()
          .maybeSingle();

        if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
        await recordStaffAction({
          staff: _g, req, category: 'room_preset', action: 'create',
          targetType: 'commander_room_presets', targetId: data?.id, targetName: data?.name,
          changes: { name: data?.name }, message: `Room Preset Created: ${data?.name || ''}`.trim(),
        });
        return res.status(201).json({ success: true, data: normalizePreset(data) });
      }

      // PUT - Update preset (owner / manager only)
      if (req.method === 'PUT') {
        if (!MANAGE_ROLES.includes(staffRole)) {
          return res.status(403).json({ success: false, error: 'Manager Access Required' });
        }

        const id = req.query.id;
        if (!id) return res.status(400).json({ success: false, error: 'Preset ID Required' });

        const updates = {};
        if (req.body?.name !== undefined) updates.name = String(req.body.name).trim();
        if (req.body?.description !== undefined) updates.description = req.body.description ? String(req.body.description).trim() : null;
        if (req.body?.is_default !== undefined) updates.is_default = Boolean(req.body.is_default);

        if (req.body?.tables !== undefined || req.body?.promotions !== undefined || req.body?.tournaments !== undefined) {
          updates.tables = {
            tables: Array.isArray(req.body.tables) ? req.body.tables : [],
            promotions: Array.isArray(req.body.promotions) ? req.body.promotions : [],
            tournaments: Array.isArray(req.body.tournaments) ? req.body.tournaments : [],
          };
        }

        if (req.body?.start_time !== undefined || req.body?.day_of_week !== undefined) {
          const st = req.body.start_time || null;
          const dow = Array.isArray(req.body.day_of_week) && req.body.day_of_week.length > 0 ? req.body.day_of_week : null;
          updates.auto_apply_schedule = (st && dow) ? { start_time: st, day_of_week: dow } : null;
        }

        const { data, error } = await getSupabase()
          .from('commander_room_presets')
          .update(updates)
          .eq('id', id)
          .eq('venue_id', venueId)
          .select()
          .maybeSingle();

        if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
        if (!data) return res.status(404).json({ success: false, error: 'Preset Not Found' });
        await recordStaffAction({
          staff: _g, req, category: 'room_preset', action: 'update',
          targetType: 'commander_room_presets', targetId: id, targetName: data.name,
          changes: Object.keys(updates), message: `Room Preset Updated: ${data.name}`,
        });
        return res.status(200).json({ success: true, data: normalizePreset(data) });
      }

      // DELETE - Remove preset (owner / manager only)
      if (req.method === 'DELETE') {
        if (!MANAGE_ROLES.includes(staffRole)) {
          return res.status(403).json({ success: false, error: 'Manager Access Required' });
        }

        const id = req.query.id;
        if (!id) return res.status(400).json({ success: false, error: 'Preset ID Required' });

        const { error } = await getSupabase()
          .from('commander_room_presets')
          .delete()
          .eq('id', id)
          .eq('venue_id', venueId);

        if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
        await recordStaffAction({
          staff: _g, req, category: 'room_preset', action: 'delete',
          targetType: 'commander_room_presets', targetId: id, targetName: 'Room Preset',
          changes: { deleted: true }, message: 'Room Preset Deleted',
        });
        return res.status(200).json({ success: true });
      }
    } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
      console.error('[room-presets] Daily presets API error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
