/**
 * Room-Wide TV Takeover, Sticky Emergency Notice & Fleet Reload API
 * GET    /api/commander/displays/takeover?venue_id=...
 * POST   /api/commander/displays/takeover (trigger, clear, reload_all, reset_all_tvs, or priority: 'emergency')
 * DELETE /api/commander/displays/takeover?venue_id=...&emergency=1
 *
 * Persists active room-wide TV takeover banner, sticky 24h emergency notice,
 * remote fleet reload nonce, and display slides inside
 * commander_venue_settings.desk_customization + commander_display_takeovers.
 * Logs every trigger, clear, and remote reload to commander_activity_log.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager, guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  readDedicatedRows,
  insertDedicatedRow,
  updateDedicatedRow,
  toVenueIdInt,
} from '../../../src/lib/commander/dedicatedLedgerAdapter';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DEFAULT_REWARD_RULES, getActiveRewardTierFields } from '../../../src/lib/commander/venueRewards';
import { normalizeSdColor } from '../../../src/lib/commander/sdPalette';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { isTvDevice, standardFor } from '../../../src/lib/commander/tvSchedule';
import { normalizeTvZone, matchesTvZone } from '../../../src/lib/commander/tvZones';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';
import { runInBatches } from '../../../src/lib/commander/batchAsync';
import { normalizeTvAutomation } from '../../../src/lib/commander/tvAutoTakeover';
import { isValidCustomPaClipUrl } from '../../../src/lib/commander/announcementVoices';
import { isStaleWrite } from '../../../src/lib/commander/dbErrors';
import { validateSponsorLogoHttpsUrl } from '../../../src/lib/commander/corporateCharityMode';

const PA_CALLOUT_TTL_SECONDS = 60;
const MAX_SNAPSHOT_DEVICES = 100;
const VALID_PA_VOICES = ['gideon', 'helena', 'fraser', 'mateo'];
const VALID_PA_PRIORITIES = ['emergency', 'critical', 'normal'];

const VALID_KINDS = ['high_hand', 'bbj', 'break', 'announcement'];
const VALID_EMERGENCY_CATEGORIES = ['weather', 'evacuation', 'security', 'power', 'general'];
const VALID_BILINGUAL_MODES = ['off', 'rotate', 'dual'];
const MIN_DURATION_SECONDS = 5;
const MAX_DURATION_SECONDS = 120;
const DEFAULT_DURATION_SECONDS = 15;
const EMERGENCY_TTL_SECONDS = 24 * 60 * 60;

const KIND_LABELS = {
  high_hand: 'High Hand Winner',
  bbj: 'Bad Beat Jackpot',
  break: 'Tournament Break',
  announcement: 'Room Announcement',
};

const KIND_TO_PRIORITY = {
  bbj: 'urgent',
  high_hand: 'high',
  break: 'medium',
  announcement: 'normal',
};

const PRIORITY_TO_KIND = {
  urgent: 'bbj',
  high: 'high_hand',
  medium: 'break',
  normal: 'announcement',
};

function resolveActiveTakeover(dedicatedRead, rawTakeover, prevReloadNonce) {
  if (dedicatedRead?.available && dedicatedRead.rows.length > 0) {
    const nonEmergencyRows = dedicatedRead.rows.filter(
      (r) => String(r?.priority || '').toLowerCase() !== 'emergency'
    );
    if (nonEmergencyRows.length === 0) {
      return getUnexpiredTakeover(rawTakeover);
    }
    const latest = nonEmergencyRows[0];
    const expiresMs = latest?.expires_at ? new Date(latest.expires_at).getTime() : NaN;
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      if (rawTakeover?.id && String(rawTakeover.id) === String(latest.id)) {
        return null;
      }
      return getUnexpiredTakeover(rawTakeover);
    }

    const sameMirror =
      rawTakeover && String(rawTakeover.id) === String(latest.id) ? rawTakeover : null;
    const createdMs = latest.created_at ? new Date(latest.created_at).getTime() : NaN;
    const computedDuration = Number.isFinite(createdMs)
      ? Math.max(1, Math.round((expiresMs - createdMs) / 1000))
      : DEFAULT_DURATION_SECONDS;

    return {
      id: String(latest.id),
      kind:
        sameMirror && VALID_KINDS.includes(sameMirror.kind)
          ? sameMirror.kind
          : PRIORITY_TO_KIND[latest.priority] || 'announcement',
      headline: latest.title || sameMirror?.headline || '',
      subtext: sameMirror ? sameMirror.subtext || '' : latest.message || '',
      amount:
        sameMirror?.amount !== undefined && sameMirror?.amount !== null
          ? String(sameMirror.amount)
          : '',
      duration_seconds: Number(sameMirror?.duration_seconds) || computedDuration,
      expires_at: latest.expires_at,
      triggered_at: latest.created_at || sameMirror?.triggered_at || null,
      target_zone: sameMirror?.target_zone || null,
      reload_nonce: prevReloadNonce,
    };
  }

  return getUnexpiredTakeover(rawTakeover);
}

function getUnexpiredEmergency(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!raw.id || !raw.expires_at) return null;
  const expiresMs = new Date(raw.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) return null;
  const headline = typeof raw.headline === 'string'
    ? raw.headline
    : (typeof raw.title === 'string' ? raw.title : '');
  const message = typeof raw.message === 'string'
    ? raw.message
    : (typeof raw.subtext === 'string' ? raw.subtext : '');
  return {
    id: String(raw.id),
    priority: 'emergency',
    kind: 'emergency',
    sticky: true,
    persist_until_cleared: true,
    headline,
    title: headline,
    message,
    subtext: message,
    category: VALID_EMERGENCY_CATEGORIES.includes(String(raw.category || '').toLowerCase())
      ? String(raw.category).toLowerCase()
      : 'general',
    venue_name: typeof raw.venue_name === 'string' ? raw.venue_name : '',
    duration_seconds: Number(raw.duration_seconds) || EMERGENCY_TTL_SECONDS,
    expires_at: raw.expires_at,
    triggered_at: raw.triggered_at || raw.created_at || null,
    created_by: typeof raw.created_by === 'string' ? raw.created_by : '',
  };
}

function resolveActiveEmergency(dedicatedRead, rawEmergency) {
  if (dedicatedRead?.available && dedicatedRead.rows.length > 0) {
    const emergencyRow = dedicatedRead.rows.find(
      (r) => String(r?.priority || '').toLowerCase() === 'emergency'
    );
    if (emergencyRow) {
      const expiresMs = emergencyRow.expires_at ? new Date(emergencyRow.expires_at).getTime() : NaN;
      if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
        if (rawEmergency?.id && String(rawEmergency.id) === String(emergencyRow.id)) {
          return null;
        }
        return getUnexpiredEmergency(rawEmergency);
      }
      const sameMirror =
        rawEmergency && String(rawEmergency.id) === String(emergencyRow.id) ? rawEmergency : null;
      return {
        id: String(emergencyRow.id),
        priority: 'emergency',
        kind: 'emergency',
        sticky: true,
        persist_until_cleared: true,
        headline: emergencyRow.title || sameMirror?.headline || '',
        title: emergencyRow.title || sameMirror?.headline || '',
        message: sameMirror?.message || emergencyRow.message || '',
        subtext: sameMirror?.subtext || emergencyRow.message || '',
        category: VALID_EMERGENCY_CATEGORIES.includes(String(sameMirror?.category || '').toLowerCase())
          ? String(sameMirror.category).toLowerCase()
          : 'general',
        venue_name: sameMirror?.venue_name || '',
        duration_seconds: EMERGENCY_TTL_SECONDS,
        expires_at: emergencyRow.expires_at,
        triggered_at: emergencyRow.created_at || sameMirror?.triggered_at || null,
        created_by: emergencyRow.created_by || sameMirror?.created_by || '',
      };
    }
  }
  return getUnexpiredEmergency(rawEmergency);
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/takeover');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function getUnexpiredTakeover(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!raw.id || !raw.expires_at) return null;
  const expiresMs = new Date(raw.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) return null;
  return {
    id: String(raw.id),
    kind: VALID_KINDS.includes(raw.kind) ? raw.kind : 'announcement',
    headline: typeof raw.headline === 'string' ? raw.headline : '',
    subtext: typeof raw.subtext === 'string' ? raw.subtext : '',
    amount: raw.amount !== undefined && raw.amount !== null ? String(raw.amount) : '',
    duration_seconds: Number(raw.duration_seconds) || DEFAULT_DURATION_SECONDS,
    expires_at: raw.expires_at,
    triggered_at: raw.triggered_at || null,
    target_zone: raw.target_zone || null,
    reload_nonce: raw.reload_nonce ? String(raw.reload_nonce) : null,
  };
}

function getUnexpiredPaCallout(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawCustomUrl = typeof raw.custom_clip_url === 'string' && isValidCustomPaClipUrl(raw.custom_clip_url)
    ? raw.custom_clip_url.trim()
    : null;
  if (!raw.id || (!raw.message && !rawCustomUrl) || !raw.expires_at) return null;
  const expiresMs = new Date(raw.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) return null;
  const rawClipKey = typeof raw.clip_key === 'string' ? raw.clip_key.trim().slice(0, 64) : '';
  const rawVoiceId = typeof raw.voice_id === 'string' ? raw.voice_id.trim().toLowerCase() : '';
  const cleanVoiceId = VALID_PA_VOICES.includes(rawVoiceId) ? rawVoiceId : null;
  const rawPriority = typeof raw.priority === 'string' ? raw.priority.trim().toLowerCase() : '';
  const cleanPriority = VALID_PA_PRIORITIES.includes(rawPriority) ? rawPriority : null;
  return {
    id: String(raw.id),
    message: String(raw.message || 'Floor Announcement').trim().slice(0, 180),
    target_zone: raw.target_zone ? String(raw.target_zone) : null,
    chime: raw.chime !== false,
    ...(rawClipKey ? { clip_key: rawClipKey } : {}),
    ...(cleanVoiceId ? { voice_id: cleanVoiceId } : {}),
    ...(rawCustomUrl ? { custom_clip_url: rawCustomUrl } : {}),
    ...(cleanPriority ? { priority: cleanPriority } : {}),
    triggered_at: raw.triggered_at || null,
    expires_at: raw.expires_at,
    created_by: typeof raw.created_by === 'string' ? raw.created_by : '',
  };
}

function summarizeFleetSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id || !Array.isArray(raw.devices) || raw.devices.length === 0) {
    return null;
  }
  return {
    id: String(raw.id),
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : 'Fleet Snapshot',
    saved_at: raw.saved_at || null,
    actor: typeof raw.actor === 'string' ? raw.actor : '',
    device_count: raw.devices.length,
  };
}

function extractDeviceSnapshotEntry(dev) {
  const cfg = dev?.config && typeof dev.config === 'object' && !Array.isArray(dev.config) ? dev.config : {};
  return {
    device_id: String(dev.device_id),
    device_name: typeof dev.device_name === 'string' ? dev.device_name.slice(0, 80) : String(dev.device_id),
    display_mode: typeof dev.display_mode === 'string' ? dev.display_mode : 'rotation',
    rotation_screens: Array.isArray(dev.rotation_screens) ? dev.rotation_screens.slice(0, 12) : [],
    rotation_interval: Number(dev.rotation_interval) || 30,
    clock_tournament_id: dev.clock_tournament_id || null,
    zone: typeof cfg.zone === 'string' ? cfg.zone : '',
    dim_mode: typeof cfg.dim_mode === 'string' ? cfg.dim_mode : 'branded',
  };
}

async function captureFleetSnapshot(supabase, venueId, { label = 'Fleet Action', actor = 'Manager', updatedBy = null, targetZone = '' } = {}) {
  const { data: rows, error: listErr } = await supabase
    .from('commander_table_displays')
    .select('device_id, device_name, device_type, display_mode, rotation_screens, rotation_interval, clock_tournament_id, config')
    .eq('venue_id', venueId)
    .limit(200);
  if (listErr) {
    console.warn('TV fleet snapshot read warning:', listErr.message || listErr);
    return { ok: false, error: listErr };
  }
  const tvs = (rows || [])
    .filter((d) => !isInternalPairingRow(d) && isTvDevice(d))
    .filter((d) => (!targetZone || matchesTvZone(d, targetZone)))
    .slice(0, MAX_SNAPSHOT_DEVICES);
  if (tvs.length === 0) {
    return { ok: true, snapshot: null, summary: null };
  }
  const snapshot = {
    id: crypto.randomUUID(),
    label: String(label || 'Fleet Action').trim().slice(0, 80),
    saved_at: new Date().toISOString(),
    actor: String(actor || 'Manager').slice(0, 80),
    devices: tvs.map(extractDeviceSnapshotEntry),
  };
  const { error: saveErr } = await setDeskKey(supabase, {
    venueId,
    path: ['tc_config', 'tv_last_fleet_snapshot'],
    value: snapshot,
    updatedBy,
  });
  if (saveErr) {
    console.warn('TV fleet snapshot save warning:', saveErr.message || saveErr);
    return { ok: false, error: saveErr };
  }
  return { ok: true, snapshot, summary: summarizeFleetSnapshot(snapshot) };
}

function sanitizeAmount(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return '';
    return `$${raw.toLocaleString('en-US')}`;
  }
  return String(raw).trim().slice(0, 40);
}

// Auth: GET -> guardStaffOrTvRead, POST reset_all_tvs -> guardManager, other POST/DELETE -> guardStaff + SUPERVISOR_ROLES
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'POST' || req.method === 'DELETE') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const isResetAllTvs = req.method === 'POST' && req.body?.action === 'reset_all_tvs';
    const staff =
      req.method === 'GET'
        ? await guardStaffOrTvRead(req, res, getSupabase, { allowKinds: ['tv', 'kiosk', 'tablet'] })
        : isResetAllTvs
          ? await guardManager(req, res)
          : await guardStaff(req, res);
    if (!staff) return;

    if (req.method !== 'GET' && !isResetAllTvs) {
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'TV Takeover And Emergency Control')) return;
    }

    const venue_id =
      (req.method === 'GET'
        ? req.query?.venue_id
        : (req.body?.venue_id || req.query?.venue_id)) || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'TV Takeover')) return;

    const supabase = getSupabase();

    const { data: settingsRow, error: fetchErr } = await supabase
      .from('commander_venue_settings')
      .select('room_open, desk_customization, corporate_event_mode')
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (fetchErr) {
      console.warn('TV takeover fetch error:', fetchErr);
      return res.status(500).json({ success: false, error: 'Failed To Load TV Takeover State' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};
    const rawTakeover =
      currentTcConfig.tv_takeover && typeof currentTcConfig.tv_takeover === 'object'
        ? currentTcConfig.tv_takeover
        : null;
    const rawEmergency =
      currentTcConfig.tv_emergency && typeof currentTcConfig.tv_emergency === 'object'
        ? currentTcConfig.tv_emergency
        : null;
    const prevReloadNonce = rawTakeover?.reload_nonce ? String(rawTakeover.reload_nonce) : null;
    const sponsorSlides = Array.isArray(currentTcConfig.sponsor_slides)
      ? currentTcConfig.sponsor_slides
      : [];
    const displaySlides = Array.isArray(currentDesk.display_slides)
      ? currentDesk.display_slides
      : sponsorSlides;
    const rawBilingualMode = String(currentTcConfig.bilingual_tv_mode || 'off').trim().toLowerCase();
    const bilingualTvMode = VALID_BILINGUAL_MODES.includes(rawBilingualMode) ? rawBilingualMode : 'off';
    const tvAutomation = normalizeTvAutomation(currentTcConfig.tv_automation);
    const activePaCallout = getUnexpiredPaCallout(currentTcConfig.tv_pa_callout);
    const rawFleetSnapshot = currentTcConfig.tv_last_fleet_snapshot && typeof currentTcConfig.tv_last_fleet_snapshot === 'object'
      ? currentTcConfig.tv_last_fleet_snapshot
      : null;
    const lastFleetSnapshot = summarizeFleetSnapshot(rawFleetSnapshot);

    const rawCorporateMode =
      settingsRow?.corporate_event_mode && typeof settingsRow.corporate_event_mode === 'object'
        ? settingsRow.corporate_event_mode
        : null;
    let corporateSponsorBanner = null;
    if (rawCorporateMode?.enabled === true && rawCorporateMode?.tv_takeover_enabled === true) {
      const logoCheck = validateSponsorLogoHttpsUrl(rawCorporateMode.sponsor_logo_url);
      corporateSponsorBanner = {
        mode: rawCorporateMode.mode === 'charity_501c3' ? 'charity_501c3' : 'corporate_b2b',
        event_name: typeof rawCorporateMode.event_name === 'string' ? rawCorporateMode.event_name : 'Private Poker Night',
        organization_name: typeof rawCorporateMode.organization_name === 'string' ? rawCorporateMode.organization_name : '',
        sponsor_name: typeof rawCorporateMode.sponsor_name === 'string' ? rawCorporateMode.sponsor_name : '',
        sponsor_logo_url: logoCheck.ok ? logoCheck.url : null,
        tv_banner_headline: typeof rawCorporateMode.tv_banner_headline === 'string' ? rawCorporateMode.tv_banner_headline : '',
      };
    }

    if (req.method === 'GET') {
      const dedicatedRead = await readDedicatedRows(supabase, 'display_takeovers', venue_id, {
        limit: 10,
      });
      const activeTakeover = resolveActiveTakeover(dedicatedRead, rawTakeover, prevReloadNonce);
      const activeEmergency = resolveActiveEmergency(dedicatedRead, rawEmergency);

      // Attach Earned Venue Rewards ladder for TV slide rotation ONLY when configured & enabled.
      let rewardsLadder = null;
      try {
        const { data: rewRow, error: rewErr } = await supabase
          .from('commander_venue_reward_rules')
          .select('*')
          .eq('venue_id', venue_id)
          .maybeSingle();
        if (!rewErr && rewRow && rewRow.enabled === true) {
          const merged = { ...DEFAULT_REWARD_RULES, ...rewRow };
          const fields = getActiveRewardTierFields(merged.tier_count);
          rewardsLadder = {
            venue_id: Number(venue_id),
            program_name: merged.program_name || 'Earned Venue Rewards',
            points_per_hour: Number(merged.points_per_hour || 10),
            points_per_tournament: Number(merged.points_per_tournament || 0),
            promo_multiplier: Number(merged.promo_multiplier || 1),
            promo_multiplier_label: merged.promo_multiplier_label || '',
            reset_cadence: merged.reset_cadence || 'lifetime',
            tier_count: Number(merged.tier_count || 4),
            tiers: fields.map((f) => ({
              tier: f.tier,
              label: merged[f.labelKey] || f.defaultLabel,
              points: f.pointsKey ? Number(merged[f.pointsKey]) : 0,
              perk: merged[f.perkKey] || '',
              color: normalizeSdColor(merged[f.colorKey], '#1054AE'),
              comp_multiplier: f.compMultKey ? Number(merged[f.compMultKey] || 1) : 1,
              seat_fee_discount_pct: f.seatDiscKey ? Number(merged[f.seatDiscKey] || 0) : 0,
              priority_waitlist: f.priorityKey ? Boolean(merged[f.priorityKey]) : false,
            })),
          };
        }
      } catch { /* non-fatal: TV continues rotating without rewards slide */ }

      return res.status(200).json({
        success: true,
        data: {
          active_takeover: activeTakeover,
          active_emergency: activeEmergency,
          emergency_notice: activeEmergency,
          active_pa_callout: activePaCallout,
          last_fleet_snapshot: lastFleetSnapshot,
          reload_nonce: prevReloadNonce,
          sponsor_slides: sponsorSlides,
          display_slides: displaySlides,
          bilingual_tv_mode: bilingualTvMode,
          tv_automation: tvAutomation,
          rewards_ladder: rewardsLadder,
          corporate_sponsor_banner: corporateSponsorBanner,
          room_open: settingsRow?.room_open !== false,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const actor = staff.display_name || staff.name || staff.email || 'Manager';

    const clearEmergencyNotice = async () => {
      const emergencyIds = new Set();
      if (rawEmergency?.id) emergencyIds.add(String(rawEmergency.id));
      const emergencyRows = await readDedicatedRows(supabase, 'display_takeovers', venue_id, {
        filters: { priority: 'emergency' },
        limit: 5,
      });
      if (emergencyRows.available) {
        for (const r of emergencyRows.rows) {
          if (r?.id) emergencyIds.add(String(r.id));
        }
      }
      for (const eid of emergencyIds) {
        await updateDedicatedRow(supabase, 'display_takeovers', eid, venue_id, {
          expires_at: nowIso,
        });
      }
      const { error: clearErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_emergency'],
        value: null,
        updatedBy: staff.id || null,
      });
      if (clearErr) {
        console.warn('TV emergency clear upsert error:', clearErr);
        return res.status(500).json({ success: false, error: 'Failed To Clear Emergency Notice' });
      }
      try {
        const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_emergency_clear',
          message: 'Emergency Room Notice Cleared',
          detail: 'Sticky Emergency Room Notice Dismissed Across All TVs',
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: { cleared_at: nowIso },
        });
        if (logInsertErr) {
          console.warn('TV emergency clear activity log warning:', logInsertErr?.message || logInsertErr);
        }
      } catch (logErr) {
        console.warn('TV emergency clear activity log warning:', logErr?.message || logErr);
      }
      return res.status(200).json({
        success: true,
        data: {
          active_emergency: null,
          emergency_notice: null,
          active_takeover: getUnexpiredTakeover(rawTakeover),
          reload_nonce: prevReloadNonce,
        },
      });
    };

    if (req.method === 'DELETE') {
      const wantsEmergency =
        String(req.query?.emergency || '').toLowerCase() === '1' ||
        String(req.query?.emergency || '').toLowerCase() === 'true' ||
        body.emergency === true;
      if (wantsEmergency) {
        return clearEmergencyNotice();
      }
      let takeoverIdToExpire = rawTakeover?.id || null;
      if (!takeoverIdToExpire) {
        const latestSql = await readDedicatedRows(supabase, 'display_takeovers', venue_id, { limit: 5 });
        if (latestSql.available) {
          const nonEmergency = latestSql.rows.find((r) => String(r?.priority || '').toLowerCase() !== 'emergency');
          takeoverIdToExpire = nonEmergency?.id || null;
        }
      }
      if (takeoverIdToExpire) {
        await updateDedicatedRow(supabase, 'display_takeovers', takeoverIdToExpire, venue_id, {
          expires_at: nowIso,
        });
      }
      const clearedTakeover = {
        id: null, kind: null, headline: '', subtext: '', amount: '',
        duration_seconds: 0, expires_at: null, triggered_at: null, reload_nonce: prevReloadNonce,
      };
      const { error: upsertErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_takeover'],
        value: clearedTakeover,
        updatedBy: staff.id || null,
      });
      if (upsertErr) {
        console.warn('TV takeover delete clear error:', upsertErr);
        return res.status(500).json({ success: false, error: 'Failed To Clear TV Takeover' });
      }
      return res.status(200).json({
        success: true,
        data: {
          active_takeover: null,
          active_emergency: getUnexpiredEmergency(rawEmergency),
          emergency_notice: getUnexpiredEmergency(rawEmergency),
          reload_nonce: prevReloadNonce,
        },
      });
    }

    // POST - trigger, emergency, clear, clear_emergency, reload_all, reset_all_tvs, or set_bilingual_mode
    const { action, priority, type, kind: bodyKind } = body;

    if (action === 'set_bilingual_mode') {
      const nextMode = String(body.bilingual_tv_mode || '').trim().toLowerCase();
      if (!VALID_BILINGUAL_MODES.includes(nextMode)) {
        return res.status(400).json({
          success: false,
          error: 'Bilingual TV Mode Must Be Off, Rotate, Or Dual',
        });
      }
      const { error: saveErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'bilingual_tv_mode'],
        value: nextMode,
        updatedBy: staff.id || null,
      });
      if (saveErr) {
        console.warn('Bilingual TV mode save error:', saveErr);
        return res.status(500).json({ success: false, error: 'Failed To Save Bilingual TV Mode' });
      }
      return res.status(200).json({
        success: true,
        data: {
          bilingual_tv_mode: nextMode,
        },
      });
    }

    if (action === 'set_tv_automation') {
      const zoneInput = body.high_hand_takeover_zone !== undefined
        ? normalizeTvZone(body.high_hand_takeover_zone)
        : tvAutomation.high_hand_takeover_zone;
      if (zoneInput === null) {
        return res.status(400).json({ success: false, error: 'Invalid Target TV Zone' });
      }
      const nextAuto = normalizeTvAutomation({
        ...tvAutomation,
        ...(body.auto_dim_when_room_closed !== undefined ? { auto_dim_when_room_closed: Boolean(body.auto_dim_when_room_closed) } : {}),
        ...(body.auto_high_hand_takeover !== undefined ? { auto_high_hand_takeover: Boolean(body.auto_high_hand_takeover) } : {}),
        ...(body.auto_bbj_takeover !== undefined ? { auto_bbj_takeover: Boolean(body.auto_bbj_takeover) } : {}),
        ...(body.auto_tournament_takeover !== undefined ? { auto_tournament_takeover: Boolean(body.auto_tournament_takeover) } : {}),
        ...(body.auto_new_game_takeover !== undefined ? { auto_new_game_takeover: Boolean(body.auto_new_game_takeover) } : {}),
        ...(body.low_bandwidth_mode !== undefined ? { low_bandwidth_mode: Boolean(body.low_bandwidth_mode) } : {}),
        high_hand_takeover_zone: zoneInput || '',
      });
      const { error: saveErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_automation'],
        value: nextAuto,
        updatedBy: staff.id || null,
      });
      if (saveErr) {
        console.warn('TV automation save error:', saveErr);
        return res.status(500).json({ success: false, error: 'Failed To Save TV Automation Settings' });
      }
      try {
        const { error: logErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_automation_updated',
          message: 'TV Floor Automation Rules Updated',
          detail: `Auto-Dim: ${nextAuto.auto_dim_when_room_closed ? 'On' : 'Off'} · HH: ${nextAuto.auto_high_hand_takeover ? 'On' : 'Off'} · BBJ: ${nextAuto.auto_bbj_takeover ? 'On' : 'Off'} · Final Table: ${nextAuto.auto_tournament_takeover ? 'On' : 'Off'} · New Game: ${nextAuto.auto_new_game_takeover ? 'On' : 'Off'}`,
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: nextAuto,
        });
        if (logErr) console.warn('TV automation log warning:', logErr.message || logErr);
      } catch { /* non-fatal */ }
      return res.status(200).json({
        success: true,
        data: { tv_automation: nextAuto },
      });
    }

    if (action === 'announce_audio') {
      let cleanCustomClipUrl = null;
      if (body.custom_clip_url !== undefined && body.custom_clip_url !== null && String(body.custom_clip_url).trim() !== '') {
        if (!isValidCustomPaClipUrl(body.custom_clip_url)) {
          return res.status(400).json({ success: false, error: 'Invalid Custom Audio Clip URL' });
        }
        cleanCustomClipUrl = String(body.custom_clip_url).trim();
      }
      const rawMessage = typeof body.message === 'string' ? body.message.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
      const cleanMessage = rawMessage || (cleanCustomClipUrl ? 'Floor Announcement' : '');
      if (!cleanMessage) {
        return res.status(400).json({ success: false, error: 'PA Announcement Message Is Required' });
      }
      const rawZone = body.target_zone ?? body.zone;
      const cleanZone = rawZone !== undefined && rawZone !== null && rawZone !== ''
        ? normalizeTvZone(rawZone)
        : '';
      if (cleanZone === null) {
        return res.status(400).json({ success: false, error: 'Invalid Target TV Zone' });
      }
      let cleanPaPriority = null;
      if (body.priority !== undefined && body.priority !== null && String(body.priority).trim() !== '') {
        const candidatePriority = String(body.priority).trim().toLowerCase();
        if (!VALID_PA_PRIORITIES.includes(candidatePriority)) {
          return res.status(400).json({ success: false, error: 'PA Priority Must Be Emergency, Critical, Or Normal' });
        }
        cleanPaPriority = candidatePriority;
      }
      const rawClipKey = typeof body.clip_key === 'string' ? body.clip_key.trim().slice(0, 64) : '';
      const rawVoiceId = typeof body.voice_id === 'string' ? body.voice_id.trim().toLowerCase() : '';
      const cleanVoiceId = VALID_PA_VOICES.includes(rawVoiceId) ? rawVoiceId : null;
      const paCallout = {
        id: crypto.randomUUID(),
        message: cleanMessage,
        target_zone: cleanZone || null,
        chime: body.chime !== false,
        ...(rawClipKey ? { clip_key: rawClipKey } : {}),
        ...(cleanVoiceId ? { voice_id: cleanVoiceId } : {}),
        ...(cleanCustomClipUrl ? { custom_clip_url: cleanCustomClipUrl } : {}),
        ...(cleanPaPriority ? { priority: cleanPaPriority } : {}),
        triggered_at: nowIso,
        expires_at: new Date(nowMs + PA_CALLOUT_TTL_SECONDS * 1000).toISOString(),
        created_by: actor,
      };
      const { error: saveErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_pa_callout'],
        value: paCallout,
        updatedBy: staff.id || null,
      });
      if (saveErr) {
        console.warn('TV PA callout save error:', saveErr);
        return res.status(500).json({ success: false, error: 'Failed To Broadcast Voice PA Announcement' });
      }
      try {
        const { error: logErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_pa_callout',
          message: `Floor Voice PA Broadcast${cleanZone ? ` (${cleanZone})` : ''}`,
          detail: cleanMessage,
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: paCallout,
        });
        if (logErr) console.warn('TV PA callout log warning:', logErr.message || logErr);
      } catch { /* non-fatal */ }
      return res.status(200).json({
        success: true,
        data: { pa_callout: paCallout },
      });
    }

    if (action === 'snapshot_fleet') {
      const label = typeof body.label === 'string' && body.label.trim()
        ? body.label.trim().slice(0, 80)
        : 'Manual Fleet Snapshot';
      const snap = await captureFleetSnapshot(supabase, venue_id, {
        label,
        actor,
        updatedBy: staff.id || null,
      });
      if (!snap.ok) {
        return res.status(500).json({ success: false, error: 'Failed To Save TV Fleet Snapshot' });
      }
      return res.status(200).json({
        success: true,
        data: { last_fleet_snapshot: snap.summary },
      });
    }

    if (action === 'undo_last_fleet_action') {
      if (!rawFleetSnapshot || !Array.isArray(rawFleetSnapshot.devices) || rawFleetSnapshot.devices.length === 0) {
        return res.status(404).json({ success: false, error: 'No Recent Fleet Snapshot Available To Undo' });
      }
      const { data: currentRows, error: listErr } = await supabase
        .from('commander_table_displays')
        .select('device_id, device_name, config, venue_id')
        .eq('venue_id', venue_id)
        .limit(200);
      if (listErr) {
        console.warn('TV undo list error:', listErr);
        return res.status(500).json({ success: false, error: 'Failed To Load TVs For Fleet Undo' });
      }
      const byId = new Map((currentRows || []).map((r) => [String(r.device_id), r]));
      const results = await runInBatches(rawFleetSnapshot.devices, 10, async (entry) => {
        const existing = byId.get(String(entry.device_id));
        if (!existing) {
          return {
            device_id: entry.device_id,
            device_name: entry.device_name || entry.device_id,
            ok: true,
            skipped: true,
            reason: 'Device Removed',
            error: null,
          };
        }
        const cfg = existing.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
          ? { ...existing.config }
          : {};
        if (entry.zone) cfg.zone = entry.zone;
        else delete cfg.zone;
        if (entry.dim_mode) cfg.dim_mode = entry.dim_mode;
        cfg.force_reload_nonce = nowMs;
        cfg.reload_requested_at = nowIso;
        cfg.reload_delay_ms = 0;

        const { data: updated, error: upErr } = await supabase
          .from('commander_table_displays')
          .update({
            display_mode: entry.display_mode || 'rotation',
            rotation_screens: Array.isArray(entry.rotation_screens) ? entry.rotation_screens : [],
            rotation_interval: Number(entry.rotation_interval) || 30,
            clock_tournament_id: entry.clock_tournament_id || null,
            config: cfg,
          })
          .eq('device_id', entry.device_id)
          .eq('venue_id', venue_id)
          .select('device_id')
          .maybeSingle();
        return {
          device_id: entry.device_id,
          device_name: existing.device_name || entry.device_name || entry.device_id,
          ok: !upErr && Boolean(updated),
          skipped: false,
          error: upErr || !updated ? 'Could Not Restore' : null,
        };
      });

      const skippedRemoved = results.filter((r) => r.skipped).length;
      const restoredCount = results.filter((r) => r.ok && !r.skipped).length;
      const failed = results.filter((r) => !r.ok).length;
      const { error: clearSnapErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_last_fleet_snapshot'],
        value: null,
        updatedBy: staff.id || null,
      });
      if (clearSnapErr) {
        console.warn('TV undo clear snapshot warning:', clearSnapErr.message || clearSnapErr);
      }
      try {
        const { error: logErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_fleet_undo',
          message: `Undid Fleet Action: ${rawFleetSnapshot.label || 'Fleet Action'}`,
          detail: `Restored ${restoredCount} Of ${results.length - skippedRemoved} Active TVs${skippedRemoved > 0 ? ` (${skippedRemoved} Removed Skipped)` : ''}`,
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: { snapshot_id: rawFleetSnapshot.id, restored_count: restoredCount, skipped_removed: skippedRemoved, failed },
        });
        if (logErr) console.warn('TV undo log warning:', logErr.message || logErr);
      } catch { /* non-fatal */ }

      return res.status(200).json({
        success: true,
        data: {
          restored_count: restoredCount,
          skipped_removed: skippedRemoved,
          failed,
          label: rawFleetSnapshot.label || 'Fleet Action',
          devices: results,
          last_fleet_snapshot: null,
        },
      });
    }

    if (action === 'identify_all') {
      const { data: rows, error: listErr } = await supabase
        .from('commander_table_displays')
        .select('id, device_id, device_name, device_type, config')
        .eq('venue_id', venue_id)
        .limit(200);
      if (listErr) {
        console.warn('TV identify_all list error:', listErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Room TVs' });
      }
      const roomTvs = (Array.isArray(rows) ? rows : []).filter(
        (r) => r && ['tv', 'monitor', 'projector'].includes(String(r.device_type || '').toLowerCase())
      );
      const identifyUntil = nowMs + 10000;
      const updated = await runInBatches(roomTvs, 10, async (dev) => {
        const cfg = dev.config && typeof dev.config === 'object' && !Array.isArray(dev.config)
          ? { ...dev.config }
          : {};
        cfg.identify_until = identifyUntil;
        const { error: upErr } = await supabase
          .from('commander_table_displays')
          .update({ config: cfg })
          .eq('id', dev.id)
          .eq('venue_id', venue_id);
        return !upErr;
      });
      const updatedCount = updated.filter(Boolean).length;
      return res.status(200).json({
        success: true,
        data: {
          targeted: roomTvs.length,
          updated: updatedCount,
          identify_until: identifyUntil,
        },
      });
    }

    if (action === 'capture_all_proof') {
      const { data: rows, error: listErr } = await supabase
        .from('commander_table_displays')
        .select('id, device_id, device_name, device_type, is_online, last_heartbeat, config')
        .eq('venue_id', venue_id)
        .limit(200);
      if (listErr) {
        console.warn('TV capture_all_proof list error:', listErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Room TVs' });
      }
      const TWO_MINUTES = 2 * 60 * 1000;
      const onlineTvs = (Array.isArray(rows) ? rows : []).filter((r) => {
        if (!r || !['tv', 'monitor', 'projector'].includes(String(r.device_type || '').toLowerCase())) return false;
        const hbMs = r.last_heartbeat ? Date.parse(r.last_heartbeat) : NaN;
        return Boolean(r.is_online && Number.isFinite(hbMs) && (nowMs - hbMs) < TWO_MINUTES);
      });
      const updated = await runInBatches(onlineTvs, 10, async (dev) => {
        const cfg = dev.config && typeof dev.config === 'object' && !Array.isArray(dev.config)
          ? { ...dev.config }
          : {};
        cfg.proof_requested_at = nowIso;
        const { error: upErr } = await supabase
          .from('commander_table_displays')
          .update({ config: cfg })
          .eq('id', dev.id)
          .eq('venue_id', venue_id);
        return !upErr;
      });
      const updatedCount = updated.filter(Boolean).length;
      return res.status(200).json({
        success: true,
        data: {
          targeted: onlineTvs.length,
          updated: updatedCount,
          proof_requested_at: nowIso,
        },
      });
    }

    if (action === 'clear_emergency') {
      return clearEmergencyNotice();
    }

    if (
      String(priority || '').toLowerCase() === 'emergency'
      || String(type || '').toLowerCase() === 'emergency'
      || String(bodyKind || '').toLowerCase() === 'emergency'
      || action === 'emergency'
    ) {
      const cleanHeadline = typeof (body.headline ?? body.title) === 'string'
        ? String(body.headline ?? body.title).trim().slice(0, 120)
        : '';
      if (!cleanHeadline) {
        return res.status(400).json({
          success: false,
          error: 'Emergency Notice Title Is Required',
        });
      }
      const cleanMessage = typeof (body.message ?? body.subtext) === 'string'
        ? String(body.message ?? body.subtext).trim().slice(0, 400)
        : '';
      const rawCat = String(body.category || 'general').trim().toLowerCase();
      const cleanCategory = VALID_EMERGENCY_CATEGORIES.includes(rawCat) ? rawCat : 'general';
      const cleanVenueName = typeof body.venue_name === 'string'
        ? body.venue_name.trim().slice(0, 80)
        : (staff.venue_name ? String(staff.venue_name).trim().slice(0, 80) : '');
      const expiresAt = new Date(nowMs + EMERGENCY_TTL_SECONDS * 1000).toISOString();

      const emergencyNotice = {
        id: crypto.randomUUID(),
        priority: 'emergency',
        type: 'emergency',
        kind: 'emergency',
        category: cleanCategory,
        sticky: true,
        persist_until_cleared: true,
        headline: cleanHeadline,
        title: cleanHeadline,
        message: cleanMessage,
        subtext: cleanMessage,
        venue_name: cleanVenueName,
        duration_seconds: EMERGENCY_TTL_SECONDS,
        expires_at: expiresAt,
        triggered_at: nowIso,
        created_by: actor,
      };

      await insertDedicatedRow(supabase, 'display_takeovers', {
        id: emergencyNotice.id,
        venue_id: toVenueIdInt(venue_id),
        title: cleanHeadline,
        message: cleanMessage || cleanHeadline,
        priority: 'emergency',
        expires_at: expiresAt,
        created_by: actor,
        created_at: nowIso,
      });

      const { error: saveErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_emergency'],
        value: emergencyNotice,
        updatedBy: staff.id || null,
      });
      if (saveErr) {
        console.warn('TV emergency trigger upsert error:', saveErr);
        return res.status(500).json({ success: false, error: 'Failed To Broadcast Emergency Notice' });
      }

      try {
        const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_emergency_trigger',
          message: `Emergency Room Notice Broadcast: ${cleanHeadline}`,
          detail: cleanMessage || 'Sticky 24h Safety Notice Across All TVs',
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: {
            emergency_id: emergencyNotice.id,
            priority: 'emergency',
            headline: cleanHeadline,
            message: cleanMessage,
            expires_at: expiresAt,
          },
        });
        if (logInsertErr) {
          console.warn('TV emergency activity log warning:', logInsertErr?.message || logInsertErr);
        }
      } catch (logErr) {
        console.warn('TV emergency activity log warning:', logErr?.message || logErr);
      }

      // Auto-pause active running venue tournaments when venue auto_pause_rules.on_emergency is enabled
      const autoPausedTournaments = [];
      if (currentTcConfig?.auto_pause_rules?.on_emergency === true) {
        try {
          const { data: runningEvents, error: runningEventsErr } = await supabase
            .from('commander_tournaments')
            .select('id, status, current_level, settings')
            .eq('venue_id', venue_id)
            .in('status', ['running', 'final_table']);
          if (runningEventsErr) {
            console.warn('Emergency tournament lookup warning:', runningEventsErr?.message || runningEventsErr);
          }
          const buildEmergencyPausePayload = (row) => {
            const evSettings = row?.settings && typeof row.settings === 'object' ? row.settings : {};
            const prevClock = evSettings.clock_state && typeof evSettings.clock_state === 'object' ? evSettings.clock_state : {};
            if (prevClock.isRunning === false && prevClock.pausedAt) return null;
            const prevHistory = Array.isArray(prevClock.pause_history) ? prevClock.pause_history : [];
            return {
              p_tournament_id: row.id,
              p_clock_state: {
                ...prevClock,
                isRunning: false,
                levelStartedAt: prevClock.levelStartedAt || nowIso,
                pausedAt: nowIso,
                pause_started_at: nowIso,
                pausedDuration: Number(prevClock.pausedDuration) || 0,
                pause_reason: 'Emergency Alert',
                pre_break_status: row.status,
                pause_history: [
                  ...prevHistory.slice(-24),
                  {
                    pausedAt: nowIso,
                    resumedAt: null,
                    reason: 'Emergency Alert',
                    durationSeconds: null,
                    actor: actor || 'Emergency Auto-Pause',
                  },
                ],
              },
              p_updates: { status: 'paused' },
              p_expected: {
                clock_state: evSettings.clock_state ?? null,
                status: row.status,
                current_level: row.current_level ?? null,
              },
              p_actor_id: staff.id ?? null,
              p_actor_name: actor || 'Emergency Auto-Pause',
              p_action: 'pause',
            };
          };

          for (const ev of Array.isArray(runningEvents) ? runningEvents : []) {
            const rpcPayload = buildEmergencyPausePayload(ev);
            if (!rpcPayload) continue;
            let { error: pauseErr } = await supabase.rpc('commander_record_clock_correction', rpcPayload);
            if (isStaleWrite(pauseErr)) {
              const { data: freshEv, error: freshErr } = await supabase
                .from('commander_tournaments')
                .select('id, status, current_level, settings')
                .eq('id', ev.id)
                .maybeSingle();
              if (freshErr) {
                console.warn('Emergency tournament retry lookup warning:', freshErr.message || freshErr);
              } else if (freshEv && ['running', 'final_table'].includes(freshEv.status)) {
                const retryPayload = buildEmergencyPausePayload(freshEv);
                if (retryPayload) {
                  ({ error: pauseErr } = await supabase.rpc('commander_record_clock_correction', retryPayload));
                } else {
                  pauseErr = null;
                }
              }
            }
            if (pauseErr) {
              console.warn('Emergency tournament auto-pause RPC warning:', ev.id, pauseErr.message || pauseErr);
            } else {
              autoPausedTournaments.push(ev.id);
            }
          }
        } catch (autoPauseErr) {
          console.warn('Emergency tournament auto-pause warning:', autoPauseErr?.message || autoPauseErr);
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          active_emergency: emergencyNotice,
          emergency_notice: emergencyNotice,
          active_takeover: getUnexpiredTakeover(rawTakeover),
          reload_nonce: prevReloadNonce,
          auto_paused_tournaments: autoPausedTournaments,
        },
      });
    }

    if (action === 'trigger') {
      const { kind, headline, subtext, amount, duration_seconds } = body;

      if (!VALID_KINDS.includes(kind)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid Takeover Type',
        });
      }

      const cleanHeadline = typeof headline === 'string' ? headline.trim().slice(0, 120) : '';
      if (!cleanHeadline) {
        return res.status(400).json({
          success: false,
          error: 'Takeover Headline Is Required',
        });
      }

      const cleanSubtext = typeof subtext === 'string' ? subtext.trim().slice(0, 240) : '';
      const cleanAmount = sanitizeAmount(amount);

      const rawDuration =
        duration_seconds === undefined || duration_seconds === null || duration_seconds === ''
          ? DEFAULT_DURATION_SECONDS
          : Number(duration_seconds);

      if (
        !Number.isFinite(rawDuration) ||
        rawDuration < MIN_DURATION_SECONDS ||
        rawDuration > MAX_DURATION_SECONDS
      ) {
        return res.status(400).json({
          success: false,
          error: 'Duration Must Be Between 5 And 120 Seconds',
        });
      }

      const durationSeconds = Math.round(rawDuration);
      const expiresAt = new Date(nowMs + durationSeconds * 1000).toISOString();
      const rawZone = body.target_zone ?? body.zone;
      const cleanTargetZone = rawZone !== undefined && rawZone !== null && rawZone !== ''
        ? normalizeTvZone(rawZone)
        : '';
      if (cleanTargetZone === null) {
        return res.status(400).json({
          success: false,
          error: 'Invalid Target TV Zone',
        });
      }

      const activeTakeover = {
        id: crypto.randomUUID(),
        kind,
        headline: cleanHeadline,
        subtext: cleanSubtext,
        amount: cleanAmount,
        duration_seconds: durationSeconds,
        expires_at: expiresAt,
        triggered_at: nowIso,
        target_zone: cleanTargetZone || null,
        reload_nonce: prevReloadNonce,
      };

      // Dual-write active takeover to dedicated SQL table when installed
      await insertDedicatedRow(supabase, 'display_takeovers', {
        id: activeTakeover.id,
        venue_id: toVenueIdInt(venue_id),
        title: cleanHeadline,
        message: cleanSubtext || cleanAmount || KIND_LABELS[kind] || cleanHeadline,
        priority: KIND_TO_PRIORITY[kind] || 'normal',
        expires_at: expiresAt,
        created_by: actor,
        created_at: nowIso,
      });

      // 2026-12-10 (lane CMD-RPC): one key, set under the row lock; the rest of
      // desk_customization is not rewritten (deskCustomizationWrite.js).
      const { error: upsertErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_takeover'],
        value: activeTakeover,
        updatedBy: staff.id || null,
      });

      if (upsertErr) {
        console.warn('TV takeover trigger upsert error:', upsertErr);
        return res.status(500).json({ success: false, error: 'Failed To Trigger TV Takeover' });
      }

      try {
        const kindLabel = KIND_LABELS[kind] || kind;
        const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_takeover_trigger',
          message: `TV Takeover Triggered: ${kindLabel} - ${cleanHeadline}`,
          detail: cleanSubtext || `${durationSeconds}s Broadcast${cleanAmount ? ` (${cleanAmount})` : ''}`,
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: {
            takeover_id: activeTakeover.id,
            kind,
            headline: cleanHeadline,
            subtext: cleanSubtext,
            amount: cleanAmount,
            duration_seconds: durationSeconds,
            expires_at: expiresAt,
            target_zone: cleanTargetZone || null,
          },
        });
        if (logInsertErr) {
          console.warn('TV takeover activity log insert warning:', logInsertErr?.message || logInsertErr);
        }
      } catch (logErr) {
        console.warn('TV takeover activity log warning:', logErr?.message || logErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          active_takeover: activeTakeover,
          reload_nonce: prevReloadNonce,
        },
      });
    }

    if (action === 'clear') {
      // Expire active takeover in dedicated SQL table when installed
      let takeoverIdToExpire = rawTakeover?.id || null;
      if (!takeoverIdToExpire) {
        const latestSql = await readDedicatedRows(supabase, 'display_takeovers', venue_id, { limit: 5 });
        if (latestSql.available && latestSql.rows.length > 0) {
          const nonEmergency = latestSql.rows.find((r) => String(r?.priority || '').toLowerCase() !== 'emergency');
          takeoverIdToExpire = nonEmergency?.id || null;
        }
      }
      if (takeoverIdToExpire) {
        await updateDedicatedRow(supabase, 'display_takeovers', takeoverIdToExpire, venue_id, {
          expires_at: nowIso,
        });
      }

      const clearedTakeover = {
        id: null,
        kind: null,
        headline: '',
        subtext: '',
        amount: '',
        duration_seconds: 0,
        expires_at: null,
        triggered_at: null,
        reload_nonce: prevReloadNonce,
      };

      // 2026-12-10 (lane CMD-RPC): one key, set under the row lock; the rest of
      // desk_customization is not rewritten (deskCustomizationWrite.js).
      const { error: upsertErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_takeover'],
        value: clearedTakeover,
        updatedBy: staff.id || null,
      });

      if (upsertErr) {
        console.warn('TV takeover clear upsert error:', upsertErr);
        return res.status(500).json({ success: false, error: 'Failed To Clear TV Takeover' });
      }

      try {
        const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_takeover_clear',
          message: 'TV Takeover Cleared',
          detail: 'Active Room-Wide TV Takeover Dismissed',
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: { cleared_at: nowIso },
        });
        if (logInsertErr) {
          console.warn('TV takeover clear activity log insert warning:', logInsertErr?.message || logInsertErr);
        }
      } catch (logErr) {
        console.warn('TV takeover clear activity log warning:', logErr?.message || logErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          active_takeover: null,
          reload_nonce: prevReloadNonce,
        },
      });
    }

    if (action === 'reload_all') {
      const nextNonce = String(nowMs);
      const rawZone = body.target_zone ?? body.zone;
      const cleanZone = rawZone !== undefined && rawZone !== null && rawZone !== ''
        ? normalizeTvZone(rawZone)
        : '';
      if (cleanZone === null) {
        return res.status(400).json({ success: false, error: 'Invalid Target TV Zone' });
      }
      const canaryOnly = body.canary_only === true;
      const rawStagger = body.stagger_seconds;
      const staggerSeconds = rawStagger !== undefined && rawStagger !== null && rawStagger !== ''
        ? Math.max(0, Math.min(30, Math.round(Number(rawStagger) || 0)))
        : 0;

      // Targeted (zone / canary-only) or staggered rolling reloads stamp per-TV
      // reload_requested_at + deterministic reload_delay_ms so non-targeted TVs
      // stay untouched and large TV walls never storm the origin simultaneously.
      if (cleanZone || canaryOnly || staggerSeconds > 0) {
        const { data: rows, error: listErr } = await supabase
          .from('commander_table_displays')
          .select('device_id, device_name, device_type, config, venue_id')
          .eq('venue_id', venue_id)
          .limit(200);
        if (listErr) {
          console.warn('TV targeted reload list error:', listErr);
          return res.status(500).json({ success: false, error: 'Failed To Load Displays For Remote Reload' });
        }
        const targets = (rows || [])
          .filter((d) => !isInternalPairingRow(d) && isTvDevice(d))
          .filter((d) => (!cleanZone || matchesTvZone(d, cleanZone)))
          .filter((d) => (!canaryOnly || d?.config?.is_canary === true));

        const results = await runInBatches(
          targets.map((dev, idx) => ({ dev, delayMs: idx * staggerSeconds * 1000 })),
          10,
          async ({ dev, delayMs }) => {
            const cfg = dev.config && typeof dev.config === 'object' && !Array.isArray(dev.config)
              ? { ...dev.config }
              : {};
            cfg.force_reload_nonce = nowMs;
            cfg.reload_requested_at = nowIso;
            cfg.reload_delay_ms = delayMs;
            const { data: updated, error: upErr } = await supabase
              .from('commander_table_displays')
              .update({ config: cfg })
              .eq('device_id', dev.device_id)
              .eq('venue_id', venue_id)
              .select('device_id')
              .maybeSingle();
            return {
              device_id: dev.device_id,
              device_name: dev.device_name || dev.device_id,
              delay_ms: delayMs,
              ok: !upErr && Boolean(updated),
            };
          }
        );

        try {
          const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
            venue_id,
            event_type: 'tv_fleet_reload',
            message: canaryOnly
              ? 'Canary TV Remote Reload Sent'
              : (cleanZone ? `Remote Reload Sent To Zone: ${cleanZone}` : 'Staggered Rolling Reload Sent To Room TVs'),
            detail: `${results.filter((r) => r.ok).length} Of ${results.length} TVs Scheduled (${staggerSeconds}s Stagger)`,
            actor_id: staff.id || null,
            actor_name: actor,
            metadata: {
              reload_nonce: nextNonce,
              target_zone: cleanZone || null,
              canary_only: canaryOnly,
              stagger_seconds: staggerSeconds,
              targeted_count: results.length,
              triggered_at: nowIso,
            },
          });
          if (logInsertErr) {
            console.warn('TV targeted reload activity log insert warning:', logInsertErr?.message || logInsertErr);
          }
        } catch (logErr) {
          console.warn('TV targeted reload activity log warning:', logErr?.message || logErr);
        }

        return res.status(200).json({
          success: true,
          data: {
            active_takeover: getUnexpiredTakeover(rawTakeover),
            reload_nonce: nextNonce,
            target_zone: cleanZone || null,
            canary_only: canaryOnly,
            stagger_seconds: staggerSeconds,
            devices: results,
          },
        });
      }

      const existingActive = getUnexpiredTakeover(rawTakeover);
      const nextTakeover = existingActive
        ? { ...existingActive, reload_nonce: nextNonce }
        : {
            id: null,
            kind: null,
            headline: '',
            subtext: '',
            amount: '',
            duration_seconds: 0,
            expires_at: null,
            triggered_at: null,
            reload_nonce: nextNonce,
          };

      // 2026-12-10 (lane CMD-RPC): one key, set under the row lock; the rest of
      // desk_customization is not rewritten (deskCustomizationWrite.js).
      const { error: upsertErr } = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'tv_takeover'],
        value: nextTakeover,
        updatedBy: staff.id || null,
      });

      if (upsertErr) {
        console.warn('TV fleet reload upsert error:', upsertErr);
        return res.status(500).json({ success: false, error: 'Failed To Send Remote Reload Signal' });
      }

      try {
        const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_fleet_reload',
          message: 'Remote Reload Sent To All Room Displays',
          detail: `Reload Nonce ${nextNonce}`,
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: { reload_nonce: nextNonce, triggered_at: nowIso },
        });
        if (logInsertErr) {
          console.warn('TV fleet reload activity log insert warning:', logInsertErr?.message || logInsertErr);
        }
      } catch (logErr) {
        console.warn('TV fleet reload activity log warning:', logErr?.message || logErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          active_takeover: existingActive ? { ...existingActive, reload_nonce: nextNonce } : null,
          reload_nonce: nextNonce,
        },
      });
    }

    if (action === 'reset_all_tvs') {
      const rawResetZone = body.target_zone ?? body.zone;
      const cleanResetZone = rawResetZone !== undefined && rawResetZone !== null && rawResetZone !== ''
        ? normalizeTvZone(rawResetZone)
        : '';
      if (cleanResetZone === null) {
        return res.status(400).json({ success: false, error: 'Invalid Target TV Zone' });
      }
      const nextNonce = cleanResetZone ? (rawTakeover?.reload_nonce ?? null) : String(nowMs);
      if (!cleanResetZone) {
        let takeoverIdToExpire = rawTakeover?.id || null;
        if (!takeoverIdToExpire) {
          const latestSql = await readDedicatedRows(supabase, 'display_takeovers', venue_id, { limit: 5 });
          if (latestSql.available && latestSql.rows.length > 0) {
            const nonEmergency = latestSql.rows.find((r) => String(r?.priority || '').toLowerCase() !== 'emergency');
            takeoverIdToExpire = nonEmergency?.id || null;
          }
        }
        if (takeoverIdToExpire) {
          await updateDedicatedRow(supabase, 'display_takeovers', takeoverIdToExpire, venue_id, {
            expires_at: nowIso,
          });
        }
        const { error: clearErr } = await setDeskKey(supabase, {
          venueId: venue_id,
          path: ['tc_config', 'tv_takeover'],
          value: {
            id: null, kind: null, headline: '', subtext: '', amount: '',
            duration_seconds: 0, expires_at: null, triggered_at: null, reload_nonce: nextNonce,
          },
          updatedBy: staff.id || null,
        });
        if (clearErr) {
          console.warn('TV reset clear upsert error:', clearErr);
          return res.status(500).json({ success: false, error: 'Failed To Clear The Active Takeover. No TV Was Changed.' });
        }
      }

      const { data: rows, error: listErr } = await supabase
        .from('commander_table_displays')
        .select('device_id, device_name, device_type, display_mode, rotation_screens, rotation_interval, clock_tournament_id, config, venue_id')
        .eq('venue_id', venue_id)
        .limit(200);
      if (listErr) {
        console.warn('TV reset list error:', listErr);
        return res.status(500).json({ success: false, error: 'Takeover Cleared, But The TV List Could Not Be Read' });
      }

      const tvDevices = (rows || [])
        .filter((d) => !isInternalPairingRow(d) && isTvDevice(d))
        .filter((d) => (!cleanResetZone || matchesTvZone(d, cleanResetZone)));

      // Auto-snapshot pre-reset fleet state for 1-click Undo Last Fleet Action
      let resetSnapshotSummary = lastFleetSnapshot;
      if (tvDevices.length > 0) {
        const preResetSnap = {
          id: crypto.randomUUID(),
          label: cleanResetZone ? `Reset Zone (${cleanResetZone})` : 'Reset All TVs To Standard',
          saved_at: nowIso,
          actor: String(actor || 'Manager').slice(0, 80),
          devices: tvDevices.slice(0, MAX_SNAPSHOT_DEVICES).map(extractDeviceSnapshotEntry),
        };
        const { error: snapSaveErr } = await setDeskKey(supabase, {
          venueId: venue_id,
          path: ['tc_config', 'tv_last_fleet_snapshot'],
          value: preResetSnap,
          updatedBy: staff.id || null,
        });
        if (snapSaveErr) {
          console.warn('TV reset auto-snapshot warning:', snapSaveErr.message || snapSaveErr);
        } else {
          resetSnapshotSummary = summarizeFleetSnapshot(preResetSnap);
        }
      }
      const results = await runInBatches(tvDevices, 10, async (dev) => {
        const std = standardFor(dev);
        const cfg = dev.config && typeof dev.config === 'object' && !Array.isArray(dev.config) ? { ...dev.config } : {};
        delete cfg.schedule_hold_at;
        // Zone-scoped resets do not bump the room-wide reload_nonce, so stamp
        // per-TV reload_requested_at / force_reload_nonce directly on reset TVs.
        if (cleanResetZone) {
          cfg.force_reload_nonce = nowMs;
          cfg.reload_requested_at = nowIso;
          cfg.reload_delay_ms = 0;
        }
        const patchRow = {
          display_mode: std.display_mode,
          rotation_screens: std.rotation_screens,
          rotation_interval: std.rotation_interval,
          config: cfg,
        };
        try {
          const { data: updated, error: upErr } = await supabase
            .from('commander_table_displays')
            .update(patchRow)
            .eq('device_id', dev.device_id)
            .eq('venue_id', venue_id)
            .select('device_id')
            .maybeSingle();
          return {
            device_id: dev.device_id,
            device_name: dev.device_name || dev.device_id,
            ok: !upErr && Boolean(updated),
            standard: std.display_mode,
            error: upErr || !updated ? 'Could Not Be Reset' : null,
          };
        } catch (devErr) {
          console.warn('TV reset device error:', devErr?.message || devErr);
          return { device_id: dev.device_id, device_name: dev.device_name || dev.device_id, ok: false, standard: std.display_mode, error: 'Could Not Be Reset' };
        }
      });

      const failed = results.filter((r) => !r.ok).length;
      try {
        const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: 'tv_fleet_reset',
          message: cleanResetZone ? `Zone TVs Reset To Standard: ${cleanResetZone}` : 'All TVs Reset To Standard',
          detail: `${results.length - failed} Of ${results.length} TVs Reset`,
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: { reload_nonce: nextNonce, target_zone: cleanResetZone || null, results },
        });
        if (logInsertErr) console.warn('TV reset activity log insert warning:', logInsertErr?.message || logInsertErr);
      } catch (logErr) {
        console.warn('TV reset activity log warning:', logErr?.message || logErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          active_takeover: null,
          reload_nonce: nextNonce,
          target_zone: cleanResetZone || null,
          devices: results,
          failed,
          last_fleet_snapshot: resetSnapshotSummary,
        },
      });
    }

    return res.status(400).json({
      success: false,
      error: 'Unsupported Takeover Action',
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
