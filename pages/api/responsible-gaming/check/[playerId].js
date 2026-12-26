/**
 * Check Player Exclusion & Spending Limit Status API
 * GET /api/commander/responsible-gaming/check/:playerId
 *
 * Compliance guarantees (fail-closed):
 *  - Resolves BOTH auth user_id and commander_members.id so club-only members
 *    and World Hub linked accounts are both checked against commander_self_exclusions
 *    and commander_spending_limits.
 *  - Also checks venue-level bans on commander_members (membership_status === 'banned').
 *  - Any database lookup error returns HTTP 500 (never fails open as "clear").
 *  - Evaluates daily, weekly, monthly, session, and time spending limits accurately.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { exclusionAppliesToVenue } from '../../../../src/lib/commander/selfExclusionGuard';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('responsible-gaming/check/[playerId]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sanitizeId(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function isExclusionActiveForVenue(exclusion, safeVenueId, nowMs) {
  if (!exclusion) return false;
  if (exclusion.lifted_at) return false;
  if (exclusion.exclusion_status === 'lifted' || exclusion.exclusion_status === 'expired') return false;
  if (exclusion.expires_at) {
    const expMs = new Date(exclusion.expires_at).getTime();
    if (Number.isFinite(expMs) && expMs <= nowMs) return false;
  }
  return exclusionAppliesToVenue(exclusion, safeVenueId || null);
}

// Auth: STAFF on EVERY method, reads included.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    // Route audit 2026-12-10 (CMD-G): the two screens that ask (Responsible
    // Gaming, a member's page) are open to owner, manager, dual rate, floor and
    // cashier. A dealer, brush or security session got a player's limits and
    // spend figures.
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Responsible Gaming Checks')) return;

    const safePlayerId = sanitizeId(req.query.playerId);
    if (!safePlayerId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_PLAYER_ID', message: 'Player ID Required' }
      });
    }

    const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    if (req.query.venue_id && denyCrossVenue(res, staff, { venue_id: req.query.venue_id }, 'Venue')) {
      return;
    }

    const venueId = staffVenueId !== null ? staffVenueId : req.query.venue_id || null;
    const safeVenueId = sanitizeId(venueId);
    const supabase = getSupabase();

    try {
      // 1. Resolve member record at this venue by BOTH commander_members.id AND linked user_id.
      let memberRecord = null;
      const isUuidTarget = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(safePlayerId);
      let memberQuery = supabase
        .from('commander_members')
        .select('id, user_id, first_name, last_name, membership_status, notes, venue_id')
        .limit(5);
      memberQuery = isUuidTarget
        ? memberQuery.or(`id.eq.${safePlayerId},user_id.eq.${safePlayerId}`)
        : memberQuery.eq('id', safePlayerId);

      if (venueId !== null && venueId !== undefined) {
        memberQuery = memberQuery.eq('venue_id', venueId);
      }

      const { data: matchedMembers, error: memberErr } = await memberQuery;
      if (memberErr) throw memberErr;

      if (Array.isArray(matchedMembers) && matchedMembers.length > 0) {
        memberRecord = matchedMembers.find((m) => String(m.id) === safePlayerId)
          || matchedMembers.find((m) => m.user_id && String(m.user_id) === safePlayerId)
          || matchedMembers[0];
      }

      const candidateIds = Array.from(
        new Set(
          [safePlayerId, memberRecord?.id, memberRecord?.user_id]
            .filter(Boolean)
            .map((v) => String(v))
        )
      );

      // 2. Query commander_self_exclusions across ALL candidate IDs on BOTH player_id and member_id (fail closed on error).
      const [byPlayerRes, byMemberRes] = await Promise.all([
        supabase
          .from('commander_self_exclusions')
          .select('*')
          .in('player_id', candidateIds)
          .is('lifted_at', null)
          .limit(100),
        supabase
          .from('commander_self_exclusions')
          .select('*')
          .in('member_id', candidateIds)
          .is('lifted_at', null)
          .limit(100),
      ]);

      if (byPlayerRes.error) throw byPlayerRes.error;
      if (byMemberRes.error) throw byMemberRes.error;

      const seenExIds = new Set();
      const rawExclusions = [];
      for (const row of [...(byPlayerRes.data || []), ...(byMemberRes.data || [])]) {
        const key = row?.id ? String(row.id) : JSON.stringify(row);
        if (seenExIds.has(key)) continue;
        seenExIds.add(key);
        rawExclusions.push(row);
      }

      const nowMs = Date.now();
      const activeExclusions = rawExclusions.filter((ex) =>
        isExclusionActiveForVenue(ex, safeVenueId, nowMs)
      );

      // Sort permanent exclusions first, then latest expiry
      activeExclusions.sort((a, b) => {
        if (!a.expires_at && b.expires_at) return -1;
        if (a.expires_at && !b.expires_at) return 1;
        const aTime = a.expires_at ? new Date(a.expires_at).getTime() : 0;
        const bTime = b.expires_at ? new Date(b.expires_at).getTime() : 0;
        return bTime - aTime;
      });

      const hasNoteSelfExclusion = Boolean(
        memberRecord &&
        (String(memberRecord.membership_status || '').toLowerCase() === 'self_excluded' ||
          /\[SELF_EXCLUSION:/i.test(String(memberRecord.notes || '')))
      );
      const isSelfExcluded = activeExclusions.length > 0 || hasNoteSelfExclusion;
      const isVenueBanned = memberRecord?.membership_status === 'banned';
      const isExcluded = isSelfExcluded || isVenueBanned;
      const activeExclusion = activeExclusions[0] || (hasNoteSelfExclusion
        ? {
            id: `note-exclusion-${memberRecord.id}`,
            player_id: memberRecord.user_id || memberRecord.id,
            exclusion_type: 'self_exclusion',
            scope: 'venue',
            venue_id: memberRecord.venue_id,
            expires_at: null,
            reason: 'Member Self-Exclusion On File',
            exclusion_status: 'active',
          }
        : isVenueBanned
        ? {
            id: `venue-ban-${memberRecord.id}`,
            player_id: memberRecord.user_id || memberRecord.id,
            exclusion_type: 'venue_ban',
            scope: 'venue',
            venue_id: memberRecord.venue_id,
            expires_at: null,
            reason: 'Venue Membership Banned',
            exclusion_status: 'active'
          }
        : null);

      // 3. Query spending limits across ALL candidate IDs across BOTH player_id and member_id (fail closed on error),
      //    aggregating with Math.min so the strictest active limit always wins (C-13).
      const [limByPlayerRes, limByMemberRes] = await Promise.all([
        supabase
          .from('commander_spending_limits')
          .select('*')
          .in('player_id', candidateIds)
          .limit(25),
        supabase
          .from('commander_spending_limits')
          .select('*')
          .in('member_id', candidateIds)
          .limit(25),
      ]);

      if (limByPlayerRes.error) throw limByPlayerRes.error;
      if (limByMemberRes.error && String(limByMemberRes.error.code || '') !== '42703') {
        throw limByMemberRes.error;
      }

      const seenLimitKeys = new Set();
      const activeLimitRows = [];
      for (const row of [...(limByPlayerRes.data || []), ...(limByMemberRes.data || [])]) {
        if (!row || row.enabled === false) continue;
        const k = row.id ? `id:${row.id}` : `pm:${row.player_id || ''}:${row.member_id || ''}`;
        if (seenLimitKeys.has(k)) continue;
        seenLimitKeys.add(k);
        activeLimitRows.push(row);
      }

      const strictestField = (keys) => {
        const vals = [];
        for (const r of activeLimitRows) {
          for (const k of keys) {
            const n = Number(r[k]);
            if (Number.isFinite(n) && n > 0) vals.push(n);
          }
        }
        return vals.length > 0 ? Math.min(...vals) : null;
      };

      const activeLimits = activeLimitRows.length > 0
        ? (() => {
            const sessionLim = strictestField(['session_limit', 'buy_in_limit']);
            const timeLim = strictestField(['time_limit_hours', 'session_duration_limit']);
            const alertsEnabled = activeLimitRows.some((r) => r.alerts_enabled !== undefined)
              ? activeLimitRows.some((r) => r.alerts_enabled !== false)
              : true;
            return {
              ...activeLimitRows[0],
              daily_limit: strictestField(['daily_limit']),
              weekly_limit: strictestField(['weekly_limit']),
              monthly_limit: strictestField(['monthly_limit']),
              session_limit: sessionLim,
              buy_in_limit: sessionLim,
              loss_limit: strictestField(['loss_limit']),
              time_limit_hours: timeLim,
              session_duration_limit: timeLim,
              enabled: true,
              alerts_enabled: alertsEnabled,
            };
          })()
        : null;

      // 4. Evaluate spending, loss & time limits accurately (daily, weekly, monthly, session, loss, time).
      let limitReached = false;
      let limitType = null;
      let dailyTotal = 0;
      let weeklyTotal = 0;
      let monthlyTotal = 0;
      let latestSessionBuyin = 0;
      let dailyMinutes = 0;
      let dailyCashOuts = 0;
      let dailyNetLoss = 0;
      // Route audit 2026-12-10 (CMD-G): the verdict (limit_reached) follows the
      // player across rooms, as the limits do. The dollar and hour figures sent
      // back are this room's only: another room's buy-ins are not this room's
      // to read.
      const ownRoom = { daily: 0, weekly: 0, monthly: 0, latest: 0, minutes: 0, netLoss: 0 };
      const isOwnRoom = (row) => venueId === null || venueId === undefined || String(row.venue_id) === String(venueId);

      if (activeLimits) {
        const thirtyDaysAgo = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
        const oneDayMs = 24 * 60 * 60 * 1000;
        const sevenDaysMs = 7 * oneDayMs;
        const oneDayAgoIso = new Date(nowMs - oneDayMs).toISOString();

        const { data: sessions, error: sessionsErr } = await supabase
          .from('commander_player_sessions')
          .select('id, venue_id, total_buyin, check_in_at, check_out_at, total_time_minutes')
          .in('player_id', candidateIds)
          .gte('check_in_at', thirtyDaysAgo)
          .order('check_in_at', { ascending: false })
          .limit(500);

        if (sessionsErr) throw sessionsErr;

        const rows = sessions || [];
        const todaySessionIds = [];
        if (rows.length > 0) {
          latestSessionBuyin = Number(rows[0].total_buyin) || 0;
        }
        const latestOwn = rows.find(isOwnRoom);
        if (latestOwn) ownRoom.latest = Number(latestOwn.total_buyin) || 0;

        for (const s of rows) {
          const buyin = Number(s.total_buyin) || 0;
          const checkInMs = s.check_in_at ? new Date(s.check_in_at).getTime() : 0;
          const ageMs = nowMs - checkInMs;

          const own = isOwnRoom(s);
          monthlyTotal += buyin;
          if (own) ownRoom.monthly += buyin;
          if (ageMs <= sevenDaysMs) {
            weeklyTotal += buyin;
            if (own) ownRoom.weekly += buyin;
          }
          if (ageMs <= oneDayMs) {
            dailyTotal += buyin;
            if (own) ownRoom.daily += buyin;
            if (s.id) todaySessionIds.push(s.id);
            let minutes = 0;
            const recordedMinutes = Number(s.total_time_minutes);
            if (Number.isFinite(recordedMinutes) && recordedMinutes > 0) {
              minutes = recordedMinutes;
            } else if (checkInMs > 0) {
              const endMs = s.check_out_at ? new Date(s.check_out_at).getTime() : nowMs;
              if (endMs > checkInMs) minutes = Math.round((endMs - checkInMs) / 60000);
            }
            dailyMinutes += minutes;
            if (own) ownRoom.minutes += minutes;
          }
        }

        // A room member who plays on a member card has no app session rows:
        // their buy-ins are cashier transactions under their name and their
        // hours are table sessions. Until 2026-12-11 only app sessions were
        // counted, so a card member's daily, weekly, monthly and time limits
        // could never be reached. Any failed read throws (fail closed).
        if (memberRecord && venueId !== null && venueId !== undefined) {
          const cardName = `${memberRecord.first_name || ''} ${memberRecord.last_name || ''}`.trim();
          if (cardName) {
            const { rows: cardTx } = await readAllPages(
              () => supabase
                .from('commander_cash_transactions')
                .select('id, type, amount, notes, created_at')
                .eq('venue_id', venueId)
                .eq('player_name', cardName)
                .is('voided_at', null)
                .gte('created_at', thirtyDaysAgo),
              { maxRows: 50000 }
            );
            let cardDaily = 0;
            let cardWeekly = 0;
            let cardMonthly = 0;
            for (const tx of cardTx || []) {
              if (tx?.type !== 'buy_in' && tx?.type !== 'add_on') continue;
              const notes = String(tx?.notes || '');
              if (notes.startsWith('[CHIP FILL]') || notes.startsWith('[TABLE CREDIT]')) continue;
              const amt = Number(tx.amount) || 0;
              const ageMs = nowMs - (tx.created_at ? new Date(tx.created_at).getTime() : 0);
              cardMonthly += amt;
              if (ageMs <= sevenDaysMs) cardWeekly += amt;
              if (ageMs <= oneDayMs) cardDaily += amt;
            }
            // The larger of the two ledgers: a buy-in recorded on both an app
            // session and the cashier is one buy-in, not two.
            dailyTotal = Math.max(dailyTotal, cardDaily);
            weeklyTotal = Math.max(weeklyTotal, cardWeekly);
            monthlyTotal = Math.max(monthlyTotal, cardMonthly);
            ownRoom.daily = Math.max(ownRoom.daily, cardDaily);
            ownRoom.weekly = Math.max(ownRoom.weekly, cardWeekly);
            ownRoom.monthly = Math.max(ownRoom.monthly, cardMonthly);
          }

          const { data: cardSeats, error: cardSeatsErr } = await supabase
            .from('commander_table_sessions')
            .select('id, started_at, ended_at')
            .eq('venue_id', venueId)
            .eq('member_id', memberRecord.id)
            .gte('started_at', oneDayAgoIso)
            .limit(200);
          if (cardSeatsErr) throw cardSeatsErr;
          let cardMinutes = 0;
          for (const seat of cardSeats || []) {
            const startMs = seat?.started_at ? new Date(seat.started_at).getTime() : 0;
            const endMs = seat?.ended_at ? new Date(seat.ended_at).getTime() : nowMs;
            if (startMs > 0 && endMs > startMs) cardMinutes += Math.round((endMs - startMs) / 60000);
          }
          dailyMinutes = Math.max(dailyMinutes, cardMinutes);
          ownRoom.minutes = Math.max(ownRoom.minutes, cardMinutes);
        }

        let dailyCashBuyins = 0;
        if (Number(activeLimits.loss_limit) > 0) {
          const memberFullName = memberRecord
            ? `${memberRecord.first_name || ''} ${memberRecord.last_name || ''}`.trim()
            : '';
          const cashTxRows = [];
          const seenTxIds = new Set();

          if (todaySessionIds.length > 0) {
            let sessTxQuery = supabase
              .from('commander_cash_transactions')
              .select('id, type, amount, notes')
              .in('session_id', todaySessionIds)
              .is('voided_at', null)
              .gte('created_at', oneDayAgoIso)
              .limit(500);
            if (venueId !== null && venueId !== undefined) {
              sessTxQuery = sessTxQuery.eq('venue_id', venueId);
            }
            const { data: sessTx, error: sessTxErr } = await sessTxQuery;
            if (sessTxErr) throw sessTxErr;
            for (const tx of sessTx || []) {
              if (!tx?.id || !seenTxIds.has(tx.id)) {
                if (tx?.id) seenTxIds.add(tx.id);
                cashTxRows.push(tx);
              }
            }
          }

          if (memberFullName && venueId !== null && venueId !== undefined) {
            const { data: nameTx, error: nameTxErr } = await supabase
              .from('commander_cash_transactions')
              .select('id, type, amount, notes')
              .eq('venue_id', venueId)
              .eq('player_name', memberFullName)
              .is('voided_at', null)
              .gte('created_at', oneDayAgoIso)
              .limit(500);
            if (nameTxErr) throw nameTxErr;
            for (const tx of nameTx || []) {
              if (!tx?.id || !seenTxIds.has(tx.id)) {
                if (tx?.id) seenTxIds.add(tx.id);
                cashTxRows.push(tx);
              }
            }
          }

          for (const tx of cashTxRows) {
            const notes = String(tx?.notes || '');
            if (notes.startsWith('[CHIP FILL]') || notes.startsWith('[TABLE CREDIT]')) continue;
            const amt = Number(tx?.amount) || 0;
            if (tx?.type === 'buy_in' || tx?.type === 'add_on') {
              dailyCashBuyins += amt;
            } else if (tx?.type === 'cash_out') {
              dailyCashOuts += amt;
            }
          }
        }

        const effectiveDailyBuyin = Math.max(dailyTotal, dailyCashBuyins);
        dailyNetLoss = Math.max(0, Math.round((effectiveDailyBuyin - dailyCashOuts) * 100) / 100);
        ownRoom.netLoss = Math.max(0, Math.round((Math.max(ownRoom.daily, dailyCashBuyins) - dailyCashOuts) * 100) / 100);

        if (Number(activeLimits.daily_limit) > 0 && dailyTotal >= Number(activeLimits.daily_limit)) {
          limitReached = true;
          limitType = 'daily';
        } else if (Number(activeLimits.weekly_limit) > 0 && weeklyTotal >= Number(activeLimits.weekly_limit)) {
          limitReached = true;
          limitType = 'weekly';
        } else if (Number(activeLimits.monthly_limit) > 0 && monthlyTotal >= Number(activeLimits.monthly_limit)) {
          limitReached = true;
          limitType = 'monthly';
        } else if (Number(activeLimits.session_limit) > 0 && latestSessionBuyin >= Number(activeLimits.session_limit)) {
          limitReached = true;
          limitType = 'session';
        } else if (Number(activeLimits.loss_limit) > 0 && dailyNetLoss >= Number(activeLimits.loss_limit)) {
          limitReached = true;
          limitType = 'loss';
        } else if (Number(activeLimits.time_limit_hours) > 0 && dailyMinutes >= Number(activeLimits.time_limit_hours) * 60) {
          limitReached = true;
          limitType = 'time';
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          player_id: safePlayerId,
          resolved_member_id: memberRecord?.id || null,
          resolved_user_id: memberRecord?.user_id || null,
          member_status: memberRecord?.membership_status || null,
          is_excluded: isExcluded,
          is_self_excluded: isSelfExcluded,
          is_venue_banned: isVenueBanned,
          exclusion: activeExclusion,
          exclusions: activeExclusions,
          limit_reached: limitReached,
          limit_type: limitType,
          limits: activeLimits,
          spending: {
            daily_total: ownRoom.daily,
            weekly_total: ownRoom.weekly,
            monthly_total: ownRoom.monthly,
            latest_session_buyin: ownRoom.latest,
            daily_cash_outs: dailyCashOuts,
            daily_net_loss: ownRoom.netLoss,
            daily_hours: Math.round((ownRoom.minutes / 60) * 100) / 100
          },
          can_play: !isExcluded && !limitReached
        }
      });
    } catch (error) {
      console.warn('Check exclusion error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'EXCLUSION_CHECK_FAILED', message: 'Failed To Verify Exclusion Status' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}
