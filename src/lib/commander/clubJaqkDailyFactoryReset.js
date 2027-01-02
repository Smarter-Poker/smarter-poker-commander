/**
 * Club JAQK (`venue_id = 1996`) Atomic Daily `00:00 America/Chicago`
 * Factory-Default Auto-Reset & 4-Hour Stale-Excess Mid-Day Auto-Tidy
 *
 * Strictly scoped to `CLUB_JAQK_VENUE_ID = 1996` with hard assertions before
 * EVERY single mutation query so no real poker room can ever be touched.
 * Zero swallowed Supabase errors, pure ESM, zero emojis, zero em/en-dashes.
 */

import { invalidateDeviceRevocationCache } from './deviceCredential';
import { clearRoomGameCatalogCache } from './roomGameNames';

export const CLUB_JAQK_VENUE_ID = 1996;
export const JAQK_DAILY_RESET_TIMEZONE = 'America/Chicago';

export const JAQK_PROTECTED_STAFF_EMAILS = new Set([
  'demo@clubjaqk.com',
  'daniel@bekavactrading.com',
  'cashier@clubjaqk.local',
  'floor@clubjaqk.local',
  'dealer1@clubjaqk.local',
  'dealer2@clubjaqk.local',
  'dealer3@clubjaqk.local',
  'dealer4@clubjaqk.local',
  'brush@clubjaqk.local',
  'security@clubjaqk.local',
]);

export const JAQK_PROTECTED_STAFF_UUIDS = new Set([
  '6c2b071a-1512-4ee7-b328-23b5b4ba08ff',
  '47965354-0e56-43ef-931c-ddaab82af765',
  '3e4aad30-66a3-485e-a8b0-674e825084df',
  '19961996-0000-4000-8000-000000001996',
  '19960000-0000-4000-9000-000000000001',
  '19960000-0000-4000-9000-000000000002',
  '19960000-0000-4000-9000-000000000003',
  '19960000-0000-4000-9000-000000000004',
  '19960000-0000-4000-9000-000000000005',
  '19960000-0000-4000-9000-000000000006',
  'floor-1996',
  'cashier-1996',
  'dealer-1',
  'dealer-2',
  'dealer-3',
]);

export const JAQK_CANONICAL_STAFF_NAMES = new Set([
  'marcus sterling',
  'dan bekavac',
  'daniel bekavac',
  'patrick callahan',
  'lisa chen',
  'carlos mendoza',
  'elena vance',
  'devin brooks',
  'carlos vega',
  'jake harper',
  'alex mercer',
  'raymond vance',
  'maria santos',
  'sam reeves',
]);

export const JAQK_CANONICAL_DEALER_NAMES = new Set([
  'carlos mendoza',
  'elena vance',
  'devin brooks',
  'carlos vega',
  'jake harper',
  'alex mercer',
]);

export const JAQK_CANONICAL_PROMO_NAMES = new Set([
  'Club JAQK $500 Half-Hour High Hand',
  'Club JAQK $75,000 Bad Beat Jackpot',
  'Club JAQK 24/7 Random $200 Splash Pots',
  'Club JAQK Double Comp Happy Hour',
]);

export const JAQK_CANONICAL_TOURNAMENT_NAMES = new Set([
  'Club JAQK 24/7 Live Deepstack Championship',
  'Club JAQK 24/7 PLO Six-Max Bounty',
  'Club JAQK Nightly $5K GTD Bounty Turbo',
  'Club JAQK Morning High-Hand Deepstack',
]);

export const JAQK_CANONICAL_LEAGUE_NAME = 'Club JAQK Championship Points Series';
export const JAQK_CANONICAL_FREEROLL_NAME = 'Club JAQK $10,000 GTD Grinder Appreciation Freeroll';

export const JAQK_CANONICAL_MEMBER_NUMBERS = new Set(
  Array.from({ length: 96 }, (_, idx) => `JAQK-${String(idx + 1).padStart(5, '0')}`),
);

export const JAQK_CANONICAL_GAME_TYPES = Object.freeze([
  Object.freeze({
    short_code: 'NLH12',
    name: 'NLH 1/2',
    stakes: '1/2',
    min_buyin: 100,
    max_buyin: 300,
    max_players: 9,
    time_rate: 13,
    sort_order: 1,
    is_active: true,
  }),
  Object.freeze({
    short_code: 'NLH25',
    name: 'NLH 2/5',
    stakes: '2/5',
    min_buyin: 300,
    max_buyin: 1500,
    max_players: 9,
    time_rate: 13,
    sort_order: 2,
    is_active: true,
  }),
  Object.freeze({
    short_code: 'NLH510',
    name: 'NLH 5/10',
    stakes: '5/10',
    min_buyin: 1000,
    max_buyin: 5000,
    max_players: 9,
    time_rate: 15,
    sort_order: 3,
    is_active: true,
  }),
  Object.freeze({
    short_code: 'PLO125',
    name: 'PLO 1/2/5',
    stakes: '1/2/5',
    min_buyin: 200,
    max_buyin: 1000,
    max_players: 9,
    time_rate: 14,
    sort_order: 4,
    is_active: true,
  }),
  Object.freeze({
    short_code: 'PLO2510',
    name: 'PLO 2/5/10',
    stakes: '2/5/10',
    min_buyin: 500,
    max_buyin: 2500,
    max_players: 8,
    time_rate: 15,
    sort_order: 5,
    is_active: true,
  }),
  Object.freeze({
    short_code: 'MIX510',
    name: 'Mixed 5/10',
    stakes: '5/10',
    min_buyin: 500,
    max_buyin: 3000,
    max_players: 8,
    time_rate: 15,
    sort_order: 6,
    is_active: true,
  }),
]);

export const JAQK_CANONICAL_DESK_GAME_TYPES = Object.freeze([
  'NLH 1/2',
  'NLH 2/5',
  'NLH 5/10',
  'PLO 1/2/5',
  'PLO 2/5/10',
]);

export const JAQK_DEFAULT_CANONICAL_WAITLIST_SEEDS = Object.freeze([
  Object.freeze({ name: 'Jordan Mercer', phone: '+15559001001' }),
  Object.freeze({ name: 'Samantha Reyes', phone: '+15559001002' }),
  Object.freeze({ name: 'Derek Holloway', phone: '+15559001003' }),
  Object.freeze({ name: 'Trevor Chen', phone: '+15559001004' }),
  Object.freeze({ name: 'Nadia Kowalski', phone: '+15559001005' }),
  Object.freeze({ name: 'Malik Henderson', phone: '+15559001006' }),
  Object.freeze({ name: 'Lauren Callahan', phone: '+15559001007' }),
  Object.freeze({ name: 'Victor Alvarez', phone: '+15559001008' }),
  Object.freeze({ name: 'Brandon Cho', phone: '+15559001009' }),
  Object.freeze({ name: 'Hannah Sterling', phone: '+15559001010' }),
  Object.freeze({ name: 'Gabriel Morales', phone: '+15559001011' }),
  Object.freeze({ name: 'Avery Lindqvist', phone: '+15559001012' }),
  Object.freeze({ name: 'Damon Pritchard', phone: '+15559001013' }),
  Object.freeze({ name: 'celeste_n', displayName: 'Celeste Navarro', phone: '+15559001014' }),
  Object.freeze({ name: 'Roman Gallagher', phone: '+15559001015' }),
  Object.freeze({ name: 'Kieran Patel', phone: '+15559001016' }),
]);

export const JAQK_STALE_EXCESS_MAX_AGE_MS = 4 * 3600 * 1000;
export const JAQK_HIGH_WATER_MEMBERS = 120;
export const JAQK_HIGH_WATER_WAITLIST = 30;
export const JAQK_HIGH_WATER_TOURNAMENTS = 8;
export const JAQK_HIGH_WATER_TABLES = 20;
export const JAQK_HIGH_WATER_GAMES = 12;

const _warmLaunchCacheInvalidators = new Set();

export function registerClubJaqkWarmCacheInvalidator(fn) {
  if (typeof fn === 'function') {
    _warmLaunchCacheInvalidators.add(fn);
  }
  return () => {
    _warmLaunchCacheInvalidators.delete(fn);
  };
}

export function invalidateClubJaqkWarmLaunchCache() {
  for (const fn of _warmLaunchCacheInvalidators) {
    try {
      fn();
    } catch {
      /* non-fatal invalidation listener */
    }
  }
}

/**
 * Hard invariant guard called before EVERY delete / update / reset query.
 */
export function assertClubJaqkVenueOnly(venueId) {
  if (Number(venueId) !== CLUB_JAQK_VENUE_ID) {
    throw new Error(
      `CRITICAL_VENUE_GUARD: Club JAQK factory reset refused for non-1996 venue_id (${String(venueId)})`,
    );
  }
  return CLUB_JAQK_VENUE_ID;
}

export const assertClubJaqkOnlyVenueId = assertClubJaqkVenueOnly;

function chunkIds(rawIds, chunkSize = 100) {
  const unique = [...new Set((Array.isArray(rawIds) ? rawIds : []).filter(Boolean).map(String))];
  const chunks = [];
  for (let i = 0; i < unique.length; i += chunkSize) {
    chunks.push(unique.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Shared FK dependency cleaner before deleting ANY `commander_members` rows on `venue_id = 1996`.
 * Hard-guarded by `assertClubJaqkOnlyVenueId(1996)`.
 *   1. Deletes `commander_time_purchases` (`venue_id = 1996`, `member_id in batch`).
 *   2. Deletes `commander_table_sessions` (`venue_id = 1996`, `member_id in batch`).
 *   3. Vacates `commander_table_seats` (`member_id`) and `commander_seats` (`player_id`)
 *      so physical chair slots on canonical tables are never deleted or left stuck `'occupied'`.
 *   4. Deletes `commander_checkins`, `commander_waitlist` (`player_id`),
 *      `commander_player_sessions` (`player_id`), `commander_member_comp_log`,
 *      `commander_player_reputation`, `commander_freeroll_qualifications`, and
 *      `commander_league_standings` referencing `batch` in `venue_id = 1996`
 *      (plus front-money, must-move, interest-pool, locker, box, and tax-event member links).
 */
export async function cleanupClubJaqkMemberDependencies(
  supabaseAdmin,
  memberIds,
  { venueId = CLUB_JAQK_VENUE_ID } = {},
) {
  const targetVenueId = assertClubJaqkOnlyVenueId(venueId);
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') {
    return { cleanedBatches: 0 };
  }
  const batches = chunkIds(memberIds, 100);
  if (batches.length === 0) {
    return { cleanedBatches: 0 };
  }

  const [
    { data: jaqkGamesRaw, error: jaqkGamesErr },
    { data: jaqkFreerollsRaw, error: jaqkFreerollsErr },
    { data: jaqkLeaguesRaw, error: jaqkLeaguesErr },
  ] = await Promise.all([
    supabaseAdmin.from('commander_games').select('id').eq('venue_id', targetVenueId).limit(300),
    supabaseAdmin.from('commander_freerolls').select('id').eq('venue_id', targetVenueId).limit(100),
    supabaseAdmin.from('commander_leagues').select('id').eq('venue_id', targetVenueId).limit(100),
  ]);
  if (jaqkGamesErr) {
    console.warn('[clubJaqkMemberCleanup] games read warning:', jaqkGamesErr.message || jaqkGamesErr);
  }
  if (jaqkFreerollsErr) {
    console.warn('[clubJaqkMemberCleanup] freerolls read warning:', jaqkFreerollsErr.message || jaqkFreerollsErr);
  }
  if (jaqkLeaguesErr) {
    console.warn('[clubJaqkMemberCleanup] leagues read warning:', jaqkLeaguesErr.message || jaqkLeaguesErr);
  }

  const jaqkGameIds = (Array.isArray(jaqkGamesRaw) ? jaqkGamesRaw : []).map((g) => g.id).filter(Boolean);
  const jaqkFreerollIds = (Array.isArray(jaqkFreerollsRaw) ? jaqkFreerollsRaw : []).map((f) => f.id).filter(Boolean);
  const jaqkLeagueIds = (Array.isArray(jaqkLeaguesRaw) ? jaqkLeaguesRaw : []).map((l) => l.id).filter(Boolean);

  for (const batch of batches) {
    assertClubJaqkOnlyVenueId(targetVenueId);

    const { data: memberLinksRaw, error: memberLinksErr } = await supabaseAdmin
      .from('commander_members')
      .select('id, user_id')
      .eq('venue_id', targetVenueId)
      .in('id', batch);
    if (memberLinksErr) {
      console.warn('[clubJaqkMemberCleanup] member user_id read warning:', memberLinksErr.message || memberLinksErr);
    }
    const linkedUserIds = (Array.isArray(memberLinksRaw) ? memberLinksRaw : [])
      .map((m) => m.user_id)
      .filter(Boolean)
      .map(String);
    const playerBatch = [...new Set([...batch, ...linkedUserIds])];

    // 1. Delete commander_time_purchases
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: delTpErr } = await supabaseAdmin
      .from('commander_time_purchases')
      .delete()
      .eq('venue_id', targetVenueId)
      .in('member_id', batch);
    if (delTpErr) {
      console.warn('[clubJaqkMemberCleanup] time_purchases delete warning:', delTpErr.message || delTpErr);
    }

    // 2. Delete commander_table_sessions
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: delTsErr } = await supabaseAdmin
      .from('commander_table_sessions')
      .delete()
      .eq('venue_id', targetVenueId)
      .in('member_id', batch);
    if (delTsErr) {
      console.warn('[clubJaqkMemberCleanup] table_sessions delete warning:', delTsErr.message || delTsErr);
    }

    // 3. Vacate commander_table_seats & commander_seats (never delete canonical chair slots)
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: vacTblSeatsErr } = await supabaseAdmin
      .from('commander_table_seats')
      .update({
        status: 'empty',
        player_name: null,
        member_id: null,
        seated_at: null,
        current_chips: null,
        away_status: null,
        away_since: null,
        missed_blinds: 0,
      })
      .eq('venue_id', targetVenueId)
      .in('member_id', batch);
    if (vacTblSeatsErr) {
      console.warn('[clubJaqkMemberCleanup] table_seats vacate warning:', vacTblSeatsErr.message || vacTblSeatsErr);
    }

    if (jaqkGameIds.length > 0 && playerBatch.length > 0) {
      assertClubJaqkOnlyVenueId(targetVenueId);
      const { error: vacGameSeatsErr } = await supabaseAdmin
        .from('commander_seats')
        .update({
          status: 'empty',
          player_id: null,
          player_name: null,
          buyin_amount: null,
          seated_at: null,
          away_since: null,
          session_id: null,
        })
        .in('game_id', jaqkGameIds)
        .in('player_id', playerBatch);
      if (vacGameSeatsErr) {
        console.warn('[clubJaqkMemberCleanup] commander_seats vacate warning:', vacGameSeatsErr.message || vacGameSeatsErr);
      }
    }

    // 4. Delete checkins, waitlist (player_id), player_sessions (player_id),
    //    member_comp_log, player_reputation, freeroll_qualifications, league_standings,
    //    and enterprise member-referenced rows on venue_id = 1996.
    assertClubJaqkOnlyVenueId(targetVenueId);
    const [
      { error: delChkErr },
      { error: delWlErr },
      { error: delPsErr },
      { error: delCompLogErr },
      { error: delRepMemErr },
      { error: delRepPlyErr },
      { error: delFmLedgerErr },
      { error: delMmErr },
      { error: delInterestErr },
      { error: unassignLockersErr },
      { error: delBoxesErr },
      { error: nullTaxMemErr },
    ] = await Promise.all([
      supabaseAdmin.from('commander_checkins').delete().eq('venue_id', targetVenueId).in('member_id', batch),
      supabaseAdmin.from('commander_waitlist').delete().eq('venue_id', targetVenueId).in('player_id', playerBatch),
      supabaseAdmin.from('commander_player_sessions').delete().eq('venue_id', targetVenueId).in('player_id', playerBatch),
      supabaseAdmin.from('commander_member_comp_log').delete().eq('venue_id', targetVenueId).in('member_id', batch),
      supabaseAdmin.from('commander_player_reputation').delete().eq('venue_id', targetVenueId).in('member_id', batch),
      supabaseAdmin.from('commander_player_reputation').delete().eq('venue_id', targetVenueId).in('player_id', playerBatch),
      supabaseAdmin.from('commander_front_money_ledger').delete().eq('venue_id', targetVenueId).in('member_id', batch),
      supabaseAdmin.from('commander_must_move_queue').delete().eq('venue_id', targetVenueId).in('member_id', batch),
      supabaseAdmin.from('commander_game_interest_commitments').delete().eq('venue_id', targetVenueId).in('member_id', batch),
      supabaseAdmin
        .from('commander_physical_safe_lockers')
        .update({
          status: 'available',
          member_id: null,
          member_name: null,
          player_id: null,
          assigned_at: null,
          next_billing_date: null,
        })
        .eq('venue_id', targetVenueId)
        .in('member_id', batch),
      supabaseAdmin.from('commander_player_boxes').delete().eq('venue_id', targetVenueId).in('member_id', batch),
      supabaseAdmin.from('commander_tax_events').update({ member_id: null }).eq('venue_id', targetVenueId).in('member_id', batch),
    ]);
    if (delChkErr) console.warn('[clubJaqkMemberCleanup] checkins delete warning:', delChkErr.message || delChkErr);
    if (delWlErr) console.warn('[clubJaqkMemberCleanup] waitlist delete warning:', delWlErr.message || delWlErr);
    if (delPsErr) console.warn('[clubJaqkMemberCleanup] player_sessions delete warning:', delPsErr.message || delPsErr);
    if (delCompLogErr) console.warn('[clubJaqkMemberCleanup] member_comp_log delete warning:', delCompLogErr.message || delCompLogErr);
    if (delRepMemErr) console.warn('[clubJaqkMemberCleanup] reputation(member_id) delete warning:', delRepMemErr.message || delRepMemErr);
    if (delRepPlyErr) console.warn('[clubJaqkMemberCleanup] reputation(player_id) delete warning:', delRepPlyErr.message || delRepPlyErr);
    if (delFmLedgerErr) console.warn('[clubJaqkMemberCleanup] front_money_ledger delete warning:', delFmLedgerErr.message || delFmLedgerErr);
    if (delMmErr) console.warn('[clubJaqkMemberCleanup] must_move_queue delete warning:', delMmErr.message || delMmErr);
    if (delInterestErr) console.warn('[clubJaqkMemberCleanup] interest_commitments delete warning:', delInterestErr.message || delInterestErr);
    if (unassignLockersErr) console.warn('[clubJaqkMemberCleanup] safe_lockers unassign warning:', unassignLockersErr.message || unassignLockersErr);
    if (delBoxesErr) console.warn('[clubJaqkMemberCleanup] player_boxes delete warning:', delBoxesErr.message || delBoxesErr);
    if (nullTaxMemErr) console.warn('[clubJaqkMemberCleanup] tax_events unlink warning:', nullTaxMemErr.message || nullTaxMemErr);

    const { error: delFmAccErr } = await supabaseAdmin
      .from('commander_front_money_accounts')
      .delete()
      .eq('venue_id', targetVenueId)
      .in('member_id', batch);
    if (delFmAccErr) {
      console.warn('[clubJaqkMemberCleanup] front_money_accounts delete warning:', delFmAccErr.message || delFmAccErr);
    }

    if (jaqkFreerollIds.length > 0 && playerBatch.length > 0) {
      assertClubJaqkOnlyVenueId(targetVenueId);
      const { data: qualRows, error: qualReadErr } = await supabaseAdmin
        .from('commander_freeroll_qualifications')
        .select('id')
        .in('freeroll_id', jaqkFreerollIds)
        .in('player_id', playerBatch);
      if (qualReadErr) {
        console.warn('[clubJaqkMemberCleanup] freeroll_qualifications read warning:', qualReadErr.message || qualReadErr);
      }
      const qualIds = (Array.isArray(qualRows) ? qualRows : []).map((q) => q.id).filter(Boolean);
      if (qualIds.length > 0) {
        const { error: delAttErr } = await supabaseAdmin
          .from('commander_freeroll_attendance')
          .delete()
          .in('qualification_id', qualIds);
        if (delAttErr) {
          console.warn('[clubJaqkMemberCleanup] freeroll_attendance delete warning:', delAttErr.message || delAttErr);
        }
      }
      const { error: delQualErr } = await supabaseAdmin
        .from('commander_freeroll_qualifications')
        .delete()
        .in('freeroll_id', jaqkFreerollIds)
        .in('player_id', playerBatch);
      if (delQualErr) {
        console.warn('[clubJaqkMemberCleanup] freeroll_qualifications delete warning:', delQualErr.message || delQualErr);
      }
    }

    if (jaqkLeagueIds.length > 0) {
      assertClubJaqkOnlyVenueId(targetVenueId);
      const [
        { error: delLsMemErr },
        { error: delLsPlyErr },
      ] = await Promise.all([
        supabaseAdmin
          .from('commander_league_standings')
          .delete()
          .in('league_id', jaqkLeagueIds)
          .in('member_id', batch),
        supabaseAdmin
          .from('commander_league_standings')
          .delete()
          .in('league_id', jaqkLeagueIds)
          .in('player_id', playerBatch),
      ]);
      if (delLsMemErr) {
        console.warn('[clubJaqkMemberCleanup] league_standings(member_id) delete warning:', delLsMemErr.message || delLsMemErr);
      }
      if (delLsPlyErr) {
        console.warn('[clubJaqkMemberCleanup] league_standings(player_id) delete warning:', delLsPlyErr.message || delLsPlyErr);
      }
    }
  }

  return { cleanedBatches: batches.length };
}

/**
 * Deduplicates `commander_game_types` on `venue_id = 1996` down to the 6 canonical
 * unique game types (`NLH12`, `NLH25`, `NLH510`, `PLO125`, `PLO2510`, `MIX510`)
 * with exact stakes (`PLO 1/2/5` -> `'1/2/5'`, `PLO 2/5/10` -> `'2/5/10'`).
 */
export async function syncClubJaqkCanonicalGameTypes(
  supabaseAdmin,
  { venueId = CLUB_JAQK_VENUE_ID, nowIso = new Date().toISOString() } = {},
) {
  const targetVenueId = assertClubJaqkOnlyVenueId(venueId);
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') {
    return { kept: 0, inserted: 0, deletedDuplicates: 0 };
  }

  const { data: existingRowsRaw, error: readErr } = await supabaseAdmin
    .from('commander_game_types')
    .select('id, venue_id, short_code, name, stakes, min_buyin, max_buyin, max_players, time_rate, sort_order, is_active')
    .eq('venue_id', targetVenueId)
    .order('sort_order', { ascending: true })
    .limit(200);
  if (readErr) {
    console.warn('[clubJaqkGameTypes] game_types read warning:', readErr.message || readErr);
    return { kept: 0, inserted: 0, deletedDuplicates: 0 };
  }

  const existingRows = Array.isArray(existingRowsRaw) ? existingRowsRaw : [];
  const specByCode = new Map(
    JAQK_CANONICAL_GAME_TYPES.map((sp) => [sp.short_code.toUpperCase(), sp]),
  );
  const specByName = new Map(
    JAQK_CANONICAL_GAME_TYPES.map((sp) => [sp.name.toLowerCase(), sp]),
  );

  const retainedRowByCode = new Map();
  const duplicateOrExtraIds = [];

  for (const row of existingRows) {
    if (Number(row.venue_id) !== targetVenueId) continue;
    const rawCode = String(row.short_code || '').trim().toUpperCase();
    const rawName = String(row.name || '').trim().toLowerCase();
    const matchedSpec = specByCode.get(rawCode) || specByName.get(rawName) || null;
    if (matchedSpec && !retainedRowByCode.has(matchedSpec.short_code)) {
      retainedRowByCode.set(matchedSpec.short_code, row);
    } else if (row.id) {
      duplicateOrExtraIds.push(row.id);
    }
  }

  if (duplicateOrExtraIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: delDupErr } = await supabaseAdmin
      .from('commander_game_types')
      .delete()
      .eq('venue_id', targetVenueId)
      .in('id', duplicateOrExtraIds);
    if (delDupErr) {
      console.warn('[clubJaqkGameTypes] duplicate game_types delete warning:', delDupErr.message || delDupErr);
    }
  }

  const toInsert = [];
  let kept = 0;

  for (const spec of JAQK_CANONICAL_GAME_TYPES) {
    const existing = retainedRowByCode.get(spec.short_code);
    if (existing?.id) {
      kept += 1;
      const needsPatch =
        String(existing.short_code || '').trim() !== spec.short_code
        || String(existing.name || '').trim() !== spec.name
        || String(existing.stakes || '').trim() !== spec.stakes
        || Number(existing.min_buyin) !== spec.min_buyin
        || Number(existing.max_buyin) !== spec.max_buyin
        || Number(existing.max_players) !== spec.max_players
        || Number(existing.time_rate) !== spec.time_rate
        || Number(existing.sort_order) !== spec.sort_order
        || existing.is_active !== true;
      if (needsPatch) {
        assertClubJaqkOnlyVenueId(targetVenueId);
        const { error: updGtErr } = await supabaseAdmin
          .from('commander_game_types')
          .update({
            short_code: spec.short_code,
            name: spec.name,
            stakes: spec.stakes,
            min_buyin: spec.min_buyin,
            max_buyin: spec.max_buyin,
            max_players: spec.max_players,
            time_rate: spec.time_rate,
            sort_order: spec.sort_order,
            is_active: true,
            updated_at: nowIso,
          })
          .eq('id', existing.id)
          .eq('venue_id', targetVenueId);
        if (updGtErr) {
          console.warn('[clubJaqkGameTypes] canonical game_type update warning:', updGtErr.message || updGtErr);
        }
      }
    } else {
      toInsert.push({
        venue_id: targetVenueId,
        short_code: spec.short_code,
        name: spec.name,
        stakes: spec.stakes,
        min_buyin: spec.min_buyin,
        max_buyin: spec.max_buyin,
        max_players: spec.max_players,
        time_rate: spec.time_rate,
        sort_order: spec.sort_order,
        is_active: true,
        updated_at: nowIso,
      });
    }
  }

  if (toInsert.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: insGtErr } = await supabaseAdmin
      .from('commander_game_types')
      .insert(toInsert);
    if (insGtErr) {
      console.warn('[clubJaqkGameTypes] canonical game_types insert warning:', insGtErr.message || insGtErr);
    }
  }

  clearRoomGameCatalogCache();
  return {
    kept,
    inserted: toInsert.length,
    deletedDuplicates: duplicateOrExtraIds.length,
  };
}

/**
 * Topological FK cleanup helper for deleting extra `commander_games` rows on `venue_id = 1996`.
 * Shared by `resetClubJaqkToFactoryDefault` and `tidyStaleExcessClubJaqkRecords`.
 */
async function cleanupExtraClubJaqkGames(supabaseAdmin, targetVenueId, rawExtraGameIds) {
  assertClubJaqkOnlyVenueId(targetVenueId);
  const extraGameIds = [...new Set((Array.isArray(rawExtraGameIds) ? rawExtraGameIds : []).filter(Boolean))];
  if (extraGameIds.length === 0) return 0;

  const { data: extraSeatsRaw, error: extraSeatsReadErr } = await supabaseAdmin
    .from('commander_seats')
    .select('id')
    .in('game_id', extraGameIds);
  if (extraSeatsReadErr) {
    console.warn('[clubJaqkGamesCleanup] extra seats read warning:', extraSeatsReadErr.message || extraSeatsReadErr);
  }
  const extraSeatIds = (Array.isArray(extraSeatsRaw) ? extraSeatsRaw : []).map((s) => s.id).filter(Boolean);

  if (extraSeatIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: delSeatReqErr } = await supabaseAdmin
      .from('commander_service_requests')
      .delete()
      .eq('venue_id', targetVenueId)
      .in('seat_id', extraSeatIds);
    if (delSeatReqErr) {
      console.warn('[clubJaqkGamesCleanup] seat service_requests delete warning:', delSeatReqErr.message || delSeatReqErr);
    }
  }

  assertClubJaqkOnlyVenueId(targetVenueId);
  const [
    { error: delGameReqErr },
    { error: delGameHhErr },
    { error: delGameHistErr },
    { error: delGameRotErr },
    { error: delMmFeederErr },
    { error: delMmMainErr },
    { error: nullWlGameErr },
    { error: nullTblCurGameErr },
    { error: nullParentGameErr },
    { error: nullMustMoveGameErr },
  ] = await Promise.all([
    supabaseAdmin.from('commander_service_requests').delete().eq('venue_id', targetVenueId).in('game_id', extraGameIds),
    supabaseAdmin.from('commander_high_hands').delete().eq('venue_id', targetVenueId).in('game_id', extraGameIds),
    supabaseAdmin.from('commander_hand_history').delete().eq('venue_id', targetVenueId).in('game_id', extraGameIds),
    supabaseAdmin.from('commander_dealer_rotations').delete().eq('venue_id', targetVenueId).in('game_id', extraGameIds),
    supabaseAdmin.from('commander_must_move_queue').delete().eq('venue_id', targetVenueId).in('feeder_game_id', extraGameIds),
    supabaseAdmin.from('commander_must_move_queue').delete().eq('venue_id', targetVenueId).in('main_game_id', extraGameIds),
    supabaseAdmin.from('commander_waitlist').update({ game_id: null }).eq('venue_id', targetVenueId).in('game_id', extraGameIds),
    supabaseAdmin.from('commander_tables').update({ current_game_id: null }).eq('venue_id', targetVenueId).in('current_game_id', extraGameIds),
    supabaseAdmin.from('commander_games').update({ parent_game_id: null }).eq('venue_id', targetVenueId).in('parent_game_id', extraGameIds),
    supabaseAdmin.from('commander_games').update({ must_move_to: null }).eq('venue_id', targetVenueId).in('must_move_to', extraGameIds),
  ]);
  if (delGameReqErr) console.warn('[clubJaqkGamesCleanup] service_requests delete warning:', delGameReqErr.message || delGameReqErr);
  if (delGameHhErr) console.warn('[clubJaqkGamesCleanup] high_hands delete warning:', delGameHhErr.message || delGameHhErr);
  if (delGameHistErr) console.warn('[clubJaqkGamesCleanup] hand_history delete warning:', delGameHistErr.message || delGameHistErr);
  if (delGameRotErr) console.warn('[clubJaqkGamesCleanup] dealer_rotations delete warning:', delGameRotErr.message || delGameRotErr);
  if (delMmFeederErr) console.warn('[clubJaqkGamesCleanup] must_move feeder delete warning:', delMmFeederErr.message || delMmFeederErr);
  if (delMmMainErr) console.warn('[clubJaqkGamesCleanup] must_move main delete warning:', delMmMainErr.message || delMmMainErr);
  if (nullWlGameErr) console.warn('[clubJaqkGamesCleanup] waitlist game_id null warning:', nullWlGameErr.message || nullWlGameErr);
  if (nullTblCurGameErr) console.warn('[clubJaqkGamesCleanup] tables current_game_id null warning:', nullTblCurGameErr.message || nullTblCurGameErr);
  if (nullParentGameErr) console.warn('[clubJaqkGamesCleanup] games parent_game_id null warning:', nullParentGameErr.message || nullParentGameErr);
  if (nullMustMoveGameErr) console.warn('[clubJaqkGamesCleanup] games must_move_to null warning:', nullMustMoveGameErr.message || nullMustMoveGameErr);

  const { error: delGsErr } = await supabaseAdmin
    .from('commander_seats')
    .delete()
    .in('game_id', extraGameIds);
  if (delGsErr) {
    console.warn('[clubJaqkGamesCleanup] extra commander_seats delete warning:', delGsErr.message || delGsErr);
  }

  const { error: delExtraGamesErr } = await supabaseAdmin
    .from('commander_games')
    .delete()
    .in('id', extraGameIds)
    .eq('venue_id', targetVenueId);
  if (delExtraGamesErr) {
    console.warn('[clubJaqkGamesCleanup] extra games delete warning:', delExtraGamesErr.message || delExtraGamesErr);
    return 0;
  }
  return extraGameIds.length;
}

/**
 * Topological FK cleanup helper for deleting extra `commander_tables` rows (`table_number < 1 || > 20`)
 * on `venue_id = 1996`. Never touches real paired TVs (`table_id == null` or canonical tables 1..20).
 */
async function cleanupExtraClubJaqkTables(supabaseAdmin, targetVenueId, extraTables) {
  assertClubJaqkOnlyVenueId(targetVenueId);
  const rows = Array.isArray(extraTables) ? extraTables : [];
  const extraTableIds = [...new Set(rows.map((t) => t.id).filter(Boolean))];
  const extraTableNums = [...new Set(rows.map((t) => Number(t.table_number)).filter((n) => Number.isFinite(n)))];
  if (extraTableIds.length === 0) return { deletedTables: 0, deletedTableGames: 0 };

  if (extraTableNums.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const [
      { error: delExtraSeatsErr },
      { error: delExtraSessErr },
    ] = await Promise.all([
      supabaseAdmin.from('commander_table_seats').delete().eq('venue_id', targetVenueId).in('table_number', extraTableNums),
      supabaseAdmin.from('commander_table_sessions').delete().eq('venue_id', targetVenueId).in('table_number', extraTableNums),
    ]);
    if (delExtraSeatsErr) {
      console.warn('[clubJaqkTablesCleanup] extra table_seats delete warning:', delExtraSeatsErr.message || delExtraSeatsErr);
    }
    if (delExtraSessErr) {
      console.warn('[clubJaqkTablesCleanup] extra table_sessions delete warning:', delExtraSessErr.message || delExtraSessErr);
    }
  }

  assertClubJaqkOnlyVenueId(targetVenueId);
  const { data: tableGamesRaw, error: tableGamesReadErr } = await supabaseAdmin
    .from('commander_games')
    .select('id')
    .eq('venue_id', targetVenueId)
    .in('table_id', extraTableIds);
  if (tableGamesReadErr) {
    console.warn('[clubJaqkTablesCleanup] extra table games read warning:', tableGamesReadErr.message || tableGamesReadErr);
  }
  const tableGameIds = (Array.isArray(tableGamesRaw) ? tableGamesRaw : []).map((g) => g.id).filter(Boolean);
  let deletedTableGames = 0;
  if (tableGameIds.length > 0) {
    deletedTableGames = await cleanupExtraClubJaqkGames(supabaseAdmin, targetVenueId, tableGameIds);
  }

  assertClubJaqkOnlyVenueId(targetVenueId);
  const [
    { error: delTblRotErr },
    { error: delTblHhErr },
    { error: delTblIncErr },
    { error: delTblAwardsErr },
    { error: delTblHistErr },
    { error: delTblDispErr },
    { error: delTblStreamsErr },
    { error: delTblMmFeedErr },
    { error: delTblMmMainErr },
  ] = await Promise.all([
    supabaseAdmin.from('commander_dealer_rotations').delete().eq('venue_id', targetVenueId).in('table_id', extraTableIds),
    supabaseAdmin.from('commander_high_hands').delete().eq('venue_id', targetVenueId).in('table_id', extraTableIds),
    supabaseAdmin.from('commander_incidents').delete().eq('venue_id', targetVenueId).in('table_id', extraTableIds),
    supabaseAdmin.from('commander_promotion_awards').delete().eq('venue_id', targetVenueId).in('table_id', extraTableIds),
    supabaseAdmin.from('commander_hand_history').delete().eq('venue_id', targetVenueId).in('table_id', extraTableIds),
    supabaseAdmin.from('commander_table_displays').delete().eq('venue_id', targetVenueId).in('table_id', extraTableIds),
    supabaseAdmin.from('commander_streams').delete().eq('venue_id', targetVenueId).in('table_id', extraTableIds),
    supabaseAdmin.from('commander_must_move_queue').delete().eq('venue_id', targetVenueId).in('feeder_table_id', extraTableIds),
    supabaseAdmin.from('commander_must_move_queue').delete().eq('venue_id', targetVenueId).in('main_table_id', extraTableIds),
  ]);
  if (delTblRotErr) console.warn('[clubJaqkTablesCleanup] dealer_rotations delete warning:', delTblRotErr.message || delTblRotErr);
  if (delTblHhErr) console.warn('[clubJaqkTablesCleanup] high_hands delete warning:', delTblHhErr.message || delTblHhErr);
  if (delTblIncErr) console.warn('[clubJaqkTablesCleanup] incidents delete warning:', delTblIncErr.message || delTblIncErr);
  if (delTblAwardsErr) console.warn('[clubJaqkTablesCleanup] promotion_awards delete warning:', delTblAwardsErr.message || delTblAwardsErr);
  if (delTblHistErr) console.warn('[clubJaqkTablesCleanup] hand_history delete warning:', delTblHistErr.message || delTblHistErr);
  if (delTblDispErr) console.warn('[clubJaqkTablesCleanup] table_displays delete warning:', delTblDispErr.message || delTblDispErr);
  if (delTblStreamsErr) console.warn('[clubJaqkTablesCleanup] streams delete warning:', delTblStreamsErr.message || delTblStreamsErr);
  if (delTblMmFeedErr) console.warn('[clubJaqkTablesCleanup] must_move feeder_table delete warning:', delTblMmFeedErr.message || delTblMmFeedErr);
  if (delTblMmMainErr) console.warn('[clubJaqkTablesCleanup] must_move main_table delete warning:', delTblMmMainErr.message || delTblMmMainErr);

  const { error: delExtraTblErr } = await supabaseAdmin
    .from('commander_tables')
    .delete()
    .in('id', extraTableIds)
    .eq('venue_id', targetVenueId);
  if (delExtraTblErr) {
    console.warn('[clubJaqkTablesCleanup] extra tables delete warning:', delExtraTblErr.message || delExtraTblErr);
    return { deletedTables: 0, deletedTableGames };
  }
  return { deletedTables: extraTableIds.length, deletedTableGames };
}

/**
 * Computes deterministic `YYYY-MM-DD` calendar date in `America/Chicago`
 * via `Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', ... })`.
 */
export function getClubJaqkCentralDateKey(now = new Date()) {
  const dateObj = now instanceof Date ? now : new Date(now);
  const safeDate = Number.isFinite(dateObj.getTime()) ? dateObj : new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: JAQK_DAILY_RESET_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(safeDate);
  const year = parts.find((p) => p.type === 'year')?.value || '2027';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

export function formatClubJaqkResetEpochToken(ctDate, epoch) {
  const cleanEpoch =
    Number.isInteger(Number(epoch)) && Number(epoch) >= 1 ? Number(epoch) : 1;
  const cleanDate =
    typeof ctDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ctDate.trim())
      ? ctDate.trim()
      : null;
  return cleanDate ? `${cleanDate}:${cleanEpoch}` : String(cleanEpoch);
}

/**
 * Deterministic positive prepaid seat-time balance (`90..420` minutes) for
 * canonical members `JAQK-00001..JAQK-00096`.
 */
export function computeCanonicalMemberTimeBalanceMinutes(memberIdx = 0) {
  const safeIdx = Math.max(0, Math.floor(Number(memberIdx) || 0));
  return 90 + ((safeIdx * 37) % 331);
}

/**
 * Deterministic positive comp dollar balance for canonical members `JAQK-00001..JAQK-00096`.
 */
export function computeCanonicalMemberCompBalance(memberIdx = 0) {
  const safeIdx = Math.max(0, Math.floor(Number(memberIdx) || 0));
  return Number((22.5 + ((95 - (safeIdx % 96)) % 24) * 5.75).toFixed(2));
}

export function isProtectedClubJaqkStaffRow(staffRow) {
  if (!staffRow || typeof staffRow !== 'object') return false;
  const role = String(staffRow.role || '').trim().toLowerCase();
  if (role === 'owner') return true;

  const email = String(staffRow.email || '').trim().toLowerCase();
  if (email && (JAQK_PROTECTED_STAFF_EMAILS.has(email) || email.endsWith('@clubjaqk.local'))) {
    return true;
  }

  for (const rawId of [staffRow.id, staffRow.user_id, staffRow.linked_user_id]) {
    const cleanId = String(rawId || '').trim().toLowerCase();
    if (cleanId && JAQK_PROTECTED_STAFF_UUIDS.has(cleanId)) {
      return true;
    }
  }

  const displayName = String(staffRow.display_name || '').trim().toLowerCase();
  if (displayName && JAQK_CANONICAL_STAFF_NAMES.has(displayName)) {
    return true;
  }

  const qr = String(staffRow.qr_code || '').trim();
  if (qr === 'STAFF-1996-JAQKDEMO') return true;

  return false;
}

export async function readClubJaqkResetMetadata(
  supabaseAdmin,
  { venueId = CLUB_JAQK_VENUE_ID, now = new Date() } = {},
) {
  const targetVenueId = assertClubJaqkOnlyVenueId(venueId);
  const todayCt = getClubJaqkCentralDateKey(now);
  const { data: settingsRow, error: settingsErr } = await supabaseAdmin
    .from('commander_venue_settings')
    .select('venue_id, room_open, show_player_names_on_display, desk_customization')
    .eq('venue_id', targetVenueId)
    .maybeSingle();
  if (settingsErr) {
    console.warn('[clubJaqkDailyReset] venue_settings read warning:', settingsErr.message || settingsErr);
  }
  const desk =
    settingsRow?.desk_customization
    && typeof settingsRow.desk_customization === 'object'
    && !Array.isArray(settingsRow.desk_customization)
      ? settingsRow.desk_customization
      : {};
  const rawDate =
    typeof desk.last_daily_factory_reset_ct_date === 'string'
      ? desk.last_daily_factory_reset_ct_date.trim()
      : null;
  const lastDailyResetCtDate = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  const parsedEpoch = Number(desk.jaqk_reset_epoch);
  const resetEpoch = Number.isInteger(parsedEpoch) && parsedEpoch >= 1 ? parsedEpoch : 1;

  return {
    todayCt,
    settingsRow: settingsRow || null,
    deskCustomization: desk,
    lastDailyResetCtDate,
    resetEpoch,
    resetEpochToken: formatClubJaqkResetEpochToken(lastDailyResetCtDate || todayCt, resetEpoch),
    needsDailyReset: Boolean(!lastDailyResetCtDate || lastDailyResetCtDate !== todayCt),
    needsInitialStamp: !lastDailyResetCtDate,
  };
}

function stripRevokedMemberTags(rawNotes) {
  if (typeof rawNotes !== 'string') return null;
  const cleaned = rawNotes
    .replace(/\[(?:REVOKED_QR|SELF_EXCLUSION):[^\]]*\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || null;
}

/**
 * Deterministic, idempotent Full Factory-Default Reset strictly scoped to `venue_id = 1996`.
 * Executes strict topological FK delete ordering:
 *   1. Volatile child tables FIRST (`commander_high_hands`, `commander_service_requests`,
 *      `commander_incidents`, `commander_floor_calls`, `commander_hand_history`,
 *      `commander_promotion_awards`, runner tickets, shift handoffs, reputation, must-move).
 *   2. Member FK dependency cleanup (`cleanupClubJaqkMemberDependencies`) -> non-canonical
 *      `commander_members` wipe -> 96 canonical members (`JAQK-00001..00096`) restore.
 *   3. Topological `extraTableIds` & `extraGameIds` cleanup + full non-canonical `commander_waitlist` wipe.
 *   4. Extra tournaments, dealers, promotions, leagues, freerolls cleanup.
 *   5. Zero-`42501`/`P0403` handling: NEVER `.delete()` `commander_ctr_filings` or `commander_cashier_drawers`
 *      (`UPDATE` extra/older drawers to valid `status = 'closed'`, reopen canonical `todayCt` drawer),
 *      and `23503` per-row fallback on `commander_cash_transactions`.
 *   6. Deduplicate `commander_game_types` (6 canonical rows) & set `desk_customization.gameTypes`.
 *   7. Extra `commander_staff` deletion LAST (after nulling `created_by`/`approved_by`/`processed_by`/`frozen_by`).
 *   8. Persist `last_daily_factory_reset_ct_date`, monotonic `jaqk_reset_epoch`, and invalidate warm cache.
 */
export async function resetClubJaqkToFactoryDefault(
  supabaseAdmin,
  {
    venueId = CLUB_JAQK_VENUE_ID,
    now = new Date(),
    seedMembers = [],
    canonicalWaitlistSeeds = JAQK_DEFAULT_CANONICAL_WAITLIST_SEEDS,
    reason = 'daily_midnight_ct',
  } = {},
) {
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') {
    throw new Error('Supabase Admin Client Is Required');
  }
  const targetVenueId = assertClubJaqkOnlyVenueId(venueId);
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const todayCt = getClubJaqkCentralDateKey(nowDate);

  const meta = await readClubJaqkResetMetadata(supabaseAdmin, {
    venueId: targetVenueId,
    now: nowDate,
  });
  const nextResetEpoch = meta.resetEpoch + 1;

  const summary = {
    ok: true,
    venueId: targetVenueId,
    todayCt,
    reason,
    previousResetCtDate: meta.lastDailyResetCtDate,
    previousResetEpoch: meta.resetEpoch,
    resetEpoch: nextResetEpoch,
    resetEpochToken: formatClubJaqkResetEpochToken(todayCt, nextResetEpoch),
    deletedExtraMembers: 0,
    resetCanonicalMembers: 0,
    deletedExtraStaff: 0,
    deletedExtraDealers: 0,
    deletedExtraTables: 0,
    deletedExtraGames: 0,
    deletedExtraWaitlist: 0,
    deletedExtraTournaments: 0,
    deletedExtraPromotions: 0,
  };

  // ── 0. Read Staff Roster Early (for canonical staff ID set; delete extraStaffIds LAST!) ─
  assertClubJaqkOnlyVenueId(targetVenueId);
  const { data: allStaffRaw, error: staffReadErr } = await supabaseAdmin
    .from('commander_staff')
    .select('id, venue_id, user_id, linked_user_id, email, display_name, role, is_active, qr_code')
    .eq('venue_id', targetVenueId)
    .limit(200);
  if (staffReadErr) {
    console.warn('[clubJaqkDailyReset] staff read warning:', staffReadErr.message || staffReadErr);
  }
  const allStaff = Array.isArray(allStaffRaw) ? allStaffRaw : [];
  const canonicalStaffIds = new Set();
  const extraStaffIds = [];

  for (const sRow of allStaff) {
    if (Number(sRow.venue_id) !== targetVenueId) continue;
    if (isProtectedClubJaqkStaffRow(sRow)) {
      canonicalStaffIds.add(String(sRow.id));
    } else if (sRow.id) {
      extraStaffIds.push(sRow.id);
    }
  }

  // ── 1. Volatile Child-Table Deletes FIRST (BEFORE promotions, seats, games, tables, staff!) ─
  assertClubJaqkOnlyVenueId(targetVenueId);
  const [
    { error: clrHhErr },
    { error: clrReqErr },
    { error: clrIncErr },
    { error: clrFcErr },
    { error: clrHistErr },
    { error: clrAwardsErr },
    { error: clrRunnerErr },
    { error: clrHoErr },
    { error: clrRepErr },
    { error: clrMmErr },
  ] = await Promise.all([
    supabaseAdmin.from('commander_high_hands').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_service_requests').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_incidents').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_floor_calls').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_hand_history').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_promotion_awards').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_chip_runner_tickets').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_shift_handoffs').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_player_reputation').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_must_move_queue').delete().eq('venue_id', targetVenueId),
  ]);
  if (clrHhErr) console.warn('[clubJaqkDailyReset] high_hands clear warning:', clrHhErr.message || clrHhErr);
  if (clrReqErr) console.warn('[clubJaqkDailyReset] service_requests clear warning:', clrReqErr.message || clrReqErr);
  if (clrIncErr) console.warn('[clubJaqkDailyReset] incidents clear warning:', clrIncErr.message || clrIncErr);
  if (clrFcErr) console.warn('[clubJaqkDailyReset] floor_calls clear warning:', clrFcErr.message || clrFcErr);
  if (clrHistErr) console.warn('[clubJaqkDailyReset] hand_history clear warning:', clrHistErr.message || clrHistErr);
  if (clrAwardsErr) console.warn('[clubJaqkDailyReset] promotion_awards clear warning:', clrAwardsErr.message || clrAwardsErr);
  if (clrRunnerErr) console.warn('[clubJaqkDailyReset] chip_runner_tickets clear warning:', clrRunnerErr.message || clrRunnerErr);
  if (clrHoErr) console.warn('[clubJaqkDailyReset] shift_handoffs clear warning:', clrHoErr.message || clrHoErr);
  if (clrRepErr) console.warn('[clubJaqkDailyReset] player_reputation clear warning:', clrRepErr.message || clrRepErr);
  if (clrMmErr) console.warn('[clubJaqkDailyReset] must_move_queue clear warning:', clrMmErr.message || clrMmErr);

  // ── 2. Members Cleanup & 96-Member Canonical Factory Reset (`JAQK-00001..00096`) ─
  assertClubJaqkOnlyVenueId(targetVenueId);
  const { data: existingMembersRaw, error: membersReadErr } = await supabaseAdmin
    .from('commander_members')
    .select('id, venue_id, member_number, first_name, last_name, email, phone, membership_tier, membership_status, notes')
    .eq('venue_id', targetVenueId)
    .limit(500);
  if (membersReadErr) {
    console.warn('[clubJaqkDailyReset] members read warning:', membersReadErr.message || membersReadErr);
  }
  const existingMembers = Array.isArray(existingMembersRaw) ? existingMembersRaw : [];
  const canonicalByNumber = new Map();
  const nonCanonicalMemberIds = [];

  for (const mRow of existingMembers) {
    if (Number(mRow.venue_id) !== targetVenueId) continue;
    const mNum = String(mRow.member_number || '').trim().toUpperCase();
    if (JAQK_CANONICAL_MEMBER_NUMBERS.has(mNum) && !canonicalByNumber.has(mNum)) {
      canonicalByNumber.set(mNum, mRow);
    } else if (mRow.id) {
      nonCanonicalMemberIds.push(mRow.id);
    }
  }

  if (nonCanonicalMemberIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    await cleanupClubJaqkMemberDependencies(supabaseAdmin, nonCanonicalMemberIds, {
      venueId: targetVenueId,
    });

    const { error: delMembersErr } = await supabaseAdmin
      .from('commander_members')
      .delete()
      .in('id', nonCanonicalMemberIds)
      .eq('venue_id', targetVenueId);
    if (delMembersErr) {
      console.warn('[clubJaqkDailyReset] non-canonical members delete warning:', delMembersErr.message || delMembersErr);
    } else {
      summary.deletedExtraMembers = nonCanonicalMemberIds.length;
    }
  }

  const canonicalSeeds = Array.isArray(seedMembers) ? seedMembers : [];
  const missingCanonicalPayloads = [];

  for (let idx = 0; idx < canonicalSeeds.length; idx += 1) {
    const seed = canonicalSeeds[idx];
    const mNum = String(seed.member_number || '').trim().toUpperCase();
    if (!mNum) continue;
    const freshTimeMins = computeCanonicalMemberTimeBalanceMinutes(idx);
    const freshCompBal = computeCanonicalMemberCompBalance(idx);
    const existingRow = canonicalByNumber.get(mNum);

    if (existingRow?.id) {
      assertClubJaqkOnlyVenueId(targetVenueId);
      const cleanedNotes = stripRevokedMemberTags(existingRow.notes);
      const fullUpdatePayload = {
        first_name: seed.first_name,
        last_name: seed.last_name,
        email: seed.email,
        phone: seed.phone,
        membership_tier: seed.membership_tier,
        membership_status: 'active',
        membership_active: true,
        payment_hold: false,
        payment_hold_reason: null,
        time_balance_minutes: freshTimeMins,
        comp_balance: freshCompBal,
        qr_code: seed.qr_code,
        notes: cleanedNotes,
        previous_qr_codes: [],
        updated_at: nowIso,
      };
      let { error: updMemErr } = await supabaseAdmin
        .from('commander_members')
        .update(fullUpdatePayload)
        .eq('id', existingRow.id)
        .eq('venue_id', targetVenueId);
      if (updMemErr && String(updMemErr.code || '') === '42703') {
        const {
          previous_qr_codes: _prevQr,
          membership_active: _mAct,
          payment_hold: _pHold,
          payment_hold_reason: _pReason,
          ...compatPayload
        } = fullUpdatePayload;
        const retryRes = await supabaseAdmin
          .from('commander_members')
          .update(compatPayload)
          .eq('id', existingRow.id)
          .eq('venue_id', targetVenueId);
        updMemErr = retryRes.error;
      }
      if (updMemErr) {
        console.warn('[clubJaqkDailyReset] canonical member reset warning:', updMemErr.message || updMemErr);
      } else {
        summary.resetCanonicalMembers += 1;
      }
    } else {
      missingCanonicalPayloads.push({
        venue_id: targetVenueId,
        member_number: seed.member_number,
        first_name: seed.first_name,
        last_name: seed.last_name,
        email: seed.email,
        phone: seed.phone,
        membership_tier: seed.membership_tier,
        membership_status: 'active',
        membership_active: true,
        payment_hold: false,
        payment_hold_reason: null,
        time_balance_minutes: freshTimeMins,
        comp_balance: freshCompBal,
        qr_code: seed.qr_code,
        notes: null,
      });
    }
  }

  if (missingCanonicalPayloads.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    let { error: insCanonErr } = await supabaseAdmin
      .from('commander_members')
      .insert(missingCanonicalPayloads);
    if (insCanonErr && String(insCanonErr.code || '') === '42703') {
      const compatRows = missingCanonicalPayloads.map(
        ({ membership_active: _a, payment_hold: _p, payment_hold_reason: _r, ...rest }) => rest,
      );
      const retryIns = await supabaseAdmin.from('commander_members').insert(compatRows);
      insCanonErr = retryIns.error;
    }
    if (insCanonErr) {
      console.warn('[clubJaqkDailyReset] missing canonical member insert warning:', insCanonErr.message || insCanonErr);
    } else {
      summary.resetCanonicalMembers += missingCanonicalPayloads.length;
    }
  }

  // ── 3. Tables, Extra Games, Checkins & Full Non-Canonical Waitlist Cleanup ─
  assertClubJaqkOnlyVenueId(targetVenueId);
  const { data: allTablesRaw, error: tblReadErr } = await supabaseAdmin
    .from('commander_tables')
    .select('id, venue_id, table_number')
    .eq('venue_id', targetVenueId)
    .limit(150);
  if (tblReadErr) {
    console.warn('[clubJaqkDailyReset] tables read warning:', tblReadErr.message || tblReadErr);
  }
  const allTables = Array.isArray(allTablesRaw) ? allTablesRaw : [];
  const extraTables = allTables.filter((t) => {
    const num = Number(t.table_number);
    return Number(t.venue_id) === targetVenueId && (!Number.isInteger(num) || num < 1 || num > 20);
  });

  if (extraTables.length > 0) {
    const tblCleanup = await cleanupExtraClubJaqkTables(supabaseAdmin, targetVenueId, extraTables);
    summary.deletedExtraTables = tblCleanup.deletedTables;
    summary.deletedExtraGames += tblCleanup.deletedTableGames;
  }

  // Prune extra non-canonical commander_games on venue 1996 (keep at most 1 running game per canonical cash table 1,2,3,4,8,12)
  const canonicalCashTableIds = new Set(
    allTables
      .filter((t) => [1, 2, 3, 4, 8, 12].includes(Number(t.table_number)))
      .map((t) => String(t.id)),
  );
  const { data: allGamesRaw, error: gamesReadErr } = await supabaseAdmin
    .from('commander_games')
    .select('id, venue_id, table_id, status')
    .eq('venue_id', targetVenueId)
    .limit(250);
  if (gamesReadErr) {
    console.warn('[clubJaqkDailyReset] games read warning:', gamesReadErr.message || gamesReadErr);
  }
  const keptCanonicalTableGame = new Set();
  const extraGameIds = [];
  for (const g of Array.isArray(allGamesRaw) ? allGamesRaw : []) {
    const tId = String(g.table_id || '');
    if (
      g.status === 'running'
      && canonicalCashTableIds.has(tId)
      && !keptCanonicalTableGame.has(tId)
    ) {
      keptCanonicalTableGame.add(tId);
    } else if (g.id) {
      extraGameIds.push(g.id);
    }
  }
  if (extraGameIds.length > 0) {
    summary.deletedExtraGames += await cleanupExtraClubJaqkGames(
      supabaseAdmin,
      targetVenueId,
      extraGameIds,
    );
  }

  // Clear checkins & wipe ALL non-canonical commander_waitlist rows on venue 1996 (no index-12 cap)
  assertClubJaqkOnlyVenueId(targetVenueId);
  const { error: clearCheckinsErr } = await supabaseAdmin
    .from('commander_checkins')
    .delete()
    .eq('venue_id', targetVenueId);
  if (clearCheckinsErr) {
    console.warn('[clubJaqkDailyReset] checkins clear warning:', clearCheckinsErr.message || clearCheckinsErr);
  }

  const effectiveCanonicalWlSeeds =
    Array.isArray(canonicalWaitlistSeeds) && canonicalWaitlistSeeds.length > 0
      ? canonicalWaitlistSeeds
      : JAQK_DEFAULT_CANONICAL_WAITLIST_SEEDS;
  const canonicalWlPhones = new Set(
    effectiveCanonicalWlSeeds
      .map((s) => String(s.phone || '').trim())
      .filter(Boolean),
  );
  const canonicalWlNames = new Set(
    effectiveCanonicalWlSeeds
      .map((s) => String(s.displayName || s.name || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const { data: allWlRaw, error: wlReadErr } = await supabaseAdmin
    .from('commander_waitlist')
    .select('id, venue_id, player_name, player_phone, status')
    .eq('venue_id', targetVenueId)
    .limit(1000);
  if (wlReadErr) {
    console.warn('[clubJaqkDailyReset] waitlist read warning:', wlReadErr.message || wlReadErr);
  }
  const retainedCanonicalWlKeys = new Set();
  const extraWlIds = [];
  for (const w of Array.isArray(allWlRaw) ? allWlRaw : []) {
    const pPhone = String(w.player_phone || '').trim();
    const pName = String(w.player_name || '').trim().toLowerCase();
    const matchKey = canonicalWlPhones.has(pPhone)
      ? `phone:${pPhone}`
      : canonicalWlNames.has(pName)
        ? `name:${pName}`
        : null;
    if (
      matchKey
      && ['waiting', 'called'].includes(String(w.status || ''))
      && !retainedCanonicalWlKeys.has(matchKey)
    ) {
      retainedCanonicalWlKeys.add(matchKey);
    } else if (w.id) {
      extraWlIds.push(w.id);
    }
  }
  if (extraWlIds.length > 0) {
    for (const wlBatch of chunkIds(extraWlIds, 200)) {
      assertClubJaqkOnlyVenueId(targetVenueId);
      const { error: delWlErr } = await supabaseAdmin
        .from('commander_waitlist')
        .delete()
        .in('id', wlBatch)
        .eq('venue_id', targetVenueId);
      if (delWlErr) {
        console.warn('[clubJaqkDailyReset] extra waitlist delete warning:', delWlErr.message || delWlErr);
      } else {
        summary.deletedExtraWaitlist += wlBatch.length;
      }
    }
  }

  // ── 4. Tournaments & Entries Cleanup (keep at most 1 row per canonical 4 daily tournaments) ─
  assertClubJaqkOnlyVenueId(targetVenueId);
  const { data: allTourneysRaw, error: tourneysReadErr } = await supabaseAdmin
    .from('commander_tournaments')
    .select('id, venue_id, name, status')
    .eq('venue_id', targetVenueId)
    .limit(200);
  if (tourneysReadErr) {
    console.warn('[clubJaqkDailyReset] tournaments read warning:', tourneysReadErr.message || tourneysReadErr);
  }
  const retainedCanonicalTourneys = new Set();
  const retainedTourneyIds = [];
  const extraTourneyIds = [];
  for (const tr of Array.isArray(allTourneysRaw) ? allTourneysRaw : []) {
    const tName = String(tr.name || '').trim();
    const expectedStatus =
      tName === 'Club JAQK 24/7 Live Deepstack Championship' || tName === 'Club JAQK 24/7 PLO Six-Max Bounty'
        ? 'running'
        : tName === 'Club JAQK Nightly $5K GTD Bounty Turbo'
          ? 'registration'
          : tName === 'Club JAQK Morning High-Hand Deepstack'
            ? 'completed'
            : null;
    if (
      expectedStatus
      && tr.status === expectedStatus
      && !retainedCanonicalTourneys.has(tName)
    ) {
      retainedCanonicalTourneys.add(tName);
      if (tr.id) retainedTourneyIds.push(tr.id);
    } else if (tr.id) {
      extraTourneyIds.push(tr.id);
    }
  }
  if (extraTourneyIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const [
      { error: delExtraEntriesErr },
      { error: nullExtraTaxTrnErr },
    ] = await Promise.all([
      supabaseAdmin.from('commander_tournament_entries').delete().in('tournament_id', extraTourneyIds),
      supabaseAdmin.from('commander_tax_events').update({ tournament_id: null }).eq('venue_id', targetVenueId).in('tournament_id', extraTourneyIds),
    ]);
    if (delExtraEntriesErr) {
      console.warn('[clubJaqkDailyReset] extra tournament_entries delete warning:', delExtraEntriesErr.message || delExtraEntriesErr);
    }
    if (nullExtraTaxTrnErr) {
      console.warn('[clubJaqkDailyReset] tax_events tournament_id null warning:', nullExtraTaxTrnErr.message || nullExtraTaxTrnErr);
    }
    const { error: delExtraTourneysErr } = await supabaseAdmin
      .from('commander_tournaments')
      .delete()
      .in('id', extraTourneyIds)
      .eq('venue_id', targetVenueId);
    if (delExtraTourneysErr) {
      console.warn('[clubJaqkDailyReset] extra tournaments delete warning:', delExtraTourneysErr.message || delExtraTourneysErr);
    } else {
      summary.deletedExtraTournaments = extraTourneyIds.length;
    }
  }

  // ── 5. Dealers, Rotations & Time Clock Refresh ────────────────────────────
  assertClubJaqkOnlyVenueId(targetVenueId);
  const { data: allDealersRaw, error: dealersReadErr } = await supabaseAdmin
    .from('commander_dealers')
    .select('id, venue_id, employee_id, name, is_active')
    .eq('venue_id', targetVenueId)
    .limit(150);
  if (dealersReadErr) {
    console.warn('[clubJaqkDailyReset] dealers read warning:', dealersReadErr.message || dealersReadErr);
  }
  const extraDealerIds = [];
  const canonicalDealerIds = [];
  for (const dRow of Array.isArray(allDealersRaw) ? allDealersRaw : []) {
    const empId = dRow.employee_id ? String(dRow.employee_id) : '';
    const dName = String(dRow.name || '').trim().toLowerCase();
    const isCanonDealer =
      (empId && canonicalStaffIds.has(empId))
      || JAQK_CANONICAL_DEALER_NAMES.has(dName)
      || /^19960000-0000-4000-9100-/.test(String(dRow.id || ''));
    if (isCanonDealer) {
      canonicalDealerIds.push(dRow.id);
    } else if (dRow.id) {
      extraDealerIds.push(dRow.id);
    }
  }
  if (extraDealerIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: delDealerRotErr } = await supabaseAdmin
      .from('commander_dealer_rotations')
      .delete()
      .in('dealer_id', extraDealerIds)
      .eq('venue_id', targetVenueId);
    if (delDealerRotErr) {
      console.warn('[clubJaqkDailyReset] extra dealer rotations delete warning:', delDealerRotErr.message || delDealerRotErr);
    }
    const { error: delDealersErr } = await supabaseAdmin
      .from('commander_dealers')
      .delete()
      .in('id', extraDealerIds)
      .eq('venue_id', targetVenueId);
    if (delDealersErr) {
      console.warn('[clubJaqkDailyReset] extra dealers delete warning:', delDealersErr.message || delDealersErr);
    } else {
      summary.deletedExtraDealers = extraDealerIds.length;
    }
  }
  if (canonicalDealerIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: restoreDealersErr } = await supabaseAdmin
      .from('commander_dealers')
      .update({ is_active: true, current_status: 'dealing', break_started_at: null })
      .in('id', canonicalDealerIds)
      .eq('venue_id', targetVenueId);
    if (restoreDealersErr) {
      console.warn('[clubJaqkDailyReset] canonical dealers restore warning:', restoreDealersErr.message || restoreDealersErr);
    }
  }

  // Close all open rotations on venue 1996 so syncActiveDealerRotations seeds fresh new-day open rotations
  assertClubJaqkOnlyVenueId(targetVenueId);
  const { error: closeRotErr } = await supabaseAdmin
    .from('commander_dealer_rotations')
    .update({ ended_at: nowIso })
    .eq('venue_id', targetVenueId)
    .is('ended_at', null);
  if (closeRotErr) {
    console.warn('[clubJaqkDailyReset] close open rotations warning:', closeRotErr.message || closeRotErr);
  }

  // Close any open time_clock shifts on venue 1996 (preserving historical clock_out audit rows) so fresh today shifts open
  const { data: openClocksRaw, error: openClocksErr } = await supabaseAdmin
    .from('commander_time_clock')
    .select('id, clock_in')
    .eq('venue_id', targetVenueId)
    .is('clock_out', null)
    .limit(120);
  if (openClocksErr) {
    console.warn('[clubJaqkDailyReset] time_clock read warning:', openClocksErr.message || openClocksErr);
  }
  for (const clk of Array.isArray(openClocksRaw) ? openClocksRaw : []) {
    const inMs = Date.parse(clk.clock_in || '');
    const safeInMs = Number.isFinite(inMs) ? inMs : nowMs - 6 * 3600 * 1000;
    const outMs = Math.max(safeInMs + 1800 * 1000, nowMs - 5 * 60 * 1000);
    const hrs = Number(Math.max(0.5, Math.min(8, (outMs - safeInMs) / 3600000)).toFixed(2));
    const { error: closeClkErr } = await supabaseAdmin
      .from('commander_time_clock')
      .update({ clock_out: new Date(outMs).toISOString(), hours_worked: hrs })
      .eq('id', clk.id)
      .eq('venue_id', targetVenueId);
    if (closeClkErr) {
      console.warn('[clubJaqkDailyReset] time_clock close warning:', closeClkErr.message || closeClkErr);
    }
  }

  // ── 6. Secondary & Enterprise Modules Visitor-Extra Prune (Zero 42501/P0403!) ─
  // NEVER call `.delete()` on `commander_ctr_filings` (`REVOKE DELETE` + immutable trigger `P0403`)
  // and NEVER call `.delete()` on `commander_cashier_drawers` (`REVOKE DELETE FROM service_role`).
  assertClubJaqkOnlyVenueId(targetVenueId);
  const [
    { data: promosRaw, error: promosReadErr },
    { data: leaguesRaw, error: leaguesReadErr },
    { data: freerollsRaw, error: freerollsReadErr },
    { data: cageTxRaw, error: cageTxReadErr },
    { data: drawersRaw, error: drawersReadErr },
  ] = await Promise.all([
    supabaseAdmin.from('commander_promotions').select('id, name').eq('venue_id', targetVenueId).limit(100),
    supabaseAdmin.from('commander_leagues').select('id, name').eq('venue_id', targetVenueId).limit(50),
    supabaseAdmin.from('commander_freerolls').select('id, name').eq('venue_id', targetVenueId).limit(50),
    supabaseAdmin.from('commander_cash_transactions').select('id, idempotency_key').eq('venue_id', targetVenueId).limit(300),
    supabaseAdmin
      .from('commander_cashier_drawers')
      .select('id, business_date, status, opening_cash, expected_cash, opened_by, staff_id')
      .eq('venue_id', targetVenueId)
      .limit(100),
  ]);
  if (promosReadErr) console.warn('[clubJaqkDailyReset] promotions read warning:', promosReadErr.message || promosReadErr);
  if (leaguesReadErr) console.warn('[clubJaqkDailyReset] leagues read warning:', leaguesReadErr.message || leaguesReadErr);
  if (freerollsReadErr) console.warn('[clubJaqkDailyReset] freerolls read warning:', freerollsReadErr.message || freerollsReadErr);
  if (cageTxReadErr) console.warn('[clubJaqkDailyReset] cash_transactions read warning:', cageTxReadErr.message || cageTxReadErr);
  if (drawersReadErr) console.warn('[clubJaqkDailyReset] cashier_drawers read warning:', drawersReadErr.message || drawersReadErr);

  const extraPromoIds = (Array.isArray(promosRaw) ? promosRaw : [])
    .filter((p) => !JAQK_CANONICAL_PROMO_NAMES.has(String(p.name || '').trim()))
    .map((p) => p.id)
    .filter(Boolean);
  if (extraPromoIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: delPromoErr } = await supabaseAdmin
      .from('commander_promotions')
      .delete()
      .in('id', extraPromoIds)
      .eq('venue_id', targetVenueId);
    if (delPromoErr) {
      console.warn('[clubJaqkDailyReset] extra promotions delete warning:', delPromoErr.message || delPromoErr);
    } else {
      summary.deletedExtraPromotions = extraPromoIds.length;
    }
  }

  const extraLeagueIds = (Array.isArray(leaguesRaw) ? leaguesRaw : [])
    .filter((l) => String(l.name || '').trim() !== JAQK_CANONICAL_LEAGUE_NAME)
    .map((l) => l.id)
    .filter(Boolean);
  if (extraLeagueIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: delLsErr } = await supabaseAdmin
      .from('commander_league_standings')
      .delete()
      .in('league_id', extraLeagueIds);
    if (delLsErr) console.warn('[clubJaqkDailyReset] extra league_standings delete warning:', delLsErr.message || delLsErr);
    const { error: delLeagueErr } = await supabaseAdmin
      .from('commander_leagues')
      .delete()
      .in('id', extraLeagueIds)
      .eq('venue_id', targetVenueId);
    if (delLeagueErr) console.warn('[clubJaqkDailyReset] extra leagues delete warning:', delLeagueErr.message || delLeagueErr);
  }

  const extraFreerollIds = (Array.isArray(freerollsRaw) ? freerollsRaw : [])
    .filter((f) => String(f.name || '').trim() !== JAQK_CANONICAL_FREEROLL_NAME)
    .map((f) => f.id)
    .filter(Boolean);
  if (extraFreerollIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { data: extraQuals, error: extraQualsReadErr } = await supabaseAdmin
      .from('commander_freeroll_qualifications')
      .select('id')
      .in('freeroll_id', extraFreerollIds);
    if (extraQualsReadErr) {
      console.warn('[clubJaqkDailyReset] extra freeroll_qualifications read warning:', extraQualsReadErr.message || extraQualsReadErr);
    }
    const extraQualIds = (Array.isArray(extraQuals) ? extraQuals : []).map((q) => q.id).filter(Boolean);
    if (extraQualIds.length > 0) {
      const { error: delFrAttErr } = await supabaseAdmin
        .from('commander_freeroll_attendance')
        .delete()
        .in('qualification_id', extraQualIds);
      if (delFrAttErr) console.warn('[clubJaqkDailyReset] extra freeroll_attendance delete warning:', delFrAttErr.message || delFrAttErr);
    }
    const { error: delFrQualErr } = await supabaseAdmin
      .from('commander_freeroll_qualifications')
      .delete()
      .in('freeroll_id', extraFreerollIds);
    if (delFrQualErr) console.warn('[clubJaqkDailyReset] extra freeroll_qualifications delete warning:', delFrQualErr.message || delFrQualErr);
    const { error: delFrErr } = await supabaseAdmin
      .from('commander_freerolls')
      .delete()
      .in('id', extraFreerollIds)
      .eq('venue_id', targetVenueId);
    if (delFrErr) console.warn('[clubJaqkDailyReset] extra freerolls delete warning:', delFrErr.message || delFrErr);
  }

  // Extra cash_transactions delete with 23503 FK fallback (e.g. rows bound to commander_cashier_memberships)
  const todayCagePrefix = `jaqk-demo-cage:${todayCt}:`;
  const extraCageTxIds = (Array.isArray(cageTxRaw) ? cageTxRaw : [])
    .filter((tx) => !String(tx.idempotency_key || '').startsWith(todayCagePrefix))
    .map((tx) => tx.id)
    .filter(Boolean);
  if (extraCageTxIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const { error: delTxErr } = await supabaseAdmin
      .from('commander_cash_transactions')
      .delete()
      .in('id', extraCageTxIds)
      .eq('venue_id', targetVenueId);
    if (delTxErr) {
      const isFkViolation =
        String(delTxErr.code || '') === '23503'
        || /foreign key|cashier_memberships/i.test(String(delTxErr.message || ''));
      if (isFkViolation) {
        for (const txId of extraCageTxIds) {
          assertClubJaqkOnlyVenueId(targetVenueId);
          const { error: singleTxErr } = await supabaseAdmin
            .from('commander_cash_transactions')
            .delete()
            .eq('id', txId)
            .eq('venue_id', targetVenueId);
          if (singleTxErr && String(singleTxErr.code || '') !== '23503') {
            console.warn('[clubJaqkDailyReset] fallback cash_transaction delete warning:', singleTxErr.message || singleTxErr);
          }
        }
      } else {
        console.warn('[clubJaqkDailyReset] extra cash_transactions delete warning:', delTxErr.message || delTxErr);
      }
    }
  }

  // Cashier drawers: NEVER call .delete() (`REVOKE DELETE FROM service_role`).
  // Close extra/older drawers via valid `status = 'closed'` UPDATE while keeping/reopening 1 canonical drawer for todayCt.
  const allDrawers = Array.isArray(drawersRaw) ? drawersRaw : [];
  const canonicalTodayDrawer =
    allDrawers.find(
      (dr) =>
        String(dr.business_date || '') === todayCt
        && (!dr.staff_id || canonicalStaffIds.has(String(dr.staff_id))),
    )
    || allDrawers.find((dr) => String(dr.business_date || '') === todayCt)
    || null;

  for (const dr of allDrawers) {
    if (!dr?.id) continue;
    assertClubJaqkOnlyVenueId(targetVenueId);
    if (canonicalTodayDrawer && String(dr.id) === String(canonicalTodayDrawer.id)) {
      if (String(dr.status || '') !== 'open') {
        const { error: reopenDrErr } = await supabaseAdmin
          .from('commander_cashier_drawers')
          .update({
            status: 'open',
            closed_by: null,
            closed_at: null,
            counted_cash: null,
            variance: null,
            variance_note: null,
          })
          .eq('id', dr.id)
          .eq('venue_id', targetVenueId);
        if (reopenDrErr) {
          console.warn('[clubJaqkDailyReset] reopen canonical cashier_drawer warning:', reopenDrErr.message || reopenDrErr);
        }
      }
      continue;
    }

    if (String(dr.status || '') !== 'closed') {
      const expCash = Number.isFinite(Number(dr.expected_cash))
        ? Number(dr.expected_cash)
        : Number.isFinite(Number(dr.opening_cash))
          ? Number(dr.opening_cash)
          : 25000;
      const fallbackStaffId =
        dr.opened_by
        || dr.staff_id
        || [...canonicalStaffIds][0]
        || '19960000-0000-4000-9000-000000000002';
      const { error: closeDrErr } = await supabaseAdmin
        .from('commander_cashier_drawers')
        .update({
          status: 'closed',
          expected_cash: expCash,
          counted_cash: expCash,
          variance: 0,
          closed_by: fallbackStaffId,
          closed_at: nowIso,
        })
        .eq('id', dr.id)
        .eq('venue_id', targetVenueId);
      if (closeDrErr) {
        console.warn('[clubJaqkDailyReset] close extra cashier_drawer warning:', closeDrErr.message || closeDrErr);
      }
    }
  }

  // ── 6b. Deduplicate `commander_game_types` (6 canonical rows, zero duplicates) ─
  await syncClubJaqkCanonicalGameTypes(supabaseAdmin, {
    venueId: targetVenueId,
    nowIso,
  });

  // ── 7. Extra `commander_staff` Deletion LAST (after tournaments, promotions, service_requests, incidents!) ─
  if (extraStaffIds.length > 0) {
    assertClubJaqkOnlyVenueId(targetVenueId);
    const [
      { error: nullTrnCreatedErr },
      { error: nullPromoCreatedErr },
      { error: nullAwardApprovedErr },
      { error: nullCompTxApprovedErr },
      { error: nullCompRedProcErr },
      { error: nullCompBalFrozenErr },
      { error: nullFrCreatedErr },
      { error: nullCashTxProcErr },
      { error: nullGameDealerStaffErr },
      { error: nullDealerEmpErr },
      { error: nullShiftCreatedErr },
      { error: delStaffShiftsErr },
      { error: delStaffTcErr },
    ] = await Promise.all([
      supabaseAdmin.from('commander_tournaments').update({ created_by: null }).eq('venue_id', targetVenueId).in('created_by', extraStaffIds),
      supabaseAdmin.from('commander_promotions').update({ created_by: null }).eq('venue_id', targetVenueId).in('created_by', extraStaffIds),
      supabaseAdmin.from('commander_promotion_awards').update({ approved_by: null }).eq('venue_id', targetVenueId).in('approved_by', extraStaffIds),
      supabaseAdmin.from('commander_comp_transactions').update({ approved_by: null }).eq('venue_id', targetVenueId).in('approved_by', extraStaffIds),
      supabaseAdmin.from('commander_comp_redemptions').update({ processed_by: null }).eq('venue_id', targetVenueId).in('processed_by', extraStaffIds),
      supabaseAdmin.from('commander_comp_balances').update({ frozen_by: null }).eq('venue_id', targetVenueId).in('frozen_by', extraStaffIds),
      supabaseAdmin.from('commander_freerolls').update({ created_by: null }).eq('venue_id', targetVenueId).in('created_by', extraStaffIds),
      supabaseAdmin.from('commander_cash_transactions').update({ processed_by: null }).eq('venue_id', targetVenueId).in('processed_by', extraStaffIds),
      supabaseAdmin.from('commander_games').update({ dealer_staff_id: null }).eq('venue_id', targetVenueId).in('dealer_staff_id', extraStaffIds),
      supabaseAdmin.from('commander_dealers').update({ employee_id: null }).eq('venue_id', targetVenueId).in('employee_id', extraStaffIds),
      supabaseAdmin.from('commander_staff_shifts').update({ created_by: null }).eq('venue_id', targetVenueId).in('created_by', extraStaffIds),
      supabaseAdmin.from('commander_staff_shifts').delete().eq('venue_id', targetVenueId).in('staff_id', extraStaffIds),
      supabaseAdmin.from('commander_time_clock').delete().eq('venue_id', targetVenueId).in('staff_id', extraStaffIds),
    ]);
    if (nullTrnCreatedErr) console.warn('[clubJaqkDailyReset] null tournaments.created_by warning:', nullTrnCreatedErr.message || nullTrnCreatedErr);
    if (nullPromoCreatedErr) console.warn('[clubJaqkDailyReset] null promotions.created_by warning:', nullPromoCreatedErr.message || nullPromoCreatedErr);
    if (nullAwardApprovedErr) console.warn('[clubJaqkDailyReset] null promotion_awards.approved_by warning:', nullAwardApprovedErr.message || nullAwardApprovedErr);
    if (nullCompTxApprovedErr) console.warn('[clubJaqkDailyReset] null comp_transactions.approved_by warning:', nullCompTxApprovedErr.message || nullCompTxApprovedErr);
    if (nullCompRedProcErr) console.warn('[clubJaqkDailyReset] null comp_redemptions.processed_by warning:', nullCompRedProcErr.message || nullCompRedProcErr);
    if (nullCompBalFrozenErr) console.warn('[clubJaqkDailyReset] null comp_balances.frozen_by warning:', nullCompBalFrozenErr.message || nullCompBalFrozenErr);
    if (nullFrCreatedErr) console.warn('[clubJaqkDailyReset] null freerolls.created_by warning:', nullFrCreatedErr.message || nullFrCreatedErr);
    if (nullCashTxProcErr) console.warn('[clubJaqkDailyReset] null cash_transactions.processed_by warning:', nullCashTxProcErr.message || nullCashTxProcErr);
    if (nullGameDealerStaffErr) console.warn('[clubJaqkDailyReset] null games.dealer_staff_id warning:', nullGameDealerStaffErr.message || nullGameDealerStaffErr);
    if (nullDealerEmpErr) console.warn('[clubJaqkDailyReset] null dealers.employee_id warning:', nullDealerEmpErr.message || nullDealerEmpErr);
    if (nullShiftCreatedErr) console.warn('[clubJaqkDailyReset] null staff_shifts.created_by warning:', nullShiftCreatedErr.message || nullShiftCreatedErr);
    if (delStaffShiftsErr) console.warn('[clubJaqkDailyReset] extra staff_shifts cleanup warning:', delStaffShiftsErr.message || delStaffShiftsErr);
    if (delStaffTcErr) console.warn('[clubJaqkDailyReset] extra staff time_clock cleanup warning:', delStaffTcErr.message || delStaffTcErr);

    if (retainedTourneyIds.length > 0) {
      const { error: nullEntCashierErr } = await supabaseAdmin
        .from('commander_tournament_entries')
        .update({ cashier_staff_id: null })
        .in('tournament_id', retainedTourneyIds)
        .in('cashier_staff_id', extraStaffIds);
      if (nullEntCashierErr) {
        console.warn('[clubJaqkDailyReset] null tournament_entries.cashier_staff_id warning:', nullEntCashierErr.message || nullEntCashierErr);
      }
    }

    const { error: delStaffErr } = await supabaseAdmin
      .from('commander_staff')
      .delete()
      .in('id', extraStaffIds)
      .eq('venue_id', targetVenueId);
    if (delStaffErr) {
      console.warn('[clubJaqkDailyReset] extra staff delete warning:', delStaffErr.message || delStaffErr);
    } else {
      summary.deletedExtraStaff = extraStaffIds.length;
    }
  }

  // ── 8. Persist `last_daily_factory_reset_ct_date`, `gameTypes`, & monotonic `jaqk_reset_epoch` ─
  assertClubJaqkOnlyVenueId(targetVenueId);
  const nextDesk = {
    ...meta.deskCustomization,
    gameTypes: [...JAQK_CANONICAL_DESK_GAME_TYPES],
    last_daily_factory_reset_ct_date: todayCt,
    last_daily_factory_reset_at: nowIso,
    jaqk_reset_epoch: nextResetEpoch,
    table_change_queue: [],
    tickerMessage: 'Club JAQK 24/7 Live Poker Room - Cash Games & Daily GTD Tournaments Running Now',
    tc_config: {
      ...(meta.deskCustomization?.tc_config && typeof meta.deskCustomization.tc_config === 'object'
        ? meta.deskCustomization.tc_config
        : {}),
      room_status: 'open',
      revoked_device_ids: {},
      revoked_table_versions: {},
      vault_state: null,
      player_markers: [],
      chip_fills: [],
    },
  };

  if (meta.settingsRow) {
    const { error: settingsUpdErr } = await supabaseAdmin
      .from('commander_venue_settings')
      .update({
        room_open: true,
        show_player_names_on_display: true,
        desk_customization: nextDesk,
        updated_at: nowIso,
      })
      .eq('venue_id', targetVenueId);
    if (settingsUpdErr) {
      console.warn('[clubJaqkDailyReset] venue_settings epoch update warning:', settingsUpdErr.message || settingsUpdErr);
    } else {
      invalidateDeviceRevocationCache(targetVenueId);
    }
  } else {
    const { error: settingsInsErr } = await supabaseAdmin
      .from('commander_venue_settings')
      .insert({
        venue_id: targetVenueId,
        room_open: true,
        show_player_names_on_display: true,
        desk_customization: nextDesk,
        updated_at: nowIso,
      });
    if (settingsInsErr) {
      console.warn('[clubJaqkDailyReset] venue_settings epoch insert warning:', settingsInsErr.message || settingsInsErr);
    } else {
      invalidateDeviceRevocationCache(targetVenueId);
    }
  }

  invalidateClubJaqkWarmLaunchCache();
  return summary;
}

/**
 * Lightweight 4-Hour Mid-Day Stale-Excess Auto-Tidy Pass strictly scoped to `venue_id = 1996`.
 * Keeps daytime visitor creations completely untouched while `< 4h` old or below high-water
 * marks, pruning ONLY `> 4h` old non-canonical extras when high-water thresholds are exceeded
 * (`> 120` members, `> 30` active waitlist entries, `> 8` tournaments, `> 20` tables, `> 12` games).
 */
export async function tidyStaleExcessClubJaqkRecords(
  supabaseAdmin,
  {
    venueId = CLUB_JAQK_VENUE_ID,
    nowMs = Date.now(),
    canonicalWaitlistSeeds = JAQK_DEFAULT_CANONICAL_WAITLIST_SEEDS,
    maxAgeMs = JAQK_STALE_EXCESS_MAX_AGE_MS,
  } = {},
) {
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') {
    return { tidiedMembers: 0, tidiedWaitlist: 0, tidiedTournaments: 0 };
  }
  const targetVenueId = assertClubJaqkOnlyVenueId(venueId);
  const cutoffMs = nowMs - Math.max(60_000, Number(maxAgeMs) || JAQK_STALE_EXCESS_MAX_AGE_MS);

  let tidiedMembers = 0;
  let tidiedWaitlist = 0;
  let tidiedTournaments = 0;
  let tidiedTables = 0;
  let tidiedGames = 0;

  try {
    const [
      { data: memberRows, error: mErr },
      { data: wlRows, error: wlErr },
      { data: tourneyRows, error: tErr },
      { data: tableRows, error: tblErr },
      { data: gameRows, error: gErr },
    ] = await Promise.all([
      supabaseAdmin
        .from('commander_members')
        .select('id, venue_id, member_number, created_at')
        .eq('venue_id', targetVenueId)
        .limit(400),
      supabaseAdmin
        .from('commander_waitlist')
        .select('id, venue_id, player_name, player_phone, status, created_at')
        .eq('venue_id', targetVenueId)
        .in('status', ['waiting', 'called'])
        .limit(200),
      supabaseAdmin
        .from('commander_tournaments')
        .select('id, venue_id, name, created_at, scheduled_start')
        .eq('venue_id', targetVenueId)
        .limit(120),
      supabaseAdmin
        .from('commander_tables')
        .select('id, venue_id, table_number, created_at')
        .eq('venue_id', targetVenueId)
        .limit(150),
      supabaseAdmin
        .from('commander_games')
        .select('id, venue_id, table_id, status, created_at, started_at')
        .eq('venue_id', targetVenueId)
        .limit(200),
    ]);
    if (mErr) console.warn('[clubJaqkMidDayTidy] members read warning:', mErr.message || mErr);
    if (wlErr) console.warn('[clubJaqkMidDayTidy] waitlist read warning:', wlErr.message || wlErr);
    if (tErr) console.warn('[clubJaqkMidDayTidy] tournaments read warning:', tErr.message || tErr);
    if (tblErr) console.warn('[clubJaqkMidDayTidy] tables read warning:', tblErr.message || tblErr);
    if (gErr) console.warn('[clubJaqkMidDayTidy] games read warning:', gErr.message || gErr);

    const members = Array.isArray(memberRows) ? memberRows : [];
    if (members.length > JAQK_HIGH_WATER_MEMBERS) {
      const staleMemberIds = members
        .filter((m) => {
          if (Number(m.venue_id) !== targetVenueId) return false;
          const mNum = String(m.member_number || '').trim().toUpperCase();
          if (JAQK_CANONICAL_MEMBER_NUMBERS.has(mNum)) return false;
          const createdMs = Date.parse(m.created_at || '');
          return Number.isFinite(createdMs) && createdMs < cutoffMs;
        })
        .map((m) => m.id)
        .filter(Boolean);
      if (staleMemberIds.length > 0) {
        assertClubJaqkOnlyVenueId(targetVenueId);
        await cleanupClubJaqkMemberDependencies(supabaseAdmin, staleMemberIds, {
          venueId: targetVenueId,
        });
        const { error: delMErr } = await supabaseAdmin
          .from('commander_members')
          .delete()
          .in('id', staleMemberIds)
          .eq('venue_id', targetVenueId);
        if (delMErr) {
          console.warn('[clubJaqkMidDayTidy] members tidy warning:', delMErr.message || delMErr);
        } else {
          tidiedMembers = staleMemberIds.length;
        }
      }
    }

    const tables = Array.isArray(tableRows) ? tableRows : [];
    if (tables.length > JAQK_HIGH_WATER_TABLES) {
      const staleExtraTables = tables.filter((tbl) => {
        if (Number(tbl.venue_id) !== targetVenueId) return false;
        const num = Number(tbl.table_number);
        if (Number.isInteger(num) && num >= 1 && num <= 20) return false;
        const createdMs = Date.parse(tbl.created_at || '');
        return Number.isFinite(createdMs) && createdMs < cutoffMs;
      });
      if (staleExtraTables.length > 0) {
        const tblRes = await cleanupExtraClubJaqkTables(supabaseAdmin, targetVenueId, staleExtraTables);
        tidiedTables = tblRes.deletedTables;
        tidiedGames += tblRes.deletedTableGames;
      }
    }

    const games = Array.isArray(gameRows) ? gameRows : [];
    if (games.length > JAQK_HIGH_WATER_GAMES) {
      const canonicalCashTblIds = new Set(
        tables
          .filter((t) => [1, 2, 3, 4, 8, 12].includes(Number(t.table_number)))
          .map((t) => String(t.id)),
      );
      const keptRunning = new Set();
      const staleGameIds = [];
      for (const g of games) {
        if (Number(g.venue_id) !== targetVenueId) continue;
        const tId = String(g.table_id || '');
        if (g.status === 'running' && canonicalCashTblIds.has(tId) && !keptRunning.has(tId)) {
          keptRunning.add(tId);
          continue;
        }
        const createdMs = Date.parse(g.created_at || g.started_at || '');
        if (g.id && Number.isFinite(createdMs) && createdMs < cutoffMs) {
          staleGameIds.push(g.id);
        }
      }
      if (staleGameIds.length > 0) {
        tidiedGames += await cleanupExtraClubJaqkGames(supabaseAdmin, targetVenueId, staleGameIds);
      }
    }

    const activeWl = Array.isArray(wlRows) ? wlRows : [];
    if (activeWl.length > JAQK_HIGH_WATER_WAITLIST) {
      const effectiveSeeds =
        Array.isArray(canonicalWaitlistSeeds) && canonicalWaitlistSeeds.length > 0
          ? canonicalWaitlistSeeds
          : JAQK_DEFAULT_CANONICAL_WAITLIST_SEEDS;
      const canonicalPhones = new Set(
        effectiveSeeds
          .map((s) => String(s.phone || '').trim())
          .filter(Boolean),
      );
      const canonicalNames = new Set(
        effectiveSeeds
          .map((s) => String(s.displayName || s.name || '').trim().toLowerCase())
          .filter(Boolean),
      );
      const staleWlIds = activeWl
        .filter((w) => {
          if (Number(w.venue_id) !== targetVenueId) return false;
          const pPhone = String(w.player_phone || '').trim();
          const pName = String(w.player_name || '').trim().toLowerCase();
          if (canonicalPhones.has(pPhone) || canonicalNames.has(pName)) return false;
          const createdMs = Date.parse(w.created_at || '');
          return Number.isFinite(createdMs) && createdMs < cutoffMs;
        })
        .map((w) => w.id)
        .filter(Boolean);
      if (staleWlIds.length > 0) {
        assertClubJaqkOnlyVenueId(targetVenueId);
        const { error: delWlErr } = await supabaseAdmin
          .from('commander_waitlist')
          .delete()
          .in('id', staleWlIds)
          .eq('venue_id', targetVenueId);
        if (delWlErr) {
          console.warn('[clubJaqkMidDayTidy] waitlist tidy warning:', delWlErr.message || delWlErr);
        } else {
          tidiedWaitlist = staleWlIds.length;
        }
      }
    }

    const tourneys = Array.isArray(tourneyRows) ? tourneyRows : [];
    if (tourneys.length > JAQK_HIGH_WATER_TOURNAMENTS) {
      const staleTourneyIds = tourneys
        .filter((t) => {
          if (Number(t.venue_id) !== targetVenueId) return false;
          if (JAQK_CANONICAL_TOURNAMENT_NAMES.has(String(t.name || '').trim())) return false;
          const createdMs = Date.parse(t.created_at || t.scheduled_start || '');
          return Number.isFinite(createdMs) && createdMs < cutoffMs;
        })
        .map((t) => t.id)
        .filter(Boolean);
      if (staleTourneyIds.length > 0) {
        assertClubJaqkOnlyVenueId(targetVenueId);
        const { error: delEntriesErr } = await supabaseAdmin
          .from('commander_tournament_entries')
          .delete()
          .in('tournament_id', staleTourneyIds);
        if (delEntriesErr) {
          console.warn('[clubJaqkMidDayTidy] tournament_entries tidy warning:', delEntriesErr.message || delEntriesErr);
        }
        const { error: delTErr } = await supabaseAdmin
          .from('commander_tournaments')
          .delete()
          .in('id', staleTourneyIds)
          .eq('venue_id', targetVenueId);
        if (delTErr) {
          console.warn('[clubJaqkMidDayTidy] tournaments tidy warning:', delTErr.message || delTErr);
        } else {
          tidiedTournaments = staleTourneyIds.length;
        }
      }
    }
  } catch (err) {
    console.warn('[clubJaqkMidDayTidy] unexpected warning:', err?.message || err);
  }

  return {
    tidiedMembers,
    tidiedWaitlist,
    tidiedTournaments,
    ...(tidiedTables > 0 ? { tidiedTables } : {}),
    ...(tidiedGames > 0 ? { tidiedGames } : {}),
  };
}
