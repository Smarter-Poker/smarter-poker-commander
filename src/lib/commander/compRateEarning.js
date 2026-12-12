/**
 * Seat-time comp earning from the room's Comp Rates (2026-12-11, lane
 * comp-rates-applied). The I/O half of compRateRules.js: reads what the rule
 * needs for one finished seat session and pays a matched Per Session rate.
 *
 * Callers: pages/api/time-billing/sessions/[id]/stop.js,
 * pages/api/dealer/sessions/[id]/end.js, pages/api/dealer/player-unseat.js.
 * Each keeps its own idempotency key for the hourly award, so a session gets
 * either a rate award or the Auto Rake-Back award under one key, never both.
 */
import { hourlyRateComp, sessionRateComp, tournamentRateComp } from './compRateRules';
import { fetchVenueBusinessContext, fetchVenueTimeZone } from './venueTimeZone';

const empty = Object.freeze({ error: null, hourly: null, session: null });

/**
 * What the room's rates pay for `minutes` of play on `session`.
 * { error, hourly, session }: hourly/session are compRateRules results or
 * null. error is set when the rates could not be read; the caller then pays
 * nothing automatically (as it did when the Auto Rake-Back Rate could not be
 * read), because paying the old rate could pay less or more than the room's
 * rate and the award cannot be repeated.
 */
/**
 * What one finished seat session earns per hour: the higher of the matching
 * hourly Comp Rate and the room's Auto Rake-Back Rate (2026-12-11 coordinator
 * ruling). A rate can raise what a player earns, never lower it below the
 * rake-back the room already paid before rates were applied, and when the
 * rates cannot be read the rake-back pays as before. Pure.
 * Returns { amount, hourlyRate } where hourlyRate is the rate result used,
 * or null when the rake-back pays.
 */
export function chooseSeatAward(rateComps, autoCompRate, minutes) {
  const auto = Number(autoCompRate);
  const mins = Number(minutes);
  const rakeback = Number.isFinite(auto) && auto > 0 && Number.isFinite(mins) && mins > 0
    ? Math.round((mins / 60) * auto * 100) / 100
    : 0;
  const rate = rateComps && !rateComps.error ? rateComps.hourly : null;
  // A tie goes to the rate, so its reason (which rate, which multiplier) shows.
  if (rate && Number(rate.amount) >= rakeback) return { amount: rate.amount, hourlyRate: rate };
  return { amount: rakeback, hourlyRate: null };
}

export async function seatRateComps(client, session, minutes) {
  if (!session || !session.venue_id || !(Number(minutes) > 0)) return empty;

  const { data: rates, error: ratesErr } = await client
    .from('commander_comp_rates')
    .select('id, venue_id, name, rate_type, comp_value, per_unit, unit_label, min_stakes, game_types, min_session_hours, weekday_multiplier, weekend_multiplier, happy_hour_multiplier, vip_multiplier, settings, is_active, is_default, created_at')
    .eq('venue_id', session.venue_id)
    .eq('is_active', true)
    .in('rate_type', ['hourly', 'session'])
    .limit(200);
  if (ratesErr) return { ...empty, error: ratesErr };
  const rows = Array.isArray(rates) ? rates : [];
  if (rows.length === 0) return empty;

  let gameType = null;
  let stakes = null;
  if (session.table_number !== null && session.table_number !== undefined) {
    const { data: table, error: tableErr } = await client
      .from('commander_tables')
      .select('game_type, stakes, current_game_id')
      .eq('venue_id', session.venue_id)
      .eq('table_number', session.table_number)
      .maybeSingle();
    if (tableErr) return { ...empty, error: tableErr };
    gameType = table?.game_type || null;
    stakes = table?.stakes || null;
    if ((!gameType || !stakes) && table?.current_game_id) {
      const { data: game, error: gameErr } = await client
        .from('commander_games')
        .select('game_type, stakes')
        .eq('id', table.current_game_id)
        .maybeSingle();
      if (gameErr) return { ...empty, error: gameErr };
      gameType = gameType || game?.game_type || null;
      stakes = stakes || game?.stakes || null;
    }
  }

  let memberTier = session.membership_tier || null;
  if (session.member_id) {
    const { data: member, error: memberErr } = await client
      .from('commander_members')
      .select('membership_tier')
      .eq('id', session.member_id)
      .maybeSingle();
    if (memberErr) return { ...empty, error: memberErr };
    if (member?.membership_tier) memberTier = member.membership_tier;
    // Earned VIP tier from recorded play (venue rewards program) qualifies for
    // the room's VIP comp multiplier alongside legacy VIP membership rows.
    if (String(memberTier || '').toLowerCase() !== 'vip' && typeof client.rpc === 'function') {
      try {
        const { data: rewardRow, error: rewardErr } = await client.rpc('commander_member_play_rewards', {
          p_venue: session.venue_id,
          p_member: session.member_id,
        });
        if (rewardErr) {
          console.warn('[compRateEarning] play rewards tier lookup failed:', rewardErr.message || rewardErr);
        } else {
          const earned = Array.isArray(rewardRow) ? rewardRow[0] : rewardRow;
          if (earned && earned.enabled !== false && String(earned.tier || '').toLowerCase() === 'vip') {
            memberTier = 'vip';
          }
        }
      } catch { /* non-fatal: keep stored tier if rewards RPC is unavailable */ }
    }
  }

  const timeZone = await fetchVenueTimeZone(client, session.venue_id);
  const ctx = {
    minutes: Number(minutes),
    gameType,
    stakes,
    startedAt: session.started_at,
    endedAt: session.ended_at || null,
    timeZone,
    memberTier,
  };
  return { error: null, hourly: hourlyRateComp(rows, ctx), session: sessionRateComp(rows, ctx) };
}

/**
 * Pays a matched Per Session rate to a room member, once per session
 * (idempotency key `rate-session:<session id>`). Returns the amount newly
 * paid (0 on replay, no member, nothing owed, or error).
 */
export async function awardSessionRateComp(client, session, result, { processedBy = null, authorizedBy = 'Auto-Comp' } = {}) {
  if (!result || !(result.amount > 0) || !session?.member_id) return 0;
  const { data, error } = await client.rpc('commander_txn_award_comp', {
    p_member_id: session.member_id,
    p_venue_id: session.venue_id,
    p_log_amount: result.amount,
    p_comp_delta: result.amount,
    p_time_delta: 0,
    p_earned_delta: result.amount,
    p_redeemed_delta: 0,
    p_type: 'auto_hourly',
    p_reason: result.reason,
    p_authorized_by: authorizedBy,
    p_authorized_pin: false,
    p_processed_by: processedBy,
    p_comp_category: 'auto_hourly',
    p_notes: `rate:${result.rate.id}`,
    p_idempotency_key: `rate-session:${session.id}`,
  });
  if (error) {
    console.warn('[compRateEarning] session rate award failed:', error.message || error);
    return 0;
  }
  return data?.replayed === true ? 0 : result.amount;
}

/**
 * Awards an active Tournament comp rate when a club member registers/buys into
 * a tournament. Idempotent per entry via `tournament-entry:<entryId>` so
 * retries or repeated calls never double-award. Non-member walk-ins return 0
 * cleanly without touching the comp ledger.
 */
export async function awardTournamentEntryComp(
  client,
  {
    tournament,
    entry,
    memberId = null,
    playerId = null,
    processedBy = null,
    authorizedBy = 'Auto-Comp',
  } = {}
) {
  const noAward = { awarded: 0, amount: 0, rate: null, reason: null, replayed: false, error: null };
  if (!client || !tournament?.venue_id || !entry?.id) return noAward;

  // Short-circuit immediately when the venue has no active tournament comp rates.
  const { data: rates, error: ratesErr } = await client
    .from('commander_comp_rates')
    .select('id, venue_id, name, rate_type, comp_value, per_unit, unit_label, min_stakes, game_types, min_session_hours, weekday_multiplier, weekend_multiplier, happy_hour_multiplier, vip_multiplier, settings, is_active, is_default, created_at')
    .eq('venue_id', tournament.venue_id)
    .eq('is_active', true)
    .eq('rate_type', 'tournament')
    .limit(100);

  if (ratesErr) {
    console.warn('[compRateEarning] tournament comp rates lookup failed:', ratesErr.message || ratesErr);
    return { ...noAward, error: ratesErr };
  }
  const rows = Array.isArray(rates) ? rates : [];
  if (rows.length === 0) return noAward;

  // Resolve club member record (member_id on entry/body first, else user_id = player_id).
  const candidateMemberId = memberId || entry?.metadata?.member_id || null;
  const candidatePlayerId = playerId || entry?.player_id || null;
  let member = null;

  if (candidateMemberId) {
    const { data: byId, error: byIdErr } = await client
      .from('commander_members')
      .select('id, venue_id, membership_tier, membership_status')
      .eq('id', candidateMemberId)
      .eq('venue_id', tournament.venue_id)
      .maybeSingle();
    if (byIdErr) {
      console.warn('[compRateEarning] tournament member lookup by id failed:', byIdErr.message || byIdErr);
      return { ...noAward, error: byIdErr };
    }
    member = byId || null;
  }

  if (!member && candidatePlayerId) {
    const { data: byUser, error: byUserErr } = await client
      .from('commander_members')
      .select('id, venue_id, membership_tier, membership_status')
      .eq('venue_id', tournament.venue_id)
      .eq('user_id', candidatePlayerId)
      .limit(1)
      .maybeSingle();
    if (byUserErr) {
      console.warn('[compRateEarning] tournament member lookup by user_id failed:', byUserErr.message || byUserErr);
      return { ...noAward, error: byUserErr };
    }
    member = byUser || null;
  }

  // Non-member walk-in entries are unaffected.
  if (!member) return noAward;

  const mStatus = String(member.membership_status || 'active').toLowerCase();
  if (mStatus === 'banned' || mStatus === 'suspended') return noAward;

  let memberTier = member.membership_tier || null;
  if (String(memberTier || '').toLowerCase() !== 'vip' && typeof client.rpc === 'function') {
    try {
      const { data: rewardRow, error: rewardErr } = await client.rpc('commander_member_play_rewards', {
        p_venue: tournament.venue_id,
        p_member: member.id,
      });
      if (rewardErr) {
        console.warn('[compRateEarning] tournament play rewards tier lookup failed:', rewardErr.message || rewardErr);
      } else {
        const earned = Array.isArray(rewardRow) ? rewardRow[0] : rewardRow;
        if (earned && earned.enabled !== false && String(earned.tier || '').toLowerCase() === 'vip') {
          memberTier = 'vip';
        }
      }
    } catch { /* non-fatal: keep stored tier if rewards RPC is unavailable */ }
  }

  const { timeZone } = await fetchVenueBusinessContext(client, tournament.venue_id);
  const result = tournamentRateComp(rows, {
    gameType: tournament.variant || tournament.tournament_type || 'nlh',
    startedAt: entry.registered_at || new Date().toISOString(),
    timeZone,
    memberTier,
  });
  if (!result || !(result.amount > 0)) return noAward;

  const { data, error } = await client.rpc('commander_txn_award_comp', {
    p_member_id: member.id,
    p_venue_id: tournament.venue_id,
    p_log_amount: result.amount,
    p_comp_delta: result.amount,
    p_time_delta: 0,
    p_earned_delta: result.amount,
    p_redeemed_delta: 0,
    p_type: 'award',
    p_reason: result.reason,
    p_authorized_by: authorizedBy,
    p_authorized_pin: false,
    p_processed_by: processedBy,
    p_comp_category: 'tournament_entry',
    p_notes: `rate:${result.rate.id} | tournament:${tournament.id}`,
    p_idempotency_key: `tournament-entry:${entry.id}`,
  });

  if (error) {
    console.warn('[compRateEarning] tournament rate award failed:', error.message || error);
    return { ...noAward, error };
  }

  const replayed = data?.replayed === true;
  return {
    awarded: replayed ? 0 : result.amount,
    amount: result.amount,
    rate: result.rate,
    reason: result.reason,
    replayed,
    error: null,
  };
}
