import { prizePoolCounts, tournamentEntryTotal } from '../../../src/lib/commander/prizePoolCounts';
import { withChipsIssued } from '../../../src/lib/commander/chipsIssued';
import { COMPLETED_WINDOW_MS } from '../../../src/lib/commander/tournamentManager';
import { filterBatchQuery } from '../../../src/lib/commander/testDataFilter';
/**
 * Tournament CRUD API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 3
 * GET /api/commander/tournaments - List tournaments
 * POST /api/commander/tournaments - Create tournament
 */
import { createHash, randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { captureException } from '../../../src/lib/commander/errorMonitoring';
import { guardStaff, guardWriteStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue, isSameVenue } from '../../../src/lib/commander/venueScope';
import { collectedPrizePool, effectivePrizePool } from './[id]/payout';
import { denyNonDirector } from '../../../src/lib/commander/tournamentRoles';
import { logAction } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { structureRejection, normalizeStructure } from '../../../src/lib/commander/structureValidation';
import {
  computePayoutPreset,
  summarizeFestivalSeries,
  detectFestivalTableCapacityConflicts,
  generateSandboxTrainingDrillFixture,
} from '../../../src/lib/commander/tournamentAnalytics';
import { tournamentShotClockSettingsPatch } from '../../../src/lib/commander/tournamentShotClock';
// One copy of the payload shape rules. This file and its twin each carried a
// byte-identical private version, imported by nothing and free to drift - so a
// rule tightened on create would simply not apply on update.
import { validateTournamentPayload } from '../../../src/lib/commander/tournamentPayload';
import { isDateKey, businessDayRange } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { weeklyOccurrences, skipDateSet, localDateKey } from '../../../src/lib/commander/weeklySchedule';
import { loadVenueSettings } from '../../../src/lib/commander/venueSettings';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import {
  isPublicTournamentRow,
  isClubJaqkSampleVenueId,
  stripTournamentInternalFields,
  liveFreshCutoffIso,
} from '../../../src/lib/commander/publicVisibility';
import {
  buildTournamentSeriesIcsFeed,
  buildClubScheduleEmbedSnippet,
} from '../../../src/lib/commander/tournamentOperationsWave6';
import {
  buildRollingSngSatellitePlan,
} from '../../../src/lib/commander/tournamentOperationsWave7';
import {
  cloneTournamentSeriesWithOffset,
} from '../../../src/lib/commander/tournamentOperationsWave8';
import {
  loadVenueJurisdictionSettings,
  evaluateJurisdictionGameCompliance,
} from '../../../src/lib/commander/jurisdictionCompliance';

/**
 * A tournament still marked scheduled or registration more than this long
 * after its scheduled start never ran: the status was simply left behind.
 */
export const STALE_SCHEDULE_MS = 24 * 60 * 60 * 1000;
const STALE_SCHEDULE_STATUSES = ['scheduled', 'registration'];
const LIVE_STATUSES = ['running', 'paused', 'break', 'final_table', 'hand_for_hand'];

/**
 * Read-only flag for staff list rows. True when the status is scheduled or
 * registration and scheduled_start is more than 24 hours in the past. Nothing
 * is written: the row keeps its status, the caller decides to flag or hide it.
 */
export function isStaleSchedule(row, nowMs = Date.now()) {
  if (!row || !STALE_SCHEDULE_STATUSES.includes(row.status)) return false;
  const start = Date.parse(row.scheduled_start);
  return Number.isFinite(start) && start < nowMs - STALE_SCHEDULE_MS;
}

/**
 * The window a caller gets when it names no sort, status or date range.
 *
 * It used to be the first `limit` rows by scheduled_start ascending, i.e. the
 * venue's OLDEST tournaments: past 50 events every caller that then looked for
 * open or running statuses found none (the Cashier's Tournament Registration
 * dialog listed nothing to register for). The window is anchored on now:
 * running events and events starting from 24 hours ago onward, soonest first,
 * then everything else (finished, cancelled, left-behind schedules), most
 * recent first. The two reads are disjoint and together cover the venue.
 */
async function readCurrentFirstWindow(scopedQuery, limit, nowMs = Date.now(), { fetchExtraForTruncation = false } = {}) {
  const cutoff = new Date(nowMs - STALE_SCHEDULE_MS).toISOString();
  const live = LIVE_STATUSES.join(',');
  const fetchLimit = fetchExtraForTruncation ? limit + 1 : limit;
  const [current, rest] = await Promise.all([
    scopedQuery()
      .not('status', 'in', '("completed","cancelled")')
      .or(`status.in.(${live}),scheduled_start.gte.${cutoff}`)
      .order('scheduled_start', { ascending: true })
      .order('id', { ascending: true })
      .limit(fetchLimit),
    scopedQuery()
      .or(`status.in.(completed,cancelled),and(status.not.in.(${live}),or(scheduled_start.lt.${cutoff},scheduled_start.is.null))`)
      .order('scheduled_start', { ascending: false })
      .order('id', { ascending: true })
      .limit(fetchLimit),
  ]);
  if (current.error) throw current.error;
  if (rest.error) throw rest.error;
  const rawCurrent = current.data || [];
  const rawRest = rest.data || [];
  const currentRows = rawCurrent.slice(0, limit);
  const seen = new Set(currentRows.map((t) => t.id));
  const uniqueRest = rawRest.filter((t) => !seen.has(t.id));
  const restRows = uniqueRest.slice(0, Math.max(0, limit - currentRows.length));
  const rows = [...currentRows, ...restRows];
  const counted = Number.isFinite(current.count) && Number.isFinite(rest.count);
  return {
    rows,
    totalCount: counted ? current.count + rest.count : null,
    truncated: counted
      ? current.count + rest.count > rows.length
      : fetchExtraForTruncation
        ? rawCurrent.length > limit || rawRest.length > limit || currentRows.length + uniqueRest.length > rows.length
        : currentRows.length >= limit || rawRest.length >= limit,
  };
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Shared structure validation - rejects/normalizes obviously invalid tournament
// payloads before they persist. `partial` mode (update) only checks provided fields.
// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const _g = await guardWriteStaff(req, res); if (!_g) return;

    if (req.method === 'GET') {
      return listTournaments(req, res);
    }

    if (req.method === 'POST') {
      // _g is the staff object for writes, true for reads
      return createTournament(req, res, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function listTournaments(req, res) {
  try {
    const { venue_id, status, from_date, to_date, sort, limit: rawLimit = '50' } = req.query;
    const limit = Math.min(parseInt(rawLimit, 10) || 50, 500);
    const wantsIcs = String(req.query.format || '').trim().toLowerCase() === 'ics';
    const wantsScheduleEmbed = String(req.query.schedule_embed || '') === '1';
    const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://commander.smarter.poker';

    const manager = req.query.view === 'manager';
    if (manager && !venue_id) {
      return res.status(400).json({ success: false, error: { code: 'VENUE_REQUIRED', message: 'Select A Venue' } });
    }

    // 2026-07-25 audit fix: the player hub needs a cross-venue list - when
    // venue_id is absent, return upcoming/active tournaments across venues
    // (public fields only) instead of a 400.
    if (!venue_id) {
      const since = liveFreshCutoffIso();
      // 2026-08-20 audit fix: 'registering' is NOT a value the
      // commander_tournaments_status_check constraint allows - the real value is
      // 'registration'. Every tournament with open registration was invisible on
      // the cross-venue player hub list.
      const { data, error, count } = await getSupabase()
        .from('commander_tournaments')
        .select(`
          id, venue_id, name, tournament_type, buyin_amount, guaranteed_pool,
          scheduled_start, status, current_entries, max_entries, settings,
          poker_venues!inner (id, name, city, state, is_active, is_suppressed, canonical_venue_id)
        `)
        .eq('poker_venues.is_active', true)
        .or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true')
        .is('settings->>test_batch', null)
        .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
        .gte('scheduled_start', since)
        .order('scheduled_start', { ascending: true })
        .limit(limit + 1);

      if (error) throw error;

      // Truncation is never silent (2026-12-17): fetching `limit + 1` rows proves
      // whether additional matching rows exist without an expensive cross-venue
      // `{ count: 'exact' }` table scan (no total is published to anonymous callers).
      const rawCross = data || [];
      const hasMoreCross = rawCross.length > limit;
      const slicedCross = hasMoreCross ? rawCross.slice(0, limit) : rawCross;
      const crossCounted = Number.isFinite(count);
      const crossReturned = crossCounted
        ? slicedCross.length
        : (hasMoreCross ? limit : Math.min(rawCross.length, Math.max(0, limit - 1)));
      const crossListMeta = {
        list_window: 'cross_venue',
        truncated: crossCounted ? count > crossReturned : crossReturned >= limit,
      };

      const crossRows = slicedCross
        .filter((t) => isPublicTournamentRow(t))
        .map((t) => stripTournamentInternalFields(t));
      if (wantsIcs) {
        const ics = buildTournamentSeriesIcsFeed({
          venueName: 'Club Commander Poker Room',
          tournaments: crossRows,
          baseUrl: publicBaseUrl,
        });
        res.setHeader('Content-Type', ics.content_type);
        res.setHeader('Content-Disposition', 'inline; filename="tournaments.ics"');
        res.setHeader('Cache-Control', 'public, max-age=300');
        return res.status(200).send(ics.ics_body);
      }

      const crossFestival = String(req.query.festival_summary || '') === '1'
        ? await buildFestivalOverlay(crossRows, null, req.query)
        : null;
      const crossEmbed = wantsScheduleEmbed
        ? { schedule_embed: buildClubScheduleEmbedSnippet({ venueId: '', baseUrl: publicBaseUrl, height: req.query.embed_height }) }
        : null;

      return res.status(200).json({
        success: true,
        data: {
          tournaments: crossRows,
          ...(crossListMeta || {}),
          ...(crossFestival || {}),
          ...(crossEmbed || {}),
        },
      });
    }

    // 2026-08-20 audit fix: guardWriteStaff returns `true` on GET, so this list
    // is PUBLIC. It nonetheless selected `*`, publishing created_by (a staff
    // uuid) and the whole settings blob (live clock state) for any venue_id an
    // anonymous caller cared to type. Only a signed staff session for THIS
    // venue gets the full rows; everyone else gets the same public field set
    // the cross-venue branch above returns. Mirrors tournaments/[id].js.
    const staffCheck = await verifyStaffSession(req);
    const isVenueStaff = !!(staffCheck && staffCheck.staff &&
      isSameVenue(staffCheck.staff, { venue_id }));

    if (isVenueStaff) {
      res.setHeader('Cache-Control', 'private, no-store');
    }

    if (manager && !isVenueStaff) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Venue Staff Session Required' } });
    }

    const PUBLIC_COLUMNS = `
        id, venue_id, name, description, tournament_type, variant,
        buyin_amount, buyin_fee, starting_chips, scheduled_start,
        registration_opens, late_registration_levels, late_reg_open,
        min_entries, max_entries, guaranteed_pool, actual_prizepool,
        paying_places, payout_structure, blind_structure, break_schedule,
        allows_rebuys, rebuy_amount, rebuy_chips, max_rebuys, rebuy_end_level,
        allows_addon, addon_amount, addon_chips, addon_at_break, bounty_amount,
        status, current_level, current_entries, players_remaining,
        total_chips_in_play, average_stack, tables_remaining,
        actual_start, ended_at, series_id, leaderboard_id,
        is_multi_day, total_days, current_day, flight_label, resume_time, parent_tournament_id,
        settings,
        poker_venues!inner (id, name, city, state, is_active, is_suppressed, canonical_venue_id)
      `;

    const sortDescending = sort === 'desc';
    const selectColumns = isVenueStaff ? `*, poker_venues (id, name, city, state)` : PUBLIC_COLUMNS;

    // No sort, status or date range named: the caller wants "the venue's
    // tournaments", which is the current ones, never the oldest history.
    const currentFirst = !manager && !sort && !status && !from_date && !to_date;

    let query = getSupabase()
      .from('commander_tournaments')
      .select(selectColumns, !manager && isVenueStaff ? { count: 'exact' } : undefined)
      .eq('venue_id', venue_id);

    // Only the staff manager walks the full schedule. A stable id cursor avoids
    // skipping tied starts and doesn't change the contract for player lists.
    const pageSize = 100;
    if (manager) {
      const { after, history } = req.query;
      if (after !== undefined && (typeof after !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(after))) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_CURSOR', message: 'Invalid Tournament Cursor' } });
      }
      if (after) query = query.gt('id', after);
      if (history !== '1') {
        const cutoff = new Date(Date.now() - COMPLETED_WINDOW_MS).toISOString();
        query = query.or('status.not.in.(completed,cancelled),and(status.eq.completed,ended_at.gte.' + cutoff + ')');
      }
      query = query.order('id', { ascending: true }).limit(pageSize + 1);
    } else {
      query = query.order('scheduled_start', { ascending: !sortDescending }).limit(isVenueStaff ? limit : limit + 1);
    }

    const isJaqkVenueScopedRead = isClubJaqkSampleVenueId(venue_id);
    if (!isVenueStaff) {
      query = query
        .eq('poker_venues.is_active', true)
        .is('settings->>test_batch', null);
      if (!isJaqkVenueScopedRead) {
        query = query.or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true');
      }
    }
    if (isVenueStaff) query = filterBatchQuery(query, 'settings->>test_batch', req.query.test_data);
    if (status && typeof status === 'string') {
      // Support comma-separated compound filters like 'upcoming,active'
      const statusParts = status.split(',').map(s => s.trim()).filter(Boolean);

      // Map shorthand labels to actual DB status arrays
      // 'registration' is the real constraint value; 'registering' never matched
      // anything, so the TD's "Upcoming" filter hid every open-registration
      // tournament. Both are listed so an older client sending the wrong raw
      // value still resolves.
      const resolveStatuses = (label) => {
        if (label === 'upcoming') return ['scheduled', 'registration'];
        if (label === 'registering') return ['registration'];
        if (label === 'active') return ['running', 'paused', 'break', 'final_table', 'hand_for_hand'];
        return [label]; // raw status value
      };

      if (status === 'current_future') {
        query = query.not('status', 'in', '("completed","cancelled")');
      } else if (status !== 'all' && statusParts.length > 0) {
        const allStatuses = [...new Set(statusParts.flatMap(resolveStatuses))];
        query = query.in('status', allStatuses);
      }
    }

    if (from_date || to_date) {
      const needsVenueTz = (from_date && isDateKey(from_date)) || (to_date && isDateKey(to_date));
      const { timeZone: tz, rolloverHour } = needsVenueTz
        ? await fetchVenueBusinessContext(getSupabase(), venue_id)
        : { timeZone: null, rolloverHour: 0 };

      if (from_date) {
        if (isDateKey(from_date)) {
          const range = businessDayRange(from_date, tz, rolloverHour);
          if (range) query = query.gte('scheduled_start', range.start);
        } else {
          query = query.gte('scheduled_start', from_date);
        }
      }

      if (to_date) {
        if (isDateKey(to_date)) {
          const range = businessDayRange(to_date, tz, rolloverHour);
          if (range) query = query.lt('scheduled_start', range.end);
        } else {
          query = query.lte('scheduled_start', to_date);
        }
      }
    }

    let rawData;
    // Truncation is never silent: every non-manager JSON response says whether
    // rows were left out (the manager view pages by next_cursor instead).
    let listMeta = null;
    let windowFallback = false;
    if (currentFirst) {
      const scopedQuery = () => {
        let scoped = getSupabase()
          .from('commander_tournaments')
          .select(selectColumns, isVenueStaff ? { count: 'exact' } : undefined)
          .eq('venue_id', venue_id);
        if (!isVenueStaff) {
          scoped = scoped
            .eq('poker_venues.is_active', true)
            .is('settings->>test_batch', null);
          if (!isJaqkVenueScopedRead) {
            scoped = scoped.or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true');
          }
        }
        if (isVenueStaff) scoped = filterBatchQuery(scoped, 'settings->>test_batch', req.query.test_data);
        return scoped;
      };
      try {
        const page = await readCurrentFirstWindow(scopedQuery, limit, Date.now(), {
          fetchExtraForTruncation: !isVenueStaff,
        });
        rawData = page.rows;
        listMeta = {
          list_window: 'current_first',
          truncated: page.truncated,
          ...(isVenueStaff ? { total_count: page.totalCount } : {}),
        };
      } catch (windowError) {
        // Kiosk, lobby and every TV read this list. If the windowed read is
        // refused, answer with the plain read below and SAY SO in the response
        // (list_window: 'plain_fallback') and the server log; never a 500 here.
        console.error('[tournaments] current-first window failed; plain list served', windowError?.code || '', windowError?.message || windowError);
        windowFallback = true;
      }
    }
    if (!currentFirst || windowFallback) {
      const { data: queryData, error, count } = await query;
      if (error) throw error;
      const rawFetched = queryData || [];
      if (!manager && !isVenueStaff) {
        const hasMore = rawFetched.length > limit;
        rawData = hasMore ? rawFetched.slice(0, limit) : rawFetched;
        const counted = Number.isFinite(count);
        listMeta = {
          list_window: windowFallback ? 'plain_fallback' : 'requested',
          truncated: counted ? count > rawData.length : hasMore,
        };
      } else {
        rawData = rawFetched;
        if (!manager) {
          const returned = rawData.length;
          const counted = Number.isFinite(count);
          listMeta = {
            list_window: windowFallback ? 'plain_fallback' : 'requested',
            truncated: counted ? count > returned : returned >= limit,
            ...(isVenueStaff ? { total_count: counted ? count : null } : {}),
          };
        }
      }
    }

    const nowMs = Date.now();
    const data = isVenueStaff
      ? (rawData || []).map((t) => ({ ...t, is_stale_schedule: isStaleSchedule(t, nowMs) }))
      : (rawData || [])
        .filter((t) => isPublicTournamentRow(t, { allowClubJaqkSampleVenue: isJaqkVenueScopedRead }))
        .map((t) => stripTournamentInternalFields(t));

    if (wantsIcs) {
      const venueRows = data || [];
      const venueName = venueRows.find((r) => r?.poker_venues?.name)?.poker_venues?.name || 'Club Commander Poker Room';
      const ics = buildTournamentSeriesIcsFeed({
        venueName,
        tournaments: venueRows,
        baseUrl: publicBaseUrl,
      });
      res.setHeader('Content-Type', ics.content_type);
      res.setHeader('Content-Disposition', 'inline; filename="tournaments.ics"');
      if (!isVenueStaff) {
        res.setHeader('Cache-Control', 'public, max-age=300');
      }
      return res.status(200).send(ics.ics_body);
    }

    const venueEmbed = wantsScheduleEmbed
      ? { schedule_embed: buildClubScheduleEmbedSnippet({ venueId: venue_id, baseUrl: publicBaseUrl, height: req.query.embed_height }) }
      : null;

    if (manager) {
      const rows = (data || []).slice(0, pageSize);
      const hydratedManagerRows = await withPrizePools(rows);
      const managerFestival = String(req.query.festival_summary || '') === '1'
        ? await buildFestivalOverlay(hydratedManagerRows, venue_id, req.query)
        : null;
      return res.status(200).json({ success: true, data: {
        tournaments: hydratedManagerRows,
        next_cursor: data?.length > pageSize ? rows[pageSize - 1].id : null,
        ...(managerFestival || {}),
        ...(venueEmbed || {}),
      } });
    }
    if (String(req.query.festival_summary || '') === '1') {
      const hydratedVenueRows = await withPrizePools(data || []);
      const venueFestival = await buildFestivalOverlay(hydratedVenueRows, venue_id, req.query);
      return res.status(200).json({
        success: true,
        data: {
          tournaments: hydratedVenueRows,
          ...(listMeta || {}),
          ...(venueFestival || {}),
          ...(venueEmbed || {}),
        },
      });
    }
    if (wantsScheduleEmbed) {
      return res.status(200).json({
        success: true,
        data: {
          tournaments: await withPrizePools(data || []),
          ...(listMeta || {}),
          ...(venueEmbed || {}),
        },
      });
    }
    return res.status(200).json({
      success: true,
      data: {
        tournaments: await withPrizePools(data || []),
        ...(listMeta || {}),
      },
    });
  } catch (error) {
    captureException(error, { action: 'list_tournaments', endpoint: '/api/commander/tournaments' });
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

/**
 * 2026-12-07 QA sweep (tester B): the list carried no prize pool, so the
 * tournaments card showed entries x buy-in (rebuys and add-ons left out) and
 * the tournament results report showed actual_prizepool, which nothing sets,
 * i.e. $0 for every event. Each row now carries prize_pool from the same
 * shared math the TD payouts screen, eliminate.js and the public page use.
 */
export function prizePoolForRow(t, rows) {
  const live = (rows || []).filter((e) => e.status !== 'cancelled' && e.status !== 'alternate');
  const counts = {
    entries: live.length,
    rebuys: live.reduce((s, e) => s + (Number(e.rebuy_count) || 0), 0),
    addons: live.filter((e) => e.addon_taken).length,
  };
  return effectivePrizePool(t, collectedPrizePool(t, counts));
}

/**
 * What the entries, rebuys and add-ons actually put in the pool, before any
 * guarantee. prize_pool is already max(collected, guarantee), so a report can
 * only see the house's overlay (prize_pool - collected_pool) with this beside
 * it: Tournament Results compared the guarantee with prize_pool and therefore
 * showed $0 of overlay for every event, including the ones the house topped up.
 */
export function collectedPoolForRow(t, rows) {
  const live = (rows || []).filter((e) => e.status !== 'cancelled' && e.status !== 'alternate');
  return collectedPrizePool(t, {
    entries: live.length,
    rebuys: live.reduce((s, e) => s + (Number(e.rebuy_count) || 0), 0),
    addons: live.filter((e) => e.addon_taken).length,
  });
}

async function withPrizePools(stored) {
  if (!Array.isArray(stored) || stored.length === 0) return stored;
  const list = await withChipsIssued(getSupabase(), stored);
  try {
    const ids = list.map((t) => t.id);
    const rows = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const { rows: chunkRows } = await readAllPages(
        () => getSupabase()
          .from('commander_tournament_entries')
          .select('id, tournament_id, status, rebuy_count, addon_taken')
          .in('tournament_id', chunk),
        { maxRows: 50000 }
      );
      rows.push(...chunkRows);
    }
    const byId = new Map();
    for (const r of rows) {
      if (!byId.has(r.tournament_id)) byId.set(r.tournament_id, []);
      byId.get(r.tournament_id).push(r);
    }
    return list.map((t) => ({
      ...t,
      total_entries: tournamentEntryTotal(prizePoolCounts(byId.get(t.id) || [])),
      prize_pool: prizePoolForRow(t, byId.get(t.id) || []),
      collected_pool: collectedPoolForRow(t, byId.get(t.id) || []),
    }));
  } catch (err) {
    console.error('[tournaments] prize pool aggregation failed', err?.message || err);
    return list;
  }
}

async function buildFestivalOverlay(tournamentsList, venueId, reqQuery) {
  const list = Array.isArray(tournamentsList) ? tournamentsList : [];
  const festivalName = reqQuery?.festival_name && String(reqQuery.festival_name).trim()
    ? String(reqQuery.festival_name).trim()
    : 'Championship Series';
  const festivalSummary = summarizeFestivalSeries(list, { festivalName });

  let totalRoomTables = 20;
  let reservedCashTables = 6;
  if (venueId) {
    try {
      const { data: venueTables, error: vtErr } = await getSupabase()
        .from('commander_tables')
        .select('id, status, mode, table_purpose')
        .eq('venue_id', venueId)
        .limit(200);
      if (vtErr) {
        console.warn('[tournaments] commander_tables capacity lookup warning:', vtErr.message || vtErr);
      } else if (Array.isArray(venueTables) && venueTables.length > 0) {
        const usable = venueTables.filter((t) => t && t.status !== 'maintenance');
        totalRoomTables = Math.max(1, usable.length);
        const explicitCash = usable.filter((t) => t.mode === 'cash' || t.table_purpose === 'cash').length;
        reservedCashTables = reqQuery?.reserved_cash_tables !== undefined
          ? Math.max(0, Number(reqQuery.reserved_cash_tables) || 0)
          : explicitCash;
      }
    } catch (vtCatchErr) {
      console.warn('[tournaments] commander_tables capacity lookup skipped:', vtCatchErr?.message || vtCatchErr);
    }
  } else if (reqQuery?.reserved_cash_tables !== undefined) {
    reservedCashTables = Math.max(0, Number(reqQuery.reserved_cash_tables) || 0);
  }
  if (reqQuery?.total_room_tables !== undefined) {
    const explicitTotal = Number(reqQuery.total_room_tables);
    if (Number.isFinite(explicitTotal) && explicitTotal >= 1) {
      totalRoomTables = Math.round(explicitTotal);
    }
  }

  const tableCapacityGuard = detectFestivalTableCapacityConflicts({
    events: list,
    totalRoomTables,
    reservedCashTables,
  });

  return {
    festival_summary: festivalSummary,
    table_capacity_guard: tableCapacityGuard,
  };
}

function isMissingIsTestDataColumnError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return (err.code === 'PGRST204' || err.code === '42703') && /is_test_data/i.test(msg);
}

async function createTournament(req, res, staff) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    // staff is already authenticated by guardWriteStaff middleware
    if (!staff || staff === true) {
      return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
    }
    // 2026-12-07 QA sweep: create was open to every staff role.
    if (denyNonDirector(res, staff)) return;

    // Wave 4.13: Sandboxed (is_test_data: true) Multi-Table Staff Training Drill Fixture
    if (req.body?.action === 'launch_sandbox_drill') {
      const drillStaff = (staff && typeof staff === 'object') ? staff : await guardStaff(req, res);
      if (!drillStaff) return;
      const drillVenueId = req.body?.venue_id ?? drillStaff.venue_id;
      if (!drillVenueId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required For Sandbox Training Drill' },
        });
      }
      if (denyCrossVenue(res, drillStaff, { venue_id: drillVenueId }, 'Tournament')) return;

      const nowIso = new Date().toISOString();
      const batchTag = `sandbox_drill_${Date.now()}`;
      const fixture = generateSandboxTrainingDrillFixture({
        venueId: drillVenueId,
        playerCount: req.body?.player_count,
        tableMax: req.body?.table_max,
        nowIso,
      });

      const defaultDrillBlinds = [
        { small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
        { small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
        { small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
        { small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
        { is_break: true, duration: 10, label: 'Color-Up & Break' },
        { small_blind: 1000, big_blind: 2000, ante: 2000, duration: 20 },
        { small_blind: 1500, big_blind: 3000, ante: 3000, duration: 20 },
        { small_blind: 2500, big_blind: 5000, ante: 5000, duration: 20 },
      ];

      const { is_test_data: _ignoreFixtureFlag, ...cleanFixtureTournament } = fixture.tournament || {};
      const drillTournamentPayload = {
        ...cleanFixtureTournament,
        venue_id: drillVenueId,
        broadcast_to_smarter: false,
        blind_structure: Array.isArray(fixture.tournament.blind_structure) && fixture.tournament.blind_structure.length > 0
          ? fixture.tournament.blind_structure
          : defaultDrillBlinds,
        created_by: drillStaff.role === 'owner' ? null : (drillStaff.id || null),
        settings: {
          ...(fixture.tournament.settings || {}),
          is_test_data: true,
          is_sandbox_drill: true,
          test_batch: batchTag,
        },
      };

      const tournInsert = await getSupabase()
        .from('commander_tournaments')
        .insert(drillTournamentPayload)
        .select()
        .maybeSingle();
      if (tournInsert.error) throw tournInsert.error;
      const createdDrillTournament = tournInsert.data;
      if (!createdDrillTournament) {
        throw new Error('Failed To Create Sandbox Drill Tournament');
      }

      const drillEntryRows = fixture.entries.map(({ is_test_data: _ignoreEntryFlag, ...e }) => ({
        ...e,
        tournament_id: createdDrillTournament.id,
        registration_method: 'app',
        metadata: {
          ...(e.metadata || {}),
          is_test_data: true,
          is_sandbox_drill: true,
          test_batch: batchTag,
        },
      }));

      const entriesInsert = await getSupabase()
        .from('commander_tournament_entries')
        .insert(drillEntryRows)
        .select();
      if (entriesInsert.error) throw entriesInsert.error;
      const createdEntries = (entriesInsert.data || []).map((e) => ({ ...e, is_test_data: true }));

      await logAction({ action: 'launch_sandbox_training_drill', category: 'tournament' }, {
        venueId: drillVenueId,
        staffId: drillStaff.id,
        targetId: createdDrillTournament.id,
        targetType: 'commander_tournaments',
        targetName: createdDrillTournament.name,
        metadata: {
          is_test_data: true,
          test_batch: batchTag,
          entries_created: createdEntries.length,
          tables_needed: fixture.tablesNeeded,
        },
        req,
      });

      return res.status(201).json({
        success: true,
        data: {
          tournament: { ...createdDrillTournament, is_test_data: true },
          entries: createdEntries,
          tables_needed: fixture.tablesNeeded,
          test_batch: batchTag,
        },
      });
    }

    // Wave 7: 1-Click Rolling Sit & Go Satellite Spawner
    if (req.body?.action === 'spawn_rolling_sng_satellite') {
      const sngVenueId = req.body?.venue_id ?? staff.venue_id;
      if (!sngVenueId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required For Rolling SNG Satellite Spawner' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: sngVenueId }, 'Tournament')) return;

      const sngPlan = buildRollingSngSatellitePlan({
        waitlist: req.body?.waitlist,
        seatsPerSng: req.body?.seats_per_sng ?? req.body?.seatsPerSng,
        buyinAmount: req.body?.buyin_amount ?? req.body?.buyinAmount,
        houseFee: req.body?.house_fee ?? req.body?.houseFee,
        targetSeatValue: req.body?.target_seat_value ?? req.body?.targetSeatValue,
        nextOpenTable: req.body?.next_open_table ?? req.body?.nextOpenTable,
        targetEventName: req.body?.target_event_name ?? req.body?.targetEventName,
      });

      await logAction({ action: 'spawn_rolling_sng_satellite', category: 'tournament' }, {
        venueId: sngVenueId,
        staffId: staff.id,
        targetId: sngPlan.sng_code,
        targetType: 'commander_tournaments',
        targetName: sngPlan.target_event_name,
        metadata: {
          sng_code: sngPlan.sng_code,
          table_number: sngPlan.table_number,
          seats_per_sng: sngPlan.seats_per_sng,
          seats_awarded: sngPlan.seats_awarded,
          ready_to_spawn: sngPlan.ready_to_spawn,
        },
        req,
      });

      return res.status(200).json({
        success: true,
        data: {
          sng_plan: sngPlan,
          seat_assignments: sngPlan.seat_assignments,
          voucher_payouts: {
            seats_awarded: sngPlan.seats_awarded,
            target_event_name: sngPlan.target_event_name,
            odd_chip_cash_payout: sngPlan.odd_chip_cash_payout,
            total_prize_pool: sngPlan.total_prize_pool,
            house_fees_total: sngPlan.house_fees_total,
          },
        },
      });
    }

    // Wave 8: One-Click Seasonal Series Cloning & Template Diff Preview
    if (req.body?.action === 'clone_series') {
      const cloneVenueId = req.body?.venue_id ?? staff.venue_id;
      if (!cloneVenueId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required For Series Cloning' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: cloneVenueId }, 'Tournament')) return;

      let sourceEvents = Array.isArray(req.body?.events) ? req.body.events : [];
      if (sourceEvents.length === 0 && (req.body?.series_id || req.body?.schedule_group_id)) {
        let srcQuery = getSupabase()
          .from('commander_tournaments')
          .select('id, name, description, tournament_type, variant, scheduled_start, buyin_amount, buyin_fee, starting_chips, late_registration_levels, min_entries, max_entries, guaranteed_pool, blind_structure, break_schedule, payout_structure, paying_places, allows_rebuys, rebuy_amount, rebuy_chips, max_rebuys, rebuy_end_level, allows_addon, addon_amount, addon_chips, addon_at_break, bounty_amount, broadcast_to_smarter, is_multi_day, total_days, flight_label, settings')
          .eq('venue_id', cloneVenueId)
          .neq('status', 'cancelled')
          .order('scheduled_start', { ascending: true })
          .limit(100);
        if (req.body.series_id) {
          srcQuery = srcQuery.eq('series_id', req.body.series_id);
        } else {
          srcQuery = srcQuery.eq('schedule_group_id', req.body.schedule_group_id);
        }
        const { data: dbEvents, error: srcErr } = await srcQuery;
        if (srcErr) throw srcErr;
        sourceEvents = dbEvents || [];
      }

      const clonePlan = cloneTournamentSeriesWithOffset(sourceEvents, {
        offset_days: req.body?.offset_days ?? req.body?.offsetDays,
        new_series_name: req.body?.new_series_name ?? req.body?.newSeriesName,
        buyin_delta: req.body?.buyin_delta ?? req.body?.buyinDelta,
      });

      const isDryRun = req.body?.dry_run === true || req.body?.preview === true;
      if (isDryRun || clonePlan.events.length === 0) {
        return res.status(200).json({
          success: true,
          data: {
            clone_plan: clonePlan,
            ...clonePlan,
            tournaments: [],
            inserted_count: 0,
            dry_run: isDryRun,
          },
        });
      }

      const cloneGroupId = req.body?.new_schedule_group_id || randomUUID();
      const rowsToInsert = clonePlan.events.map((ev, idx) => {
        const src = (sourceEvents[idx] && typeof sourceEvents[idx] === 'object') ? sourceEvents[idx] : {};
        const srcSettings = (src.settings && typeof src.settings === 'object' && !Array.isArray(src.settings))
          ? src.settings
          : {};
        return {
          venue_id: cloneVenueId,
          name: ev.name,
          ...(src.description !== undefined ? { description: src.description } : {}),
          tournament_type: src.tournament_type || 'freezeout',
          ...(src.variant !== undefined ? { variant: src.variant } : {}),
          buyin_amount: ev.cloned_buyin,
          buyin_fee: Math.max(0, Number(src.buyin_fee) || 0),
          starting_chips: Math.max(100, Number(src.starting_chips) || 20000),
          scheduled_start: ev.cloned_start,
          status: 'scheduled',
          late_registration_levels: src.late_registration_levels ?? 6,
          min_entries: src.min_entries || 2,
          ...(src.max_entries !== undefined ? { max_entries: src.max_entries } : {}),
          ...(src.guaranteed_pool !== undefined ? { guaranteed_pool: src.guaranteed_pool } : {}),
          blind_structure: Array.isArray(src.blind_structure) ? normalizeStructure(src.blind_structure) : [],
          break_schedule: Array.isArray(src.break_schedule) ? src.break_schedule : [],
          payout_structure: Array.isArray(src.payout_structure) ? src.payout_structure : [],
          ...(src.paying_places !== undefined ? { paying_places: src.paying_places } : {}),
          allows_rebuys: Boolean(src.allows_rebuys),
          ...(src.rebuy_amount !== undefined ? { rebuy_amount: src.rebuy_amount } : {}),
          ...(src.rebuy_chips !== undefined ? { rebuy_chips: src.rebuy_chips } : {}),
          ...(src.max_rebuys !== undefined ? { max_rebuys: src.max_rebuys } : {}),
          ...(src.rebuy_end_level !== undefined ? { rebuy_end_level: src.rebuy_end_level } : {}),
          allows_addon: Boolean(src.allows_addon),
          ...(src.addon_amount !== undefined ? { addon_amount: src.addon_amount } : {}),
          ...(src.addon_chips !== undefined ? { addon_chips: src.addon_chips } : {}),
          ...(src.addon_at_break !== undefined ? { addon_at_break: src.addon_at_break } : {}),
          ...(src.bounty_amount !== undefined ? { bounty_amount: src.bounty_amount } : {}),
          broadcast_to_smarter: src.broadcast_to_smarter !== false,
          schedule_group_id: cloneGroupId,
          is_multi_day: Boolean(src.is_multi_day),
          total_days: Number(src.total_days) || 1,
          current_day: 1,
          flight_label: src.flight_label || null,
          settings: {
            ...srcSettings,
            festival_name: clonePlan.new_series_name,
            cloned_from_tournament_id: src.id || null,
            immutable_structure_snapshot_hash: ev.immutable_structure_snapshot_hash,
          },
          created_by: staff.role === 'owner' ? null : (staff.id || null),
        };
      });

      const { data: insertedRows, error: cloneInsertErr } = await getSupabase()
        .from('commander_tournaments')
        .insert(rowsToInsert)
        .select();
      if (cloneInsertErr) throw cloneInsertErr;
      const inserted = Array.isArray(insertedRows) ? insertedRows : [];

      await logAction({ action: 'clone_tournament_series', category: 'tournament' }, {
        venueId: cloneVenueId,
        staffId: staff.id,
        targetId: inserted[0]?.id || cloneGroupId,
        targetType: 'commander_tournaments',
        targetName: clonePlan.new_series_name,
        metadata: {
          schedule_group_id: cloneGroupId,
          cloned_count: inserted.length,
          offset_days: clonePlan.offset_days,
        },
        req,
      });

      return res.status(201).json({
        success: true,
        data: {
          clone_plan: clonePlan,
          ...clonePlan,
          tournaments: inserted,
          inserted_count: inserted.length,
          schedule_group_id: cloneGroupId,
          dry_run: false,
        },
      });
    }

    const {
      venue_id,
      name,
      description,
      tournament_type,
      variant,
      game_variant,
      buyin_amount,
      buyin_fee,
      starting_chips,
      scheduled_start,
      registration_opens,
      late_registration_levels,
      min_entries,
      max_entries,
      guaranteed_pool,
      blind_structure,
      break_schedule,
      payout_structure,
      paying_places,
      allows_rebuys,
      rebuy_amount,
      rebuy_chips,
      max_rebuys,
      rebuy_end_level,
      allows_addon,
      addon_amount,
      addon_chips,
      addon_at_break,
      bounty_amount,
      broadcast_to_smarter,
      series_id,
      leaderboard_id,
      is_multi_day,
      total_days,
      current_day,
      day_number,
      parent_tournament_id,
      flight_label,
      resume_time,
      bag_and_tag_level,
      schedule_group_id,
      settings
    } = req.body || {};

    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Required Fields: Venue, Name, Tournament Type, Buy-In Amount, Starting Chips, And Scheduled Start' }
      });
    }

    // Fail-closed venue check BEFORE reading venue settings or creating anything.
    if (denyCrossVenue(res, staff, { venue_id }, 'Tournament')) return;

    // Allow $0 freerolls cleanly: buyin_amount >= 0, buyin_fee >= 0.
    const parsedBuyin = (buyin_amount === undefined || buyin_amount === null || buyin_amount === '') ? NaN : Number(buyin_amount);
    const parsedFee = (buyin_fee === undefined || buyin_fee === null || buyin_fee === '') ? 0 : Number(buyin_fee);
    // A missing stack or late-reg level count takes the room's Settings values
    // (Default Starting Chips, Late Registration Levels) - wave-2 QA D-8.
    const roomSettings = await loadVenueSettings(venue_id, getSupabase());
    const parsedChips = (starting_chips === undefined || starting_chips === null || starting_chips === '')
      ? (roomSettings ? roomSettings.default_starting_chips : NaN)
      : Number(starting_chips);

    if (!name || !String(name).trim() || !tournament_type || !Number.isFinite(parsedBuyin) || parsedBuyin < 0 || !Number.isFinite(parsedChips) || parsedChips <= 0 || !scheduled_start) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Required Fields: Venue, Name, Tournament Type, Buy-In Amount, Starting Chips, And Scheduled Start' }
      });
    }

    if (!Number.isFinite(parsedFee) || parsedFee < 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'House Fee Must Be Zero Or Greater' }
      });
    }

    // Statutory Jurisdiction Compliance Check (Charity Max Buy-In Cap & Texas Ch. 47 Lock)
    // A $0 freeroll with $0 fee and zero pot-rake fields is unconditionally compliant under both rules.
    const hasNonZeroRakeFields = Number(req.body?.rake_percent || req.body?.rake_cap || req.body?.pot_rake || req.body?.drop_amount || 0) > 0;
    if (parsedBuyin + parsedFee > 0 || hasNonZeroRakeFields) {
      const jurisdiction = await loadVenueJurisdictionSettings(getSupabase(), venue_id);
      const tCompliance = evaluateJurisdictionGameCompliance(
        jurisdiction,
        {
          ...req.body,
          buyin_amount: parsedBuyin,
          buyin_fee: parsedFee,
        },
        { entityType: 'tournament' },
      );
      if (!tCompliance.allowed) {
        return res.status(tCompliance.status).json({
          success: false,
          code: tCompliance.code,
          error: { code: tCompliance.code, message: tCompliance.message, details: tCompliance.details },
        });
      }
    }

    // Reject obviously invalid structures before persisting.
    const structErr = validateTournamentPayload(req.body, { partial: false });
    if (structErr) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: structErr } });
    }

    // A structure that cannot be run is rejected here, not discovered by the
    // clock at level 3 with a full field in their seats.
    const blindRejection = structureRejection(blind_structure);
    if (blindRejection) {
      return res.status(400).json({ success: false, error: blindRejection });
    }

    const multiDayFlag = Boolean(is_multi_day);
    const resolvedCurrentDay = (current_day !== undefined && current_day !== null && current_day !== '')
      ? Math.max(1, Number(current_day) || 1)
      : (day_number !== undefined && day_number !== null && day_number !== ''
        ? Math.max(1, Number(day_number) || 1)
        : 1);
    const resolvedTotalDays = multiDayFlag
      ? Math.max(resolvedCurrentDay, Number(total_days) || 2)
      : Math.max(1, Number(total_days) || 1);

    const baseSettings = tournamentShotClockSettingsPatch({},
      (settings && typeof settings === 'object' && !Array.isArray(settings)) ? settings : {});
    if (bag_and_tag_level !== undefined && bag_and_tag_level !== null && bag_and_tag_level !== '') {
      const parsedBagLevel = Number(bag_and_tag_level);
      if (Number.isFinite(parsedBagLevel) && parsedBagLevel > 0) {
        baseSettings.bag_and_tag_level = parsedBagLevel;
      }
    }
    if (day_number !== undefined && day_number !== null && day_number !== '') {
      const parsedDayNum = Number(day_number);
      if (Number.isFinite(parsedDayNum) && parsedDayNum > 0) {
        baseSettings.day_number = parsedDayNum;
      }
    }

    const resolvedVariant = variant || game_variant || baseSettings.game_variant || undefined;
    if (resolvedVariant && !baseSettings.game_variant) {
      baseSettings.game_variant = resolvedVariant;
    }

    let resolvedPayoutStructure = Array.isArray(payout_structure) ? payout_structure : [];
    if (resolvedPayoutStructure.length === 0 && baseSettings.payout_preset) {
      const seedEntries = Math.max(10, Number(max_entries) || 50);
      const presetRes = computePayoutPreset(baseSettings.payout_preset, seedEntries, 0);
      resolvedPayoutStructure = presetRes.payouts.map((p) => ({
        place: p.place,
        position: p.place,
        percentage: p.percentage,
        pct: p.percentage,
      }));
    }

    const insertRow = {
      venue_id,
      name: String(name).trim(),
      description,
      tournament_type,
      ...(resolvedVariant !== undefined ? { variant: resolvedVariant } : {}),
      buyin_amount: parsedBuyin,
      buyin_fee: parsedFee,
      starting_chips: parsedChips,
      scheduled_start,
      registration_opens,
      late_registration_levels: late_registration_levels !== undefined && late_registration_levels !== null && late_registration_levels !== ''
        ? late_registration_levels
        : (roomSettings ? roomSettings.late_reg_levels : 6),
      min_entries: min_entries || 2,
      max_entries,
      guaranteed_pool,
      // Stored in canonical { small_blind, big_blind, duration } shape. A
      // caller sending the legacy { small, big } keys used to persist a
      // structure no screen in the app could read (0/0 on the clock).
      blind_structure: normalizeStructure(blind_structure),
      break_schedule: break_schedule || [],
      payout_structure: resolvedPayoutStructure,
      paying_places: paying_places != null ? paying_places : (resolvedPayoutStructure.length > 0 ? resolvedPayoutStructure.length : null),
      allows_rebuys: allows_rebuys || false,
      rebuy_amount,
      rebuy_chips,
      max_rebuys,
      rebuy_end_level,
      allows_addon: allows_addon || false,
      addon_amount,
      addon_chips,
      addon_at_break,
      bounty_amount,
      broadcast_to_smarter: broadcast_to_smarter !== false,
      series_id,
      ...(leaderboard_id !== undefined ? { leaderboard_id } : {}),
      ...(schedule_group_id ? { schedule_group_id } : {}),
      is_multi_day: multiDayFlag,
      total_days: resolvedTotalDays,
      current_day: resolvedCurrentDay,
      parent_tournament_id: parent_tournament_id || null,
      flight_label: flight_label ? String(flight_label).trim() : null,
      resume_time: resume_time || null,
      settings: baseSettings,
      created_by: staff.role === 'owner' ? null : staff.id
    };

    // Recurring Weekly Schedule Batch Creation (repeat_weeks 2..12)
    const rawRepeatWeeks = req.body?.repeat_weeks;
    const hasRepeatWeeks = rawRepeatWeeks !== undefined && rawRepeatWeeks !== null && rawRepeatWeeks !== '';
    const repeatWeeks = hasRepeatWeeks ? Number(rawRepeatWeeks) : 1;
    if (hasRepeatWeeks && repeatWeeks > 1) {
      if (!Number.isInteger(repeatWeeks) || repeatWeeks < 2 || repeatWeeks > 12) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'repeat_weeks Must Be An Integer Between 2 And 12' }
        });
      }
      const baseStartMs = Date.parse(scheduled_start);
      if (!Number.isFinite(baseStartMs)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Scheduled Start Timestamp' }
        });
      }
      const regOpensMs = registration_opens ? Date.parse(registration_opens) : NaN;
      const resumeMs = resume_time ? Date.parse(resume_time) : NaN;
      // Weeks are stepped in the venue's own zone (same local wall time, DST
      // safe) and skip dates match the LOCAL date; src/lib/commander/weeklySchedule.js.
      const { timeZone: venueTz } = await fetchVenueBusinessContext(getSupabase(), venue_id);
      const occurrences = weeklyOccurrences({
        start: new Date(baseStartMs),
        timeZone: venueTz,
        weeks: repeatWeeks,
        skipDates: skipDateSet(req.body?.skip_dates),
      });
      const batchGroupId = schedule_group_id || randomUUID();
      const rowsToInsert = [];
      for (const occ of occurrences) {
        if (occ.skipped) continue;
        rowsToInsert.push({
          ...insertRow,
          scheduled_start: occ.start.toISOString(),
          ...(Number.isFinite(regOpensMs) ? { registration_opens: new Date(regOpensMs + occ.shiftMs).toISOString() } : {}),
          ...(Number.isFinite(resumeMs) ? { resume_time: new Date(resumeMs + occ.shiftMs).toISOString() } : {}),
          schedule_group_id: batchGroupId,
          settings: { ...baseSettings },
        });
      }
      if (rowsToInsert.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'All Recurring Schedule Dates Were Skipped' }
        });
      }
      const { data: createdRows, error: batchError } = await getSupabase()
        .from('commander_tournaments')
        .insert(rowsToInsert)
        .select();
      if (batchError) throw batchError;
      const created = Array.isArray(createdRows) ? createdRows : [];
      if (broadcast_to_smarter !== false) {
        try {
          const { error: venueFlagErr } = await getSupabase().from('poker_venues').update({ has_tournaments: true }).eq('id', venue_id).neq('has_tournaments', true);
          if (venueFlagErr) {
            console.warn('[tournaments/index] has_tournaments sync warning:', venueFlagErr.message || venueFlagErr);
          }
        } catch (venueFlagErr) {
          console.warn('[tournaments/index] has_tournaments sync warning:', venueFlagErr?.message || venueFlagErr);
        }
      }
      await logAction({ action: 'create_tournament', category: 'tournament' }, {
        venueId: venue_id,
        staffId: staff.id,
        targetId: created[0]?.id,
        targetType: 'commander_tournaments',
        targetName: String(name).trim(),
        metadata: { schedule_group_id: batchGroupId, recurring_count: created.length, repeat_weeks: repeatWeeks },
        req
      });
      return res.status(201).json({
        success: true,
        data: {
          tournament: created[0] || null,
          tournaments: created,
          schedule_group_id: batchGroupId,
        }
      });
    }

    // A single event honours skip_dates too (the Season Console sends a
    // one-week block for a season of 13, 25, ... weeks): a skipped local date
    // is refused instead of silently created on a holiday.
    const singleSkip = skipDateSet(req.body?.skip_dates);
    if (singleSkip.size > 0 && scheduled_start) {
      const { timeZone: venueTz } = await fetchVenueBusinessContext(getSupabase(), venue_id);
      const localKey = localDateKey(scheduled_start, venueTz);
      if (localKey && singleSkip.has(localKey)) {
        return res.status(400).json({
          success: false,
          error: { code: 'SKIPPED_DATE', message: 'That Date Is On The Skip List' }
        });
      }
    }

    // The setup review keeps this UUID across retries. The primary key makes
    // an interrupted submit or a double-click a single event creation.
    const requestId = req.body.setup_request_id;
    if (requestId !== undefined) {
      if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST_ID', message: 'Invalid Setup Request' } });
      }
      insertRow.id = requestId;
      // Compare the original submitted configuration, even after the Director
      // has edited the event or the room has changed its defaults.
      baseSettings.setup_request_hash = createHash('sha256').update(JSON.stringify(req.body)).digest('hex');
    }

    const { data: tournament, error } = await getSupabase()
      .from('commander_tournaments')
      .insert(insertRow)
      .select()
      .maybeSingle();

    if (requestId && error?.code === '23505') {
      const { data: existing, error: lookupError } = await getSupabase().from('commander_tournaments')
        .select('*').eq('venue_id', venue_id).eq('id', requestId).maybeSingle();
      if (lookupError) throw lookupError;
      if (existing?.settings?.setup_request_hash !== baseSettings.setup_request_hash) {
        return res.status(409).json({ success: false, error: { code: 'SETUP_CONFLICT', message: 'This Setup Was Already Submitted With Different Details. Check Tournament Manager.' } });
      }
      return res.status(200).json({ success: true, data: { tournament: existing } });
    }
    if (error) throw error;

    if (broadcast_to_smarter !== false) {
      try {
        const { error: venueFlagErr } = await getSupabase().from('poker_venues').update({ has_tournaments: true }).eq('id', venue_id).neq('has_tournaments', true);
        if (venueFlagErr) {
          console.warn('[tournaments/index] has_tournaments sync warning:', venueFlagErr.message || venueFlagErr);
        }
      } catch (venueFlagErr) {
        console.warn('[tournaments/index] has_tournaments sync warning:', venueFlagErr?.message || venueFlagErr);
      }
    }

    // Audit log (guard: .maybeSingle() can return null even without error)
    await logAction({ action: 'create_tournament', category: 'tournament' }, {
      venueId: venue_id,
      staffId: staff.id,
      targetId: tournament?.id,
      targetType: 'commander_tournaments',
      targetName: String(name).trim(),
      req
    });

    return res.status(201).json({ success: true, data: { tournament } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    captureException(error, { action: 'create_tournament', endpoint: '/api/commander/tournaments', venue_id: req.body?.venue_id });
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
