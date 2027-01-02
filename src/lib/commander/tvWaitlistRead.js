import { cashWaitlistProjection } from './cashWaitlist';
import { venueDisplayBrand } from './venueDisplayBrand';
import { activeDeskWaitlist } from './activeDeskWaitlist';
import { deadlineElapsed } from './waitlistDeadline';
import { withCalledTables } from './waitlistCalledTables';
import { withLiveWaits } from './waitEstimate';
import { remoteHoldMinutes, isRemoteHoldOverdue, withHoldExpiry, entrySource } from './remoteHold';
import { hasPublicWaitlist } from './publicWaitlistAccess';
import { shortDisplayName } from './deviceCredential';
import { annotateRunningNow, onlyRunningWindowed } from './promotionSchedule';
import { venueTimeZone } from './businessDate';
import { normalizeVenueThemeConfig } from '@smarter-poker/commander-shared/lib/commander/themeMode';
import { readRoomGameCatalog } from './roomGameNames';
import { readMustMoveStatus } from './mustMoveStatusRead';
import { feederBoards } from './feederDisplay';

const DESK_DISPLAY_KEYS = ['headerColor', 'accentColor', 'bgColor', 'cardBgColor', 'textColor', 'borderColor', 'logoUrl', 'tickerMessage', 'gameTypes', 'playerFontSize', 'waitlistTheme'];
const TV_WAITLIST_SETTINGS_SELECT = [
  'club_logo_url',
  'show_player_names_on_display',
  'auto_refresh_interval',
  ...DESK_DISPLAY_KEYS.map((key) => `desk_${key}:desk_customization->${key}`),
  'theme_config:desk_customization->tc_config->theme_config',
  'call_in_hold_minutes:desk_customization->tc_config->call_in_hold_minutes',
].join(', ');
const QUEUE_DISPLAY_KEYS = ['id', 'game_type', 'stakes', 'position', 'status', 'signup_method', 'created_at', 'called_at', 'last_called_at', 'call_count', 'call_expires_at', 'checked_in_at', 'hold_expires_at', 'called_table_number', 'place_in_line', 'live_wait_minutes'];
const TABLE_DISPLAY_KEYS = ['id', 'table_number', 'game_type', 'stakes', 'status', 'current_game_id'];
const GAME_DISPLAY_KEYS = ['game_type', 'stakes', 'status'];
const pick = (row, keys) => Object.fromEntries(keys.filter(key => row?.[key] !== undefined).map(key => [key, row[key]]));

function extractProjectedDeskDisplay(row) {
  const out = {};
  const legacyDesk =
    row?.desk_customization && typeof row.desk_customization === 'object' && !Array.isArray(row.desk_customization)
      ? row.desk_customization
      : null;
  for (const key of DESK_DISPLAY_KEYS) {
    const alias = `desk_${key}`;
    if (row && row[alias] !== undefined) {
      if (row[alias] !== null) out[key] = row[alias];
    } else if (legacyDesk && legacyDesk[key] !== undefined) {
      out[key] = legacyDesk[key];
    }
  }
  return out;
}

/** Read-only projection for a verified, same-room TV. Never returns staff settings or player contacts. */
export async function readTvWaitlistSettings(db, venueId) {
  const [settings, venue] = await Promise.all([
    db.from('commander_venue_settings').select(TV_WAITLIST_SETTINGS_SELECT).eq('venue_id', venueId).maybeSingle(),
    db.from('poker_venues').select('id, name, logo_url, timezone, is_active, is_suppressed, canonical_venue_id').eq('id', venueId).maybeSingle(),
  ]);
  if (settings.error) throw settings.error;
  if (venue.error) throw venue.error;
  if (!venue.data) throw new Error('TV Venue Not Found');
  const row = settings.data || {};
  const timeZone = venueTimeZone(venue.data);
  const rawThemeConfig =
    row.theme_config !== undefined
      ? row.theme_config
      : row.desk_customization?.tc_config?.theme_config;
  return {
    settings: {
      venue_profile: {
        id: venue.data.id,
        ...venueDisplayBrand({ ...venue.data, club_logo_url: row.club_logo_url }, venueId),
        timezone: timeZone,
        public_waitlist_available: hasPublicWaitlist(venue.data) || (Number(venue.data.id) === 1996 && venue.data.canonical_venue_id == null),
      },
      show_player_names_on_display: row.show_player_names_on_display === true,
      auto_refresh_interval: row.auto_refresh_interval,
      desk_customization: extractProjectedDeskDisplay(row),
      theme_config: normalizeVenueThemeConfig(rawThemeConfig),
    },
    holdMinutes: remoteHoldMinutes(row),
    timeZone,
  };
}

/**
 * The feeder lists a room TV prints under a game: every movable player on the
 * feeder tables of a main table, by time seated, named per the room's
 * show-names setting for displays. The must-move read runs only when the room
 * has a feeder; a failed read prints no feeder list and never fails the board.
 */
export async function readTvFeederLists(db, venueId, { showNames = false, games = null } = {}) {
  try {
    let active = games;
    if (!Array.isArray(active)) {
      const read = await db.from('commander_games').select('id, status, is_must_move, parent_game_id').eq('venue_id', venueId).in('status', ['waiting', 'running']);
      if (read.error) throw read.error;
      active = read.data || [];
    }
    if (!active.some(game => game?.is_must_move && game.parent_game_id && ['waiting', 'running'].includes(game.status))) return [];
    const status = await readMustMoveStatus(db, venueId);
    return feederBoards(status.must_move_groups, { nameOf: name => (showNames ? name : shortDisplayName(name)) });
  } catch (error) {
    console.warn('[tvWaitlistRead] Feeder List Read Failed:', error?.message || error);
    return [];
  }
}

/** What the board needs beyond the lists: the room's game names and its feeder lists. For a signed-in staff screen. */
export async function readTvBoardExtras(db, venueId) {
  const settings = await db.from('commander_venue_settings').select('show_player_names_on_display').eq('venue_id', venueId).maybeSingle();
  if (settings.error) throw settings.error;
  const [game_catalog, feeder_lists] = await Promise.all([
    readRoomGameCatalog(db, venueId),
    readTvFeederLists(db, venueId, { showNames: settings.data?.show_player_names_on_display === true }),
  ]);
  return { game_catalog, feeder_lists };
}

export async function readTvWaitlistBoard(db, venueId) {
  const [{ settings, holdMinutes, timeZone }, tables, games, list, promotions, announcements, gameCatalog] = await Promise.all([
    readTvWaitlistSettings(db, venueId),
    // Match the staff board's game-label fallback and maintenance-table filter,
    // while keeping seats, game settings and staff-only fields off the TV.
    db.from('commander_tables').select('id, table_number, game_type, stakes, status, mode, table_purpose, tournament_id, current_game_id, commander_games!commander_games_table_id_fkey(id, table_id, game_type, stakes, status)').eq('venue_id', venueId).order('table_number'),
    db.from('commander_games').select('id, table_id, game_type, stakes, status, is_must_move, parent_game_id').eq('venue_id', venueId),
    activeDeskWaitlist(db, venueId),
    db.from('commander_promotions').select('*').eq('venue_id', venueId).eq('status', 'active').limit(100),
    db.from('commander_club_announcements').select('id, title, message, starts_at, expires_at, target_all').eq('venue_id', venueId).order('created_at', { ascending: false }).limit(100),
    readRoomGameCatalog(db, venueId),
  ]);
  for (const result of [tables, games, list, promotions, announcements]) if (result.error) throw result.error;
  const now = Date.now();
  const active = (list.data || []).filter(row => !deadlineElapsed(row, now) && !isRemoteHoldOverdue(row, holdMinutes, now));
  const rows = withHoldExpiry(await withCalledTables(db, venueId, await withLiveWaits(db, venueId, active)), holdMinutes);
  const cash = cashWaitlistProjection({ tables: tables.data || [], games: games.data || [], waitlist: rows, gameTypes: settings.desk_customization?.gameTypes });
  const feederLists = await readTvFeederLists(db, venueId, { showNames: settings.show_player_names_on_display === true, games: games.data || [] });
  return {
    settings,
    game_catalog: gameCatalog,
    feeder_lists: feederLists,
    excluded_game_keys: cash.excludedGameKeys,
    tables: cash.tables.map(table => ({
      ...pick(table, TABLE_DISPLAY_KEYS),
      commander_games: (Array.isArray(table.commander_games) ? table.commander_games : [])
        .map(game => pick(game, GAME_DISPLAY_KEYS)),
    })),
    waitlist: cash.waitlist.map(row => ({ ...pick(row, QUEUE_DISPLAY_KEYS), signup_method: entrySource(row), player_name: settings.show_player_names_on_display ? row.player_name : shortDisplayName(row.player_name) })),
    promotions: onlyRunningWindowed(annotateRunningNow(promotions.data || [], new Date(now), timeZone))
      .filter(row => row.is_active !== false && !['ended', 'not_started'].includes(row.window?.reason))
      .map(row => pick(row, ['id', 'name', 'promotion_type', 'prize_value', 'status', 'is_active'])),
    announcements: (announcements.data || []).filter(row => row.target_all !== false && (!row.starts_at || Date.parse(row.starts_at) <= now) && (!row.expires_at || Date.parse(row.expires_at) > now)),
  };
}
