// @ts-check
/**
 * Comp Inactivity Expiry Policy & Liability Aging API
 * GET  /api/commander/comps/expiry - Read venue expiry policy + liability aging report
 * PUT  /api/commander/comps/expiry - Save comp_expiry_days / comp_expiry_warning_days (Owner/Manager)
 * POST /api/commander/comps/expiry - Explicit staff actions: 'send_warnings' | 'expire_inactive' (Owner/Manager)
 *
 * Manual manager/owner actions only; never runs as a background timer or cron.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyUnless } from '../../../src/lib/commander/promotionRoles';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { runInBatches } from '../../../src/lib/commander/batchAsync';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { logAction } from '../../../src/lib/commander/audit';
import { isWebPushConfigured, sendWebPushToPlayer } from '../../../src/lib/commander/webPushSender';
import {
  evaluateMemberExclusionRecord,
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import {
  loadEffectivePlayerNotificationPrefs,
  isChannelNotificationOptedOut,
  isPushNotificationAllowed,
} from '../../../src/lib/commander/playerNotificationPrefs';
import {
  buildExpiryIdempotencyKey,
  buildWarningWindowKey,
  readCompExpiryPolicy,
  validateCompExpiryPolicy,
} from '../../../src/lib/commander/compExpiry';

function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  return (
    String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
    (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
  );
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('comps/expiry');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function resolveManagerStaff(req, terminalStaff) {
  const rawOverride = req.headers['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff, overrideUsed: false };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Manager Override Session' } };
  }
  if (terminalStaff && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true };
}

const EXPIRY_PAGE_SIZE = 500;
const EXPIRY_MAX_PAGES = 20;

async function readVenueCompExpiryPolicy(supabase, venueId) {
  const { data: settingsRow, error: settingsErr } = await supabase
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (settingsErr) throw settingsErr;
  return readCompExpiryPolicy(settingsRow?.desk_customization);
}

async function loadVenueAgingReport(
  supabase,
  venueId,
  { memberLimit = 100, memberOffset = 0, nowIso = null, policy: preloadedPolicy = null } = {}
) {
  const policy = preloadedPolicy || await readVenueCompExpiryPolicy(supabase, venueId);
  const stamp = nowIso || new Date().toISOString();

  const { data: rpcData, error: rpcErr } = await supabase.rpc('fn_commander_comp_liability_aging', {
    p_venue_id: Number(venueId),
    p_expiry_days: policy.comp_expiry_days,
    p_warning_days: policy.comp_expiry_warning_days,
    p_now: stamp,
    p_member_limit: memberLimit,
    p_member_offset: memberOffset,
  });
  if (rpcErr) throw rpcErr;
  if (!rpcData || typeof rpcData !== 'object') {
    throw new Error('fn_commander_comp_liability_aging returned empty result');
  }

  return {
    ...rpcData,
    policy: rpcData.policy || policy,
    expiring_soon_members: Array.isArray(rpcData.expiring_soon_members) ? rpcData.expiring_soon_members : [],
    eligible_members: Array.isArray(rpcData.eligible_members) ? rpcData.eligible_members : [],
    member_offset: Number.isInteger(Number(rpcData.member_offset)) ? Number(rpcData.member_offset) : memberOffset,
    member_limit: Number.isInteger(Number(rpcData.member_limit)) ? Number(rpcData.member_limit) : memberLimit,
    truncated_expiring_roster: Boolean(rpcData.truncated_expiring_roster),
    truncated_eligible_roster: Boolean(rpcData.truncated_eligible_roster),
    truncated: Boolean(rpcData.truncated || rpcData.truncated_members || rpcData.truncated_logs),
    truncated_members: Boolean(rpcData.truncated_members),
    truncated_logs: Boolean(rpcData.truncated_logs),
  };
}

/**
 * Paginate `fn_commander_comp_liability_aging` across offsets (500/page, bounded
 * at 20 pages = 10,000 members) so rooms with >500 expiring or eligible members
 * never stall. Still fails closed (`truncated: true`) if logs exceed scan cap,
 * if a legacy/unpaginatable truncation flag is returned, or if more rows remain
 * past the 10,000-member safety bound.
 */
async function loadPaginatedAgingRoster(supabase, venueId, rosterKind) {
  const policy = await readVenueCompExpiryPolicy(supabase, venueId);
  const nowIso = new Date().toISOString();
  const collected = [];
  const seenIds = new Set();
  let firstReport = null;

  for (let page = 0; page < EXPIRY_MAX_PAGES; page += 1) {
    const offset = page * EXPIRY_PAGE_SIZE;
    const pageReport = await loadVenueAgingReport(supabase, venueId, {
      memberLimit: EXPIRY_PAGE_SIZE,
      memberOffset: offset,
      nowIso,
      policy,
    });
    if (!firstReport) firstReport = pageReport;

    if (pageReport.truncated_logs) {
      return { ...firstReport, truncated: true };
    }

    const batch = rosterKind === 'expiring_soon'
      ? pageReport.expiring_soon_members
      : pageReport.eligible_members;
    for (const member of batch) {
      if (!member || member.id === undefined || member.id === null) continue;
      const key = String(member.id);
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      collected.push(member);
    }

    const hasMoreThisRoster = rosterKind === 'expiring_soon'
      ? pageReport.truncated_expiring_roster
      : pageReport.truncated_eligible_roster;
    const hasRosterFlags = pageReport.truncated_expiring_roster || pageReport.truncated_eligible_roster;

    if (!hasMoreThisRoster) {
      if (page === 0 && (pageReport.truncated || pageReport.truncated_members) && !hasRosterFlags) {
        return { ...firstReport, truncated: true };
      }
      return {
        ...firstReport,
        [rosterKind === 'expiring_soon' ? 'expiring_soon_members' : 'eligible_members']: collected,
        truncated: false,
      };
    }

    if (batch.length === 0 || page === EXPIRY_MAX_PAGES - 1) {
      return { ...firstReport, truncated: true };
    }
  }

  return { ...firstReport, truncated: true };
}

// Auth: comp.expiry OWNER OR MANAGER (GET/PUT/POST; PUT/POST support PIN override)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (['POST', 'PUT'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'PUT', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const requestedVenueId = req.method === 'GET' ? req.query?.venue_id : (req.body?.venue_id ?? req.query?.venue_id);
    if (requestedVenueId !== undefined && requestedVenueId !== null && requestedVenueId !== '') {
      const reqVenueStr = String(requestedVenueId).trim();
      const reqVenueInt = parseInt(reqVenueStr, 10);
      if (!Number.isInteger(reqVenueInt) || reqVenueInt <= 0 || String(reqVenueInt) !== reqVenueStr) {
        return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
      }
      if (denyCrossVenue(res, staff, { venue_id: reqVenueInt }, 'Venue')) return;
    }
    const venueId = (staff && typeof staff === 'object' && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : requestedVenueId;

    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    const rawVenueStr = String(venueId).trim();
    const venueInt = parseInt(rawVenueStr, 10);
    if (!Number.isInteger(venueInt) || venueInt <= 0 || String(venueInt) !== rawVenueStr) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    const supabase = getSupabase();

    if (req.method === 'GET') {
      if (denyUnless(res, staff, 'comp.expiry')) return;
      const report = await loadVenueAgingReport(supabase, venueInt, { memberLimit: 100 });
      if (report.truncated) {
        return res.status(503).json({
          success: false,
          code: 'EXPIRY_DATA_TRUNCATED',
          error: 'Comp Activity History Exceeds Safe Scan Limit. Unable To Compute Accurate Inactivity Aging.',
        });
      }
      return res.status(200).json({
        success: true,
        data: {
          ...report,
          expiring_soon_members: report.expiring_soon_members.slice(0, 100),
          eligible_members: report.eligible_members.slice(0, 100),
        },
      });
    }

    const resolved = await resolveManagerStaff(req, staff);
    if (resolved.error) {
      return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    }
    const effectiveStaff = resolved.staff;
    if (denyUnless(res, effectiveStaff, 'comp.expiry')) return;

    if (req.method === 'PUT') {
      return handleUpdatePolicy(req, res, supabase, venueInt, effectiveStaff);
    }

    if (req.method === 'POST') {
      const action = String(req.body?.action || '').trim().toLowerCase();
      if (action === 'send_warnings') {
        return handleSendWarnings(req, res, supabase, venueInt, effectiveStaff);
      }
      if (action === 'expire_inactive') {
        return handleExpireInactive(req, res, supabase, venueInt, effectiveStaff, resolved.overrideUsed);
      }
      return res.status(400).json({
        success: false,
        error: 'Unsupported Comp Expiry Action',
      });
    }
  } catch (err) {
    if (String(err?.code || '') === '22023') {
      if (!res.headersSent) {
        return res.status(400).json({ success: false, error: err?.message || 'Invalid Comp Expiry Request' });
      }
      return;
    }
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[comps/expiry] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

async function handleUpdatePolicy(req, res, supabase, venueId, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { data: existingRow, error: readErr } = await supabase
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (readErr) throw readErr;

  const currentPolicy = readCompExpiryPolicy(existingRow?.desk_customization);
  const nextExpiryDays = body.comp_expiry_days !== undefined
    ? Number(body.comp_expiry_days)
    : currentPolicy.comp_expiry_days;
  const nextWarningDays = body.comp_expiry_warning_days !== undefined
    ? Number(body.comp_expiry_warning_days)
    : currentPolicy.comp_expiry_warning_days;

  const validationErr = validateCompExpiryPolicy({
    comp_expiry_days: nextExpiryDays,
    comp_expiry_warning_days: nextWarningDays,
  });
  if (validationErr) {
    return res.status(400).json({ success: false, error: validationErr });
  }

  // Persist both policy fields in a single atomic desk_customization key write
  // so partial failures can never leave warning days out of sync with expiry days.
  const savePolicy = await setDeskKey(supabase, {
    venueId,
    path: ['comp_expiry_policy'],
    value: {
      comp_expiry_days: nextExpiryDays,
      comp_expiry_warning_days: nextWarningDays,
    },
    updatedBy: staff.id || null,
  });
  if (savePolicy.error) {
    console.warn('[comps/expiry] failed saving comp_expiry_policy:', savePolicy.error.message || savePolicy.error);
    return res.status(500).json({ success: false, error: 'Failed To Save Comp Expiry Policy' });
  }

  await logAction({ action: 'update_comp_expiry_policy', category: 'comp' }, {
    venueId,
    staffId: staff.id,
    targetType: 'commander_venue_settings',
    targetId: String(venueId),
    targetName: 'Comp Expiry Policy',
    changes: {
      comp_expiry_days: nextExpiryDays,
      comp_expiry_warning_days: nextWarningDays,
    },
    req,
  }).catch((e) => console.warn('[comps/expiry] audit warning:', e?.message || e));

  const report = await loadVenueAgingReport(supabase, venueId, { memberLimit: 100 });
  if (report.truncated) {
    return res.status(200).json({
      success: true,
      data: {
        policy: {
          comp_expiry_days: nextExpiryDays,
          comp_expiry_warning_days: nextWarningDays,
        },
        policy_saved: true,
        report_truncated: true,
        report: null,
        warning: 'Policy Saved, But Aging Report Exceeded Row Limit',
      },
      message: 'Policy Saved, But Aging Report Exceeded Row Limit',
    });
  }
  return res.status(200).json({
    success: true,
    data: {
      ...report,
      expiring_soon_members: report.expiring_soon_members.slice(0, 100),
      eligible_members: report.eligible_members.slice(0, 100),
    },
    message: nextExpiryDays > 0
      ? `Comp Expiry Policy Updated To ${nextExpiryDays} Days`
      : 'Comp Expiry Disabled (Balances Never Expire)',
  });
}

async function handleSendWarnings(req, res, supabase, venueId, staff) {
  const report = await loadPaginatedAgingRoster(supabase, venueId, 'expiring_soon');
  if (report.truncated) {
    return res.status(503).json({
      success: false,
      code: 'EXPIRY_DATA_TRUNCATED',
      error: 'Comp Activity History Exceeds Safe Scan Limit. Expiry Warnings Aborted To Protect Active Balances.',
    });
  }
  const { comp_expiry_days: expiryDays, comp_expiry_warning_days: warningDays } = report.policy;

  if (expiryDays <= 0) {
    return res.status(400).json({
      success: false,
      error: 'Enable An Inactivity Expiry Policy Before Sending Expiry Warnings',
    });
  }

  const targets = report.expiring_soon_members;
  if (targets.length === 0) {
    return res.status(200).json({
      success: true,
      data: {
        warned_count: 0,
        skipped_already_warned: 0,
        skipped_excluded: 0,
        skipped_opted_out: 0,
        total_eligible_warnings: 0,
        total_warned_amount: 0,
      },
      message: `No Members Are Within ${warningDays} Days Of Comp Expiry`,
    });
  }

  // Fail-closed Responsible Gaming, ban, erasure, and notification opt-out filter:
  // never send comp-expiry solicitations to self-excluded, banned, suspended,
  // lawfully erased, or opted-out players.
  let excludedIdSet;
  try {
    const excludedIds = await getExcludedPlayerIdsForVenue(supabase, venueId);
    excludedIdSet = new Set((excludedIds || []).map(String));
  } catch (exErr) {
    console.error('[comps/expiry] Self-exclusion lookup failed (fail-closed):', exErr?.message || exErr);
    return res.status(503).json({
      success: false,
      code: 'EXCLUSION_CHECK_UNAVAILABLE',
      error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
    });
  }

  const memberComplianceById = new Map();
  const targetMemberIds = Array.from(new Set(targets.map((m) => m.id).filter(Boolean).map(String)));
  const MEMBER_LOOKUP_CHUNK = 200;
  for (let i = 0; i < targetMemberIds.length; i += MEMBER_LOOKUP_CHUNK) {
    const chunk = targetMemberIds.slice(i, i + MEMBER_LOOKUP_CHUNK);
    const { data: memberRows, error: memberErr } = await supabase
      .from('commander_members')
      .select('id, user_id, first_name, last_name, membership_status, notes')
      .eq('venue_id', venueId)
      .in('id', chunk);
    if (memberErr) {
      console.error('[comps/expiry] Member compliance lookup failed (fail-closed):', memberErr.message || memberErr);
      return res.status(503).json({
        success: false,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      });
    }
    for (const row of memberRows || []) {
      if (row?.id) memberComplianceById.set(String(row.id), row);
    }
  }

  const targetUserIds = Array.from(
    new Set(
      targets
        .map((m) => m.user_id || memberComplianceById.get(String(m.id))?.user_id || null)
        .filter(Boolean)
        .map(String)
    )
  );
  const effectivePrefsMap = targetUserIds.length > 0
    ? await loadEffectivePlayerNotificationPrefs(supabase, venueId, targetUserIds)
    : new Map();

  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const windowKey = buildWarningWindowKey(expiryDays, todayKey);
  const cutoffIso = new Date(Date.now() - warningDays * 24 * 60 * 60 * 1000).toISOString();

  // Deduplicate: check warnings already sent in this active warning window
  const recentNotifs = await readAllPages(
    () => supabase
      .from('commander_notifications')
      .select('id, player_id, metadata, created_at')
      .eq('venue_id', venueId)
      .eq('notification_type', 'custom')
      .gte('created_at', cutoffIso),
    { maxRows: 50000 }
  );
  if (recentNotifs.truncated) {
    return res.status(503).json({
      success: false,
      code: 'EXPIRY_DATA_TRUNCATED',
      error: 'Notification History Exceeds Safe Scan Limit. Expiry Warnings Aborted To Avoid Duplicates.',
    });
  }

  const alreadyWarnedMemberIds = new Set();
  for (const n of recentNotifs.rows) {
    const meta = n?.metadata && typeof n.metadata === 'object' ? n.metadata : null;
    if (meta?.subtype === 'comp_expiry_warning' && meta?.member_id) {
      alreadyWarnedMemberIds.add(String(meta.member_id));
    }
  }

  const nowIso = new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const rowsToInsert = [];
  let skippedAlreadyWarned = 0;
  let skippedExcluded = 0;
  let skippedOptedOut = 0;
  let totalWarnedAmount = 0;
  let pushDeliveredCount = 0;
  const webPushReady = isWebPushConfigured();

  for (const m of targets) {
    const complianceRow = memberComplianceById.get(String(m.id)) || null;
    const effectiveUserId = m.user_id || complianceRow?.user_id || null;

    if (
      isLawfullyErasedMember(complianceRow) ||
      excludedIdSet.has(String(m.id)) ||
      (effectiveUserId && excludedIdSet.has(String(effectiveUserId))) ||
      (complianceRow && evaluateMemberExclusionRecord({ member: complianceRow, nowMs }).excluded)
    ) {
      skippedExcluded += 1;
      continue;
    }

    const prefs = effectiveUserId ? (effectivePrefsMap.get(String(effectiveUserId)) || null) : null;
    if (isChannelNotificationOptedOut(prefs, 'in_app', 'promotion')) {
      skippedOptedOut += 1;
      continue;
    }

    if (alreadyWarnedMemberIds.has(String(m.id))) {
      skippedAlreadyWarned += 1;
      continue;
    }
    const daysLeft = m.days_until_expiry ?? warningDays;
    const msgText = `Your $${m.comp_balance.toFixed(2)} Comp Balance Will Expire In ${daysLeft} Day${daysLeft === 1 ? '' : 's'} Due To Inactivity. Visit The Club To Keep Or Redeem Your Comps.`;
    let webPushSent = 0;
    const pushAllowed = isPushNotificationAllowed(prefs) && !isChannelNotificationOptedOut(prefs, 'push', 'promotion');
    if (webPushReady && effectiveUserId && pushAllowed) {
      try {
        const wp = await sendWebPushToPlayer(supabase, {
          venueId: Number(venueId),
          playerId: effectiveUserId,
          payload: {
            title: 'Comp Balance Expiring Soon',
            body: msgText,
            tag: `comp-expiry-${venueId}-${m.id}-${windowKey}`,
            data: { type: 'comp_expiry_warning', member_id: m.id },
          },
        });
        webPushSent = Number(wp?.sent) || 0;
        if (webPushSent > 0) pushDeliveredCount += 1;
      } catch (wpErr) {
        console.warn('[comps/expiry] web push warning failed:', wpErr?.message || wpErr);
      }
    }
    // Always record the durable in-app notification row honestly (channel: 'in_app');
    // actual web push delivery count is tracked in metadata.web_push_sent.
    rowsToInsert.push({
      venue_id: Number(venueId),
      player_id: effectiveUserId || null,
      notification_type: 'custom',
      channel: 'in_app',
      status: 'sent',
      title: 'Comp Balance Expiring Soon',
      message: msgText,
      sent_at: nowIso,
      created_at: nowIso,
      metadata: {
        subtype: 'comp_expiry_warning',
        member_id: m.id,
        member_name: m.member_name,
        member_email: m.email || null,
        member_phone: m.phone || null,
        comp_balance: m.comp_balance,
        days_until_expiry: daysLeft,
        warning_window_key: windowKey,
        web_push_sent: webPushSent,
        triggered_by_staff_id: staff.id || null,
      },
    });
    totalWarnedAmount += m.comp_balance;
  }

  // Insert in chunks of 200 to stay well under PostgREST payload ceilings
  const CHUNK_SIZE = 200;
  for (let i = 0; i < rowsToInsert.length; i += CHUNK_SIZE) {
    const chunk = rowsToInsert.slice(i, i + CHUNK_SIZE);
    const { error: insErr } = await supabase
      .from('commander_notifications')
      .insert(chunk);
    if (insErr) throw insErr;
  }

  totalWarnedAmount = Math.round(totalWarnedAmount * 100) / 100;

  await logAction({ action: 'send_comp_expiry_warnings', category: 'comp' }, {
    venueId,
    staffId: staff.id,
    targetType: 'commander_notifications',
    targetId: windowKey,
    targetName: 'Comp Expiry Warnings',
    metadata: {
      warned_count: rowsToInsert.length,
      push_delivered_count: pushDeliveredCount,
      skipped_already_warned: skippedAlreadyWarned,
      skipped_excluded: skippedExcluded,
      skipped_opted_out: skippedOptedOut,
      total_warned_amount: totalWarnedAmount,
      warning_days: warningDays,
      expiry_days: expiryDays,
    },
    req,
  }).catch((e) => console.warn('[comps/expiry] audit warning:', e?.message || e));

  return res.status(200).json({
    success: true,
    data: {
      warned_count: rowsToInsert.length,
      push_delivered_count: pushDeliveredCount,
      skipped_already_warned: skippedAlreadyWarned,
      skipped_excluded: skippedExcluded,
      skipped_opted_out: skippedOptedOut,
      total_eligible_warnings: targets.length,
      total_warned_amount: totalWarnedAmount,
      warning_window_key: windowKey,
    },
    message: rowsToInsert.length > 0
      ? `Sent ${rowsToInsert.length} Expiry Warning${rowsToInsert.length === 1 ? '' : 's'}${skippedAlreadyWarned > 0 ? ` (${skippedAlreadyWarned} Already Warned)` : ''}`
      : skippedAlreadyWarned > 0
        ? `All ${skippedAlreadyWarned} Eligible Member${skippedAlreadyWarned === 1 ? '' : 's'} Were Already Warned In This Window`
        : 'No Eligible Non-Excluded Members To Warn',
  });
}

async function handleExpireInactive(req, res, supabase, venueId, staff, overrideUsed) {
  const report = await loadPaginatedAgingRoster(supabase, venueId, 'eligible');
  if (report.truncated) {
    return res.status(503).json({
      success: false,
      code: 'EXPIRY_DATA_TRUNCATED',
      error: 'Comp Activity History Exceeds Safe Scan Limit. Expiry Aborted To Protect Active Balances.',
    });
  }
  const { comp_expiry_days: expiryDays } = report.policy;

  if (expiryDays <= 0) {
    return res.status(400).json({
      success: false,
      error: 'Enable An Inactivity Expiry Policy Before Expiring Inactive Comps',
    });
  }

  const eligible = report.eligible_members;
  if (eligible.length === 0) {
    return res.status(200).json({
      success: true,
      data: {
        expired_count: 0,
        replayed_count: 0,
        failed_count: 0,
        total_expired_amount: 0,
      },
      message: 'No Inactive Comp Balances Are Eligible For Expiry',
    });
  }

  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const authorizerName = staff.display_name || 'Manager';

  let expiredCount = 0;
  let replayedCount = 0;
  let failedCount = 0;
  let totalExpiredAmount = 0;
  const failedErrors = [];

  const outcomes = await runInBatches(eligible, 10, async (member) => {
    const balance = Math.round(Number(member.comp_balance) * 100) / 100;
    if (!(balance > 0)) return { status: 'skipped', balance: 0 };
    const idemKey = buildExpiryIdempotencyKey(venueId, member.id, todayKey);
    const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_txn_award_comp', {
      p_member_id: member.id,
      p_venue_id: venueId,
      p_log_amount: -balance,
      p_comp_delta: -balance,
      p_time_delta: 0,
      p_earned_delta: 0,
      p_redeemed_delta: 0,
      p_type: 'expired',
      p_reason: `Inactivity Comp Expiry (${member.inactive_days} Days Inactive)`,
      p_authorized_by: authorizerName,
      p_authorized_pin: Boolean(overrideUsed),
      p_processed_by: staff.id || null,
      p_comp_category: 'other',
      p_notes: `Policy: ${expiryDays} Days | Window: ${todayKey}`,
      p_idempotency_key: idemKey,
    });

    if (rpcErr) {
      const errMsg = rpcErr.message || String(rpcErr);
      console.warn('[comps/expiry] expire RPC failed for member:', member.id, errMsg);
      return { status: 'failed', balance: 0, memberId: member.id, error: errMsg };
    }
    if (rpcData?.replayed === true) {
      return { status: 'replayed', balance: 0 };
    }
    return { status: 'expired', balance };
  });

  for (const outcome of outcomes) {
    if (outcome.status === 'failed') {
      failedCount += 1;
      if (failedErrors.length < 10) {
        failedErrors.push({ member_id: outcome.memberId, error: outcome.error || 'Expiry Failed' });
      }
    } else if (outcome.status === 'replayed') {
      replayedCount += 1;
    } else if (outcome.status === 'expired') {
      expiredCount += 1;
      totalExpiredAmount += outcome.balance;
    }
  }

  totalExpiredAmount = Math.round(totalExpiredAmount * 100) / 100;

  await logAction({ action: 'expire_inactive_comps', category: 'comp' }, {
    venueId,
    staffId: staff.id,
    targetType: 'commander_member_comp_log',
    targetId: `comp-expiry:${venueId}:${todayKey}`,
    targetName: 'Inactive Comp Expiry',
    metadata: {
      expiry_days: expiryDays,
      expired_count: expiredCount,
      replayed_count: replayedCount,
      failed_count: failedCount,
      total_expired_amount: totalExpiredAmount,
      business_date: todayKey,
    },
    req,
  }).catch((e) => console.warn('[comps/expiry] audit warning:', e?.message || e));

  if (expiredCount === 0 && failedCount > 0) {
    return res.status(500).json({
      success: false,
      code: 'COMP_EXPIRY_FAILED',
      error: `Failed To Expire ${failedCount} Inactive Comp Balance${failedCount === 1 ? '' : 's'}`,
      data: {
        expired_count: expiredCount,
        replayed_count: replayedCount,
        failed_count: failedCount,
        total_expired_amount: totalExpiredAmount,
        business_date: todayKey,
        errors: failedErrors,
      },
    });
  }

  return res.status(200).json({
    success: true,
    data: {
      expired_count: expiredCount,
      replayed_count: replayedCount,
      failed_count: failedCount,
      total_expired_amount: totalExpiredAmount,
      business_date: todayKey,
      ...(failedErrors.length > 0 ? { errors: failedErrors } : {}),
    },
    message: expiredCount > 0
      ? `Expired $${totalExpiredAmount.toFixed(2)} Across ${expiredCount} Inactive Member${expiredCount === 1 ? '' : 's'}${failedCount > 0 ? ` (${failedCount} Failed)` : ''}`
      : 'All Eligible Inactive Balances Were Already Expired Today',
  });
}
