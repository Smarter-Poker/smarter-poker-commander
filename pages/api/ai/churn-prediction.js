/**
 * Player Churn Prediction API
 * GET /api/commander/ai/churn-prediction - Get churn risk scores for venue players
 *
 * Analyzes player visit patterns (both app player sessions AND card-scanned club member
 * table sessions) to predict who may not return:
 * - Visit frequency decline
 * - Session duration changes (most recent session vs personal average)
 * - Time since last visit vs personal baseline gap
 * - Enriches contact info (member_id, phone, email) and last outreach/snooze timestamps
 *
 * Requires staff authentication + strict venue ownership.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  evaluateMemberExclusionRecord,
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';
import { isActiveVoluntaryLimit } from '../../../src/lib/commander/rgSuppression';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CSV_FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;

export function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const raw = String(val);
  const safe = CSV_FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r') || safe !== raw) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function isDisqualifiedMemberRow(member, nowMs) {
  if (!member || typeof member !== 'object') return false;
  if (isLawfullyErasedMember(member)) return true;
  const verdict = evaluateMemberExclusionRecord({ member, nowMs });
  return Boolean(verdict.excluded);
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('ai/churn-prediction');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * How far back a player's history is read. It was 90 days until 2026-12-11,
 * which hid exactly the players this screen exists for: a regular whose last
 * visit was four months ago had no session inside the window, so the room
 * read "No Player Data To Analyze" while its roster showed members with 190
 * visits. The frequency comparison below still uses the last 90 days only.
 */
export const CHURN_HISTORY_DAYS = 365;
const SESSION_PAGE = 1000;
const SESSION_CAP = 20000;

/** Reads every row of a newest-first query in pages; one request is capped by the API's row limit. */
async function readAllRows(build) {
  const rows = [];
  for (let from = 0; from < SESSION_CAP; from += SESSION_PAGE) {
    const { data, error } = await build().range(from, from + SESSION_PAGE - 1);
    if (error) return { data: null, error };
    const page = Array.isArray(data) ? data : [];
    rows.push(...page);
    if (page.length < SESSION_PAGE) break;
  }
  return { data: rows, error: null };
}

/**
 * Pure risk scoring engine for a single player's session history.
 * Does NOT mutate `playerSessions` in place and always evaluates Factor 4
 * against the MOST RECENT (last) session, never the oldest session.
 */
export function computePlayerChurnRisk(playerSessions, now = new Date()) {
  if (!Array.isArray(playerSessions) || playerSessions.length < 2) return null;

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const thirtyDaysAgoMs = nowMs - 30 * 86400000;
  const sixtyDaysAgoMs = nowMs - 60 * 86400000;
  const ninetyDaysAgoMs = nowMs - 90 * 86400000;

  // Non-mutating ascending chronological copy: oldest -> newest
  const sortedSessions = [...playerSessions]
    .filter(s => s && s.check_in_at && Number.isFinite(new Date(s.check_in_at).getTime()))
    .sort((a, b) => new Date(a.check_in_at).getTime() - new Date(b.check_in_at).getTime());

  const totalSessions = sortedSessions.length;
  if (totalSessions < 2) return null;

  let last30 = 0;
  let prev30 = 0;
  let prev60 = 0;
  let older = 0;
  for (const s of sortedSessions) {
    const ts = new Date(s.check_in_at).getTime();
    if (ts >= thirtyDaysAgoMs) last30++;
    else if (ts >= sixtyDaysAgoMs) prev30++;
    else if (ts >= ninetyDaysAgoMs) prev60++;
    // Older history sets the player's normal gap; it is not part of the
    // 30-day frequency comparison, or a steady regular reads as declining.
    else older++;
  }

  // Most recent (LAST) visit is the final element of ascending sortedSessions
  const latestSession = sortedSessions[sortedSessions.length - 1];
  const lastVisitMs = new Date(latestSession.check_in_at).getTime();
  const daysSinceVisit = Math.max(0, Math.floor((nowMs - lastVisitMs) / 86400000));

  // Average session gap (days between consecutive visits)
  let totalGap = 0;
  let gapCount = 0;
  for (let i = 1; i < sortedSessions.length; i++) {
    const gap = (new Date(sortedSessions[i].check_in_at).getTime() - new Date(sortedSessions[i - 1].check_in_at).getTime()) / 86400000;
    totalGap += Math.max(0, gap);
    gapCount++;
  }
  const avgGapDays = gapCount > 0 ? totalGap / gapCount : 14;

  // Average session duration
  const avgDuration = sortedSessions.reduce((sum, x) => sum + (Number(x.total_time_minutes) || 0), 0) / totalSessions;

  let riskScore = 0;
  const factors = [];

  // Factor 1: Days since last visit vs average gap (0-35 points)
  const gapRatio = daysSinceVisit / Math.max(avgGapDays, 1);
  if (gapRatio > 3) {
    riskScore += 35;
    factors.push('Overdue By 3x Normal Gap');
  } else if (gapRatio > 2) {
    riskScore += 25;
    factors.push('Overdue By 2x Normal Gap');
  } else if (gapRatio > 1.5) {
    riskScore += 15;
    factors.push('Past Normal Visit Window');
  }

  // Factor 2: Visit frequency decline (0-30 points)
  const prevAvg = (prev30 + prev60) / 2;
  if (prevAvg > 0 && last30 < prevAvg * 0.5) {
    riskScore += 30;
    factors.push('Visits Dropped Over 50%');
  } else if (prevAvg > 0 && last30 < prevAvg * 0.75) {
    riskScore += 15;
    factors.push('Visit Frequency Declining');
  } else if (last30 + prev30 + prev60 === 0 && older > 0) {
    // Nothing at all in 90 days is the full drop, not "no comparison".
    riskScore += 30;
    factors.push('No Visits In 90 Days');
  }

  // Factor 3: Zero visits in last 30 days (0-20 points)
  if (last30 === 0 && (prev30 > 0 || prev60 > 0 || older > 0)) {
    riskScore += 20;
    factors.push('No Visits In 30 Days');
  }

  // Factor 4: Short LAST (most recent) session vs average (0-15 points)
  const lastDuration = Number(latestSession.total_time_minutes) || 0;
  if (lastDuration > 0 && avgDuration > 0 && lastDuration < avgDuration * 0.5) {
    riskScore += 15;
    factors.push('Last Session Unusually Short');
  }

  riskScore = Math.min(riskScore, 100);

  let risk = 'low';
  if (riskScore >= 70) risk = 'high';
  else if (riskScore >= 40) risk = 'medium';

  return {
    risk_score: riskScore,
    risk,
    days_since_visit: daysSinceVisit,
    avg_gap_days: Math.round(avgGapDays),
    visits_last_30: last30,
    visits_prev_30: prev30,
    total_sessions_90d: last30 + prev30 + prev60,
    total_sessions: totalSessions,
    history_days: CHURN_HISTORY_DAYS,
    avg_session_minutes: Math.round(avgDuration),
    last_session_minutes: Math.round(lastDuration),
    last_visit_at: latestSession.check_in_at,
    factors,
  };
}

// Auth: STAFF - requires valid staff session + strict venue scope
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.ai)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // Churn Prediction is an owner/manager screen (wave-2 QA D-4).
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Churn Prediction')) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { venue_id, limit = 50 } = req.query;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);

    try {
      const sb = getSupabase();
      const now = new Date();
      const ninetyDaysAgo = new Date(now.getTime() - 90 * 86400000).toISOString();
      const historyStart = new Date(now.getTime() - CHURN_HISTORY_DAYS * 86400000).toISOString();

      // Fail-closed Responsible Gaming self-exclusion & voluntary limit suppression
      let excludedIdSet;
      try {
        const excludedIds = await getExcludedPlayerIdsForVenue(sb, venue_id, now.getTime());
        excludedIdSet = new Set((excludedIds || []).map(String));
      } catch (exclErr) {
        console.error('[ai/churn-prediction] self-exclusion registry unavailable:', exclErr?.message || exclErr);
        return res.status(503).json({
          success: false,
          error: {
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          },
        });
      }

      // Fetch BOTH app player sessions AND card-scanned club member table sessions + voluntary RG limits
      const [playerSessionsRes, tableSessionsRes, membersRes, outreachRes, limitsRes] = await Promise.all([
        readAllRows(() => sb.from('commander_player_sessions')
          .select('player_id, check_in_at, total_time_minutes, total_buyin')
          .eq('venue_id', venue_id)
          .gte('check_in_at', historyStart)
          .order('check_in_at', { ascending: false })),
        readAllRows(() => sb.from('commander_table_sessions')
          .select('member_id, player_name, started_at, ended_at, time_allocated_minutes, time_added_minutes')
          .eq('venue_id', venue_id)
          .gte('started_at', historyStart)
          .order('started_at', { ascending: false })),
        readAllRows(() => sb.from('commander_members')
          .select('id, user_id, first_name, last_name, phone, email, membership_tier, membership_status, notes')
          .eq('venue_id', venue_id)
          .order('id', { ascending: true })),
        sb.from('commander_activity_log')
          .select('member_id, event_type, created_at, metadata')
          .eq('venue_id', venue_id)
          .in('event_type', ['win_back_outreach', 'churn_snoozed'])
          .gte('created_at', ninetyDaysAgo)
          .order('created_at', { ascending: false })
          .limit(1000),
        readAllRows(() => sb.from('commander_spending_limits')
          .select('player_id, member_id, enabled, cooling_off_enabled, daily_limit, weekly_limit, monthly_limit, session_limit, loss_limit, time_limit_hours')
          .eq('enabled', true)
          .order('player_id', { ascending: true })),
      ]);

      if (playerSessionsRes.error) throw playerSessionsRes.error;
      if (tableSessionsRes.error) throw tableSessionsRes.error;
      if (membersRes.error) throw membersRes.error;
      if (outreachRes.error) throw outreachRes.error;

      const voluntaryLimitIds = new Set();
      if (!limitsRes.error && Array.isArray(limitsRes.data)) {
        for (const lr of limitsRes.data) {
          if (isActiveVoluntaryLimit(lr)) {
            if (lr.player_id) voluntaryLimitIds.add(String(lr.player_id));
            if (lr.member_id) voluntaryLimitIds.add(String(lr.member_id));
          }
        }
      }

      const playerSessions = Array.isArray(playerSessionsRes.data) ? playerSessionsRes.data : [];
      const tableSessions = Array.isArray(tableSessionsRes?.data) ? tableSessionsRes.data : [];
      const members = Array.isArray(membersRes?.data) ? membersRes.data : [];
      const outreachLogs = Array.isArray(outreachRes?.data) ? outreachRes.data : [];

      const nowMs = now.getTime();
      // Index members by member_id AND by linked user_id, recording disqualified IDs
      const memberById = new Map();
      const memberByUserId = new Map();
      for (const m of members) {
        if (m.id) memberById.set(String(m.id), m);
        if (m.user_id) memberByUserId.set(String(m.user_id), m);
        if (isDisqualifiedMemberRow(m, nowMs)) {
          if (m.id) excludedIdSet.add(String(m.id));
          if (m.user_id) excludedIdSet.add(String(m.user_id));
        }
      }

      // Index outreach / snooze logs by player_id or member_id
      const outreachByKey = new Map();
      for (const log of outreachLogs) {
        const keys = [
          log.member_id ? `m:${log.member_id}` : null,
          log.metadata?.player_id ? `p:${log.metadata.player_id}` : null,
        ].filter(Boolean);
        for (const k of keys) {
          if (!outreachByKey.has(k)) {
            outreachByKey.set(k, {
              type: log.event_type,
              at: log.created_at,
              snoozed_until: log.metadata?.snoozed_until || null,
            });
          }
        }
      }

      // Group sessions per canonical person key (`p:<user_id>` when linked, else `m:<member_id>`)
      const entityMap = new Map();
      const ensureEntity = (key, seed = {}) => {
        if (!entityMap.has(key)) {
          entityMap.set(key, {
            key,
            player_id: seed.player_id || null,
            member_id: seed.member_id || null,
            fallback_name: seed.fallback_name || null,
            sessions: [],
          });
        }
        const entry = entityMap.get(key);
        if (!entry.player_id && seed.player_id) entry.player_id = seed.player_id;
        if (!entry.member_id && seed.member_id) entry.member_id = seed.member_id;
        if (!entry.fallback_name && seed.fallback_name) entry.fallback_name = seed.fallback_name;
        return entry;
      };

      for (const s of playerSessions) {
        if (!s.player_id) continue;
        const linkedMember = memberByUserId.get(String(s.player_id));
        const entry = ensureEntity(`p:${s.player_id}`, {
          player_id: s.player_id,
          member_id: linkedMember?.id || null,
        });
        entry.sessions.push({
          check_in_at: s.check_in_at,
          total_time_minutes: Number(s.total_time_minutes) || 0,
        });
      }

      for (const ts of tableSessions) {
        if (!ts.member_id || !ts.started_at) continue;
        const member = memberById.get(String(ts.member_id));
        const key = member?.user_id ? `p:${member.user_id}` : `m:${ts.member_id}`;
        const entry = ensureEntity(key, {
          player_id: member?.user_id || null,
          member_id: ts.member_id,
          fallback_name: ts.player_name || null,
        });
        let mins = 0;
        if (ts.ended_at) {
          const diff = (new Date(ts.ended_at).getTime() - new Date(ts.started_at).getTime()) / 60000;
          if (Number.isFinite(diff) && diff > 0) mins = Math.round(diff);
        }
        if (mins <= 0) {
          mins = (Number(ts.time_allocated_minutes) || 0) + (Number(ts.time_added_minutes) || 0);
        }
        entry.sessions.push({
          check_in_at: ts.started_at,
          total_time_minutes: mins,
        });
      }

      // Batch fetch ALL profile names/contacts in chunks of 200 (strictly valid linked UUIDs only — never null/non-UUID walk-ins!)
      const allPlayerIds = [...new Set(
        [...entityMap.values()]
          .map(e => (e.player_id && UUID_RE.test(String(e.player_id)) ? String(e.player_id) : ''))
          .filter(Boolean)
      )];
      const profileMap = new Map();
      for (let i = 0; i < allPlayerIds.length; i += 200) {
        const chunk = allPlayerIds.slice(i, i + 200);
        const { data: profiles, error: profilesErr } = await sb
          .from('profiles')
          .select('id, display_name, full_name, phone, email')
          .in('id', chunk);
        if (profilesErr) {
          console.error('[ai/churn-prediction] profiles enrichment error:', profilesErr.message || profilesErr);
        }
        for (const p of profiles || []) {
          profileMap.set(String(p.id), p);
        }
      }

      const predictions = [];
      for (const entity of entityMap.values()) {
        if (entity.player_id && (excludedIdSet.has(String(entity.player_id)) || voluntaryLimitIds.has(String(entity.player_id)))) {
          continue;
        }
        if (entity.member_id && (excludedIdSet.has(String(entity.member_id)) || voluntaryLimitIds.has(String(entity.member_id)))) {
          continue;
        }
        const member = entity.member_id
          ? memberById.get(String(entity.member_id))
          : (entity.player_id ? memberByUserId.get(String(entity.player_id)) : null);
        if (member && (
          isDisqualifiedMemberRow(member, nowMs)
          || (member.id && (excludedIdSet.has(String(member.id)) || voluntaryLimitIds.has(String(member.id))))
          || (member.user_id && (excludedIdSet.has(String(member.user_id)) || voluntaryLimitIds.has(String(member.user_id))))
        )) {
          continue;
        }

        const scored = computePlayerChurnRisk(entity.sessions, now);
        if (!scored) continue;

        const validLinkedProfileId = entity.player_id && UUID_RE.test(String(entity.player_id))
          ? String(entity.player_id)
          : null;
        const profile = validLinkedProfileId ? profileMap.get(validLinkedProfileId) : null;
        const memberFullName = member
          ? [member.first_name, member.last_name].filter(Boolean).join(' ').trim()
          : '';
        const playerName =
          profile?.display_name ||
          profile?.full_name ||
          memberFullName ||
          entity.fallback_name ||
          'Guest Player';

        const outreach =
          (entity.member_id && outreachByKey.get(`m:${entity.member_id}`)) ||
          (validLinkedProfileId && outreachByKey.get(`p:${validLinkedProfileId}`)) ||
          null;

        predictions.push({
          player_id: validLinkedProfileId || `member:${entity.member_id}`,
          profile_id: profile ? validLinkedProfileId : null,
          member_id: entity.member_id || member?.id || null,
          player_name: playerName,
          phone: member?.phone || profile?.phone || null,
          email: member?.email || profile?.email || null,
          membership_tier: member?.membership_tier || null,
          last_outreach_at: outreach?.type === 'win_back_outreach' ? outreach.at : null,
          snoozed_at: outreach?.type === 'churn_snoozed' ? outreach.at : null,
          outreach_status: outreach
            ? (outreach.type === 'churn_snoozed' ? 'snoozed' : 'contacted')
            : null,
          ...scored,
        });
      }

      predictions.sort((a, b) => b.risk_score - a.risk_score || b.days_since_visit - a.days_since_visit);

      const slicedPredictions = predictions.slice(0, parsedLimit);

      if (String(req.query?.format || '').toLowerCase() === 'csv') {
        const header = [
          'Player ID', 'Member ID', 'Player Name', 'Phone', 'Email', 'Tier',
          'Risk', 'Risk Score', 'Days Since Visit', 'Avg Gap Days', 'Total Sessions', 'Factors',
        ];
        const csvLines = [
          header.map(escapeCsvCell).join(','),
          ...slicedPredictions.map((p) => [
            p.player_id || '',
            p.member_id || '',
            p.player_name || '',
            p.phone || '',
            p.email || '',
            p.membership_tier || '',
            p.risk || '',
            p.risk_score ?? 0,
            p.days_since_visit ?? 0,
            p.avg_gap_days ?? 0,
            p.total_sessions ?? 0,
            Array.isArray(p.factors) ? p.factors.join('; ') : '',
          ].map(escapeCsvCell).join(',')),
        ];
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `attachment; filename="churn_predictions_${venue_id}.csv"`);
        return res.status(200).send(csvLines.join('\n'));
      }

      const summary = {
        total_players_analyzed: predictions.length,
        high_risk: predictions.filter(p => p.risk === 'high').length,
        medium_risk: predictions.filter(p => p.risk === 'medium').length,
        low_risk: predictions.filter(p => p.risk === 'low').length,
        avg_risk_score: predictions.length > 0
          ? Math.round(predictions.reduce((s, p) => s + p.risk_score, 0) / predictions.length)
          : 0,
      };

      return res.status(200).json({
        success: true,
        data: {
          predictions: slicedPredictions,
          summary,
          history_days: CHURN_HISTORY_DAYS,
          generated_at: now.toISOString(),
        },
      });
    } catch (error) {
      console.warn('Churn prediction error:', error);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Compute Churn Predictions' } });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
