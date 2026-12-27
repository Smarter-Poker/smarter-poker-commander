import { rebuyPrice } from '../../../../src/lib/commander/rebuyPrice';
import { buyBackWindows } from '../../../../src/lib/commander/liveTournaments';
import { dealerStrings } from '../../../../src/lib/commander/dealerStrings';
import { CASHIER_VIEW_ROLES, hasRole } from '../../../../src/lib/commander/roleGuard';
import { isEntryPayoutPaid } from '../../../../src/lib/commander/floorCageRadarEntries';
import { withChipsIssued } from '../../../../src/lib/commander/chipsIssued';
import { lateRegistrationIsOpen } from '../../../../src/lib/commander/registrationWindow';
import { clockMysteryInventory } from '../../../../src/lib/commander/clockMysteryInventory';
import { venueDisplayBrand } from '../../../../src/lib/commander/venueDisplayBrand';
/**
 * Floor View API
 * GET /api/commander/tournaments/[id]/floor-view
 * Returns complete tournament state for the TD Tablet:
 * - Tournament info + clock state
 * - All tables with player counts and balance status
 * - All seated players with chip counts
 * - Imbalance alerts
 * - Stats (entries, rebuys, addons, prize pool, avg stack)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { parseBlindStructure, displayPlayLevelNumber } from '../../../../src/lib/parseBlindStructure';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
// Shared pool math so the floor console quotes the same prize pool as the
// payouts screen, the public live page and every bust.
import { dealPayoutTable, dealSavedForFirst } from '../../../../src/lib/commander/recordedDeal';
import { buildPayoutTable, collectedPrizePool, collectedBountyPool, bountyPortionPerEntry } from './payout';
import { entryBountyValue, entryBountyWinnings } from '../../../../src/lib/commander/tournamentBounty';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { advanceOverdueLevel, endOverdueBreak, computeTotalPausedMs, getVenueAnnouncerConfig } from './clock';
import { isLiveEntry } from '../../../../src/lib/commander/tournamentEntryStatus';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { isTableSeatPaid } from '../../../../src/lib/commander/tournamentEntryPaid';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readTournamentRows } from '../../../../src/lib/commander/readTournamentRows';
import { lateRegistrationFeed } from '../../../../src/lib/commander/clockExtras';
import { loadScreenClockPreset } from '../../../../src/lib/commander/screenClockPreset';
import {
  resolveTableTabletCaller,
  extractEntryVerificationFields,
} from '../../../../src/lib/commander/tableTabletAuth';
import {
  evaluateTdaPenaltyAndRuling,
} from '../../../../src/lib/commander/tournamentOperationsWave8';
import { entryPlayerName } from '../../../../src/lib/commander/tournamentTicket';
import { prizePoolCounts, tournamentEntryTotal } from '../../../../src/lib/commander/prizePoolCounts';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/floor-view');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Hot path. Every TD screen and every table tablet polls this route, so it
// selects columns instead of `*`: the tournament row carries break_schedule and
// a pile of cashier columns nothing here reads, and an entry row carries
// cashier/payment/notes columns that never reach the client.
// The multi-day flags ARE read: the Control Center needs to know whether to
// offer End Day / Resume Day at all. day_end_chip_counts is still excluded -
// it is an unbounded per-player blob and the bagged stack already lives on
// each entry's current_chips.
const TOURNAMENT_COLUMNS = [
  'id', 'venue_id', 'name', 'status', 'tournament_type', 'buyin_amount', 'buyin_fee',
  'starting_chips', 'total_chips_in_play', 'players_remaining', 'current_entries', 'updated_at', 'allows_rebuys', 'rebuy_amount', 'rebuy_chips', 'rebuy_end_level', 'max_rebuys', 'late_reg_open',
  'allows_addon', 'addon_amount', 'addon_chips', 'late_registration_levels',
  'guaranteed_pool', 'actual_start', 'scheduled_start', 'payout_structure', 'final_payouts',
  'bounty_amount', 'actual_prizepool', 'paying_places', 'max_entries',
  'blind_structure', 'settings', 'current_level',
  'is_multi_day', 'total_days', 'current_day', 'flight_label', 'resume_time',
  'poker_venues(id,name,logo_url)'
].join(', ');

const ENTRY_COLUMNS = [
  'id', 'player_id', 'player_name', 'status', 'table_number', 'seat_number',
  'current_chips', 'rebuy_count', 'addon_taken', 'finish_position', 'eliminated_at',
  'payout_amount', 'payout_status', 'paid_at', 'registered_at', 'created_at', 'metadata', 'bounties_collected',
  'payment_method', 'cashier_staff_id'
].join(', ');

// bounty_value/bounty_winnings arrive with migration
// 20260821130000_commander_entry_bounty_columns.sql. This is the hottest route
// in the room, so the column presence is probed ONCE per process and the
// answer reused: a deploy landing before the migration costs exactly one
// failed select, then falls back to the metadata copy the bounty writer keeps.
const ENTRY_COLUMNS_WITH_BOUNTY = `${ENTRY_COLUMNS}, bounty_value, bounty_winnings`;
let _entriesHaveBountyColumns = null;
function isMissingColumn(error) {
  if (!error) return false;
  return error.code === '42703' || error.code === 'PGRST204' ||
    /column .* does not exist/i.test(String(error.message || ''));
}

// ── Payload split (?include=) ────────────────────────────────────────────────
// Every TD screen, every table tablet and every TV used to receive the WHOLE
// floor view on every poll, including the full entry list (up to 5000 rows),
// no matter how little of it the screen rendered. The TV clock polls this
// route every 3 seconds and reads nothing but the tournament, the clock, the
// stats and the two alert flags.
//
// COMPATIBILITY DECISION: a request with no `include` parameter still gets
// exactly the payload it got before, every section, player_stacks included.
// Only a caller that opts in by naming the sections it wants gets a reduced
// body. That keeps any caller outside this repo (a kiosk on an old bundle, a
// bookmarked screen, the World Hub) working untouched, and means a missed
// caller degrades to "as slow as yesterday" rather than "renders blank".
const INCLUDE_PARTS = [
  'tournament',   // always present, this is the cheap header every screen needs
  'clock',
  'stats',
  'stacks',       // stats.player_stacks, one row per remaining player
  'alerts',
  'tables',
  'alternates',
  'entries',      // the expensive one
  'eliminated',
  'preset'        // opt-in only, keep the legacy payload and query count unchanged
];

/**
 * Parse ?include=a,b,c into a Set of sections.
 * Returns null when the caller did not opt in, which means "send everything"
 * (the legacy payload). Unknown tokens are ignored, and a parameter that
 * names nothing valid also falls back to everything: an unreadable filter
 * must never silently strip data a screen depends on.
 */
export function parseInclude(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const wanted = String(raw)
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(s => INCLUDE_PARTS.includes(s));
  if (wanted.length === 0) return null;
  const set = new Set(wanted);
  set.add('tournament');
  return set;
}

/**
 * Slice the entry list for a paginated caller.
 * No entries_limit means the whole list, exactly as before.
 * @returns {{ rows: Array, page: object|null }}
 */
export function paginateEntries(rows, query) {
  const total = rows.length;
  const rawLimit = query?.entries_limit;
  if (rawLimit === undefined || rawLimit === null || rawLimit === '') {
    return { rows, page: null };
  }
  // An unreadable limit is not a reason to hand back one row: fall back to
  // the whole list, the same as a caller that never asked to paginate.
  const rawNum = Number(rawLimit);
  if (!Number.isFinite(rawNum) || rawNum <= 0) return { rows, page: null };
  const limit = Math.min(5000, Math.floor(rawNum));
  const rawOffset = Number(query?.entries_offset);
  const offset = Math.min(
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0,
    total
  );
  const slice = rows.slice(offset, offset + limit);
  return {
    rows: slice,
    page: {
      limit,
      offset,
      returned: slice.length,
      total,
      has_more: offset + slice.length < total,
      next_offset: offset + slice.length < total ? offset + slice.length : null
    }
  };
}

function selectEntries(tournamentId, columns) {
  return readTournamentRows(options => getSupabase()
    .from('commander_tournament_entries')
    .select(columns, options)
    .eq('tournament_id', tournamentId));
}

/**
 * Last manual chip correction for an entry, or undefined when the stack has
 * never been overwritten by hand.
 *
 * entries/[entryId]/chips.js appends { from, to, delta, by, at } to
 * metadata.chip_corrections on every correction (capped at the last 20). Only
 * the newest one is published here: this route is polled by every tablet and TV
 * in the room, so the whole array must not go over the wire.
 *
 * Falls back to the older single-shot metadata.previous_chips shape so entries
 * corrected before the history existed still show something.
 */
function lastChipCorrection(entry) {
  const meta = entry?.metadata;
  if (!meta || typeof meta !== 'object') return undefined;

  const history = Array.isArray(meta.chip_corrections) ? meta.chip_corrections : null;
  if (history && history.length > 0) {
    const last = history[history.length - 1];
    if (!last || typeof last !== 'object') return undefined;
    return {
      from: last.from ?? null,
      to: last.to ?? null,
      delta: last.delta ?? ((Number(last.to) || 0) - (Number(last.from) || 0)),
      by: last.by ?? null,
      at: last.at ?? null,
      total_corrections: history.length
    };
  }

  if (meta.previous_chips == null || !meta.chip_updated_at) return undefined;
  return {
    from: meta.previous_chips,
    to: entry.current_chips ?? null,
    delta: (Number(entry.current_chips) || 0) - (Number(meta.previous_chips) || 0),
    by: meta.updated_by ?? null,
    at: meta.chip_updated_at,
    total_corrections: 1
  };
}

// Clock backfill throttle. A tournament that was never properly started has no
// settings.clock_state, and this GET used to write one on EVERY request. With
// 20 tablets polling that is 40 writes a minute, and because
// commander_clock_write stamps levelStartedAt = now() unconditionally, each of
// those writes restarted the level timer - the clock could never run down.
// The write is now memoised per process AND guarded at the database level, so
// only the first caller in the room actually persists anything.
const CLOCK_BACKFILL_TTL_MS = 60 * 1000;
const _clockBackfillAt = new Map();
function claimClockBackfill(tournamentId) {
  const now = Date.now();
  const last = _clockBackfillAt.get(tournamentId);
  if (last && now - last < CLOCK_BACKFILL_TTL_MS) return false;
  // Bound the map so a long-lived instance cannot leak across many events.
  if (_clockBackfillAt.size > 500) _clockBackfillAt.clear();
  _clockBackfillAt.set(tournamentId, now);
  return true;
}

const SAFE_DEVICE_TOURNAMENT_SETTING_KEYS = [
  'clock_state',
  'clock_color',
  'clock_theme',
  'clock_preset_id',
  'hand_for_hand_state',
  'display_options',
  'sound_enabled',
];

function sanitizeTournamentSettingsForDevice(settings) {
  if (!settings || typeof settings !== 'object') return {};
  const safe = {};
  for (const key of SAFE_DEVICE_TOURNAMENT_SETTING_KEYS) {
    if (settings[key] !== undefined) safe[key] = settings[key];
  }
  return safe;
}

function extractWave4SeatFlags(entry) {
  const meta = entry?.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
  const rawIncoming = meta.incoming_move;
  const incomingObj = rawIncoming && typeof rawIncoming === 'object' ? rawIncoming : null;
  const hasIncomingMove = incomingObj ? !incomingObj.verified_at : rawIncoming === true;
  const fromTableRaw = incomingObj?.from_table;
  const fromTableVal =
    hasIncomingMove && fromTableRaw !== undefined && fromTableRaw !== null && fromTableRaw !== ''
      ? (Number.isFinite(Number(fromTableRaw)) ? Number(fromTableRaw) : fromTableRaw)
      : null;
  const absentMarked = Boolean(
    (meta.absent_marked === true || meta.absent_marked_at || meta.blinded_off === true) &&
      entry?.status !== 'active'
  );
  const bountiesCollected = Number(entry?.bounties_collected ?? meta.bounties_collected ?? 0) || 0;
  return {
    incoming_move: hasIncomingMove,
    incoming_move_from: fromTableVal,
    absent_marked: absentMarked,
    bounties_collected: bountiesCollected,
  };
}

// Auth: STAFF session OR paired venue table tablet credential (venue- and table-scoped).
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const caller = await resolveTableTabletCaller(req, res, getSupabase());
    if (!caller.ok) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const { id: tournamentId } = req.query;
    if (!tournamentId) return res.status(400).json({ success: false, error: 'Tournament ID Required' });

    // null = no opt-in = the legacy payload, every section.
    const include = parseInclude(req.query.include);
    const want = (part) => !include || include.has(part);
    // Anything derived from the entry list. A caller asking for nothing but
    // the tournament header and the clock skips the roster read entirely.
    const needsEntries = want('stats') || want('stacks') || want('alerts') ||
      want('tables') || want('alternates') || want('entries') || want('eliminated');
    // Display names and avatars only matter to the sections that render people.
    const needsProfiles = want('tables') || want('entries') || want('alternates') ||
      want('eliminated') || want('stacks');
    // max_seats feeds the table map and the imbalance maths.
    const needsTableConfigs = want('tables') || want('alerts');

    try {
      // Staff is already validated by guardWriteStaff at the handler level

      // The tournament row and the entries list depend only on the id, so they
      // go out together. Serialising them cost a full network round trip to
      // Supabase on every poll from every device for no reason.
      const [tournamentRes, entriesRes] = await Promise.all([
        getSupabase()
          .from('commander_tournaments')
          .select(TOURNAMENT_COLUMNS)
          .eq('id', tournamentId)
          .maybeSingle(),
        // Read the whole field before deriving counts, queues and seating.
        needsEntries
          ? selectEntries(tournamentId, _entriesHaveBountyColumns === false ? ENTRY_COLUMNS : ENTRY_COLUMNS_WITH_BOUNTY)
          : Promise.resolve({ data: [], error: null })
      ]);

      const { data: storedTournament, error: tErr } = tournamentRes;
      const [tournament] = await withChipsIssued(getSupabase(), [storedTournament]);
      if (tErr) return res.status(503).json({ success: false, error: 'Tournament Read Unavailable' });
      if (!tournament) return res.status(404).json({ success: false, error: 'Tournament Not Found' });

      // Venue scope: this payload is the whole floor - every player name,
      // chip count, seat and the alternate queue.
      if (denyCrossVenue(res, { venue_id: caller.venueId }, tournament)) return;

      // Paired device scope: the tablet's table MUST actually be assigned to this tournament.
      const isDeviceCaller = caller.access === 'device';
      if (isDeviceCaller) {
        const deviceTableNum = Number(caller.tableNumber);
        if (!Number.isInteger(deviceTableNum) || deviceTableNum < 1) {
          return res.status(403).json({
            success: false,
            error: { code: 'TABLE_MISMATCH', message: 'Device Credential Is Not Bound To A Table In This Tournament' },
          });
        }
        const { data: deviceTableRow, error: deviceTableErr } = await getSupabase()
          .from('commander_tables')
          .select('id')
          .eq('venue_id', tournament.venue_id)
          .eq('tournament_id', tournamentId)
          .eq('table_number', deviceTableNum)
          .maybeSingle();
        if (deviceTableErr) {
          return res.status(503).json({ success: false, error: 'Table Assignment Check Unavailable' });
        }
        if (!deviceTableRow) {
          return res.status(403).json({
            success: false,
            error: { code: 'TABLE_MISMATCH', message: 'Device Table Is Not Assigned To This Tournament' },
          });
        }
      }

      // A level nobody ended (no clock screen open) is ended here, so the
      // director working on Players or Payouts never sits at 0:00.
      // B-30: so is a manual break whose countdown ran out.
      if (await endOverdueBreak(tournament) || await advanceOverdueLevel(tournament)) {
        const { data: fresh, error: freshErr } = await getSupabase()
          .from('commander_tournaments')
          .select('status, current_level, settings')
          .eq('id', tournamentId)
          .maybeSingle();
        if (freshErr) console.warn('[floor-view] Reload after level advance failed:', freshErr.message);
        if (fresh) Object.assign(tournament, fresh);
      }

      let entriesResult = entriesRes;
      if (entriesResult.error && isMissingColumn(entriesResult.error)) {
        // Pre-migration deploy: retry once without the bounty columns and
        // remember, so this costs one failed select per process, not per poll.
        _entriesHaveBountyColumns = false;
        entriesResult = await selectEntries(tournamentId, ENTRY_COLUMNS);
      } else if (needsEntries && _entriesHaveBountyColumns !== false && !entriesResult.error) {
        // Only a real select proves anything. A skipped one must not flip the
        // memo back to true and undo a previously detected missing column.
        _entriesHaveBountyColumns = true;
      }

      if (entriesResult.error) return res.status(503).json({ success: false, error: 'Tournament Roster Unavailable' });
      // Use seat order for the full floor view. Paged entry consumers use the
      // immutable ID order so moving someone cannot shift them across pages.
      const rosterById = entriesResult.data || [];
      const entries = rosterById.slice().sort((left, right) =>
        (left.table_number ?? Infinity) - (right.table_number ?? Infinity) ||
        (left.seat_number ?? Infinity) - (right.seat_number ?? Infinity));
      // TWO different questions, two different lists. Conflating them is what
      // made a bagged player vanish from the field.
      //   seatedEntries    = "who is physically holding a chair right now"
      //                      (LIVE_SEAT_STATUSES: 'registered' with table_number,
      //                      plus 'seated' and 'active') -> table map, occupancy,
      //                      imbalance, seat conflicts.
      //   remainingEntries = "who is still alive in this tournament"
      //                      -> players remaining, total chips, average stack.
      // A 'bagged' player (multi-day, chips in a bag overnight) is in the
      // second list and NOT the first: they are still in the event but they
      // are not sitting anywhere.
      const seatedEntries = entries.filter(
        e =>
          LIVE_SEAT_STATUSES.includes(e.status) &&
          (e.status !== 'registered' || e.table_number != null)
      );
      const activeEntries = seatedEntries;
      const baggedEntries = entries.filter(e => e.status === 'bagged');
      // 'registered' counts too (2026-12-08): one definition for the whole app,
      // src/lib/commander/tournamentEntryStatus.js.
      const remainingEntries = entries.filter(isLiveEntry);
      const eliminatedEntries = entries.filter(e => e.status === 'eliminated');
      const registeredEntries = entries.filter(e => e.status === 'registered');
      const verifiedEntriesCount = seatedEntries.filter(
        e => extractEntryVerificationFields(e).verified
      ).length;
      const pendingVerificationCount = seatedEntries.filter(
        e => extractEntryVerificationFields(e).pending_verification
      ).length;

      // Build table map - get real max_seats from commander_tables.
      // Seat occupancy: bagged players hold no seat, so activeEntries.
      const tableNumbers = [...new Set(activeEntries.map(e => e.table_number).filter(Boolean))].sort((a, b) => a - b);

      // Avatars and table configs are independent of each other, so the second
      // pair of lookups also goes out together. Four serial round trips on the
      // busiest route in the room is now two.
      const playerIds = needsProfiles
        ? [...new Set(entries.map(e => e.player_id).filter(Boolean))]
        : [];
      const wantsPreset = include?.has('preset');
      const [profilesRes, dbTablesRes, presetRes, announcerConfig] = await Promise.all([
        playerIds.length > 0
          ? getSupabase()
              .from('profiles')
              .select('id, avatar_url, display_name')
              .limit(500)
              .in('id', playerIds)
          : Promise.resolve({ data: null }),
        needsTableConfigs && tableNumbers.length > 0
          ? getSupabase()
              .from('commander_tables')
              .select('table_number, max_seats, features, tournament_id')
              .eq('venue_id', tournament.venue_id)
              .in('table_number', tableNumbers)
              .limit(100)
          : Promise.resolve({ data: null }),
        // Scheduled Layouts (2026-12-13): tournament preset, room schedule, room default.
        wantsPreset
          ? loadScreenClockPreset(getSupabase(), tournament, { columns: 'id,theme,display_options', tvPresetId: typeof req.query.tv_preset === 'string' ? req.query.tv_preset : null })
          : Promise.resolve({ row: undefined }),
        getVenueAnnouncerConfig(tournament.venue_id, getSupabase()),
      ]);

      if (dbTablesRes.error) return res.status(503).json({ success: false, error: 'Table Configuration Unavailable' });
      // Batch fetch profile avatars for linked players
      const avatarMap = {};
      if (profilesRes.data) {
        profilesRes.data.forEach(p => { avatarMap[p.id] = { avatar_url: p.avatar_url, display_name: p.display_name }; });
      }

      // Query actual table configs for max_seats
      const tableConfigs = {};
      if (dbTablesRes.data) {
        dbTablesRes.data.forEach(t => { tableConfigs[t.table_number] = t.max_seats || 9; });
      }

      const tableCounts = {};
      tableNumbers.forEach(tn => { tableCounts[tn] = 0; });
      activeEntries.forEach(e => {
        if (e.table_number) tableCounts[e.table_number] = (tableCounts[e.table_number] || 0) + 1;
      });

      const countValues = Object.values(tableCounts || {});
      const maxCount = countValues.length > 0 ? Math.max(...countValues) : 0;
      const minCount = countValues.length > 0 ? Math.min(...countValues) : 0;

      // Built only for callers that render the table map. The counts above are
      // still computed either way: the imbalance alerts need them.
      // Paired table devices ONLY see their own assigned table, without staff-attribution fields.
      const visibleTableNumbers = isDeviceCaller
        ? tableNumbers.filter((tn) => Number(tn) === Number(caller.tableNumber))
        : tableNumbers;
      const tables = !want('tables') ? [] : visibleTableNumbers.map(tn => {
        const maxSeats = tableConfigs[tn] || 9;
        const players = seatedEntries
          .filter(e => e.table_number === tn)
          .map(e => {
            const ver = extractEntryVerificationFields(e);
            const wave4 = extractWave4SeatFlags(e);
            return {
              entry_id: e.id,
              player_name: entryPlayerName(e, avatarMap[e.player_id]?.display_name),
              seat_number: e.seat_number,
              current_chips: e.current_chips,
              rebuy_count: e.rebuy_count || 0,
              addon_taken: e.addon_taken || false,
              locked: e.metadata?.locked_seat || false,
              status: ver.status,
              tournament_status: ver.tournament_status,
              verified: ver.verified,
              verified_at: ver.verified_at,
              ...(!isDeviceCaller ? { verified_by: ver.verified_by } : {}),
              pending_verification: ver.pending_verification,
              seat_paid: isTableSeatPaid(e, tournament),
              incoming_move: wave4.incoming_move,
              incoming_move_from: wave4.incoming_move_from,
              absent_marked: wave4.absent_marked,
              bounties_collected: wave4.bounties_collected,
              // Omitted rather than null when there is no linked profile: every
              // consumer tests truthiness, and a null per seat is dead weight on
              // a 500 seat field polled by the whole room.
              avatar_url: avatarMap[e.player_id]?.avatar_url || undefined
            };
          });

        const count = tableCounts[tn];
        let color = 'green';
        if (count === 0) color = 'grey';
        else if (maxCount - count >= 2) color = 'red';
        else if (maxCount - count === 1) color = 'yellow';
        if (tournament.status === 'final_table') color = 'blue';

        return {
          table_number: tn,
          player_count: count,
          max_seats: maxSeats,
          available_seats: maxSeats - count,
          color,
          players
        };
      });

      // Calculate stats


      // Field maths: bagged players still own their chips and are still in the
      // tournament, so they count toward total chips and the average stack.
      // Excluding them made the average stack jump overnight and made the
      // chip-leader board drop the overnight leader entirely.
      const totalChips = remainingEntries.reduce((sum, e) => sum + (e.current_chips || 0), 0);
      // Chips issued (withChipsIssued above), not the last typed counts: those
      // stand still while the field shrinks.
      const chipsInPlay = Number(tournament.total_chips_in_play) || totalChips;
      const avgStack = remainingEntries.length > 0 ? Math.round(chipsInPlay / remainingEntries.length) : 0;
      // 2026-07-25 audit fix: rebuy_cost/addon_cost are not real columns,
      // use rebuy_amount/addon_amount so rebuys and add-ons count in the pool.
      // 2026-08-19 fix: dropped the dead tournament.prize_pool read (not a column)
      // and applied the guarantee: the advertised pool is max(collected, guarantee),
      // TableCaptain-style, so overlays display correctly.
      // Cancelled entries never paid (their money row is reversed), so they
      // must not count toward the pool, and neither does an alternate until
      // they are seated (prizePoolCounts.js, the one rule).
      // 2026-08-21 fix: the bounty slice of a bounty/PKO buy-in is bounty
      // money, never prize money (house rule: charge = buyin + fee,
      // prize = buyin - bounty). Counting the whole buy-in as prize pool
      // double counted every bounty event. collectedPrizePool is the one
      // definition shared with payout.js, eliminate.js and clock.js.
      const poolCounts = prizePoolCounts(entries);
      const collectedPool = collectedPrizePool(tournament, poolCounts);
      const bountyPool = collectedBountyPool(tournament, poolCounts);
      const bountyPerEntry = bountyPortionPerEntry(tournament);
      const prizePool = tournament.actual_prizepool ||
        Math.max(collectedPool, tournament.guaranteed_pool || 0);
      const overlayAmount = Math.max(0, (tournament.guaranteed_pool || 0) - collectedPool);

      // Use the same playing level as registration, including during breaks.
      const lateRegLevels = tournament.late_registration_levels || 0;
      const lateRegOpen = lateRegistrationIsOpen(tournament);
      const currentLevelNumber = displayPlayLevelNumber(tournament.blind_structure, tournament.current_level);

      // Seat conflicts: two live players holding the same table + seat. The
      // floor has to know, otherwise the first the room hears about it is two
      // players arguing over one chair. Historic data contains these, and the
      // read-then-write seating path that created them is now atomic.
      // 2026-08-20 fix: this used to push one row per EXTRA occupant, so a chair
      // shared by three players produced two rows for the same seat, each
      // naming only two of them. The console rendered duplicate fix buttons and
      // disagreed with the seat-conflicts endpoint's count. Group by seat and
      // emit one row carrying every occupant.
      const seatOccupants = new Map();
      for (const e of activeEntries) {
        if (!e.table_number || !e.seat_number) continue;
        const key = `${e.table_number}:${e.seat_number}`;
        if (!seatOccupants.has(key)) seatOccupants.set(key, []);
        seatOccupants.get(key).push(entryPlayerName(e, avatarMap[e.player_id]?.display_name));
      }
      const seatConflicts = [];
      for (const [key, names] of seatOccupants) {
        if (names.length < 2) continue;
        const [tableNumber, seatNumber] = key.split(':').map(Number);
        seatConflicts.push({
          table_number: tableNumber,
          seat_number: seatNumber,
          player_count: names.length,
          players: names.filter(Boolean)
        });
      }

      // Imbalance check. Occupancy question: activeEntries only. A bagged
      // field would otherwise look like it needed a table broken.
      const imbalanced = tableNumbers.length >= 2 && (maxCount - minCount >= 2);
      const avgMaxSeats = tableNumbers.length > 0
        ? Math.round(tableNumbers.reduce((sum, tn) => sum + (tableConfigs[tn] || 9), 0) / tableNumbers.length)
        : 9;
      const canBreakTable = tableNumbers.length > Math.ceil(activeEntries.length / avgMaxSeats);

      // Clock info
      const blindStructure = parseBlindStructure(tournament.blind_structure);
      const currentLevel = tournament.current_level || 0;
      const currentBlinds = blindStructure[currentLevel] || {};
      const nextBlinds = blindStructure[currentLevel + 1] || null;

      // If the next level is a break, find the first normal play level after it
      let afterBreakBlinds = null;
      if (nextBlinds && nextBlinds.is_break) {
        for (let i = currentLevel + 2; i < blindStructure.length; i++) {
          if (!blindStructure[i].is_break) {
            afterBreakBlinds = blindStructure[i];
            break;
          }
        }
      }

      // Compute remaining_seconds dynamically (mirrors clock.js logic)
      let remainingMs = 0;
      let remaining_seconds = 0;
      const tournamentSettings = tournament.settings || {};
      let clockState = tournamentSettings.clock_state || null;

      // Auto-initialize clock_state for running tournaments that were never properly started
      // 'break' is not a commander_tournaments status - the break toggle sets
      // 'paused'. This branch therefore never fired for a paused event, so the
      // clock backfill was skipped for exactly the tournaments on a break.
      if (!clockState && ['running', 'paused', 'final_table'].includes(tournament.status)) {
        // 2026-07-25 audit fix: when backfilling mid-tournament use now as
        // levelStartedAt - using actual_start made the level appear long expired.
        clockState = {
          isRunning: ['running', 'final_table'].includes(tournament.status),
          levelStartedAt: new Date().toISOString(),
          pausedAt: tournament.status === 'paused' ? new Date().toISOString() : null,
          pausedDuration: 0
        };
        // Persist so this only happens once. Two guards, because this is a GET
        // that 20 tablets hit every 30 seconds:
        //   1. claimClockBackfill throttles a warm instance to one attempt per
        //      tournament per minute.
        //   2. The UPDATE carries `settings->>clock_state is null`, so a second
        //      instance racing the first writes zero rows instead of stamping a
        //      fresh levelStartedAt and restarting the level timer. The text
        //      arrow is deliberate: `->` would miss a stored JSON null (which
        //      is what the clock `end` action leaves behind), `->>` treats a
        //      missing key and a JSON null alike.
        // The read never depends on the write: clockState is already computed
        // locally, so a failed backfill degrades to "try again next poll".
        if (claimClockBackfill(tournamentId)) {
          try {
            const patch = {
              settings: { ...tournamentSettings, clock_state: clockState },
              ...(tournament.actual_start ? {} : { actual_start: clockState.levelStartedAt })
            };
            const { error: guardErr } = await getSupabase()
              .from('commander_tournaments')
              .update(patch)
              .eq('id', tournamentId)
              .is('settings->>clock_state', null);
            // Fallback for any PostgREST build that will not filter on a jsonb
            // path: the RPC is unguarded but still correct for a single writer.
            if (guardErr) {
              const { error: clockWriteErr } = await getSupabase().rpc('commander_clock_write', {
                p_tournament_id: tournamentId,
                p_clock_state: clockState,
                p_updates: tournament.actual_start ? {} : { actual_start: clockState.levelStartedAt }
              });
              if (clockWriteErr) {
                console.error('[floor-view] Clock backfill RPC fallback failed:', {
                  tournamentId,
                  code: clockWriteErr.code,
                  message: clockWriteErr.message || clockWriteErr,
                });
              }
            }
          } catch (backfillErr) {
            console.warn('[floor-view] Clock backfill skipped:', backfillErr?.message || backfillErr);
          }
        }
      }

      // 2026-08-19 fix: accept duration_minutes as well as duration (clock.js
      // already did; this route returning 0 made every TD screen show 0:00).
      const currentLevelMinutes = currentBlinds
        ? (currentBlinds.duration ?? currentBlinds.duration_minutes ?? 0)
        : 0;
      const measuredAt = Date.now();
      if (currentLevelMinutes > 0 && clockState && clockState.levelStartedAt) {
        const levelDuration = currentLevelMinutes * 60 * 1000;
        const elapsed = clockState.isRunning
          ? measuredAt - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
          : clockState.pausedAt
            ? new Date(clockState.pausedAt).getTime() - new Date(clockState.levelStartedAt).getTime() - (clockState.pausedDuration || 0)
            : 0;
        remainingMs = Math.max(0, levelDuration - elapsed);
        remaining_seconds = Math.max(0, Math.floor((levelDuration - elapsed) / 1000));
      }

      // Queue order for waiting alternates (first registered is next up).
      const alternateQueue = entries
        .filter(e => e.status === 'alternate')
        .sort((a, b) =>
          new Date(a.registered_at || a.created_at || 0) - new Date(b.registered_at || b.created_at || 0));
      const alternatePositions = new Map(alternateQueue.map((e, i) => [e.id, i + 1]));

      // Full entries list for the Players tab, ALL statuses (staff only).
      const canReadPayments = !isDeviceCaller && hasRole(caller.staff, CASHIER_VIEW_ROLES);
      const buildEntryRows = (rows) => rows.map(e => {
        const ver = extractEntryVerificationFields(e);
        const wave4 = extractWave4SeatFlags(e);
        return {
            entry_id: e.id,
            player_name: entryPlayerName(e, avatarMap[e.player_id]?.display_name),
            ...(e.metadata?.member_id ? { member_id: e.metadata.member_id } : {}),
            user_id: e.player_id,
            status: e.status,
            verified: ver.verified,
            verified_at: ver.verified_at,
            verified_by: ver.verified_by,
            pending_verification: ver.pending_verification,
            incoming_move: wave4.incoming_move,
            incoming_move_from: wave4.incoming_move_from,
            absent_marked: wave4.absent_marked,
            bounties_collected: wave4.bounties_collected,
            table_number: e.table_number,
            seat_number: e.seat_number,
            current_chips: e.current_chips,
            rebuy_count: e.rebuy_count || 0,
            addon_taken: e.addon_taken || false,
            finish_position: e.finish_position,
            eliminated_at: e.eliminated_at,
            payout_amount: e.payout_amount,
            // Never expose employee IDs or a payment timestamp on the floor.
            ...(canReadPayments ? {
              payout_paid: isEntryPayoutPaid(e),
              payout_voided: e.payout_status === 'voided',
              seat_award: Boolean(e.metadata?.won_seat || e.metadata?.satellite_seat_awarded),
            } : {}),
            registered_at: e.registered_at || e.created_at,
            queue_position: alternatePositions.get(e.id),
            ...(e.status === 'alternate' ? { seat_paid: isTableSeatPaid(e, tournament) } : {}),
            avatar_url: avatarMap[e.player_id]?.avatar_url || undefined,
            // Bounty state, only for tournaments that actually pay knockouts.
            // The TD needs the head value to read a PKO knockout out loud, and
            // the winnings to reconcile the cage.
            ...(bountyPerEntry > 0 ? {
              knockouts: e.bounties_collected || 0,
              // A player who is out has no head left to win.
              bounty_value: ['eliminated', 'cancelled', 'winner', 'cashed'].includes(e.status)
                ? 0
                : entryBountyValue(tournament, e),
              bounty_winnings: entryBountyWinnings(e)
            } : {}),
            // Most recent manual chip correction, so the Players tab can show
            // that a stack was overwritten and by how much without anyone
            // opening the audit log. The full capped history lives on
            // metadata.chip_corrections; only the tail is shipped because this
            // payload goes to every tablet and TV in the room.
            last_chip_correction: lastChipCorrection(e),
            ...(e.metadata?.last_ticket_correction ? { previous_ticket_name: e.metadata.last_ticket_correction.from } : {}),
            ...(e.metadata?.last_moved_from ? { last_moved_from: e.metadata.last_moved_from } : {}),
        };
      });

      // ── Response assembly ─────────────────────────────────────
      // Each section is attached only when the caller asked for it. A caller
      // that passed no ?include gets every section, byte for byte what this
      // route has always returned.
      const data = {
        defaultAnnouncerVoice: announcerConfig.defaultAnnouncerVoice,
        voiceRouting: announcerConfig.voiceRouting,
        customPaClips: announcerConfig.customPaClips,
      };

      data.tournament = {
            id: tournament.id,
            venue_id: tournament.venue_id,
            venue_name: venueDisplayBrand(tournament.poker_venues, tournament.venue_id).name,
            venue_logo_url: venueDisplayBrand(tournament.poker_venues, tournament.venue_id).logo_url,
            name: tournament.name,
            status: tournament.status,
            tournament_type: tournament.tournament_type,
            buyin_amount: tournament.buyin_amount,
            buyin_fee: tournament.buyin_fee,
            starting_chips: tournament.starting_chips,
            allows_rebuys: tournament.allows_rebuys,
            // 2026-07-25 audit fix: alias keys kept for clients, sourced from real columns
            rebuy_cost: rebuyPrice(tournament),
            rebuy_amount: tournament.rebuy_amount,
            max_rebuys: tournament.max_rebuys ?? null,
            // Which way a busted player can come back right now (liveTournaments.js).
            ...buyBackWindows(tournament),
            rebuy_chips: tournament.rebuy_chips,
            rebuy_levels: tournament.rebuy_end_level,
            rebuy_end_level: tournament.rebuy_end_level,
            allows_addon: tournament.allows_addon,
            addon_cost: tournament.addon_amount,
            addon_chips: tournament.addon_chips,
            late_registration_levels: tournament.late_registration_levels,
            guaranteed_pool: tournament.guaranteed_pool,
            started_at: tournament.actual_start,
            actual_start: tournament.actual_start,
            scheduled_start: tournament.scheduled_start,
            // commander_tournaments has no game_type column (the variant lives
            // in `variant`), so this has always serialised as absent. Left in
            // place so the column projection above is not blamed for it.
            game_type: tournament.game_type,
            payout_structure: tournament.payout_structure,
            custom_payouts: tournament.payout_structure,
            bounty_amount: tournament.bounty_amount,
            actual_prizepool: tournament.actual_prizepool,
            paying_places: tournament.paying_places,
            clock_color: tournament.settings?.clock_color,
            max_entries: tournament.max_entries,
            blind_structure: blindStructure,
            settings: isDeviceCaller
              ? sanitizeTournamentSettingsForDevice(tournament.settings)
              : (tournament.settings || {}),
            // Multi-day. The Control Center gates End Day / Resume Day on
            // is_multi_day, and shows Day N Of M from these.
            is_multi_day: tournament.is_multi_day || false,
            total_days: tournament.total_days || 1,
            current_day: tournament.current_day || 1,
            flight_label: tournament.flight_label || null,
            resume_time: tournament.resume_time || null,
      };

      if (isDeviceCaller && want('clock') && tournament.tournament_type === 'mystery_bounty') {
        data.mystery_inventory = clockMysteryInventory(tournamentSettings);
      }
      if (want('clock')) data.clock = {
            current_level: currentLevel,
            // Break rows share the array with playing levels, so the index is not
            // the level number. display_level counts playing levels only.
            display_level: (() => {
              let n = 0;
              for (let i = 0; i <= currentLevel && i < blindStructure.length; i++) {
                if (!blindStructure[i]?.is_break) n++;
              }
              return n;
            })(),
            current_blinds: currentBlinds,
            next_blinds: nextBlinds,
            after_break_blinds: afterBreakBlinds,
            clock_state: {
              ...(clockState || {}),
              remaining_seconds,
              remaining_ms: remainingMs,
              server_now_ms: measuredAt,
              pause_reason: tournament.status === 'paused' ? (clockState?.pause_reason || null) : null,
              total_paused_ms: computeTotalPausedMs(clockState, tournament.status === 'paused', Date.now()),
              ...(isDeviceCaller && Array.isArray(clockState?.pause_history)
                ? {
                    pause_history: clockState.pause_history.slice(-25).map((entry) => ({
                      pausedAt: entry?.pausedAt || null,
                      resumedAt: entry?.resumedAt || null,
                      reason: entry?.reason || null,
                      durationSeconds: Number.isFinite(Number(entry?.durationSeconds)) ? Number(entry.durationSeconds) : null,
                    })),
                  }
                : {}),
              // Unstarted scheduled/registration tournaments must report 'not_started'
              // instead of 'paused' so Play dispatches 'start' rather than 'resume'.
              status: ['scheduled', 'registration', 'registering'].includes(tournament.status) && !clockState?.levelStartedAt
                ? 'not_started'
                : (clockState?.isRunning ? 'running' : 'paused'),
              started_at: tournament.actual_start,
            },
            total_levels: blindStructure.length,
            // Late registration as this clock sees it, unscheduled breaks included (null when the event has none).
            late_registration: lateRegistrationFeed({ tournament, blindStructure, currentLevelIndex: currentLevel, remainingSeconds: remaining_seconds, clockState })
      };

      if (want('stats')) data.stats = {
            initial_entries: poolCounts.entries,
            total_entries: tournamentEntryTotal(poolCounts),
            // Field count: bagged players are still in the tournament. This is
            // the number the TD reads out, the number eliminate.js derives a
            // finish position from, and the number the payout screen sizes the
            // prize pool against, so it MUST include them.
            players_remaining: remainingEntries.length,
            // Of which are bagged (multi-day, no seat until the day resumes).
            players_bagged: baggedEntries.length,
            // Physically seated right now. Separate from players_remaining so
            // a screen that needs seat occupancy does not have to guess.
            players_seated: seatedEntries.length,
            players_eliminated: eliminatedEntries.length,
            ...(!isDeviceCaller && want('stacks') ? {
              last_eliminated: eliminatedEntries.filter(e => e.eliminated_at)
                .sort((a, b) => Date.parse(b.eliminated_at) - Date.parse(a.eliminated_at))[0]?.player_name || null,
            } : {}),
            players_registered: registeredEntries.length,
            players_verified: verifiedEntriesCount,
            players_pending_verification: pendingVerificationCount,
            players_alternate: entries.filter(e => e.status === 'alternate').length,
            total_rebuys: poolCounts.rebuys,
            total_addons: poolCounts.addons,
            prize_pool: prizePool,
            // Same ladder as the public clock and bust receipts. Only send prize
            // rows, never the underlying agreement or player identifiers.
            payouts: Array.isArray(tournament.final_payouts) && tournament.final_payouts.length
              ? dealPayoutTable(tournament.final_payouts, entries, dealSavedForFirst(tournament))
              : buildPayoutTable(tournament, prizePool, tournamentEntryTotal(poolCounts)).rows,
            collected_pool: collectedPool,
            overlay_amount: overlayAmount,
            // Bounty money collected, held OUT of the prize pool. Together the
            // two reconcile to what the cage actually took (plus fees).
            bounty_pool: bountyPool,
            bounty_per_entry: bountyPerEntry,
            total_chips: totalChips,
            total_chips_in_play: chipsInPlay,
            // withChipsIssued returns the original stored row when the independent
            // issue history is unavailable. Its fallback is not a reconciliation.
            ...(!isDeviceCaller ? {
              issued_chips: tournament !== storedTournament ? chipsInPlay : null,
              payment_status_visible: canReadPayments,
            } : {}),
            average_stack: avgStack,
            tables_active: tableNumbers.length,
            late_reg_open: lateRegOpen,
            // Levels of late reg left INCLUDING the one being played: at level
            // number N with a cutoff of L there are (L - N + 1) left, which is
            // 1 during the final late-reg level and 0 once it closes. The old
            // form used the raw array index and read one level high.
            levels_until_late_reg_closes: lateRegOpen
              ? Math.max(0, lateRegLevels - currentLevelNumber + 1)
              : 0,
            // True once the re-entry window closes - signals that auto-break is now active
            re_entry_period_over: currentLevelNumber > Math.max(
              tournament.rebuy_end_level || 0,
              lateRegLevels
            ),

            // Chip counts board: a bagged stack is a real stack and the
            // overnight chip leader is usually the headline of the day.
            // One row per remaining player, so it is opt-out for the screens
            // that only need the counts (?include= without `stacks`).
            ...(want('stacks') && !isDeviceCaller ? {
              player_stacks: remainingEntries
                .filter(e => e.current_chips > 0)
                .map(e => ({ name: entryPlayerName(e, avatarMap[e.player_id]?.display_name), chips: e.current_chips }))
            } : {})
      };

      if (want('alerts')) data.alerts = {
            imbalanced,
            can_break_table: canBreakTable,
            hand_for_hand: clockState?.hand_for_hand || false,
            on_break: clockState?.on_break || false,
            // B-30: manual break countdown (null for a structure break row).
            break_ends_at: clockState?.on_break ? (clockState.break_ends_at || null) : null,
            estimated_resume_at: tournament.status === 'paused' ? (clockState?.estimated_resume_at || null) : null,
            final_hands: clockState?.final_hands || null,
            final_table: tournament.status === 'final_table' || clockState?.final_table === true || clockState?.pre_break_status === 'final_table',
            seat_conflicts: isDeviceCaller
              ? seatConflicts.filter((c) => Number(c.table_number) === Number(caller.tableNumber))
              : seatConflicts
      };

      if (want('tables')) {
        data.tables = tables;
        data.dealer_strings = dealerStrings((dbTablesRes.data || []).filter(t => t.tournament_id === tournament.id), tournamentSettings.dealer_string_ends);
      }

      // Waiting alternates in queue order, full entries list, and eliminated roster
      // are staff-only (omitted for paired single-table devices).
      if (!isDeviceCaller && want('alternates')) data.alternates = alternateQueue.map((e, i) => ({
            entry_id: e.id,
            player_name: entryPlayerName(e, avatarMap[e.player_id]?.display_name),
            avatar_url: avatarMap[e.player_id]?.avatar_url || undefined,
            queue_position: i + 1,
            waiting_since: e.registered_at || e.created_at || null,
            seat_paid: isTableSeatPaid(e, tournament)
      }));

      if (!isDeviceCaller && want('entries')) {
        // Pagination is a payload control, not a database one: the stats,
        // the table map and the alerts all have to see the WHOLE field, so
        // the rows are read either way and only the slice is serialised.
        // No entries_limit means the whole list, exactly as before.
        const { rows: entryPage, page: entriesPageMeta } = paginateEntries(rosterById, req.query);
        if (entriesPageMeta) data.entries_page = entriesPageMeta;
        data.entries = buildEntryRows(entriesPageMeta ? entryPage : entries);
      }

      if (!isDeviceCaller && want('eliminated')) data.eliminated = eliminatedEntries
            .sort((a, b) => (b.finish_position || 999) - (a.finish_position || 999))
            .slice(0, 20)
            .map(e => ({
              entry_id: e.id,
              player_name: entryPlayerName(e, avatarMap[e.player_id]?.display_name),
              finish_position: e.finish_position,
              eliminated_at: e.eliminated_at,
              payout_amount: e.payout_amount
            }));

      if (wantsPreset) {
        // A read failure leaves the clock usable and lets the next
        // refresh try again without erasing the last confirmed preset.
        if (presetRes.row !== undefined) data.preset = presetRes.row;
        if (presetRes.rule) data.preset_rule = { source: presetRes.rule.source, next_change_ms: presetRes.rule.next_change_ms };
      }

      // Wave 8 telemetry: live TDA penalty orbit countdown for both staff and paired table tablets
      const wave8State = (tournamentSettings.wave8_state && typeof tournamentSettings.wave8_state === 'object' && !Array.isArray(tournamentSettings.wave8_state))
        ? tournamentSettings.wave8_state
        : {};
      const rawTdaPenalties = Array.isArray(wave8State.tda_penalties) ? wave8State.tda_penalties : [];
      const scopedTdaPenalties = isDeviceCaller
        ? rawTdaPenalties.filter((p) => p && Number(p.table_number) === Number(caller.tableNumber))
        : rawTdaPenalties;
      const tdaTablePlayers = isDeviceCaller
        ? (Number(tableConfigs[caller.tableNumber]) || Number(tournamentSettings.table_max) || 9)
        : (Number(tournamentSettings.table_max) || 9);
      data.wave8_telemetry = {
        tda_rulings: evaluateTdaPenaltyAndRuling(scopedTdaPenalties, { table_players: tdaTablePlayers }),
      };

      const responseBody = { success: true, data };
      return res.status(200).json(responseBody);
    } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
      console.error('Floor view error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
