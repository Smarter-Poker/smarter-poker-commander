// @ts-check
/**
 * Unified Live/Online Loyalty Sync & Digital Wallet Pass API
 * GET  /api/commander/members/loyalty-sync?memberId=<uuid>
 * POST /api/commander/members/loyalty-sync
 *
 * Computes deterministic unified Live + Club Arena loyalty tiers and builds
 * standards-structured, non-PII Apple Wallet / Google Wallet pass payloads.
 * Sync & pass-issuance events are recorded in `commander_audit_logs`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

const LOYALTY_TIERS = Object.freeze([
  { name: 'Bronze', minScore: 0 },
  { name: 'Silver', minScore: 200 },
  { name: 'Gold', minScore: 600 },
  { name: 'Platinum', minScore: 1500 },
  { name: 'Diamond', minScore: 3500 },
]);

const VALID_ACTIONS = new Set(['sync', 'issue_wallet_pass']);
const MAX_ONLINE_POINTS = 10000000;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/loyalty-sync');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** @param {() => any} buildQuery */
function pagedQuery(buildQuery) {
  return readAllPages(buildQuery).then(
    (r) => ({ data: r.rows, error: null }),
    (error) => ({ data: null, error }),
  );
}

function toSafeNumber(val, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, max);
}

/**
 * Pure helper computing deterministic unified Live + Club Arena loyalty tier.
 * Tiers: Bronze -> Silver -> Gold -> Platinum -> Diamond.
 */
export function computeUnifiedLoyaltyTier({
  liveHours = 0,
  onlinePoints = 0,
  tournamentsPlayed = 0,
} = {}) {
  const safeLiveHours = Math.round(toSafeNumber(liveHours, 1000000) * 10) / 10;
  const safeOnlinePoints = Math.round(toSafeNumber(onlinePoints, MAX_ONLINE_POINTS));
  const safeTournamentsPlayed = Math.round(toSafeNumber(tournamentsPlayed, 100000));

  const combinedScore = Math.round(
    safeLiveHours * 10 + safeOnlinePoints * 0.5 + safeTournamentsPlayed * 25
  );

  let tierIdx = 0;
  for (let i = 0; i < LOYALTY_TIERS.length; i += 1) {
    if (combinedScore >= LOYALTY_TIERS[i].minScore) {
      tierIdx = i;
    }
  }

  const current = LOYALTY_TIERS[tierIdx];
  const next = tierIdx + 1 < LOYALTY_TIERS.length ? LOYALTY_TIERS[tierIdx + 1] : null;
  const pointsToNextTier = next ? Math.max(0, next.minScore - combinedScore) : 0;

  return {
    tier: current.name,
    combinedScore,
    nextTier: next ? next.name : null,
    pointsToNextTier,
    liveHours: safeLiveHours,
    onlinePoints: safeOnlinePoints,
    tournamentsPlayed: safeTournamentsPlayed,
  };
}

/**
 * Pure helper building a standards-structured Apple Wallet / Google Wallet
 * pass JSON payload with zero sensitive PII (never includes SSN, phone,
 * email, address, date of birth, or government ID numbers).
 * @param {Record<string, any>} [opts]
 */
export function buildDigitalWalletPass({ member, venue, tierInfo, earnedRewards = null } = {}) {
  /** @type {Record<string, any>} */
  const safeMember = member && typeof member === 'object' ? member : {};
  /** @type {Record<string, any>} */
  const safeVenue = venue && typeof venue === 'object' ? venue : {};
  /** @type {Record<string, any>} */
  const safeTier = tierInfo && typeof tierInfo === 'object' ? tierInfo : computeUnifiedLoyaltyTier();
  /** @type {Record<string, any> | null} */
  const safeEarned = earnedRewards && typeof earnedRewards === 'object' ? earnedRewards : null;

  const memberName = `${safeMember.first_name || ''} ${safeMember.last_name || ''}`.trim() || 'Club Member';
  const memberNumber = typeof safeMember.member_number === 'string' && safeMember.member_number.trim()
    ? safeMember.member_number.trim()
    : '';
  const qrToken = typeof safeMember.qr_code === 'string' && safeMember.qr_code.trim()
    ? safeMember.qr_code.trim()
    : '';
  const fallbackCode = safeMember.id
    ? `SMARTER-${String(safeMember.id).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12).toUpperCase()}`
    : 'SMARTER-LOYALTY';

  const barcodeValue = qrToken || memberNumber || fallbackCode;
  const venueCode = safeVenue.id !== undefined && safeVenue.id !== null
    ? String(safeVenue.id).replace(/[^a-zA-Z0-9_-]/g, '')
    : 'CLUB';
  const serialSuffix = (memberNumber || fallbackCode).replace(/[^a-zA-Z0-9_-]/g, '');
  const serialNumber = `SMARTER-${venueCode}-${serialSuffix}`;
  const organizationName = typeof safeVenue.name === 'string' && safeVenue.name.trim()
    ? safeVenue.name.trim()
    : 'Smarter.Poker Commander';
  const venueLocation = [safeVenue.city, safeVenue.state].filter(Boolean).join(', ');
  const hasVenueRewards = Boolean(
    safeEarned
    && safeEarned.configured === true
    && safeEarned.enabled === true
  );
  const timeBalanceMinutes = Math.round(toSafeNumber(safeMember.time_balance_minutes, 10000000));

  return {
    formatVersion: 1,
    passTypeIdentifier: 'pass.poker.smarter.commander.loyalty',
    serialNumber,
    organizationName,
    description: 'Smarter.Poker Unified Loyalty Pass',
    memberName,
    memberNumber,
    tier: safeTier.tier || 'Bronze',
    combinedScore: Number(safeTier.combinedScore || 0),
    time_balance_minutes: timeBalanceMinutes,
    barcodeValue,
    barcodeFormat: 'PKBarcodeFormatQR',
    venueLocation,
    walletCompatibility: ['Apple Wallet', 'Google Wallet'],
    ...(hasVenueRewards && safeEarned
      ? {
          venueRewardsProgram: String(safeEarned.program_name || 'Earned Venue Rewards').slice(0, 80),
          venueRewardsTier: String(safeEarned.tier_label || safeEarned.tier || 'Standard').slice(0, 40),
          venueRewardsPoints: Math.max(0, Math.round(Number(safeEarned.points) || 0)),
        }
      : {}),
    issuedAt: new Date().toISOString(),
  };
}

async function fetchMemberEarnedRewards(supabase, member) {
  if (!supabase || typeof supabase.rpc !== 'function' || !member?.id || !member?.venue_id) return null;
  try {
    const { data, error } = await supabase.rpc('commander_member_play_rewards', {
      p_venue: Number(member.venue_id),
      p_member: member.id,
    });
    if (error || !data) return null;
    const earned = Array.isArray(data) ? data[0] : data;
    if (!earned || typeof earned !== 'object' || earned.configured !== true || earned.enabled !== true) {
      return null;
    }
    return {
      configured: true,
      enabled: true,
      program_name: earned.program_name || 'Earned Venue Rewards',
      tier: earned.tier || 'Standard',
      tier_label: earned.tier_label || earned.tier || 'Standard',
      tier_color: earned.tier_color || '#1054AE',
      tier_perk: earned.tier_perk || '',
      points: Number(earned.points || 0),
      next_tier_label: earned.next_tier_label || null,
      points_to_next: Number(earned.points_to_next || 0),
    };
  } catch {
    return null;
  }
}

async function resolveAuditActorIds(supabase, staff) {
  let staffId = null;
  let userId = staff?.user_id || staff?.linked_user_id || null;
  if (staff?.id) {
    const { data: staffRow, error: staffErr } = await supabase
      .from('commander_staff')
      .select('id')
      .eq('id', staff.id)
      .maybeSingle();
    if (staffErr) {
      console.warn('[LoyaltySync] Staff lookup warning:', staffErr.message || staffErr);
    }
    if (staffRow?.id) {
      staffId = staffRow.id;
    } else if (!userId) {
      userId = staff.id;
    }
  }
  return {
    staffId,
    userId,
    actorName: staff?.display_name || staff?.name || 'Staff',
  };
}

async function loadMemberLoyaltyContext(supabase, member) {
  const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();

  const queries = [
    supabase
      .from('poker_venues')
      .select('id, name, city, state, timezone')
      .eq('id', member.venue_id)
      .maybeSingle(),
    pagedQuery(() =>
      supabase
        .from('commander_table_sessions')
        .select('id, duration_minutes, started_at, ended_at')
        .eq('member_id', member.id)
        .eq('venue_id', member.venue_id),
    ),
    supabase
      .from('commander_audit_logs')
      .select('id, action, metadata, created_at')
      .eq('venue_id', member.venue_id)
      .eq('target_type', 'member_loyalty')
      .eq('target_id', String(member.id))
      .order('created_at', { ascending: false })
      .limit(20),
  ];

  if (fullName) {
    queries.push(
      pagedQuery(() =>
        supabase
          .from('commander_tournament_entries')
          .select('id, status, commander_tournaments!inner(venue_id)')
          .ilike('player_name', fullName)
          .eq('commander_tournaments.venue_id', member.venue_id)
          .neq('status', 'cancelled'),
      )
    );
  }

  const results = await Promise.all(queries);
  const [venueRes, sessionsRes, auditRes, tournamentsRes] = results;

  if (venueRes.error) {
    console.error('[LoyaltySync] Venue lookup error:', venueRes.error);
    return { error: 'Failed To Load Venue Information' };
  }
  if (sessionsRes.error) {
    console.error('[LoyaltySync] Sessions lookup error:', sessionsRes.error);
    return { error: 'Failed To Load Member Session Hours' };
  }
  if (auditRes.error) {
    console.error('[LoyaltySync] Audit lookup error:', auditRes.error);
    return { error: 'Failed To Load Loyalty Sync History' };
  }
  if (tournamentsRes?.error) {
    console.error('[LoyaltySync] Tournament entries lookup error:', tournamentsRes.error);
    return { error: 'Failed To Load Member Tournament History' };
  }

  const sessions = sessionsRes.data || [];
  let sessionHours = 0;
  for (const s of sessions) {
    const mins = Number(s.duration_minutes);
    if (Number.isFinite(mins) && mins > 0) {
      sessionHours += mins / 60;
    } else if (s.started_at && s.ended_at) {
      const sMs = Date.parse(s.started_at);
      const eMs = Date.parse(s.ended_at);
      if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
        sessionHours += (eMs - sMs) / 3600000;
      }
    }
  }

  const storedHours = toSafeNumber(member.total_hours_played, 1000000);
  const liveHours = Math.round(Math.max(storedHours, sessionHours) * 10) / 10;
  const tournamentsPlayed = Array.isArray(tournamentsRes?.data) ? tournamentsRes.data.length : 0;

  const auditLogs = auditRes.data || [];
  let savedHandle = '';
  let savedOnlinePoints = 0;
  let lastSyncedAt = null;
  let lastPassIssuedAt = null;

  for (const log of auditLogs) {
    const meta = log.metadata && typeof log.metadata === 'object' ? log.metadata : {};
    if (!lastSyncedAt && (log.action === 'loyalty_sync' || meta.online_points !== undefined)) {
      lastSyncedAt = log.created_at || null;
      if (typeof meta.club_arena_handle === 'string') {
        savedHandle = meta.club_arena_handle;
      }
      if (meta.online_points !== undefined) {
        savedOnlinePoints = toSafeNumber(meta.online_points, MAX_ONLINE_POINTS);
      }
    }
    if (!lastPassIssuedAt && log.action === 'wallet_pass_issued') {
      lastPassIssuedAt = log.created_at || null;
      if (!savedHandle && typeof meta.club_arena_handle === 'string') {
        savedHandle = meta.club_arena_handle;
      }
      if (!savedOnlinePoints && meta.online_points !== undefined) {
        savedOnlinePoints = toSafeNumber(meta.online_points, MAX_ONLINE_POINTS);
      }
    }
  }

  return {
    venue: venueRes.data || { id: member.venue_id, name: 'Smarter.Poker Commander', city: '', state: '' },
    liveHours,
    tournamentsPlayed,
    savedHandle,
    savedOnlinePoints,
    lastSyncedAt,
    lastPassIssuedAt,
  };
}

// Auth: STAFF (GET via guardStaff, POST via guardWriteStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const rateLimit = req.method === 'GET' ? LIMITS.read : LIMITS.write;
    if (!applyRateLimit(req, res, rateLimit)) return;

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardWriteStaff(req, res);
    if (!staff) return;
    // Route audit 2026-12-10 (CMD-G): the loyalty card sits on a member's page
    // (owner, manager, dual rate, floor, cashier). Any staff session could
    // read a member's comp balance here and store online points for them.
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Loyalty')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const memberId = String(req.query.memberId || req.query.member_id || '').trim();
      if (!memberId) {
        return res.status(400).json({ success: false, error: 'Member ID Is Required' });
      }

      const { data: member, error: memberErr } = await supabase
        .from('commander_members')
        .select(
          'id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, membership_expires, qr_code, total_hours_played, total_visits, comp_balance, comp_lifetime_earned, comp_lifetime_redeemed, time_balance_minutes, created_at, last_visit'
        )
        .eq('id', memberId)
        .maybeSingle();

      if (memberErr) {
        console.error('[LoyaltySync] Member lookup error:', memberErr);
        return res.status(500).json({ success: false, error: 'Database Error' });
      }
      if (!member) {
        return res.status(404).json({ success: false, error: 'Member Not Found' });
      }
      if (denyCrossVenue(res, staff, member, 'Member')) return;

      const [ctx, earnedRewards] = await Promise.all([
        loadMemberLoyaltyContext(supabase, member),
        fetchMemberEarnedRewards(supabase, member),
      ]);
      if (ctx.error) {
        return res.status(500).json({ success: false, error: ctx.error });
      }

      const tierInfo = computeUnifiedLoyaltyTier({
        liveHours: ctx.liveHours,
        onlinePoints: ctx.savedOnlinePoints,
        tournamentsPlayed: ctx.tournamentsPlayed,
      });
      const walletPass = buildDigitalWalletPass({ member, venue: ctx.venue, tierInfo, earnedRewards });
      const timeBalanceMinutes = Math.round(toSafeNumber(member.time_balance_minutes, 10000000));

      return res.status(200).json({
        success: true,
        data: {
          member_id: member.id,
          member_name: `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Club Member',
          member_number: member.member_number || '',
          membership_status: member.membership_status || 'active',
          comp_balance: Number(member.comp_balance || 0),
          comp_lifetime_earned: Number(member.comp_lifetime_earned || 0),
          time_balance_minutes: timeBalanceMinutes,
          member: {
            id: member.id,
            member_number: member.member_number || '',
            membership_status: member.membership_status || 'active',
            comp_balance: Number(member.comp_balance || 0),
            time_balance_minutes: timeBalanceMinutes,
          },
          club_arena_handle: ctx.savedHandle,
          last_synced_at: ctx.lastSyncedAt,
          last_pass_issued_at: ctx.lastPassIssuedAt,
          venue: ctx.venue,
          tierInfo,
          earnedRewards,
          walletPass,
          wallet_pass: walletPass,
        },
      });
    }

    // POST: sync Club Arena loyalty or issue Digital Wallet Pass
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const memberId = String(body.member_id || body.memberId || '').trim();
    if (!memberId) {
      return res.status(400).json({ success: false, error: 'Member ID Is Required' });
    }

    const action = String(body.action || 'sync').trim().toLowerCase();
    if (!VALID_ACTIONS.has(action)) {
      return res.status(400).json({ success: false, error: 'Invalid Loyalty Action' });
    }

    if (body.online_points !== undefined && body.online_points !== null && body.online_points !== '') {
      const parsedPts = Number(body.online_points);
      if (!Number.isFinite(parsedPts) || parsedPts < 0 || parsedPts > MAX_ONLINE_POINTS) {
        return res.status(400).json({ success: false, error: 'Invalid Online Points Value' });
      }
    }

    const { data: member, error: memberErr } = await supabase
      .from('commander_members')
      .select(
        'id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, membership_expires, qr_code, total_hours_played, total_visits, comp_balance, comp_lifetime_earned, comp_lifetime_redeemed, time_balance_minutes, created_at, last_visit'
      )
      .eq('id', memberId)
      .maybeSingle();

    if (memberErr) {
      console.error('[LoyaltySync] Member lookup error:', memberErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }
    if (denyCrossVenue(res, staff, member, 'Member')) return;

    const [ctx, earnedRewards] = await Promise.all([
      loadMemberLoyaltyContext(supabase, member),
      fetchMemberEarnedRewards(supabase, member),
    ]);
    if (ctx.error) {
      return res.status(500).json({ success: false, error: ctx.error });
    }

    const nextHandle = body.club_arena_handle !== undefined
      ? String(body.club_arena_handle || '').trim().slice(0, 64)
      : ctx.savedHandle;

    const nextOnlinePoints =
      body.online_points !== undefined && body.online_points !== null && body.online_points !== ''
        ? Math.round(toSafeNumber(body.online_points, MAX_ONLINE_POINTS))
        : ctx.savedOnlinePoints;

    const tierInfo = computeUnifiedLoyaltyTier({
      liveHours: ctx.liveHours,
      onlinePoints: nextOnlinePoints,
      tournamentsPlayed: ctx.tournamentsPlayed,
    });
    const walletPass = buildDigitalWalletPass({ member, venue: ctx.venue, tierInfo, earnedRewards });

    const { staffId, userId, actorName } = await resolveAuditActorIds(supabase, staff);
    const auditAction = action === 'issue_wallet_pass' ? 'wallet_pass_issued' : 'loyalty_sync';
    const nowIso = new Date().toISOString();
    const memberFullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Club Member';

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: member.venue_id,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      actor_name: actorName,
      action: auditAction,
      action_category: normalizeAuditCategory('member'),
      target_type: 'member_loyalty',
      target_id: String(member.id),
      target_name: memberFullName,
      status: 'success',
      metadata: {
        category_detail: 'member',
        action,
        club_arena_handle: nextHandle,
        online_points: nextOnlinePoints,
        live_hours: tierInfo.liveHours,
        tournaments_played: tierInfo.tournamentsPlayed,
        unified_tier: tierInfo.tier,
        combined_score: tierInfo.combinedScore,
        wallet_pass_serial: walletPass.serialNumber,
        staff_role: staff?.role || 'staff',
      },
    });

    if (auditErr) {
      console.error('[LoyaltySync] Audit log insert error:', auditErr);
      return res.status(500).json({ success: false, error: 'Failed To Record Loyalty Sync' });
    }

    const timeBalanceMinutes = Math.round(toSafeNumber(member.time_balance_minutes, 10000000));

    return res.status(200).json({
      success: true,
      data: {
        action,
        member_id: member.id,
        member_name: memberFullName,
        member_number: member.member_number || '',
        membership_status: member.membership_status || 'active',
        comp_balance: Number(member.comp_balance || 0),
        comp_lifetime_earned: Number(member.comp_lifetime_earned || 0),
        time_balance_minutes: timeBalanceMinutes,
        member: {
          id: member.id,
          member_number: member.member_number || '',
          membership_status: member.membership_status || 'active',
          comp_balance: Number(member.comp_balance || 0),
          time_balance_minutes: timeBalanceMinutes,
        },
        club_arena_handle: nextHandle,
        last_synced_at: action === 'sync' ? nowIso : ctx.lastSyncedAt,
        last_pass_issued_at: action === 'issue_wallet_pass' ? nowIso : ctx.lastPassIssuedAt,
        venue: ctx.venue,
        tierInfo,
        earnedRewards,
        walletPass,
        wallet_pass: walletPass,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[LoyaltySync] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.error('[pages/api/members/loyalty-sync.js]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
