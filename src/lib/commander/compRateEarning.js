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
import { isAutomationPaused } from './automationPause';
import { isActivePaidMembership, resolveEffectiveMemberPerks } from './rewardTierEvents';

const empty = Object.freeze({ error: null, hourly: null, session: null });

function isStoredMemberTierActive(member) {
  if (!member || typeof member !== 'object' || !member.membership_tier) return false;
  if (member.membership_active === false) return false;
  const status = String(member.membership_status ?? '').trim().toLowerCase();
  if (status && status !== 'active') return false;
  if (member.membership_expires) {
    const expMs = Date.parse(member.membership_expires);
    if (Number.isFinite(expMs) && expMs <= Date.now()) return false;
  }
  return true;
}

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
  if (rateComps && rateComps.skipped_reason === 'automation_paused') {
    return { amount: 0, hourlyRate: null, skipped_reason: 'automation_paused' };
  }
  const auto = Number(autoCompRate);
  const mins = Number(minutes);
  const tierMult = Number(rateComps?.tierCompMultiplier);
  const effMult = Number.isFinite(tierMult) && tierMult > 1 ? tierMult : 1;
  const rakeback = Number.isFinite(auto) && auto > 0 && Number.isFinite(mins) && mins > 0
    ? Math.round((mins / 60) * auto * effMult * 100) / 100
    : 0;
  const rate = rateComps && !rateComps.error ? rateComps.hourly : null;
  // A tie goes to the rate, so its reason (which rate, which multiplier) shows.
  if (rate && Number(rate.amount) >= rakeback) return { amount: rate.amount, hourlyRate: rate };
  return { amount: rakeback, hourlyRate: null };
}

/**
 * Compute consistent billable duration for an ending table session,
 * subtracting both accumulated paused minutes and any currently open pause span.
 */
export function computeSessionBillableDuration(session, now = new Date()) {
  const endDate = now instanceof Date ? now : new Date(now);
  const nowMs = endDate.getTime();
  const startedMs = session?.started_at ? new Date(session.started_at).getTime() : nowMs;
  const priorPausedMinutes = Number(session?.total_paused_minutes) || 0;
  const pausedAtMs = session?.paused_at ? new Date(session.paused_at).getTime() : NaN;
  const openPausedMs = Number.isFinite(pausedAtMs) ? Math.max(0, nowMs - pausedAtMs) : 0;
  const openPausedMinutes = Math.round(openPausedMs / 60000);
  const totalPausedMinutes = priorPausedMinutes + openPausedMinutes;
  const grossMs = Number.isFinite(startedMs) ? Math.max(0, nowMs - startedMs) : 0;
  const billableMs = Math.max(0, grossMs - priorPausedMinutes * 60000 - openPausedMs);
  const billableSeconds = Math.floor(billableMs / 1000);
  const billableMinutes = Math.round(billableMs / 60000);
  return {
    endedAtIso: endDate.toISOString(),
    totalPausedMinutes,
    billableMs,
    billableSeconds,
    billableMinutes,
  };
}

/**
 * Backward-compatibility check for sessions that already earned an auto-comp
 * under the legacy `auto_hourly:<sessionId>` key before keys unified on
 * `auto-comp:<sessionId>`.
 */
export async function hasLegacySessionAutoComp(client, session) {
  if (!client || !session?.id || !session?.venue_id) return false;
  const { data, error } = await client
    .from('commander_member_comp_log')
    .select('id')
    .eq('venue_id', session.venue_id)
    .eq('idempotency_key', `auto_hourly:${session.id}`)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.warn('[compRateEarning] legacy auto_hourly check warning:', error.message || error);
    return false;
  }
  return Boolean(data?.id);
}

export async function seatRateComps(client, session, minutes, { tableMeta = null } = {}) {
  if (!session || !session.venue_id || !(Number(minutes) > 0)) return empty;
  if (await isAutomationPaused(client, session.venue_id)) {
    return { ...empty, skipped_reason: 'automation_paused' };
  }

  const { data: rates, error: ratesErr } = await client
    .from('commander_comp_rates')
    .select('id, venue_id, name, rate_type, comp_value, per_unit, unit_label, min_stakes, game_types, min_session_hours, weekday_multiplier, weekend_multiplier, happy_hour_multiplier, vip_multiplier, settings, is_active, is_default, created_at')
    .eq('venue_id', session.venue_id)
    .eq('is_active', true)
    .in('rate_type', ['hourly', 'session'])
    .limit(200);
  if (ratesErr) return { ...empty, error: ratesErr };
  const rows = Array.isArray(rates) ? rates : [];
  if (rows.length === 0) {
    if (!session.member_id) return empty;
    // Rooms using Auto Rake-Back (auto_comp_rate) with zero custom comp rates
    // still apply the member's earned/paid tier comp multiplier when either
    // Earned Venue Rewards is enabled for the venue or the member holds an
    // active, unexpired paid membership plan.
    try {
      const [{ data: rewardRules, error: rrErr }, { data: memberRow, error: mrErr }] = await Promise.all([
        client
          .from('commander_venue_reward_rules')
          .select('enabled')
          .eq('venue_id', session.venue_id)
          .maybeSingle(),
        client
          .from('commander_members')
          .select('id, venue_id, membership_tier, membership_status, membership_active, membership_expires, notes')
          .eq('id', session.member_id)
          .eq('venue_id', session.venue_id)
          .maybeSingle(),
      ]);
      if (rrErr) console.warn('[compRateEarning] auto-comp reward rules check warning:', rrErr.message || rrErr);
      if (mrErr) console.warn('[compRateEarning] auto-comp member lookup warning:', mrErr.message || mrErr);
      if (rewardRules?.enabled === true || isActivePaidMembership(memberRow)) {
        const perks = await resolveEffectiveMemberPerks(client, {
          venueId: session.venue_id,
          memberId: session.member_id,
          member: memberRow || null,
        });
        if (perks.comp_multiplier > 1) {
          return { ...empty, tierCompMultiplier: perks.comp_multiplier };
        }
      }
    } catch { /* non-fatal: fall back to 1x auto rake-back */ }
    return empty;
  }

  let gameType = tableMeta?.game_type || null;
  let stakes = tableMeta?.stakes || null;
  if (!tableMeta && session.table_number !== null && session.table_number !== undefined) {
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
  let tierCompMultiplier = 1;
  if (session.member_id) {
    let memberQuery = client
      .from('commander_members')
      .select('id, venue_id, membership_tier, membership_status, membership_active, membership_expires, notes')
      .eq('id', session.member_id);
    if (session.venue_id != null) {
      memberQuery = memberQuery.eq('venue_id', session.venue_id);
    }
    const { data: member, error: memberErr } = await memberQuery.maybeSingle();
    if (memberErr) return { ...empty, error: memberErr };
    if (isStoredMemberTierActive(member)) {
      memberTier = member.membership_tier;
    } else if (member && member.membership_tier) {
      // Do not carry an expired/inactive stored membership_tier into VIP multipliers.
      memberTier = null;
    }

    // Resolve structured comp multiplier from active Earned Venue Rewards tier
    // or active, unexpired paid membership plan (non-stacking: takes the highest multiplier).
    // Earned VIP / Tier5 also qualifies for the room's VIP comp rate multiplier.
    try {
      const perks = await resolveEffectiveMemberPerks(client, {
        venueId: session.venue_id,
        memberId: session.member_id,
        member: member || null,
      });
      if (perks.comp_multiplier > 1) {
        tierCompMultiplier = perks.comp_multiplier;
      }
      const earned = perks.earned_rewards;
      if (String(memberTier || '').toLowerCase() !== 'vip' && earned && earned.configured !== false && earned.enabled !== false) {
        const earnedTierKey = String(earned.tier || '').toLowerCase();
        if (earnedTierKey === 'vip' || earnedTierKey === 'tier5') {
          memberTier = 'vip';
        }
      }
    } catch { /* non-fatal: keep stored tier if perks lookup is unavailable */ }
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
    tierCompMultiplier,
  };
  return {
    error: null,
    hourly: hourlyRateComp(rows, ctx),
    session: sessionRateComp(rows, ctx),
    ...(tierCompMultiplier > 1 ? { tierCompMultiplier } : {}),
  };
}

/**
 * Pays a matched Per Session rate to a room member, once per session
 * (idempotency key `rate-session:<session id>`). Returns the amount newly
 * paid (0 on replay, no member, nothing owed, or error).
 */
export async function awardSessionRateComp(client, session, result, { processedBy = null, authorizedBy = 'Auto-Comp' } = {}) {
  if (!result || !(result.amount > 0) || !session?.member_id) return 0;
  if (await isAutomationPaused(client, session.venue_id)) return 0;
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
    scopeByMember = false,
  } = {}
) {
  const noAward = { awarded: 0, amount: 0, rate: null, reason: null, replayed: false, error: null };
  if (!client || !tournament?.venue_id || !entry?.id) return noAward;
  if (await isAutomationPaused(client, tournament.venue_id)) {
    return { ...noAward, skipped_reason: 'automation_paused' };
  }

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
      .select('id, venue_id, membership_tier, membership_status, membership_active, membership_expires, notes')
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
      .select('id, venue_id, membership_tier, membership_status, membership_active, membership_expires, notes')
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

  let memberTier = isStoredMemberTierActive(member) ? member.membership_tier : null;
  let tierCompMultiplier = 1;
  try {
    const perks = await resolveEffectiveMemberPerks(client, {
      venueId: tournament.venue_id,
      memberId: member.id,
      member,
    });
    if (perks.comp_multiplier > 1) {
      tierCompMultiplier = perks.comp_multiplier;
    }
    const earned = perks.earned_rewards;
    const earnedTierKey = String(earned?.tier || '').toLowerCase();
    if (
      String(memberTier || '').toLowerCase() !== 'vip'
      && earned && earned.configured !== false && earned.enabled !== false
      && (earnedTierKey === 'vip' || earnedTierKey === 'tier5')
    ) {
      memberTier = 'vip';
    }
  } catch { /* non-fatal: keep stored tier if perks lookup is unavailable */ }

  const { timeZone } = await fetchVenueBusinessContext(client, tournament.venue_id);
  const result = tournamentRateComp(rows, {
    gameType: tournament.variant || tournament.tournament_type || 'nlh',
    startedAt: entry.registered_at || new Date().toISOString(),
    timeZone,
    memberTier,
    tierCompMultiplier,
  });
  if (!result || !(result.amount > 0)) return noAward;

  const idempotencyKey = scopeByMember
    ? `tournament-entry:${tournament.id}:${member.id}`
    : `tournament-entry:${entry.id}`;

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
    p_idempotency_key: idempotencyKey,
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

/**
 * Atomically voids/reverses any tournament entry comp awarded for a cancelled
 * registration (supporting both entry-scoped `tournament-entry:<entryId>` and
 * member-scoped `tournament-entry:<tournamentId>:<memberId>` keys). Idempotent
 * via `void:<origLogId>` and tagged with `VOID-REF:<origLogId>` so comp totals
 * and Desk Void stay accurate and cannot double-reverse.
 */
export async function voidTournamentEntryComp(
  client,
  {
    tournamentId,
    venueId,
    entry = null,
    memberId = null,
    playerId = null,
    processedBy = null,
    authorizedBy = 'Auto-Comp',
    reason = 'Tournament Registration Cancelled',
  } = {}
) {
  const noVoid = { voided: 0, voidedCount: 0, error: null };
  if (!client || !venueId) return noVoid;

  let resolvedMemberId = memberId || entry?.metadata?.member_id || null;
  let resolvedPlayerId = playerId || entry?.player_id || null;
  if (!resolvedMemberId && resolvedPlayerId) {
    const { data: memberRow, error: memberErr } = await client
      .from('commander_members')
      .select('id, user_id')
      .eq('venue_id', venueId)
      .eq('user_id', resolvedPlayerId)
      .limit(1)
      .maybeSingle();
    if (memberErr) {
      console.warn('[compRateEarning] tournament comp void member lookup failed:', memberErr.message || memberErr);
      return { ...noVoid, error: memberErr.message || String(memberErr) };
    }
    resolvedMemberId = memberRow?.id || null;
  } else if (resolvedMemberId && !resolvedPlayerId) {
    const { data: memberRow, error: memberErr } = await client
      .from('commander_members')
      .select('id, user_id')
      .eq('venue_id', venueId)
      .eq('id', resolvedMemberId)
      .limit(1)
      .maybeSingle();
    if (memberErr) {
      console.warn('[compRateEarning] tournament comp void member user lookup failed:', memberErr.message || memberErr);
      return { ...noVoid, error: memberErr.message || String(memberErr) };
    }
    resolvedPlayerId = memberRow?.user_id || null;
  }

  // Prefer entry-scoped comp (`tournament-entry:<entryId>`). Only fall back to
  // member-scoped comp (`tournament-entry:<tournamentId>:<memberId>`) if NO
  // entry-scoped comp exists AND no other non-cancelled entry for this member
  // remains in the tournament (so cancelling one re-entry cannot void a comp
  // belonging to another still-active or eliminated entry).
  let rows = [];
  if (entry?.id) {
    const { data: entryLogs, error: entryLookupErr } = await client
      .from('commander_member_comp_log')
      .select('id, member_id, venue_id, amount, type, reason, comp_category, idempotency_key')
      .eq('venue_id', venueId)
      .eq('idempotency_key', `tournament-entry:${entry.id}`)
      .neq('type', 'void');
    if (entryLookupErr) {
      console.warn('[compRateEarning] tournament comp void entry log lookup failed:', entryLookupErr.message || entryLookupErr);
      return { ...noVoid, error: entryLookupErr.message || String(entryLookupErr) };
    }
    rows = Array.isArray(entryLogs) ? entryLogs : [];
  }

  if (rows.length === 0 && tournamentId && resolvedMemberId) {
    const { data: remainingEntries, error: remainingErr } = await client
      .from('commander_tournament_entries')
      .select('id, player_id, status, metadata')
      .eq('tournament_id', tournamentId)
      .neq('status', 'cancelled')
      .limit(500);
    if (remainingErr) {
      console.warn('[compRateEarning] tournament remaining entries lookup failed:', remainingErr.message || remainingErr);
      return { ...noVoid, error: remainingErr.message || String(remainingErr) };
    }
    const otherNonCancelledExists = (remainingEntries || []).some((row) => {
      if (!row?.id) return false;
      if (entry?.id && String(row.id) === String(entry.id)) return false;
      const matchesPlayer = Boolean(resolvedPlayerId && row.player_id && String(row.player_id) === String(resolvedPlayerId));
      const matchesMetaMember = Boolean(row.metadata && String(row.metadata.member_id) === String(resolvedMemberId));
      return matchesPlayer || matchesMetaMember;
    });

    if (!otherNonCancelledExists) {
      const { data: memberLogs, error: memberLookupErr } = await client
        .from('commander_member_comp_log')
        .select('id, member_id, venue_id, amount, type, reason, comp_category, idempotency_key')
        .eq('venue_id', venueId)
        .eq('idempotency_key', `tournament-entry:${tournamentId}:${resolvedMemberId}`)
        .neq('type', 'void');
      if (memberLookupErr) {
        console.warn('[compRateEarning] tournament comp void member log lookup failed:', memberLookupErr.message || memberLookupErr);
        return { ...noVoid, error: memberLookupErr.message || String(memberLookupErr) };
      }
      rows = Array.isArray(memberLogs) ? memberLogs : [];
    }
  }

  let totalVoided = 0;
  let voidedCount = 0;
  let firstError = null;

  for (const origLog of rows) {
    if (!origLog?.id || !origLog.member_id) continue;
    const origAmount = Math.round(Math.abs(Number(origLog.amount) || 0) * 100) / 100;
    if (!(origAmount > 0)) continue;

    const voidKey = `void:${origLog.id}`;
    const { data: existingVoid, error: existingVoidErr } = await client
      .from('commander_member_comp_log')
      .select('id')
      .eq('venue_id', venueId)
      .eq('member_id', origLog.member_id)
      .eq('type', 'void')
      .eq('idempotency_key', voidKey)
      .limit(1)
      .maybeSingle();

    if (existingVoidErr) {
      const msg = existingVoidErr.message || String(existingVoidErr);
      console.warn('[compRateEarning] tournament comp existing void check failed:', msg);
      if (!firstError) firstError = msg;
      continue;
    }
    if (existingVoid) continue;

    const { data: voidRes, error: voidErr } = await client.rpc('commander_txn_award_comp', {
      p_member_id: origLog.member_id,
      p_venue_id: venueId,
      p_log_amount: -origAmount,
      p_comp_delta: -origAmount,
      p_time_delta: 0,
      p_earned_delta: -origAmount,
      p_redeemed_delta: 0,
      p_type: 'void',
      p_reason: `VOIDED: ${origLog.reason || 'Tournament Entry Comp'}`,
      p_authorized_by: authorizedBy,
      p_authorized_pin: false,
      p_processed_by: processedBy,
      p_comp_category: origLog.comp_category || 'tournament_entry',
      p_notes: `VOID-REF:${origLog.id} | ${reason}`,
      p_idempotency_key: voidKey,
    });

    if (voidErr) {
      const msg = voidErr.message || String(voidErr);
      console.warn('[compRateEarning] tournament comp void RPC failed:', msg);
      if (!firstError) firstError = msg;
      continue;
    }
    if (voidRes?.replayed !== true) {
      totalVoided = Math.round((totalVoided + origAmount) * 100) / 100;
      voidedCount += 1;
    }
  }

  return { voided: totalVoided, voidedCount, error: firstError };
}
