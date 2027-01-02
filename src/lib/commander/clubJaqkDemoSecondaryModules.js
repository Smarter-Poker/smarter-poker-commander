/**
 * Club JAQK 24/7 Sample Poker Room - Secondary Modules & Sub-500ms Cold-Launch Freshness
 *
 * Server-only helper module imported by `clubJaqkDemo24x7.js`.
 * Keeps every Club Commander module populated 24/7 on `venue_id = 1996` without
 * synthetic "Test"/"Sample" player names, swallowed Supabase errors, or schema drift:
 *   - Sub-500ms parallel cold-lambda freshness gate (`checkClubJaqk24x7FloorFreshness`)
 *   - High Hands, Active Promotions, Progressive Jackpots & Promotion Awards
 *   - Active League Season (event_results + adjustments + memberships + standings) & Qualifying Freeroll
 *   - Normalized `STAFF-1996-*` Badges, Active Dealers, Fresh (<10h) Clocked-In Shifts, Weekly Schedule,
 *     Live + Grade-A Resolved Floor Calls, Shift Handoffs & Open Cashier Drawer
 *   - AI Churn Prediction Historical Sessions + Win-Back Attribution, Comp Rates & Comp Log,
 *     Live Activity Feed, Incidents, Feature-Table Stream, 14-Day Analytics, Multi-Type Cage Ledger,
 *     Online Table Displays, Club Announcements, W-2G Tax Events & Audit Logs
 */

import {
  addDaysToKey,
  businessDateKey,
  startOfWeekKey,
} from './businessDate.js';
import {
  formatClubJaqkResetEpochToken,
  getClubJaqkCentralDateKey,
} from './clubJaqkDailyFactoryReset.js';
import { syncClubJaqkEnterpriseModules } from './clubJaqkDemoEnterpriseModules.js';

const JAQK_VENUE_ID = 1996;
const JAQK_DEMO_EMAIL = 'demo@clubjaqk.com';
const JAQK_DEMO_DISPLAY_NAME = 'Marcus Sterling';
const JAQK_DEMO_STAFF_QR = 'STAFF-1996-JAQKDEMO';
const JAQK_SAFE_AVATAR_URL =
  'https://commander.smarter.poker/images/global-header/header-default-avatar-192.62d36efb33.png';

function formatPlayerFullName(member, fallback = 'Marcus Chen') {
  if (!member || typeof member !== 'object') return fallback;
  const full = `${member.first_name || ''} ${member.last_name || ''}`.trim();
  return full || member.name || fallback;
}

function deterministicStaffBadge(staffId) {
  const clean = String(staffId || '')
    .replace(/[^a-fA-F0-9]/g, '')
    .slice(0, 8)
    .toLowerCase();
  return `STAFF-${JAQK_VENUE_ID}-${clean || 'fdfa684b'}`;
}

/**
 * Single parallel Postgres freshness probe for cold Vercel lambdas on `POST /api/demo/jaqk-launch`.
 * When `venue_id = 1996` was pulsed within `maxAgeMs` (default 10 minutes), all 6 cash games,
 * 2 running tournaments, demo manager staff row, safe avatar, verified high hand, and fresh
 * (<12h) clocked-in shifts are already live, allowing `jaqk-launch` to skip the full 120-query
 * heartbeat and complete sign-in in <500ms.
 */
export async function checkClubJaqk24x7FloorFreshness(
  supabaseAdmin,
  { nowMs = Date.now(), maxAgeMs = 10 * 60 * 1000, computeClockState = null } = {},
) {
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') {
    return { fresh: false, reason: 'no_client' };
  }

  try {
    const [
      { data: venueSettings, error: settingsErr },
      { data: demoStaff, error: staffErr },
      { data: demoProfile, error: profileErr },
      { data: cashGames, error: gamesErr },
      { data: occupiedSeats, error: seatsErr },
      { data: waitlistRows, error: wlErr },
      { data: tourneys, error: tourneyErr },
      { data: highHands, error: hhErr },
      { data: openClocks, error: clockErr },
      { data: serviceMenuItems, error: serviceMenuErr },
      { data: rewardStoreItems, error: rewardStoreErr },
      { data: hardwareTelemetry, error: hardwareErr },
      { data: ctrFilings, error: ctrErr },
      { data: playerReputation, error: repErr },
      { data: rewardRules, error: rewardRulesErr },
    ] = await Promise.all([
      supabaseAdmin
        .from('commander_venue_settings')
        .select('venue_id, room_open, show_player_names_on_display, desk_customization')
        .eq('venue_id', JAQK_VENUE_ID)
        .maybeSingle(),
      supabaseAdmin
        .from('commander_staff')
        .select('id, venue_id, user_id, linked_user_id, email, display_name, role, is_active, qr_code, pin_hash, pin_code')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('email', JAQK_DEMO_EMAIL)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle(),
      supabaseAdmin
        .from('profiles')
        .select('id, email, avatar_url, arena_avatar_url, use_avatar_as_profile_pic')
        .eq('email', JAQK_DEMO_EMAIL)
        .limit(1)
        .maybeSingle(),
      supabaseAdmin
        .from('commander_games')
        .select('id, game_type, stakes, current_players, max_players, status')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('status', 'running')
        .limit(12),
      supabaseAdmin
        .from('commander_table_seats')
        .select('table_number, seat_number')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('status', 'occupied')
        .limit(120),
      supabaseAdmin
        .from('commander_waitlist')
        .select('id')
        .eq('venue_id', JAQK_VENUE_ID)
        .in('status', ['waiting', 'called'])
        .limit(50),
      supabaseAdmin
        .from('commander_tournaments')
        .select('id, name, variant, status, current_level, level_time_remaining, current_entries, players_remaining, guaranteed_pool, actual_prizepool, starting_chips, total_chips_in_play, average_stack, late_registration_levels, scheduled_start, actual_start, updated_at')
        .eq('venue_id', JAQK_VENUE_ID)
        .in('status', ['running', 'registration', 'completed'])
        .order('scheduled_start', { ascending: false })
        .limit(20),
      supabaseAdmin
        .from('commander_high_hands')
        .select('id, created_at, status, verified')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('status', 'verified')
        .order('created_at', { ascending: false })
        .limit(5),
      supabaseAdmin
        .from('commander_time_clock')
        .select('id, clock_in')
        .eq('venue_id', JAQK_VENUE_ID)
        .is('clock_out', null)
        .limit(25),
      supabaseAdmin
        .from('commander_service_menu_items')
        .select('id')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('is_available', true)
        .limit(4),
      supabaseAdmin
        .from('commander_reward_store_items')
        .select('id')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('is_active', true)
        .limit(4),
      supabaseAdmin
        .from('commander_hardware_telemetry')
        .select('id')
        .eq('venue_id', JAQK_VENUE_ID)
        .limit(12),
      supabaseAdmin
        .from('commander_ctr_filings')
        .select('id')
        .eq('venue_id', JAQK_VENUE_ID)
        .limit(2),
      supabaseAdmin
        .from('commander_player_reputation')
        .select('id')
        .eq('venue_id', JAQK_VENUE_ID)
        .limit(4),
      supabaseAdmin
        .from('commander_venue_reward_rules')
        .select('venue_id, enabled, store_enabled')
        .eq('venue_id', JAQK_VENUE_ID)
        .maybeSingle(),
    ]);

    if (settingsErr) console.warn('[clubJaqkFastCheck] settings read warning:', settingsErr.message || settingsErr);
    if (staffErr) console.warn('[clubJaqkFastCheck] staff read warning:', staffErr.message || staffErr);
    if (profileErr) console.warn('[clubJaqkFastCheck] profile read warning:', profileErr.message || profileErr);
    if (gamesErr) console.warn('[clubJaqkFastCheck] games read warning:', gamesErr.message || gamesErr);
    if (seatsErr) console.warn('[clubJaqkFastCheck] seats read warning:', seatsErr.message || seatsErr);
    if (wlErr) console.warn('[clubJaqkFastCheck] waitlist read warning:', wlErr.message || wlErr);
    if (tourneyErr) console.warn('[clubJaqkFastCheck] tournaments read warning:', tourneyErr.message || tourneyErr);
    if (hhErr) console.warn('[clubJaqkFastCheck] high hands read warning:', hhErr.message || hhErr);
    if (clockErr) console.warn('[clubJaqkFastCheck] time clock read warning:', clockErr.message || clockErr);
    if (serviceMenuErr) console.warn('[clubJaqkFastCheck] service menu read warning:', serviceMenuErr.message || serviceMenuErr);
    if (rewardStoreErr) console.warn('[clubJaqkFastCheck] reward store read warning:', rewardStoreErr.message || rewardStoreErr);
    if (hardwareErr) console.warn('[clubJaqkFastCheck] hardware telemetry read warning:', hardwareErr.message || hardwareErr);
    if (ctrErr) console.warn('[clubJaqkFastCheck] ctr filings read warning:', ctrErr.message || ctrErr);
    if (repErr) console.warn('[clubJaqkFastCheck] player reputation read warning:', repErr.message || repErr);
    if (rewardRulesErr) console.warn('[clubJaqkFastCheck] reward rules read warning:', rewardRulesErr.message || rewardRulesErr);

    if (!venueSettings || venueSettings.room_open !== true || venueSettings.show_player_names_on_display !== true) {
      return { fresh: false, reason: 'room_closed_or_privacy_masked' };
    }
    const todayCt = getClubJaqkCentralDateKey(new Date(nowMs));
    const desk =
      venueSettings.desk_customization
      && typeof venueSettings.desk_customization === 'object'
      && !Array.isArray(venueSettings.desk_customization)
        ? venueSettings.desk_customization
        : {};
    const lastDailyResetCtDate =
      typeof desk.last_daily_factory_reset_ct_date === 'string'
        ? desk.last_daily_factory_reset_ct_date.trim()
        : null;
    if (lastDailyResetCtDate && lastDailyResetCtDate !== todayCt) {
      return { fresh: false, reason: 'daily_factory_reset_due' };
    }
    const effectiveResetDate = lastDailyResetCtDate || todayCt;
    const parsedResetEpoch = Number(desk.jaqk_reset_epoch);
    const resetEpoch =
      Number.isInteger(parsedResetEpoch) && parsedResetEpoch >= 1 ? parsedResetEpoch : 1;
    const resetEpochToken = formatClubJaqkResetEpochToken(effectiveResetDate, resetEpoch);
    if (
      !demoStaff?.id
      || !demoStaff?.user_id
      || demoStaff.qr_code !== JAQK_DEMO_STAFF_QR
      || (!demoStaff.pin_hash && !demoStaff.pin_code)
    ) {
      return { fresh: false, reason: 'demo_staff_incomplete' };
    }
    const rawAvatar = String(demoProfile?.avatar_url || '').trim();
    if (!demoProfile?.id || rawAvatar.startsWith('/avatars/') || demoProfile.use_avatar_as_profile_pic === true) {
      return { fresh: false, reason: 'demo_profile_avatar_needs_heal' };
    }

    const runningGames = Array.isArray(cashGames) ? cashGames : [];
    const seatedCashCount = Array.isArray(occupiedSeats) ? occupiedSeats.length : 0;
    const waitlistCount = Array.isArray(waitlistRows) ? waitlistRows.length : 0;
    if (runningGames.length < 5 || runningGames.length > 6 || seatedCashCount < 35 || waitlistCount < 8) {
      return { fresh: false, reason: 'cash_floor_stale' };
    }

    const tourneyList = Array.isArray(tourneys) ? tourneys : [];
    const runningTourneys = tourneyList.filter((t) => t.status === 'running');
    const primaryRunning =
      runningTourneys.find((t) => String(t.variant || '').toLowerCase() !== 'plo' && !/plo/i.test(String(t.name || '')))
      || runningTourneys[0]
      || null;
    const secondaryRunning = runningTourneys.find((t) => t.id !== primaryRunning?.id) || null;
    if (!primaryRunning || runningTourneys.length < 2) {
      return { fresh: false, reason: 'tournaments_missing' };
    }

    const updatedMs = Date.parse(primaryRunning.updated_at || primaryRunning.actual_start || '');
    if (!Number.isFinite(updatedMs) || nowMs - updatedMs > maxAgeMs) {
      return { fresh: false, reason: 'tournament_heartbeat_expired' };
    }

    const hhList = Array.isArray(highHands) ? highHands : [];
    const latestHhMs = hhList[0]?.created_at ? Date.parse(hhList[0].created_at) : NaN;
    if (hhList.length === 0 || !Number.isFinite(latestHhMs) || nowMs - latestHhMs > 28 * 60 * 1000) {
      return { fresh: false, reason: 'high_hand_expired' };
    }

    const clockList = Array.isArray(openClocks) ? openClocks : [];
    const hasStaleShift = clockList.some((c) => {
      const ms = Date.parse(c?.clock_in || '');
      return !Number.isFinite(ms) || nowMs - ms > 12 * 3600 * 1000;
    });
    if (clockList.length < 5 || hasStaleShift) {
      return { fresh: false, reason: 'time_clock_stale' };
    }

    const menuCount = Array.isArray(serviceMenuItems) ? serviceMenuItems.length : 0;
    const rewardCount = Array.isArray(rewardStoreItems) ? rewardStoreItems.length : 0;
    const hwCount = Array.isArray(hardwareTelemetry) ? hardwareTelemetry.length : 0;
    const ctrCount = Array.isArray(ctrFilings) ? ctrFilings.length : 0;
    const repCount = Array.isArray(playerReputation) ? playerReputation.length : 0;
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const expectsUuidReputation =
      uuidPattern.test(String(demoStaff?.id || ''))
      || uuidPattern.test(String(demoStaff?.user_id || ''));
    const rewardRulesReady = Boolean(rewardRules?.enabled === true && rewardRules?.store_enabled === true);
    if (
      menuCount === 0
      || rewardCount === 0
      || hwCount < 8
      || ctrCount === 0
      || (expectsUuidReputation && repCount === 0)
      || !rewardRulesReady
    ) {
      return { fresh: false, reason: 'enterprise_modules_need_seed' };
    }

    const liveClock = typeof computeClockState === 'function'
      ? computeClockState(primaryRunning, nowMs)
      : {
          computedLevel: Number(primaryRunning.current_level) || 3,
          levelTimeRemaining: Number(primaryRunning.level_time_remaining) || 540,
          entries: Number(primaryRunning.current_entries) || 36,
          playersRemaining: Number(primaryRunning.players_remaining) || 24,
        };
    if (liveClock.computedLevel > 15) {
      return { fresh: false, reason: 'tournament_rollover_due' };
    }
    const secClock = secondaryRunning && typeof computeClockState === 'function'
      ? computeClockState(secondaryRunning, nowMs, { maxPhysicalTables: 2, minActivePerTable: 5, maxSeatsPerTable: 8 })
      : null;
    const regTourney = tourneyList.find((t) => t.status === 'registration') || null;
    const compTourney = tourneyList.find((t) => t.status === 'completed') || null;
    const seatedTournamentPlayersCount =
      (Number(primaryRunning.players_remaining) || liveClock.playersRemaining)
      + (secondaryRunning ? (Number(secondaryRunning.players_remaining) || secClock?.playersRemaining || 14) : 0);

    return {
      fresh: true,
      ensured: {
        user: {
          id: demoStaff.user_id,
          email: JAQK_DEMO_EMAIL,
          user_metadata: {
            full_name: JAQK_DEMO_DISPLAY_NAME,
            is_demo_sandbox: true,
            commander_two_factor_prompt_declined: demoStaff.user_id,
          },
        },
        staff: demoStaff,
      },
      floor: {
        ok: true,
        fastPath: true,
        venueId: JAQK_VENUE_ID,
        venueName: 'Club JAQK',
        heartbeatAt: primaryRunning.updated_at || new Date(nowMs).toISOString(),
        lastDailyResetCtDate,
        resetEpoch,
        resetEpochToken,
        runningCashGamesCount: runningGames.length,
        seatedCashPlayersCount: seatedCashCount,
        runningTournamentsCount: runningTourneys.length,
        seatedTournamentPlayersCount,
        playersInRoomCount: seatedCashCount + seatedTournamentPlayersCount,
        activeWaitlistCount: waitlistCount,
        liveTournament: {
          id: primaryRunning.id,
          name: primaryRunning.name,
          currentLevel: liveClock.computedLevel,
          levelTimeRemaining: liveClock.levelTimeRemaining,
          entries: Number(primaryRunning.current_entries) || liveClock.entries,
          playersRemaining: Number(primaryRunning.players_remaining) || liveClock.playersRemaining,
          prizePool: Number(primaryRunning.actual_prizepool || primaryRunning.guaranteed_pool) || 10000,
        },
        secondaryLiveTournament: secondaryRunning
          ? {
              id: secondaryRunning.id,
              name: secondaryRunning.name,
              currentLevel: secClock?.computedLevel || Number(secondaryRunning.current_level) || 5,
              levelTimeRemaining: secClock?.levelTimeRemaining || Number(secondaryRunning.level_time_remaining) || 420,
              entries: Number(secondaryRunning.current_entries) || 24,
              playersRemaining: Number(secondaryRunning.players_remaining) || 14,
              prizePool: Number(secondaryRunning.actual_prizepool || secondaryRunning.guaranteed_pool) || 4000,
            }
          : null,
        registeringTournament: regTourney
          ? {
              id: regTourney.id,
              name: regTourney.name,
              scheduledStart: regTourney.scheduled_start,
              entries: Number(regTourney.current_entries) || 22,
              guaranteedPool: Number(regTourney.guaranteed_pool) || 5000,
            }
          : null,
        completedTournament: compTourney
          ? {
              id: compTourney.id,
              name: compTourney.name,
            }
          : null,
      },
    };
  } catch (err) {
    console.warn('[clubJaqkFastCheck] unexpected warning:', err?.message || err);
    return { fresh: false, reason: 'exception' };
  }
}

export { JAQK_SAFE_AVATAR_URL };

async function syncClubJaqkPromotionsAndHighHands(
  supabaseAdmin,
  { todayChicago, nowMs, nowIso, runningGames, tablesById, memberPool, floorStaffId, managerStaffId },
) {
  try {
    const periodMinutes = 30;
    const periodBucketMs = Math.floor(nowMs / (periodMinutes * 60 * 1000)) * (periodMinutes * 60 * 1000);
    const periodStartIso = new Date(periodBucketMs).toISOString();
    const startDateKey = addDaysToKey(todayChicago, -30);

    const { data: existingPromosRaw, error: promoReadErr } = await supabaseAdmin
      .from('commander_promotions')
      .select('id, name, promotion_type, status, is_active, settings')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(40);
    if (promoReadErr) console.warn('[clubJaqkSecondary] promotions read warning:', promoReadErr.message || promoReadErr);
    const existingPromos = Array.isArray(existingPromosRaw) ? existingPromosRaw : [];

    const desiredPromos = [
      {
        name: 'Club JAQK $500 Half-Hour High Hand',
        promotion_type: 'high_hand',
        description: '$500 Awarded Every 30 Minutes To The Highest Qualifying Full House Or Better On Any Cash Table.',
        prize_type: 'cash',
        prize_value: 500,
        prize_description: '$500 Cash Paid At The Table Every 30 Minutes',
        frequency: 'daily',
        is_recurring: true,
        is_featured: true,
        min_stakes: '1/3',
        game_types: ['NLH', 'PLO'],
        qualifying_hands: 'Aces Full Of Tens Or Better (Both Hole Cards Must Play)',
        settings: { interval_minutes: 30, period_started_at: periodStartIso },
        days_of_week: null,
        start_time: null,
        end_time: null,
      },
      {
        name: 'Club JAQK $75,000 Bad Beat Jackpot',
        promotion_type: 'bad_beat',
        description: 'Progressive Bad Beat Jackpot Shared Across The Losing Hand (40%), Winner (20%), And Table Share (40%).',
        prize_type: 'cash',
        prize_value: 78450,
        prize_description: '$78,450 Progressive Pool (40% Loser / 20% Winner / 40% Table)',
        frequency: 'ongoing',
        is_recurring: true,
        is_featured: true,
        min_stakes: '1/3',
        game_types: ['NLH'],
        qualifying_hands: 'Quad Eights Or Better Beaten (Both Hole Cards Must Play)',
        settings: { loser_pct: 40, winner_pct: 20, table_pct: 40 },
        days_of_week: null,
        start_time: null,
        end_time: null,
      },
      {
        name: 'Club JAQK 24/7 Random $200 Splash Pots',
        promotion_type: 'splash_pot',
        description: 'Computer-Selected Active Cash Tables Receive $200 Live Action Chips Added Directly To The Next Pot.',
        prize_type: 'chips',
        prize_value: 200,
        prize_description: '$200 Live Chips Dropped Into The Pot',
        frequency: 'hourly',
        is_recurring: true,
        is_featured: false,
        min_stakes: '1/3',
        game_types: ['NLH', 'PLO'],
        qualifying_hands: 'Any Active Cash Table With 6+ Seated Players',
        settings: { drop_interval_minutes: 60 },
        days_of_week: null,
        start_time: null,
        end_time: null,
      },
      {
        name: 'Club JAQK Double Comp Happy Hour',
        promotion_type: 'happy_hour',
        description: 'Earn 2x Hourly Player Comps ($4.00-$7.00/Hr) Across All Running NLH And PLO Cash Games.',
        prize_type: 'points',
        prize_value: 25,
        prize_description: '2x Hourly Comp Multiplier',
        frequency: 'daily',
        is_recurring: true,
        is_featured: false,
        min_stakes: '1/3',
        game_types: ['NLH', 'PLO'],
        qualifying_hands: 'All Clocked-In Member Cash Sessions',
        settings: { comp_multiplier: 2 },
        days_of_week: [0, 1, 2, 3, 4, 5, 6],
        start_time: '10:00',
        end_time: '22:00',
      },
    ];

    const promoIdByType = new Map();
    for (const spec of desiredPromos) {
      const match =
        existingPromos.find((p) => p.name === spec.name)
        || existingPromos.find((p) => p.promotion_type === spec.promotion_type);
      const payload = {
        venue_id: JAQK_VENUE_ID,
        name: spec.name,
        promotion_type: spec.promotion_type,
        description: spec.description,
        prize_type: spec.prize_type,
        prize_value: spec.prize_value,
        prize_description: spec.prize_description,
        frequency: spec.frequency,
        is_recurring: spec.is_recurring,
        is_featured: spec.is_featured,
        is_active: true,
        status: 'active',
        start_date: startDateKey,
        end_date: null,
        min_stakes: spec.min_stakes,
        game_types: spec.game_types,
        qualifying_hands: spec.qualifying_hands,
        settings: spec.settings,
        days_of_week: spec.days_of_week,
        start_time: spec.start_time,
        end_time: spec.end_time,
        total_awarded: spec.promotion_type === 'high_hand' ? 42 : 18,
        total_value_awarded: spec.promotion_type === 'high_hand' ? 21000 : 3600,
        updated_at: nowIso,
      };
      if (match?.id) {
        const { error: updPromoErr } = await supabaseAdmin
          .from('commander_promotions')
          .update(payload)
          .eq('id', match.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (updPromoErr) console.warn('[clubJaqkSecondary] promo update warning:', updPromoErr.message || updPromoErr);
        promoIdByType.set(spec.promotion_type, match.id);
      } else {
        const { data: insPromo, error: insPromoErr } = await supabaseAdmin
          .from('commander_promotions')
          .insert({ ...payload, created_by: managerStaffId || null })
          .select('id')
          .maybeSingle();
        if (insPromoErr) console.warn('[clubJaqkSecondary] promo insert warning:', insPromoErr.message || insPromoErr);
        if (insPromo?.id) promoIdByType.set(spec.promotion_type, insPromo.id);
      }
    }

    const highHandPromoId = promoIdByType.get('high_hand') || null;
    const badBeatPromoId = promoIdByType.get('bad_beat') || null;
    const splashPromoId = promoIdByType.get('splash_pot') || null;

    // Progressive Jackpots
    const { data: existingJpsRaw, error: jpReadErr } = await supabaseAdmin
      .from('commander_progressive_jackpots')
      .select('id, name')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(10);
    if (jpReadErr) console.warn('[clubJaqkSecondary] jackpots read warning:', jpReadErr.message || jpReadErr);
    const existingJps = Array.isArray(existingJpsRaw) ? existingJpsRaw : [];
    for (const jpSpec of [
      { name: 'Club JAQK Bad Beat Progressive', seed_amount: 50000, current_amount: 78450, promotion_id: badBeatPromoId },
      { name: 'Club JAQK Royal Flush Progressive', seed_amount: 2500, current_amount: 4625, promotion_id: highHandPromoId },
    ]) {
      const jpMatch = existingJps.find((j) => j.name === jpSpec.name);
      if (jpMatch?.id) {
        const { error: jpUpdErr } = await supabaseAdmin
          .from('commander_progressive_jackpots')
          .update({
            seed_amount: jpSpec.seed_amount,
            current_amount: jpSpec.current_amount,
            promotion_id: jpSpec.promotion_id,
            status: 'active',
          })
          .eq('id', jpMatch.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (jpUpdErr) console.warn('[clubJaqkSecondary] jackpot update warning:', jpUpdErr.message || jpUpdErr);
      } else {
        const { error: jpInsErr } = await supabaseAdmin
          .from('commander_progressive_jackpots')
          .insert({
            venue_id: JAQK_VENUE_ID,
            name: jpSpec.name,
            seed_amount: jpSpec.seed_amount,
            current_amount: jpSpec.current_amount,
            promotion_id: jpSpec.promotion_id,
            status: 'active',
          });
        if (jpInsErr) console.warn('[clubJaqkSecondary] jackpot insert warning:', jpInsErr.message || jpInsErr);
      }
    }

    // High Hands: ensure 1 current-period verified leader + 1 runner-up + 1 pending + 1 previous-period paid
    const { data: hhRowsRaw, error: hhReadErr } = await supabaseAdmin
      .from('commander_high_hands')
      .select('id, status, verified, created_at')
      .eq('venue_id', JAQK_VENUE_ID)
      .order('created_at', { ascending: false })
      .limit(40);
    if (hhReadErr) console.warn('[clubJaqkSecondary] high hands read warning:', hhReadErr.message || hhReadErr);
    const hhRows = Array.isArray(hhRowsRaw) ? hhRowsRaw : [];

    // Prune high hands older than 12 hours to keep table crisp
    const staleHhIds = hhRows
      .filter((r) => {
        const ms = Date.parse(r.created_at || '');
        return !Number.isFinite(ms) || nowMs - ms > 12 * 3600 * 1000;
      })
      .map((r) => r.id);
    if (staleHhIds.length > 0) {
      const { error: hhPruneErr } = await supabaseAdmin
        .from('commander_high_hands')
        .delete()
        .in('id', staleHhIds)
        .eq('venue_id', JAQK_VENUE_ID);
      if (hhPruneErr) console.warn('[clubJaqkSecondary] high hands prune warning:', hhPruneErr.message || hhPruneErr);
    }

    const activeHh = hhRows.filter((r) => !staleHhIds.includes(r.id));
    const hasCurrentPeriodLeader = activeHh.some((r) => {
      const ms = Date.parse(r.created_at || '');
      return r.status === 'verified' && r.verified === true && Number.isFinite(ms) && ms >= periodBucketMs;
    });

    if (!hasCurrentPeriodLeader) {
      // Transition older current-day verified rows to paid so only current half-hour leader leads
      const oldVerifiedIds = activeHh.filter((r) => r.status === 'verified').map((r) => r.id);
      if (oldVerifiedIds.length > 0) {
        const { error: markPaidErr } = await supabaseAdmin
          .from('commander_high_hands')
          .update({ status: 'paid', updated_at: nowIso })
          .in('id', oldVerifiedIds)
          .eq('venue_id', JAQK_VENUE_ID);
        if (markPaidErr) console.warn('[clubJaqkSecondary] high hand mark-paid warning:', markPaidErr.message || markPaidErr);
      }

      const g0 = runningGames[0] || null;
      const g1 = runningGames[1] || g0;
      const g2 = runningGames[2] || g0;
      const t0 = g0?.table_id ? tablesById.get(String(g0.table_id)) : null;
      const t1 = g1?.table_id ? tablesById.get(String(g1.table_id)) : null;
      const t2 = g2?.table_id ? tablesById.get(String(g2.table_id)) : null;

      const leaderCreatedIso = new Date(Math.max(periodBucketMs + 60 * 1000, nowMs - 6 * 60 * 1000)).toISOString();
      const runnerCreatedIso = new Date(Math.max(periodBucketMs + 30 * 1000, nowMs - 11 * 60 * 1000)).toISOString();
      const pendingCreatedIso = new Date(Math.max(periodBucketMs + 90 * 1000, nowMs - 2 * 60 * 1000)).toISOString();
      const paidPrevIso = new Date(periodBucketMs - 14 * 60 * 1000).toISOString();

      const freshHands = [
        {
          venue_id: JAQK_VENUE_ID,
          promotion_id: highHandPromoId,
          player_name: formatPlayerFullName(memberPool[0], 'Marcus Chen'),
          table_number: Number(t0?.table_number) || 1,
          table_id: t0?.id || null,
          game_id: g0?.id || null,
          hand_rank: '8141300',
          cards: ['Ah', 'Ad'],
          board_cards: ['Ac', 'As', 'Kh', '7d', '2c'],
          notes: 'Quad Aces With King Kicker',
          prize_amount: 500,
          status: 'verified',
          verified: true,
          verified_at: leaderCreatedIso,
          verified_by: floorStaffId || managerStaffId || null,
          created_at: leaderCreatedIso,
          updated_at: nowIso,
        },
        {
          venue_id: JAQK_VENUE_ID,
          promotion_id: highHandPromoId,
          player_name: formatPlayerFullName(memberPool[1], 'Sarah Rodriguez'),
          table_number: Number(t1?.table_number) || 2,
          table_id: t1?.id || null,
          game_id: g1?.id || null,
          hand_rank: '7131200',
          cards: ['Kh', 'Kd'],
          board_cards: ['Kc', 'Qh', 'Qd', '9s', '4c'],
          notes: 'Kings Full Of Queens',
          prize_amount: 500,
          status: 'verified',
          verified: true,
          verified_at: runnerCreatedIso,
          verified_by: floorStaffId || managerStaffId || null,
          created_at: runnerCreatedIso,
          updated_at: nowIso,
        },
        {
          venue_id: JAQK_VENUE_ID,
          promotion_id: highHandPromoId,
          player_name: formatPlayerFullName(memberPool[2], 'David Thompson'),
          table_number: Number(t2?.table_number) || 3,
          table_id: t2?.id || null,
          game_id: g2?.id || null,
          hand_rank: '7141100',
          cards: ['As', 'Jh'],
          board_cards: ['Ad', 'Ac', 'Jd', '8c', '3h'],
          notes: 'Aces Full Of Jacks - Floor Verification Requested',
          prize_amount: 500,
          status: 'pending',
          verified: false,
          verified_at: null,
          verified_by: null,
          created_at: pendingCreatedIso,
          updated_at: nowIso,
        },
        {
          venue_id: JAQK_VENUE_ID,
          promotion_id: highHandPromoId,
          player_name: formatPlayerFullName(memberPool[3], 'Elena Rostova'),
          table_number: Number(t0?.table_number) || 1,
          table_id: t0?.id || null,
          game_id: g0?.id || null,
          hand_rank: '8121400',
          cards: ['Qh', 'Qd'],
          board_cards: ['Qc', 'Qs', 'Ah', '8d', '3s'],
          notes: 'Quad Queens - Paid Previous Half-Hour Period',
          prize_amount: 500,
          status: 'paid',
          verified: true,
          verified_at: paidPrevIso,
          verified_by: floorStaffId || managerStaffId || null,
          created_at: paidPrevIso,
          updated_at: nowIso,
        },
      ];
      const { error: hhInsErr } = await supabaseAdmin
        .from('commander_high_hands')
        .insert(freshHands);
      if (hhInsErr) console.warn('[clubJaqkSecondary] high hands insert warning:', hhInsErr.message || hhInsErr);
    }

    // Promotion Awards history
    const { data: awardsRaw, error: awardsReadErr } = await supabaseAdmin
      .from('commander_promotion_awards')
      .select('id, created_at')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('created_at', new Date(nowMs - 18 * 3600 * 1000).toISOString())
      .limit(10);
    if (awardsReadErr) console.warn('[clubJaqkSecondary] promotion awards read warning:', awardsReadErr.message || awardsReadErr);
    if (!Array.isArray(awardsRaw) || awardsRaw.length < 3) {
      const awardRows = [
        {
          venue_id: JAQK_VENUE_ID,
          promotion_id: highHandPromoId,
          player_name: formatPlayerFullName(memberPool[3], 'Elena Rostova'),
          award_type: 'high_hand',
          prize_value: 500,
          prize_description: '$500 Half-Hour High Hand Winner (Quad Queens)',
          status: 'paid',
          approved_by: managerStaffId || null,
          approved_at: new Date(nowMs - 45 * 60 * 1000).toISOString(),
          paid_at: new Date(nowMs - 42 * 60 * 1000).toISOString(),
          created_at: new Date(nowMs - 46 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          promotion_id: splashPromoId,
          player_name: formatPlayerFullName(memberPool[4], 'Brandon Carter'),
          award_type: 'splash_pot',
          prize_value: 200,
          prize_description: '$200 Random Splash Pot Winner (Table 3 - 2/5 NLH)',
          status: 'paid',
          approved_by: floorStaffId || managerStaffId || null,
          approved_at: new Date(nowMs - 95 * 60 * 1000).toISOString(),
          paid_at: new Date(nowMs - 93 * 60 * 1000).toISOString(),
          created_at: new Date(nowMs - 96 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          promotion_id: highHandPromoId,
          player_name: formatPlayerFullName(memberPool[5], 'Rachel Kim'),
          award_type: 'high_hand',
          prize_value: 500,
          prize_description: '$500 Half-Hour High Hand Winner (Straight Flush)',
          status: 'approved',
          approved_by: managerStaffId || null,
          approved_at: new Date(nowMs - 22 * 60 * 1000).toISOString(),
          paid_at: null,
          created_at: new Date(nowMs - 25 * 60 * 1000).toISOString(),
        },
      ];
      const { error: awardsInsErr } = await supabaseAdmin
        .from('commander_promotion_awards')
        .insert(awardRows);
      if (awardsInsErr) console.warn('[clubJaqkSecondary] promotion awards insert warning:', awardsInsErr.message || awardsInsErr);
    }
  } catch (err) {
    console.warn('[clubJaqkSecondary] promotions/high-hands sync warning:', err?.message || err);
  }
}

async function syncClubJaqkLeaguesAndFreerolls(
  supabaseAdmin,
  { todayChicago, nowMs, nowIso, memberPool, completedTournamentId, managerStaffId },
) {
  try {
    const seasonStart = addDaysToKey(todayChicago, -45);
    const seasonEnd = addDaysToKey(todayChicago, 45);
    const leagueName = 'Club JAQK Championship Points Series';

    const { data: leaguesRaw, error: leagueReadErr } = await supabaseAdmin
      .from('commander_leagues')
      .select('id, name, status')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(10);
    if (leagueReadErr) console.warn('[clubJaqkSecondary] leagues read warning:', leagueReadErr.message || leagueReadErr);
    const existingLeague =
      (Array.isArray(leaguesRaw) ? leaguesRaw : []).find((l) => l.name === leagueName)
      || (Array.isArray(leaguesRaw) ? leaguesRaw[0] : null);

    let leagueId = existingLeague?.id || null;
    const leaguePayload = {
      venue_id: JAQK_VENUE_ID,
      venues: [JAQK_VENUE_ID],
      name: leagueName,
      description: 'Quarterly $25,000 GTD Points Championship Tracking Top Cash & Daily Deepstack Finishers.',
      season: 'Winter Championship Series',
      start_date: seasonStart,
      end_date: seasonEnd,
      season_start: seasonStart,
      season_end: seasonEnd,
      prize_pool: 25000,
      status: 'active',
      scoring_system: { type: 'points', participation: 10, knockout_bonus: 5, first_place: 100 },
    };

    if (leagueId) {
      const { error: leagueUpdErr } = await supabaseAdmin
        .from('commander_leagues')
        .update(leaguePayload)
        .eq('id', leagueId);
      if (leagueUpdErr) console.warn('[clubJaqkSecondary] league update warning:', leagueUpdErr.message || leagueUpdErr);
    } else {
      const { data: insLeague, error: leagueInsErr } = await supabaseAdmin
        .from('commander_leagues')
        .insert(leaguePayload)
        .select('id')
        .maybeSingle();
      if (leagueInsErr) console.warn('[clubJaqkSecondary] league insert warning:', leagueInsErr.message || leagueInsErr);
      leagueId = insLeague?.id || null;
    }

    const leagueRoster = memberPool.slice(0, 20);
    if (leagueId && leagueRoster.length >= 10) {
      const [
        { data: existingStandings, error: stReadErr },
        { data: existingAdj, error: adjReadErr },
        { data: existingMem, error: lmReadErr },
        { data: existingEv, error: evReadErr },
      ] = await Promise.all([
        supabaseAdmin.from('commander_league_standings').select('id, player_key, points').eq('league_id', leagueId).limit(50),
        supabaseAdmin.from('commander_league_adjustments').select('id, player_key').eq('league_id', leagueId).limit(50),
        supabaseAdmin.from('commander_league_memberships').select('id, player_key').eq('league_id', leagueId).limit(50),
        completedTournamentId
          ? supabaseAdmin
              .from('commander_league_event_results')
              .select('id, player_key')
              .eq('league_id', leagueId)
              .eq('tournament_id', completedTournamentId)
              .limit(50)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (stReadErr) console.warn('[clubJaqkSecondary] standings read warning:', stReadErr.message || stReadErr);
      if (adjReadErr) console.warn('[clubJaqkSecondary] adjustments read warning:', adjReadErr.message || adjReadErr);
      if (lmReadErr) console.warn('[clubJaqkSecondary] league memberships read warning:', lmReadErr.message || lmReadErr);
      if (evReadErr) console.warn('[clubJaqkSecondary] league event results read warning:', evReadErr.message || evReadErr);

      const hasFullStandings =
        Array.isArray(existingStandings)
        && existingStandings.length >= 16
        && existingStandings.some((s) => Number(s.points) >= 400)
        && Array.isArray(existingAdj)
        && existingAdj.length >= 16;

      if (!hasFullStandings) {
        const adjKeys = new Set((Array.isArray(existingAdj) ? existingAdj : []).map((r) => String(r.player_key)));
        const memKeys = new Set((Array.isArray(existingMem) ? existingMem : []).map((r) => String(r.player_key)));
        const evKeys = new Set((Array.isArray(existingEv) ? existingEv : []).map((r) => String(r.player_key)));
        const stByKey = new Map((Array.isArray(existingStandings) ? existingStandings : []).map((r) => [String(r.player_key), r]));

        const newMemberships = [];
        const newEventResults = [];
        const newAdjustments = [];
        const newStandings = [];

        for (let idx = 0; idx < leagueRoster.length; idx += 1) {
          const m = leagueRoster[idx];
          const playerKey = `m:${m.id}`;
          const playerName = formatPlayerFullName(m, `Member ${idx + 1}`);
          const finishPos = idx + 1;
          const eventPts = Math.max(15, 110 - idx * 5);
          const eventEarn = idx === 0 ? 2592 : idx === 1 ? 1728 : idx === 2 ? 1152 : idx === 3 ? 936 : idx === 4 ? 792 : 0;
          const eventKo = Math.max(0, 5 - Math.floor(idx / 3));
          const priorPts = Math.max(140, 1280 - idx * 56);
          const priorEvents = Math.max(5, 13 - Math.floor(idx / 2));
          const priorWins = idx < 2 ? 2 : idx < 6 ? 1 : 0;
          const priorCashes = Math.max(1, 6 - Math.floor(idx / 3));
          const priorEarnings = Math.max(0, (7 - Math.floor(idx / 2)) * 940);
          const priorKos = Math.max(2, 18 - idx);

          if (!memKeys.has(playerKey)) {
            newMemberships.push({
              league_id: leagueId,
              venue_id: JAQK_VENUE_ID,
              member_id: m.id,
              player_key: playerKey,
              player_name: playerName,
              enrolled: true,
              dues_paid: true,
              dues_amount: 50,
              dues_paid_at: nowIso,
              updated_at: nowIso,
            });
          }

          if (completedTournamentId && !evKeys.has(playerKey)) {
            newEventResults.push({
              league_id: leagueId,
              venue_id: JAQK_VENUE_ID,
              tournament_id: completedTournamentId,
              member_id: m.id,
              player_key: playerKey,
              player_name: playerName,
              finish_position: finishPos,
              points: eventPts,
              earnings: eventEarn,
              knockouts: eventKo,
              cashed: idx < 5,
              won: idx === 0,
              multiplier: 1,
              event_date: todayChicago,
              updated_at: nowIso,
            });
          }

          if (!adjKeys.has(playerKey)) {
            newAdjustments.push({
              league_id: leagueId,
              venue_id: JAQK_VENUE_ID,
              member_id: m.id,
              player_key: playerKey,
              player_name: playerName,
              adjustment_type: 'manual_credit',
              points_delta: priorPts,
              events_delta: priorEvents,
              wins_delta: priorWins,
              cashes_delta: priorCashes,
              earnings_delta: priorEarnings,
              knockouts_delta: priorKos,
              reason: 'Cumulative Season Event Standings Carry-Forward',
              staff_id: managerStaffId || null,
              staff_name: JAQK_DEMO_DISPLAY_NAME,
            });
          }

          const totalPts = priorPts + (completedTournamentId ? eventPts : 0);
          const totalEvents = priorEvents + (completedTournamentId ? 1 : 0);
          const totalWins = priorWins + (completedTournamentId && idx === 0 ? 1 : 0);
          const totalCashes = priorCashes + (completedTournamentId && idx < 5 ? 1 : 0);
          const totalEarnings = priorEarnings + (completedTournamentId ? eventEarn : 0);
          const totalKos = priorKos + (completedTournamentId ? eventKo : 0);

          const stPayload = {
            league_id: leagueId,
            member_id: m.id,
            player_key: playerKey,
            player_name: playerName,
            points: totalPts,
            events_played: totalEvents,
            wins: totalWins,
            cashes: totalCashes,
            earnings: totalEarnings,
            knockouts: totalKos,
            final_tables: Math.min(totalEvents, totalCashes + 1),
            best_finish: Math.min(finishPos, idx < 4 ? 1 : idx < 10 ? 2 : 4),
            previous_rank: idx === 0 ? 2 : idx === 1 ? 1 : idx + 1,
            updated_at: nowIso,
          };

          const existingSt = stByKey.get(playerKey);
          if (existingSt?.id) {
            const { error: stUpdErr } = await supabaseAdmin
              .from('commander_league_standings')
              .update(stPayload)
              .eq('id', existingSt.id);
            if (stUpdErr) console.warn('[clubJaqkSecondary] standing update warning:', stUpdErr.message || stUpdErr);
          } else {
            newStandings.push(stPayload);
          }
        }

        if (newMemberships.length > 0) {
          const { error: lmInsErr } = await supabaseAdmin.from('commander_league_memberships').insert(newMemberships);
          if (lmInsErr) console.warn('[clubJaqkSecondary] league memberships insert warning:', lmInsErr.message || lmInsErr);
        }
        if (newEventResults.length > 0) {
          const { error: evInsErr } = await supabaseAdmin.from('commander_league_event_results').insert(newEventResults);
          if (evInsErr) console.warn('[clubJaqkSecondary] league event results insert warning:', evInsErr.message || evInsErr);
        }
        if (newAdjustments.length > 0) {
          const { error: adjInsErr } = await supabaseAdmin.from('commander_league_adjustments').insert(newAdjustments);
          if (adjInsErr) console.warn('[clubJaqkSecondary] league adjustments insert warning:', adjInsErr.message || adjInsErr);
        }
        if (newStandings.length > 0) {
          const { error: stInsErr } = await supabaseAdmin.from('commander_league_standings').insert(newStandings);
          if (stInsErr) console.warn('[clubJaqkSecondary] league standings insert warning:', stInsErr.message || stInsErr);
        }
      }
    }

    // Active Qualifying Freeroll (+6h so shift-handoff.js [-2h, +12h] surfaces it too)
    const freerollName = 'Club JAQK $10,000 GTD Grinder Appreciation Freeroll';
    const { data: freerollsRaw, error: frReadErr } = await supabaseAdmin
      .from('commander_freerolls')
      .select('id, name, status, scheduled_date')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(10);
    if (frReadErr) console.warn('[clubJaqkSecondary] freerolls read warning:', frReadErr.message || frReadErr);
    const existingFr =
      (Array.isArray(freerollsRaw) ? freerollsRaw : []).find((f) => f.name === freerollName)
      || (Array.isArray(freerollsRaw) ? freerollsRaw.find((f) => ['qualifying', 'upcoming', 'running'].includes(f.status)) : null);

    const scheduledIso = new Date(nowMs + 6 * 3600 * 1000).toISOString();
    const frPayload = {
      venue_id: JAQK_VENUE_ID,
      name: freerollName,
      description: 'Weekly $10,000 GTD Cash Grinder Freeroll For Members Logging 15+ Live Cash Hours.',
      qualification_type: 'cash_hours',
      qualification_period: 'weekly',
      qualification_threshold: 15,
      qualification_start: addDaysToKey(todayChicago, -6),
      qualification_end: addDaysToKey(todayChicago, 1),
      qualification_game_types: ['NLH', 'PLO'],
      qualification_min_stakes: '1/3',
      qualification_rules_text: 'Log 15+ Live Cash Hours During The Qualification Week For Automatic Seat Entry.',
      scheduled_date: scheduledIso,
      prize_pool: 10000,
      prize_description: '$10,000 Guaranteed Cash Prize Pool (Top 9 Paid)',
      max_qualifiers: 54,
      is_public: true,
      status: 'qualifying',
      updated_at: nowIso,
    };

    let freerollId = existingFr?.id || null;
    if (freerollId) {
      const existingSchedMs = Date.parse(existingFr.scheduled_date || '');
      const needsSchedRefresh =
        !Number.isFinite(existingSchedMs)
        || existingSchedMs < nowMs + 60 * 60 * 1000
        || existingSchedMs > nowMs + 11 * 3600 * 1000;
      const { error: frUpdErr } = await supabaseAdmin
        .from('commander_freerolls')
        .update(needsSchedRefresh ? frPayload : { ...frPayload, scheduled_date: existingFr.scheduled_date })
        .eq('id', freerollId)
        .eq('venue_id', JAQK_VENUE_ID);
      if (frUpdErr) console.warn('[clubJaqkSecondary] freeroll update warning:', frUpdErr.message || frUpdErr);
    } else {
      const { data: insFr, error: frInsErr } = await supabaseAdmin
        .from('commander_freerolls')
        .insert({ ...frPayload, created_by: managerStaffId || null })
        .select('id')
        .maybeSingle();
      if (frInsErr) console.warn('[clubJaqkSecondary] freeroll insert warning:', frInsErr.message || frInsErr);
      freerollId = insFr?.id || null;
    }

    if (freerollId && memberPool.length >= 18) {
      const { data: qualsRaw, error: qReadErr } = await supabaseAdmin
        .from('commander_freeroll_qualifications')
        .select('id, player_name, is_qualified')
        .eq('freeroll_id', freerollId)
        .limit(40);
      if (qReadErr) console.warn('[clubJaqkSecondary] freeroll qualifications read warning:', qReadErr.message || qReadErr);
      const quals = Array.isArray(qualsRaw) ? qualsRaw : [];
      if (quals.length < 16) {
        const existingNames = new Set(quals.map((q) => String(q.player_name || '').toLowerCase()));
        const qualInserts = [];
        for (let idx = 0; idx < Math.min(20, memberPool.length); idx += 1) {
          const m = memberPool[idx];
          const pName = formatPlayerFullName(m, `Qualifier ${idx + 1}`);
          if (existingNames.has(pName.toLowerCase())) continue;
          const isQual = idx < 14;
          const hours = isQual ? Number((32.5 - idx * 1.15).toFixed(1)) : Number((14.2 - (idx - 14) * 0.7).toFixed(1));
          qualInserts.push({
            freeroll_id: freerollId,
            player_name: pName,
            hours_logged: hours,
            points_earned: Math.round(hours * 10),
            is_qualified: isQual,
            qualified_at: isQual ? new Date(nowMs - (idx + 2) * 3600 * 1000).toISOString() : null,
            rsvp_status: isQual ? (idx < 11 ? 'confirmed' : 'pending') : 'pending',
            rsvp_at: isQual && idx < 11 ? new Date(nowMs - idx * 1800 * 1000).toISOString() : null,
            starting_chips: 25000,
            bonus_chips: hours >= 25 ? 5000 : 0,
            tier_label: hours >= 25 ? 'Ironman 25h+' : isQual ? 'Qualified 15h+' : 'In Progress',
            streak_weeks: Math.max(1, 5 - (idx % 4)),
            updated_at: nowIso,
          });
        }
        if (qualInserts.length > 0) {
          const { data: insertedQuals, error: qInsErr } = await supabaseAdmin
            .from('commander_freeroll_qualifications')
            .insert(qualInserts)
            .select('id, is_qualified, rsvp_status');
          if (qInsErr) console.warn('[clubJaqkSecondary] freeroll qualifications insert warning:', qInsErr.message || qInsErr);
          const confirmedQuals = (Array.isArray(insertedQuals) ? insertedQuals : []).filter(
            (q) => q.is_qualified && q.rsvp_status === 'confirmed',
          );
          if (confirmedQuals.length > 0) {
            const attRows = confirmedQuals.map((q, aIdx) => ({
              qualification_id: q.id,
              registered_at: new Date(nowMs - (aIdx + 1) * 1500 * 1000).toISOString(),
              checked_in_at: aIdx < 6 ? new Date(nowMs - (aIdx + 1) * 600 * 1000).toISOString() : null,
            }));
            const { error: attInsErr } = await supabaseAdmin
              .from('commander_freeroll_attendance')
              .insert(attRows);
            if (attInsErr) console.warn('[clubJaqkSecondary] freeroll attendance insert warning:', attInsErr.message || attInsErr);
          }
        }
      }
    }
  } catch (err) {
    console.warn('[clubJaqkSecondary] leagues/freerolls sync warning:', err?.message || err);
  }
}

async function syncClubJaqkStaffShiftsCallsAndHandoffs(
  supabaseAdmin,
  { todayChicago, nowMs, nowIso, runningGamesCount, seatedPlayersCount, waitlistCount, managerStaffId },
) {
  let floorStaffId = managerStaffId || null;
  let cashierStaffId = managerStaffId || null;
  try {
    const { data: staffRowsRaw, error: staffReadErr } = await supabaseAdmin
      .from('commander_staff')
      .select('id, venue_id, display_name, email, role, is_active, qr_code')
      .eq('venue_id', JAQK_VENUE_ID)
      .eq('is_active', true)
      .limit(50);
    if (staffReadErr) console.warn('[clubJaqkSecondary] staff read warning:', staffReadErr.message || staffReadErr);
    const activeStaff = Array.isArray(staffRowsRaw) ? staffRowsRaw : [];

    // 1. Normalize STAFF-1996-* badge QRs on all non-owner active staff
    for (const s of activeStaff) {
      const role = String(s.role || '').toLowerCase();
      if (role === 'owner') continue;
      const isDemoMgr = String(s.email || '').trim().toLowerCase() === JAQK_DEMO_EMAIL;
      const desiredQr = isDemoMgr
        ? JAQK_DEMO_STAFF_QR
        : /^STAFF-1996-[A-Za-z0-9_-]{4,}$/.test(String(s.qr_code || ''))
          ? s.qr_code
          : deterministicStaffBadge(s.id);
      if (s.qr_code !== desiredQr) {
        const { error: qrUpdErr } = await supabaseAdmin
          .from('commander_staff')
          .update({ qr_code: desiredQr })
          .eq('id', s.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (qrUpdErr) console.warn('[clubJaqkSecondary] staff qr normalize warning:', qrUpdErr.message || qrUpdErr);
        s.qr_code = desiredQr;
      }
      if (role === 'floor' && !floorStaffId) floorStaffId = s.id;
      if (role === 'cashier') cashierStaffId = s.id;
    }
    const explicitFloor = activeStaff.find((s) => String(s.role || '').toLowerCase() === 'floor');
    if (explicitFloor?.id) floorStaffId = explicitFloor.id;

    // 2. Ensure every dealer/dualrate staff member has an active commander_dealers record
    const dealerStaff = activeStaff.filter((s) => ['dealer', 'dualrate'].includes(String(s.role || '').toLowerCase()));
    if (dealerStaff.length > 0) {
      const { data: dealersRaw, error: dReadErr } = await supabaseAdmin
        .from('commander_dealers')
        .select('id, employee_id, name, is_active')
        .eq('venue_id', JAQK_VENUE_ID)
        .limit(50);
      if (dReadErr) console.warn('[clubJaqkSecondary] dealers read warning:', dReadErr.message || dReadErr);
      const dealers = Array.isArray(dealersRaw) ? dealersRaw : [];
      const byEmpId = new Map(dealers.filter((d) => d.employee_id).map((d) => [String(d.employee_id), d]));
      const byName = new Map(dealers.map((d) => [String(d.name || '').trim().toLowerCase(), d]));

      for (const ds of dealerStaff) {
        const existingDealer = byEmpId.get(String(ds.id)) || byName.get(String(ds.display_name || '').trim().toLowerCase());
        if (existingDealer?.id) {
          if (!existingDealer.is_active || String(existingDealer.employee_id || '') !== String(ds.id)) {
            const { error: dUpdErr } = await supabaseAdmin
              .from('commander_dealers')
              .update({ employee_id: ds.id, name: ds.display_name || 'Dealer', is_active: true, current_status: 'dealing' })
              .eq('id', existingDealer.id)
              .eq('venue_id', JAQK_VENUE_ID);
            if (dUpdErr) console.warn('[clubJaqkSecondary] dealer link update warning:', dUpdErr.message || dUpdErr);
          }
        } else {
          const { error: dInsErr } = await supabaseAdmin
            .from('commander_dealers')
            .insert({
              venue_id: JAQK_VENUE_ID,
              employee_id: ds.id,
              name: ds.display_name || 'Club JAQK Dealer',
              skill_level: 4,
              certified_games: ['NLH', 'PLO', 'Tournament'],
              current_status: 'dealing',
              is_active: true,
            });
          if (dInsErr) console.warn('[clubJaqkSecondary] dealer insert warning:', dInsErr.message || dInsErr);
        }
      }
    }

    // 3. Time Clock: close any open shift older than 10h (never allow >=20h FORGOTTEN_SHIFT_MS!)
    //    and keep all active dealers, floor, cashier, brush, and non-demo shift manager clocked in.
    const { data: openClocksRaw, error: tcReadErr } = await supabaseAdmin
      .from('commander_time_clock')
      .select('id, staff_id, clock_in')
      .eq('venue_id', JAQK_VENUE_ID)
      .is('clock_out', null)
      .limit(100);
    if (tcReadErr) console.warn('[clubJaqkSecondary] time_clock read warning:', tcReadErr.message || tcReadErr);
    const openClocks = Array.isArray(openClocksRaw) ? openClocksRaw : [];

    const freshOpenStaffIds = new Set();
    for (const c of openClocks) {
      const inMs = Date.parse(c.clock_in || '');
      if (!Number.isFinite(inMs) || nowMs - inMs > 10 * 3600 * 1000 || freshOpenStaffIds.has(String(c.staff_id))) {
        const safeInMs = Number.isFinite(inMs) ? inMs : nowMs - 8 * 3600 * 1000;
        const outMs = Math.min(nowMs - 5 * 60 * 1000, safeInMs + 7.5 * 3600 * 1000);
        const hrs = Number(Math.max(0.5, (outMs - safeInMs) / 3600000).toFixed(2));
        const { error: closeShiftErr } = await supabaseAdmin
          .from('commander_time_clock')
          .update({
            clock_out: new Date(Math.max(safeInMs + 1800000, outMs)).toISOString(),
            hours_worked: hrs,
          })
          .eq('id', c.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (closeShiftErr) console.warn('[clubJaqkSecondary] close aged shift warning:', closeShiftErr.message || closeShiftErr);
      } else {
        freshOpenStaffIds.add(String(c.staff_id));
      }
    }

    const onShiftStaff = activeStaff.filter((s) => {
      const r = String(s.role || '').toLowerCase();
      if (r === 'owner') return false;
      // Leave Marcus Sterling un-punched by auto-seed only if already clocked out so visitors can test 2-tap Clock-In OR keep on shift?
      // Keeping all floor/dealer/cashier/brush/security + secondary managers clocked in ensures zero table dealer warnings,
      // while Marcus Sterling can either clock in (Badge + PIN 1234) or clock out seamlessly!
      if (String(s.email || '').trim().toLowerCase() === JAQK_DEMO_EMAIL) return false;
      return ['dealer', 'dualrate', 'floor', 'cashier', 'brush', 'manager', 'security'].includes(r);
    });

    const newClockRows = [];
    for (let idx = 0; idx < onShiftStaff.length; idx += 1) {
      const s = onShiftStaff[idx];
      if (freshOpenStaffIds.has(String(s.id))) continue;
      const offsetMins = 95 + (idx * 23) % 190; // 1.5h .. 4.7h into current shift
      newClockRows.push({
        venue_id: JAQK_VENUE_ID,
        staff_id: s.id,
        clock_in: new Date(nowMs - offsetMins * 60 * 1000).toISOString(),
        clock_out: null,
        break_minutes: idx % 3 === 0 ? 15 : 0,
      });
    }
    if (newClockRows.length > 0) {
      const { error: tcInsErr } = await supabaseAdmin.from('commander_time_clock').insert(newClockRows);
      if (tcInsErr) console.warn('[clubJaqkSecondary] time_clock insert warning:', tcInsErr.message || tcInsErr);
    }

    // 4. Weekly Staff Schedule (`commander_staff_shifts` across current week Sunday..Saturday)
    const weekStart = startOfWeekKey(todayChicago);
    const weekEnd = addDaysToKey(weekStart, 6);
    const { data: weekShiftsRaw, error: shReadErr } = await supabaseAdmin
      .from('commander_staff_shifts')
      .select('id, shift_date, staff_id')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('shift_date', weekStart)
      .lte('shift_date', weekEnd)
      .limit(200);
    if (shReadErr) console.warn('[clubJaqkSecondary] staff_shifts read warning:', shReadErr.message || shReadErr);
    const weekShifts = Array.isArray(weekShiftsRaw) ? weekShiftsRaw : [];
    const existingShiftKeys = new Set(weekShifts.map((r) => `${r.shift_date}:${r.staff_id}`));

    if (weekShifts.length < 24 && onShiftStaff.length > 0) {
      const shiftInserts = [];
      const schedPool = [
        ...onShiftStaff.slice(0, 8),
        ...activeStaff.filter((s) => String(s.email || '').trim().toLowerCase() === JAQK_DEMO_EMAIL),
      ];
      for (let d = 0; d < 7; d += 1) {
        const dayKey = addDaysToKey(weekStart, d);
        for (let sIdx = 0; sIdx < schedPool.length; sIdx += 1) {
          if ((d + sIdx) % 7 === 6) continue; // 1 scheduled day off per week
          const st = schedPool[sIdx];
          const key = `${dayKey}:${st.id}`;
          if (existingShiftKeys.has(key)) continue;
          const isSwing = sIdx % 2 === 1;
          shiftInserts.push({
            venue_id: JAQK_VENUE_ID,
            staff_id: st.id,
            staff_name: st.display_name || 'Staff Member',
            staff_role: st.role || 'dealer',
            shift_date: dayKey,
            start_time: isSwing ? '16:00' : '10:00',
            end_time: isSwing ? '00:00' : '18:00',
            notes: isSwing ? 'Prime Evening Cash & Championship Shift' : 'Daytime Cash & High-Hand Shift',
            created_by: managerStaffId || null,
          });
        }
      }
      if (shiftInserts.length > 0) {
        const { error: shInsErr } = await supabaseAdmin.from('commander_staff_shifts').insert(shiftInserts);
        if (shInsErr) console.warn('[clubJaqkSecondary] staff_shifts insert warning:', shInsErr.message || shInsErr);
      }
    }

    // 5. Floor Calls: maintain 2 fresh active calls (<12m old) + Grade-A (<55s) resolved SLA calls today
    const { data: callsRaw, error: fcReadErr } = await supabaseAdmin
      .from('commander_floor_calls')
      .select('id, status, created_at')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('created_at', new Date(nowMs - 24 * 3600 * 1000).toISOString())
      .order('created_at', { ascending: false })
      .limit(40);
    if (fcReadErr) console.warn('[clubJaqkSecondary] floor_calls read warning:', fcReadErr.message || fcReadErr);
    const calls = Array.isArray(callsRaw) ? callsRaw : [];

    const openCalls = calls.filter((c) => ['pending', 'acknowledged', 'en_route'].includes(c.status));
    const staleOpenCallIds = openCalls
      .filter((c) => {
        const ms = Date.parse(c.created_at || '');
        return !Number.isFinite(ms) || nowMs - ms > 18 * 60 * 1000;
      })
      .map((c) => c.id);

    if (staleOpenCallIds.length > 0) {
      const { error: resStaleErr } = await supabaseAdmin
        .from('commander_floor_calls')
        .update({
          status: 'resolved',
          responded_by: floorStaffId,
          responded_at: new Date(nowMs - 14 * 60 * 1000).toISOString(),
          resolved_at: new Date(nowMs - 12 * 60 * 1000).toISOString(),
          resolution: 'Floor Ruling & Chip Count Completed At Table',
        })
        .in('id', staleOpenCallIds)
        .eq('venue_id', JAQK_VENUE_ID);
      if (resStaleErr) console.warn('[clubJaqkSecondary] resolve aged floor calls warning:', resStaleErr.message || resStaleErr);
    }

    const remainingFreshOpen = openCalls.length - staleOpenCallIds.length;
    const resolvedTodayCount = calls.filter((c) => c.status === 'resolved').length + staleOpenCallIds.length;
    const callsToInsert = [];

    if (remainingFreshOpen < 2) {
      callsToInsert.push(
        {
          venue_id: JAQK_VENUE_ID,
          table_number: 2,
          reason: 'chip_fill',
          priority: 'normal',
          description: 'Player Requested $1,000 Chip Reload At Seat 4 (1/3 NLH)',
          called_by: 'Dealer Carlos Vega',
          status: 'pending',
          created_at: new Date(nowMs - 3 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          table_number: 5,
          reason: 'ruling',
          priority: 'high',
          description: 'Side-Pot All-In Stack Count Verification (2/5 PLO)',
          called_by: 'Dealer Jake Harper',
          status: 'acknowledged',
          responded_by: floorStaffId,
          responded_at: new Date(nowMs - 4 * 60 * 1000 + 28 * 1000).toISOString(),
          created_at: new Date(nowMs - 4 * 60 * 1000).toISOString(),
        },
      );
    }

    if (resolvedTodayCount < 4) {
      for (let rIdx = 0; rIdx < 4; rIdx += 1) {
        const baseMs = nowMs - (45 + rIdx * 52) * 60 * 1000;
        callsToInsert.push({
          venue_id: JAQK_VENUE_ID,
          table_number: (rIdx % 6) + 1,
          reason: rIdx % 2 === 0 ? 'high_hand' : 'deck_change',
          priority: 'normal',
          description: rIdx % 2 === 0 ? 'High Hand Board Verification Completed' : 'Fresh Kem Setup Delivered To Table',
          called_by: 'Table Tablet',
          status: 'resolved',
          responded_by: floorStaffId,
          responded_at: new Date(baseMs + 34 * 1000).toISOString(),
          resolved_at: new Date(baseMs + 95 * 1000).toISOString(),
          resolution: 'Verified By Floor Supervisor Within SLA',
          created_at: new Date(baseMs).toISOString(),
        });
      }
    }

    if (callsToInsert.length > 0) {
      const { error: fcInsErr } = await supabaseAdmin.from('commander_floor_calls').insert(callsToInsert);
      if (fcInsErr) console.warn('[clubJaqkSecondary] floor_calls insert warning:', fcInsErr.message || fcInsErr);
    }

    // 6. Shift Handoffs (`commander_shift_handoffs`) for todayChicago
    const { data: handoffsRaw, error: hoReadErr } = await supabaseAdmin
      .from('commander_shift_handoffs')
      .select('id, status')
      .eq('venue_id', JAQK_VENUE_ID)
      .eq('shift_date', todayChicago)
      .limit(10);
    if (hoReadErr) console.warn('[clubJaqkSecondary] shift_handoffs read warning:', hoReadErr.message || hoReadErr);
    if (!Array.isArray(handoffsRaw) || handoffsRaw.length === 0) {
      const secondMgr = activeStaff.find(
        (s) => String(s.role || '').toLowerCase() === 'manager' && String(s.email || '').toLowerCase() !== JAQK_DEMO_EMAIL,
      );
      const outId = secondMgr?.id || floorStaffId || managerStaffId;
      const outName = secondMgr?.display_name || 'Maria Santos';
      if (outId) {
        const snapshot = {
          running_cash_tables: runningGamesCount || 6,
          seated_players: seatedPlayersCount || 84,
          waitlist_waiting: waitlistCount || 16,
        };
        const { error: hoInsErr } = await supabaseAdmin.from('commander_shift_handoffs').insert([
          {
            venue_id: JAQK_VENUE_ID,
            outgoing_staff_id: outId,
            outgoing_staff_name: outName,
            incoming_staff_id: managerStaffId || outId,
            incoming_staff_name: JAQK_DEMO_DISPLAY_NAME,
            shift_date: todayChicago,
            handoff_time: new Date(nowMs - 2 * 3600 * 1000).toISOString(),
            status: 'pending',
            open_tables_count: runningGamesCount || 6,
            active_players_count: seatedPlayersCount || 84,
            waitlist_count: waitlistCount || 16,
            open_incidents_count: 1,
            promo_escrow_balance_cents: 7845000,
            notes: '6 Cash Tables Running Strong Plus 2 Live GTD Tournaments. Table 3 RFID Stream Live With 15m Security Delay.',
            issues: 'Monitor 2/5 PLO Interest List For Potential 7th Cash Table Opening.',
            pending_actions: 'Verify Half-Hour $500 High Hand Payouts And Confirm Evening Freeroll Seat Draw.',
            vip_alerts: 'Marcus Chen And Elena Rostova Seated On Feature Cash Games.',
            table_snapshot: snapshot,
          },
          {
            venue_id: JAQK_VENUE_ID,
            outgoing_staff_id: floorStaffId || outId,
            outgoing_staff_name: explicitFloor?.display_name || 'Lisa Chen',
            incoming_staff_id: outId,
            incoming_staff_name: outName,
            shift_date: todayChicago,
            handoff_time: new Date(nowMs - 8 * 3600 * 1000).toISOString(),
            acknowledged_at: new Date(nowMs - 7.8 * 3600 * 1000).toISOString(),
            countersign_method: 'pin',
            status: 'acknowledged',
            open_tables_count: 6,
            active_players_count: 78,
            waitlist_count: 14,
            open_incidents_count: 0,
            promo_escrow_balance_cents: 7810000,
            notes: 'Morning Deepstack Completed Cleanly; Cage Balanced To The Dollar At Shift Change.',
            issues: 'None',
            pending_actions: 'Continue 30-Minute Dealer Rotation Push',
            vip_alerts: 'Standard VIP Comps Active',
            table_snapshot: snapshot,
          },
        ]);
        if (hoInsErr) console.warn('[clubJaqkSecondary] shift_handoffs insert warning:', hoInsErr.message || hoInsErr);
      }
    }

    // 7. Open Cashier Drawer for todayChicago
    const drawerStaffId = cashierStaffId || managerStaffId;
    if (drawerStaffId) {
      const { data: drawersRaw, error: drReadErr } = await supabaseAdmin
        .from('commander_cashier_drawers')
        .select('id, status')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('business_date', todayChicago)
        .eq('status', 'open')
        .limit(5);
      if (drReadErr) console.warn('[clubJaqkSecondary] cashier_drawers read warning:', drReadErr.message || drReadErr);
      if (!Array.isArray(drawersRaw) || drawersRaw.length === 0) {
        const cashierRow = activeStaff.find((s) => String(s.id) === String(drawerStaffId));
        const { error: drInsErr } = await supabaseAdmin.from('commander_cashier_drawers').insert({
          venue_id: JAQK_VENUE_ID,
          business_date: todayChicago,
          staff_id: drawerStaffId,
          opened_by: drawerStaffId,
          staff_name: cashierRow?.display_name || 'Patrick Callahan',
          opening_cash: 25000,
          expected_cash: 31850,
          status: 'open',
          opened_at: new Date(nowMs - 4 * 3600 * 1000).toISOString(),
          idempotency_key: `jaqk-drawer-${todayChicago}-${String(drawerStaffId).slice(0, 8)}`,
        });
        if (drInsErr) console.warn('[clubJaqkSecondary] cashier_drawers insert warning:', drInsErr.message || drInsErr);
      }
    }
  } catch (err) {
    console.warn('[clubJaqkSecondary] staff/shifts/calls/handoffs sync warning:', err?.message || err);
  }
  return { floorStaffId, cashierStaffId };
}

async function syncClubJaqkChurnCompsActivityStreamingAndReports(
  supabaseAdmin,
  { todayChicago, nowMs, nowIso, memberPool, tables, runningGames, liveTournamentId, completedTournamentId, managerStaffId, cashierStaffId },
) {
  try {
    // 1. Comp Rates + Member Comp Balances + Member Comp Log
    const { data: ratesRaw, error: ratesReadErr } = await supabaseAdmin
      .from('commander_comp_rates')
      .select('id, name')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(10);
    if (ratesReadErr) console.warn('[clubJaqkSecondary] comp_rates read warning:', ratesReadErr.message || ratesReadErr);
    if (!Array.isArray(ratesRaw) || ratesRaw.length < 2) {
      const { error: ratesInsErr } = await supabaseAdmin.from('commander_comp_rates').insert([
        {
          venue_id: JAQK_VENUE_ID,
          name: 'Standard Cash Game Hourly Comp',
          description: '$2.00 Per Live Clocked Hour On 1/2 And 1/3 Cash Tables',
          rate_type: 'hourly',
          comp_value: 2.0,
          per_unit: 1,
          unit_label: 'hour',
          min_stakes: '1/2',
          game_types: ['NLH', 'PLO'],
          vip_multiplier: 1.5,
          happy_hour_multiplier: 2.0,
          is_default: true,
          is_active: true,
        },
        {
          venue_id: JAQK_VENUE_ID,
          name: 'Feature 2/5 & 5/10 High-Stakes Comp',
          description: '$3.50 Per Live Clocked Hour On 2/5+ NLH And PLO Feature Games',
          rate_type: 'hourly',
          comp_value: 3.5,
          per_unit: 1,
          unit_label: 'hour',
          min_stakes: '2/5',
          game_types: ['NLH', 'PLO'],
          vip_multiplier: 1.5,
          happy_hour_multiplier: 2.0,
          is_default: false,
          is_active: true,
        },
        {
          venue_id: JAQK_VENUE_ID,
          name: 'Daily GTD Tournament Entry Bonus',
          description: '$5.00 Dining & Merch Comp Credit Per Daily Tournament Entry',
          rate_type: 'tournament',
          comp_value: 5.0,
          per_unit: 1,
          unit_label: 'entry',
          is_default: false,
          is_active: true,
        },
      ]);
      if (ratesInsErr) console.warn('[clubJaqkSecondary] comp_rates insert warning:', ratesInsErr.message || ratesInsErr);
    }

    // Backfill realistic comp_balance / visit metrics on top 24 members if zeroed,
    // and reserve tail members (indices 70..85) for High/Medium AI Churn cohorts!
    const topCompMembers = memberPool.slice(0, 18).filter((m) => !(Number(m.comp_balance) > 0));
    for (let idx = 0; idx < topCompMembers.length; idx += 1) {
      const m = topCompMembers[idx];
      const earned = Number((185 - idx * 7.5).toFixed(2));
      const redeemed = Number((40 + (idx % 5) * 12.5).toFixed(2));
      const bal = Number(Math.max(18.5, earned - redeemed).toFixed(2));
      const { error: mUpdErr } = await supabaseAdmin
        .from('commander_members')
        .update({
          comp_balance: bal,
          comp_lifetime_earned: earned,
          comp_lifetime_redeemed: redeemed,
          total_visits: 18 + ((idx * 5) % 46),
          total_hours_played: Number((64 + idx * 9.5).toFixed(1)),
          last_visit: new Date(nowMs - (idx % 6) * 3600 * 1000).toISOString(),
        })
        .eq('id', m.id)
        .eq('venue_id', JAQK_VENUE_ID);
      if (mUpdErr) console.warn('[clubJaqkSecondary] member comp stats update warning:', mUpdErr.message || mUpdErr);
    }

    const { data: compLogRaw, error: clReadErr } = await supabaseAdmin
      .from('commander_member_comp_log')
      .select('id')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('created_at', new Date(nowMs - 48 * 3600 * 1000).toISOString())
      .limit(15);
    if (clReadErr) console.warn('[clubJaqkSecondary] comp_log read warning:', clReadErr.message || clReadErr);
    if ((!Array.isArray(compLogRaw) || compLogRaw.length < 6) && memberPool.length >= 8) {
      const compLogs = memberPool.slice(0, 8).map((m, idx) => {
        const isRedeem = idx % 3 === 2;
        const amt = isRedeem ? -15 : Number((12 + idx * 3.5).toFixed(2));
        return {
          venue_id: JAQK_VENUE_ID,
          member_id: m.id,
          amount: amt,
          type: isRedeem ? 'redeem' : 'earn',
          comp_category: isRedeem ? 'food_beverage' : 'hourly_play',
          reason: isRedeem ? 'Tableside Grill & Espresso Redemption' : 'Live Cash Session Hourly Comp Accrual',
          balance_after: Number((82.5 - idx * 4).toFixed(2)),
          processed_by: cashierStaffId || managerStaffId || null,
          authorized_by: JAQK_DEMO_DISPLAY_NAME,
          created_at: new Date(nowMs - (idx + 1) * 42 * 60 * 1000).toISOString(),
        };
      });
      const { error: clInsErr } = await supabaseAdmin.from('commander_member_comp_log').insert(compLogs);
      if (clInsErr) console.warn('[clubJaqkSecondary] comp_log insert warning:', clInsErr.message || clInsErr);
    }

    // 2. AI Churn Prediction Cohorts (`commander_table_sessions` historical ended rows + winback `commander_notifications`)
    //    Uses members from tail of pool (indices 66..81, not currently seated at cash tables) so they have 0 sessions in last 18-35d!
    const churnPoolStart = Math.max(52, memberPool.length - 18);
    const churnCohort = memberPool.slice(churnPoolStart, churnPoolStart + 14);
    if (churnCohort.length >= 8) {
      const { data: histSessRaw, error: hsReadErr } = await supabaseAdmin
        .from('commander_table_sessions')
        .select('id, member_id')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('status', 'ended')
        .lt('started_at', new Date(nowMs - 16 * 86400 * 1000).toISOString())
        .limit(100);
      if (hsReadErr) console.warn('[clubJaqkSecondary] churn history read warning:', hsReadErr.message || hsReadErr);
      const histCount = Array.isArray(histSessRaw) ? histSessRaw.length : 0;

      if (histCount < 32) {
        const churnSessions = [];
        for (let cIdx = 0; cIdx < churnCohort.length; cIdx += 1) {
          const cm = churnCohort[cIdx];
          const pName = formatPlayerFullName(cm, `VIP Member ${cIdx + 1}`);
          const isHighRisk = cIdx < 7;
          // High risk: 5 regular 4.5h weekly sessions 36..64 days ago, 0 visits in last 35 days -> score >= 82
          // Medium risk: 4 regular 4h sessions 24..55 days ago + 1 brief 1.5h session 18 days ago -> score ~58
          const dayOffsets = isHighRisk ? [38, 45, 52, 59, 66] : [18, 29, 38, 47, 56];
          for (let sIdx = 0; sIdx < dayOffsets.length; sIdx += 1) {
            const daysAgo = dayOffsets[sIdx] + (cIdx % 3);
            const durMins = !isHighRisk && sIdx === 0 ? 85 : 255;
            const startMs = nowMs - daysAgo * 86400 * 1000;
            const endMs = startMs + durMins * 60 * 1000;
            churnSessions.push({
              venue_id: JAQK_VENUE_ID,
              table_number: (cIdx % 6) + 1,
              seat_number: ((cIdx + sIdx) % 8) + 1,
              member_id: cm.id,
              member_number: cm.member_number || null,
              membership_tier: isHighRisk ? 'vip' : (cm.membership_tier || 'monthly'),
              player_name: pName,
              status: 'ended',
              started_at: new Date(startMs).toISOString(),
              ended_at: new Date(endMs).toISOString(),
              duration_minutes: durMins,
              time_allocated_minutes: durMins,
              time_added_minutes: 0,
              rate_per_hour: 13,
              amount_paid: 52,
              total_charge: 52,
              current_chips: 0,
              created_at: new Date(startMs).toISOString(),
              updated_at: new Date(endMs).toISOString(),
            });
          }
          const lastAgoDays = isHighRisk ? 38 + (cIdx % 3) : 18 + (cIdx % 3);
          const { error: cmUpdErr } = await supabaseAdmin
            .from('commander_members')
            .update({
              total_visits: isHighRisk ? 34 + cIdx * 3 : 22 + cIdx * 2,
              total_hours_played: isHighRisk ? 148 + cIdx * 11 : 86 + cIdx * 7,
              comp_balance: isHighRisk ? 65 : 32.5,
              last_visit: new Date(nowMs - lastAgoDays * 86400 * 1000).toISOString(),
            })
            .eq('id', cm.id)
            .eq('venue_id', JAQK_VENUE_ID);
          if (cmUpdErr) console.warn('[clubJaqkSecondary] churn member update warning:', cmUpdErr.message || cmUpdErr);
        }
        if (churnSessions.length > 0) {
          const { error: csInsErr } = await supabaseAdmin.from('commander_table_sessions').insert(churnSessions);
          if (csInsErr) console.warn('[clubJaqkSecondary] churn sessions insert warning:', csInsErr.message || csInsErr);
        }
      }

      // Win-back campaign attribution notifications
      const { data: wbRaw, error: wbReadErr } = await supabaseAdmin
        .from('commander_notifications')
        .select('id, metadata')
        .eq('venue_id', JAQK_VENUE_ID)
        .eq('notification_type', 'promotion')
        .limit(20);
      if (wbReadErr) console.warn('[clubJaqkSecondary] winback notifications read warning:', wbReadErr.message || wbReadErr);
      const hasWinbacks = (Array.isArray(wbRaw) ? wbRaw : []).some(
        (n) => n?.metadata && n.metadata.campaign_kind === 'churn_winback',
      );
      if (!hasWinbacks && memberPool.length >= 6) {
        // Include 2 seated members (who returned after outreach -> converted!) + 2 at-risk VIPs (awaiting return)
        const wbTargets = [memberPool[0], memberPool[1], churnCohort[0], churnCohort[1]].filter(Boolean);
        const wbRows = wbTargets.map((tm, idx) => {
          const pName = formatPlayerFullName(tm, 'VIP Regular');
          const sentIso = new Date(nowMs - (idx < 2 ? 4 : 2) * 86400 * 1000).toISOString();
          return {
            venue_id: JAQK_VENUE_ID,
            channel: 'in_app',
            notification_type: 'promotion',
            title: 'VIP Welcome-Back $25 Seat & Comp Credit',
            message: `${pName}, Enjoy $25 Bonus Seat Time & Dining Comps At Club JAQK Tonight.`,
            status: 'delivered',
            sent_at: sentIso,
            delivered_at: sentIso,
            created_at: sentIso,
            metadata: {
              campaign_kind: 'churn_winback',
              member_id: tm.id,
              player_name: pName,
              comp_amount: 25,
              risk_tier: 'high',
            },
          };
        });
        const { error: wbInsErr } = await supabaseAdmin.from('commander_notifications').insert(wbRows);
        if (wbInsErr) console.warn('[clubJaqkSecondary] winback notifications insert warning:', wbInsErr.message || wbInsErr);
      }
    }

    // 3. Live Activity Feed (`commander_activity_log`), Incidents (`commander_incidents`), Feature-Table Stream (`commander_streams`)
    const { data: actRaw, error: actReadErr } = await supabaseAdmin
      .from('commander_activity_log')
      .select('id')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('created_at', new Date(nowMs - 4 * 3600 * 1000).toISOString())
      .limit(15);
    if (actReadErr) console.warn('[clubJaqkSecondary] activity_log read warning:', actReadErr.message || actReadErr);
    if (!Array.isArray(actRaw) || actRaw.length < 6) {
      const p0 = formatPlayerFullName(memberPool[0], 'Marcus Chen');
      const p1 = formatPlayerFullName(memberPool[1], 'Sarah Rodriguez');
      const p2 = formatPlayerFullName(memberPool[2], 'David Thompson');
      const actRows = [
        {
          venue_id: JAQK_VENUE_ID,
          event_type: 'high_hand_verified',
          message: `High Hand Leader Verified: ${p0} - Quad Aces ($500 Current Period)`,
          detail: 'Table 1 - 1/3 NLH - Verified By Floor Supervisor',
          actor_name: 'Lisa Chen',
          table_number: 1,
          member_id: memberPool[0]?.id || null,
          created_at: new Date(nowMs - 6 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          event_type: 'tournament_level',
          message: 'Club JAQK 24/7 Live Deepstack Championship Advanced Blind Level ($10,000 GTD)',
          detail: '36 Entries - 24 Players Remaining Across Tables 15-17',
          actor_name: JAQK_DEMO_DISPLAY_NAME,
          table_number: 15,
          created_at: new Date(nowMs - 11 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          event_type: 'player_seated',
          message: `${p1} Seated From 2/5 NLH Waitlist Into Table 3 Seat 4`,
          detail: 'Wait Time: 12 Minutes - SMS Seat Pass Verified',
          actor_name: 'Sam Reeves',
          table_number: 3,
          member_id: memberPool[1]?.id || null,
          created_at: new Date(nowMs - 18 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          event_type: 'cashier_buy_in',
          message: `$1,500 Cash Buy-In Processed For ${p2} (2/5 NLH Feature Table)`,
          detail: 'Cage Station 01 - Receipt Verified',
          actor_name: 'Patrick Callahan',
          table_number: 3,
          member_id: memberPool[2]?.id || null,
          created_at: new Date(nowMs - 27 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          event_type: 'splash_pot_awarded',
          message: '$200 Random Splash Pot Dropped On Table 4 (2/5 PLO)',
          detail: '8 Active Players Eligible On Next Hand',
          actor_name: 'Lisa Chen',
          table_number: 4,
          created_at: new Date(nowMs - 39 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          event_type: 'stream_started',
          message: 'Club JAQK Feature Table Live RFID Stream Active On Table 3 (15-Minute Security Delay)',
          detail: '418 Concurrent Viewers On YouTube & Twitch',
          actor_name: JAQK_DEMO_DISPLAY_NAME,
          table_number: 3,
          created_at: new Date(nowMs - 54 * 60 * 1000).toISOString(),
        },
      ];
      const { error: actInsErr } = await supabaseAdmin.from('commander_activity_log').insert(actRows);
      if (actInsErr) console.warn('[clubJaqkSecondary] activity_log insert warning:', actInsErr.message || actInsErr);
    }

    // Incidents (`incident_status`: 'open' | 'resolved')
    const { data: incRaw, error: incReadErr } = await supabaseAdmin
      .from('commander_incidents')
      .select('id, incident_status')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(10);
    if (incReadErr) console.warn('[clubJaqkSecondary] incidents read warning:', incReadErr.message || incReadErr);
    if (!Array.isArray(incRaw) || incRaw.length < 2) {
      const featureTable = (Array.isArray(tables) ? tables : []).find((t) => Number(t.table_number) === 3) || tables?.[0];
      const { error: incInsErr } = await supabaseAdmin.from('commander_incidents').insert([
        {
          venue_id: JAQK_VENUE_ID,
          table_id: featureTable?.id || null,
          incident_type: 'dispute',
          severity: 'low',
          incident_status: 'open',
          description: 'Table 5 River All-In Side-Pot Chip Count Double-Check Requested For Surveillance Bookmark.',
          action_taken: 'Floor Supervisor Verified Pot Math At Table; Surveillance Timestamp Logged.',
          follow_up_required: true,
          reported_by: managerStaffId || null,
          players_involved: [{ name: formatPlayerFullName(memberPool[4], 'Brandon Carter') }],
          created_at: new Date(nowMs - 75 * 60 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          table_id: featureTable?.id || null,
          incident_type: 'rule_violation',
          severity: 'low',
          incident_status: 'resolved',
          description: 'Accidental Premature Turn Exposure On Table 2 (1/3 NLH); Standard TDA Burn-And-Replace Ruling Applied.',
          action_taken: 'Floor Ruling Delivered In 38 Seconds; Hand Completed Cleanly.',
          resolution_notes: 'Both Players Acknowledged TDA Procedure.',
          follow_up_required: false,
          reported_by: managerStaffId || null,
          resolved_by: managerStaffId || null,
          resolved_at: new Date(nowMs - 3 * 3600 * 1000).toISOString(),
          created_at: new Date(nowMs - 3.2 * 3600 * 1000).toISOString(),
        },
      ]);
      if (incInsErr) console.warn('[clubJaqkSecondary] incidents insert warning:', incInsErr.message || incInsErr);
    }

    // Feature-Table Live Stream (`commander_streams`)
    const tableList = Array.isArray(tables) ? tables : [];
    const streamTable = tableList.find((t) => Number(t.table_number) === 3) || tableList[0] || null;
    const secondaryStreamTable = tableList.find((t) => Number(t.table_number) === 6) || tableList[1] || streamTable;
    if (streamTable?.id) {
      const { data: streamsRaw, error: strReadErr } = await supabaseAdmin
        .from('commander_streams')
        .select('id, status, table_id')
        .eq('venue_id', JAQK_VENUE_ID)
        .limit(10);
      if (strReadErr) console.warn('[clubJaqkSecondary] streams read warning:', strReadErr.message || strReadErr);
      const liveStream = (Array.isArray(streamsRaw) ? streamsRaw : []).find((s) => s.status === 'live');
      if (liveStream?.id) {
        const { error: strUpdErr } = await supabaseAdmin
          .from('commander_streams')
          .update({
            table_id: streamTable.id,
            viewer_count: 418,
            delay_minutes: 15,
            updated_at: nowIso,
          })
          .eq('id', liveStream.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (strUpdErr) console.warn('[clubJaqkSecondary] stream update warning:', strUpdErr.message || strUpdErr);
      } else {
        const { error: strInsErr } = await supabaseAdmin.from('commander_streams').insert([
          {
            venue_id: JAQK_VENUE_ID,
            table_id: streamTable.id,
            status: 'live',
            delay_minutes: 15,
            viewer_count: 418,
            platforms: ['youtube', 'twitch'],
            started_at: new Date(nowMs - 2.4 * 3600 * 1000).toISOString(),
            overlay_config: {
              title: 'Club JAQK Live $2/$5 NLH Feature Table',
              show_win_probabilities: true,
              show_pot_odds: true,
              sponsor_banner: 'Club Commander RFID Broadcast Suite',
            },
            updated_at: nowIso,
          },
          ...(secondaryStreamTable?.id
            ? [
                {
                  venue_id: JAQK_VENUE_ID,
                  table_id: secondaryStreamTable.id,
                  status: 'offline',
                  delay_minutes: 15,
                  viewer_count: 612,
                  platforms: ['youtube'],
                  started_at: new Date(nowMs - 22 * 3600 * 1000).toISOString(),
                  ended_at: new Date(nowMs - 17 * 3600 * 1000).toISOString(),
                  overlay_config: { title: 'Club JAQK High-Stakes $5/$10 NLH Showcase' },
                  updated_at: nowIso,
                },
              ]
            : []),
        ]);
        if (strInsErr) console.warn('[clubJaqkSecondary] stream insert warning:', strInsErr.message || strInsErr);
      }
    }

    // 4. 14-Day Analytics History (`commander_analytics_daily`), Multi-Type Cage Transactions,
    //    Seated Waitlist SLA rows, Online Table Displays, Announcements, Tax Events & Audit Logs
    const start14Key = addDaysToKey(todayChicago, -13);
    const { data: analyticsRaw, error: anReadErr } = await supabaseAdmin
      .from('commander_analytics_daily')
      .select('id, date')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('date', start14Key)
      .limit(20);
    if (anReadErr) console.warn('[clubJaqkSecondary] analytics_daily read warning:', anReadErr.message || anReadErr);
    const existingDates = new Set((Array.isArray(analyticsRaw) ? analyticsRaw : []).map((r) => String(r.date)));
    if (existingDates.size < 14) {
      const analyticsInserts = [];
      for (let d = 13; d >= 0; d -= 1) {
        const dateKey = addDaysToKey(todayChicago, -d);
        if (existingDates.has(dateKey)) continue;
        const wave = (d * 7) % 5;
        const totalSessions = 112 + wave * 11;
        const totalHours = Number((totalSessions * 3.6).toFixed(1));
        const timeRev = Math.round(totalHours * 13);
        const membRev = 680 + wave * 95;
        const tourneyFees = 1680 + wave * 210;
        const buyIn = 64000 + wave * 5800;
        const cashOut = buyIn - (6200 + wave * 450);
        analyticsInserts.push({
          venue_id: JAQK_VENUE_ID,
          date: dateKey,
          total_sessions: totalSessions,
          unique_players: 88 + wave * 7,
          new_players: 6 + (d % 4),
          returning_players: 82 + wave * 6,
          total_play_hours: totalHours,
          nlhe_hours: Number((totalHours * 0.72).toFixed(1)),
          plo_hours: Number((totalHours * 0.28).toFixed(1)),
          other_hours: 0,
          avg_session_hours: 3.6,
          max_tables_running: 9 + (wave % 3),
          peak_concurrent_players: 84 + wave * 3,
          peak_hour: 20,
          tables_opened: 11,
          table_hours: 138,
          time_revenue: timeRev,
          membership_revenue: membRev,
          tournament_fees: tourneyFees,
          tournament_entries: 82 + wave * 6,
          tournament_prizepool: 19000 + wave * 1500,
          tournaments_run: 3,
          total_buyin: buyIn,
          total_cashout: cashOut,
          cash_in: buyIn,
          cash_out: cashOut,
          net_drop: timeRev + membRev + tourneyFees,
          avg_buyin: 540,
          promotions_awarded: 16 + wave,
          promotion_value_awarded: 6800 + wave * 500,
          waitlist_joins: 96 + wave * 8,
          waitlist_entries: 96 + wave * 8,
          waitlist_seated: 84 + wave * 7,
          waitlist_seats: 84 + wave * 7,
          waitlist_no_shows: 5,
          avg_wait_time_minutes: 13,
          service_requests: 28 + wave * 3,
          avg_service_time_minutes: 2,
          incidents_count: d % 4 === 0 ? 1 : 0,
          calculated_at: nowIso,
        });
      }
      if (analyticsInserts.length > 0) {
        const { error: anInsErr } = await supabaseAdmin.from('commander_analytics_daily').insert(analyticsInserts);
        if (anInsErr) console.warn('[clubJaqkSecondary] analytics_daily insert warning:', anInsErr.message || anInsErr);
      }
    }

    // Ensure resolved 'seated' waitlist rows exist today so Waitlist Wait-Time Analytics report real wait times
    const { data: seatedWlRaw, error: swlReadErr } = await supabaseAdmin
      .from('commander_waitlist')
      .select('id')
      .eq('venue_id', JAQK_VENUE_ID)
      .eq('status', 'seated')
      .gte('created_at', new Date(nowMs - 12 * 3600 * 1000).toISOString())
      .limit(10);
    if (swlReadErr) console.warn('[clubJaqkSecondary] seated waitlist read warning:', swlReadErr.message || swlReadErr);
    if ((!Array.isArray(seatedWlRaw) || seatedWlRaw.length < 4) && memberPool.length >= 10) {
      const seatedWlRows = [0, 1, 2, 3, 4].map((idx) => {
        const joinMs = nowMs - (55 + idx * 28) * 60 * 1000;
        const callMs = joinMs + (9 + idx * 2) * 60 * 1000;
        const seatMs = callMs + 3 * 60 * 1000;
        return {
          venue_id: JAQK_VENUE_ID,
          player_name: formatPlayerFullName(memberPool[idx + 2], `Seated Member ${idx + 1}`),
          game_type: idx % 2 === 0 ? 'NLH' : 'PLO',
          stakes: idx % 2 === 0 ? '1/3' : '2/5',
          position: 1,
          status: 'seated',
          signup_method: idx % 2 === 0 ? 'kiosk' : 'app',
          checked_in_at: new Date(joinMs + 60 * 1000).toISOString(),
          last_called_at: new Date(callMs).toISOString(),
          seated_at: new Date(seatMs).toISOString(),
          created_at: new Date(joinMs).toISOString(),
        };
      });
      const { error: swlInsErr } = await supabaseAdmin.from('commander_waitlist').insert(seatedWlRows);
      if (swlInsErr) console.warn('[clubJaqkSecondary] seated waitlist insert warning:', swlInsErr.message || swlInsErr);
    }

    // Online Table Displays & Wall TVs (`commander_table_displays`)
    const { data: displaysRaw, error: dispReadErr } = await supabaseAdmin
      .from('commander_table_displays')
      .select('id, device_id')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(20);
    if (dispReadErr) console.warn('[clubJaqkSecondary] table_displays read warning:', dispReadErr.message || dispReadErr);
    const existingDisp = Array.isArray(displaysRaw) ? displaysRaw : [];
    if (existingDisp.length >= 4) {
      const { error: dispUpdErr } = await supabaseAdmin
        .from('commander_table_displays')
        .update({
          is_online: true,
          last_heartbeat: nowIso,
          reported_at: nowIso,
          clock_tournament_id: liveTournamentId || null,
          updated_at: nowIso,
        })
        .eq('venue_id', JAQK_VENUE_ID);
      if (dispUpdErr) console.warn('[clubJaqkSecondary] table_displays heartbeat warning:', dispUpdErr.message || dispUpdErr);
    } else {
      const existingDevIds = new Set(existingDisp.map((d) => String(d.device_id || '')));
      const dispSpecs = [
        { device_id: 'jaqk-tv-lobby-main', device_name: 'Main Entrance Waitlist & Tables 65" TV', device_type: 'tv', display_mode: 'waitlist', reported_screen: 'waitlist' },
        { device_id: 'jaqk-tv-clock-stage', device_name: 'Tournament Stage Championship Clock TV', device_type: 'tv', display_mode: 'tournament_clock', reported_screen: 'clock' },
        { device_id: 'jaqk-tv-promos-cage', device_name: 'Cashier Cage High Hand & Jackpot Board', device_type: 'tv', display_mode: 'promotions', reported_screen: 'promotions' },
        { device_id: 'jaqk-tablet-table-1', device_name: 'Table 1 Dealer iPad Pro (1/3 NLH)', device_type: 'tablet', display_mode: 'dealer', reported_screen: 'dealer', table_id: tableList.find((t) => Number(t.table_number) === 1)?.id || null },
        { device_id: 'jaqk-tablet-table-3', device_name: 'Table 3 Feature RFID Dealer iPad (2/5 NLH)', device_type: 'tablet', display_mode: 'dealer', reported_screen: 'dealer', table_id: streamTable?.id || null },
      ].filter((d) => !existingDevIds.has(d.device_id));
      if (dispSpecs.length > 0) {
        const { error: dispInsErr } = await supabaseAdmin.from('commander_table_displays').insert(
          dispSpecs.map((d) => ({
            venue_id: JAQK_VENUE_ID,
            ...d,
            clock_tournament_id: liveTournamentId || null,
            is_online: true,
            last_heartbeat: nowIso,
            reported_at: nowIso,
            updated_at: nowIso,
          })),
        );
        if (dispInsErr) console.warn('[clubJaqkSecondary] table_displays insert warning:', dispInsErr.message || dispInsErr);
      }
    }

    // Club Announcements (`commander_club_announcements`)
    const { data: annRaw, error: annReadErr } = await supabaseAdmin
      .from('commander_club_announcements')
      .select('id')
      .eq('venue_id', JAQK_VENUE_ID)
      .eq('status', 'sent')
      .limit(5);
    if (annReadErr) console.warn('[clubJaqkSecondary] announcements read warning:', annReadErr.message || annReadErr);
    if (!Array.isArray(annRaw) || annRaw.length === 0) {
      const { error: annInsErr } = await supabaseAdmin.from('commander_club_announcements').insert([
        {
          venue_id: JAQK_VENUE_ID,
          title: '$500 Half-Hour High Hands & $10K GTD Championship Running Live',
          message: '6 Cash Games Spread Across NLH & PLO Plus Late Registration Open Through Level 6 On Tonight $10,000 GTD Deepstack.',
          message_type: 'announcement',
          type: 'announcement',
          priority: 'normal',
          status: 'sent',
          target_all: true,
          starts_at: new Date(nowMs - 2 * 3600 * 1000).toISOString(),
          expires_at: new Date(nowMs + 7 * 86400 * 1000).toISOString(),
          sent_at: new Date(nowMs - 2 * 3600 * 1000).toISOString(),
          updated_at: nowIso,
        },
      ]);
      if (annInsErr) console.warn('[clubJaqkSecondary] announcements insert warning:', annInsErr.message || annInsErr);
    }

    // W-2G Tax Compliance Record (`commander_tax_events`) & Audit Trail (`commander_audit_logs`)
    const { data: taxRaw, error: taxReadErr } = await supabaseAdmin
      .from('commander_tax_events')
      .select('id')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(5);
    if (taxReadErr) console.warn('[clubJaqkSecondary] tax_events read warning:', taxReadErr.message || taxReadErr);
    if ((!Array.isArray(taxRaw) || taxRaw.length === 0) && memberPool.length > 0) {
      const { error: taxInsErr } = await supabaseAdmin.from('commander_tax_events').insert({
        venue_id: JAQK_VENUE_ID,
        tournament_id: completedTournamentId || liveTournamentId || null,
        member_id: memberPool[0].id,
        event_type: 'tournament_payout',
        event_date: todayChicago,
        buy_in: 200,
        gross_amount: 6200,
        net_amount: 6000,
        withholding_required: false,
        withholding_rate: 0,
        withholding_amount: 0,
        w2g_generated: true,
        player_acknowledged: true,
        acknowledged_at: new Date(nowMs - 5 * 3600 * 1000).toISOString(),
        tin_status: 'on_file',
        tin_last4: '4829',
        tin_status_at: new Date(nowMs - 5 * 3600 * 1000).toISOString(),
        tin_status_by: cashierStaffId || managerStaffId || null,
        dual_custody_staff_id: managerStaffId || null,
        notes: 'Championship 1st Place Payout Above $5,000 Net IRS W-2G Threshold - TIN Verified On File',
      });
      if (taxInsErr) console.warn('[clubJaqkSecondary] tax_events insert warning:', taxInsErr.message || taxInsErr);
    }

    const { data: auditRaw, error: audReadErr } = await supabaseAdmin
      .from('commander_audit_logs')
      .select('id')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('created_at', new Date(nowMs - 12 * 3600 * 1000).toISOString())
      .limit(5);
    if (audReadErr) console.warn('[clubJaqkSecondary] audit_logs read warning:', audReadErr.message || audReadErr);
    if (!Array.isArray(auditRaw) || auditRaw.length < 3) {
      const { error: audInsErr } = await supabaseAdmin.from('commander_audit_logs').insert([
        {
          venue_id: JAQK_VENUE_ID,
          staff_id: managerStaffId || null,
          actor_type: 'staff',
          actor_name: JAQK_DEMO_DISPLAY_NAME,
          action: 'open_business_day',
          action_category: 'settings',
          target_type: 'venue',
          target_id: String(JAQK_VENUE_ID),
          target_name: 'Club JAQK',
          status: 'success',
          changes: { business_date: todayChicago, opening_bank: 25000, room_open: true },
          created_at: new Date(nowMs - 4 * 3600 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          staff_id: cashierStaffId || managerStaffId || null,
          actor_type: 'staff',
          actor_name: 'Patrick Callahan',
          action: 'open_cashier_drawer',
          action_category: 'admin',
          target_type: 'cashier_drawer',
          target_id: `drawer-${todayChicago}`,
          target_name: 'Cage Station 01',
          status: 'success',
          changes: { opening_cash: 25000 },
          created_at: new Date(nowMs - 3.9 * 3600 * 1000).toISOString(),
        },
        {
          venue_id: JAQK_VENUE_ID,
          staff_id: managerStaffId || null,
          actor_type: 'staff',
          actor_name: 'Lisa Chen',
          action: 'verify_high_hand',
          action_category: 'promotion',
          target_type: 'high_hand',
          target_id: 'table-1',
          target_name: 'Quad Aces ($500 Half-Hour High Hand)',
          status: 'success',
          changes: { prize_amount: 500, table_number: 1 },
          created_at: new Date(nowMs - 6 * 60 * 1000).toISOString(),
        },
      ]);
      if (audInsErr) console.warn('[clubJaqkSecondary] audit_logs insert warning:', audInsErr.message || audInsErr);
    }
  } catch (err) {
    console.warn('[clubJaqkSecondary] churn/comps/activity/streaming/reports sync warning:', err?.message || err);
  }
}

export async function syncClubJaqkSecondaryModules(
  supabaseAdmin,
  {
    nowDate = new Date(),
    nowMs = Date.now(),
    nowIso = new Date().toISOString(),
    todayChicago = businessDateKey(nowDate, 'America/Chicago', 0),
    tables = [],
    tablesById = new Map(),
    runningGames = [],
    memberPool = [],
    activeWaitlistCount = 16,
    seatedPlayersCount = 84,
    liveTournamentId = null,
    completedTournamentId = null,
    managerStaffId = null,
    cashierStaffId = null,
  } = {},
) {
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') return;

  const { floorStaffId, cashierStaffId: resolvedCashierId } = await syncClubJaqkStaffShiftsCallsAndHandoffs(
    supabaseAdmin,
    {
      todayChicago,
      nowMs,
      nowIso,
      runningGamesCount: runningGames.length,
      seatedPlayersCount,
      waitlistCount: activeWaitlistCount,
      managerStaffId,
    },
  );

  const effectiveCashierId = resolvedCashierId || cashierStaffId || managerStaffId;

  await Promise.all([
    syncClubJaqkPromotionsAndHighHands(supabaseAdmin, {
      todayChicago,
      nowMs,
      nowIso,
      runningGames,
      tablesById,
      memberPool,
      floorStaffId,
      managerStaffId,
    }),
    syncClubJaqkLeaguesAndFreerolls(supabaseAdmin, {
      todayChicago,
      nowMs,
      nowIso,
      memberPool,
      completedTournamentId,
      managerStaffId,
    }),
    syncClubJaqkChurnCompsActivityStreamingAndReports(supabaseAdmin, {
      todayChicago,
      nowMs,
      nowIso,
      memberPool,
      tables,
      runningGames,
      liveTournamentId,
      completedTournamentId,
      managerStaffId,
      cashierStaffId: effectiveCashierId,
    }),
    syncClubJaqkEnterpriseModules(supabaseAdmin, {
      nowDate,
      nowMs,
      nowIso,
      todayChicago,
      tables,
      tablesById,
      runningGames,
      memberPool,
      liveTournamentId,
      completedTournamentId,
      floorStaffId,
      managerStaffId,
      cashierStaffId: effectiveCashierId,
    }),
  ]);
}
