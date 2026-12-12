/**
 * Room-Wide TV Takeover & Fleet Reload API
 * GET  /api/commander/displays/takeover?venue_id=...
 * POST /api/commander/displays/takeover
 *
 * Persists active room-wide TV takeover banner, remote fleet reload nonce,
 * and sponsor slides inside commander_venue_settings.desk_customization.tc_config.
 * Logs every takeover trigger, clear, and remote reload to commander_activity_log.
 *
 * 2026-12-11 (lane 2): action 'reset_all_tvs' (owner and manager, like every
 * POST here) clears the active takeover, returns every paired TV to its saved
 * standard screen (config.standard, else the pairing default playlist) and
 * sends the reload signal so the TVs move at once. Per-device results.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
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
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { isTvDevice, standardFor } from '../../../src/lib/commander/tvSchedule';
import { runInBatches } from '../../../src/lib/commander/batchAsync';

const VALID_KINDS = ['high_hand', 'bbj', 'break', 'announcement'];
const MIN_DURATION_SECONDS = 5;
const MAX_DURATION_SECONDS = 120;
const DEFAULT_DURATION_SECONDS = 15;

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
    const latest = dedicatedRead.rows[0];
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
      reload_nonce: prevReloadNonce,
    };
  }

  return getUnexpiredTakeover(rawTakeover);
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
    reload_nonce: raw.reload_nonce ? String(raw.reload_nonce) : null,
  };
}

function sanitizeAmount(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return '';
    return `$${raw.toLocaleString('en-US')}`;
  }
  return String(raw).trim().slice(0, 40);
}

// Auth: GET -> guardStaff, POST -> guardManager
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff =
      req.method === 'GET' ? await guardStaff(req, res) : await guardManager(req, res);
    if (!staff) return;

    const venue_id =
      (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'TV Takeover')) return;

    const supabase = getSupabase();

    const { data: settingsRow, error: fetchErr } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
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
    const prevReloadNonce = rawTakeover?.reload_nonce ? String(rawTakeover.reload_nonce) : null;
    const sponsorSlides = Array.isArray(currentTcConfig.sponsor_slides)
      ? currentTcConfig.sponsor_slides
      : [];

    if (req.method === 'GET') {
      const dedicatedRead = await readDedicatedRows(supabase, 'display_takeovers', venue_id, {
        limit: 1,
      });
      return res.status(200).json({
        success: true,
        data: {
          active_takeover: resolveActiveTakeover(dedicatedRead, rawTakeover, prevReloadNonce),
          reload_nonce: prevReloadNonce,
          sponsor_slides: sponsorSlides,
        },
      });
    }

    // POST — trigger, clear, or reload_all
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { action } = body;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const actor = staff.display_name || staff.name || staff.email || 'Manager';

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

      const activeTakeover = {
        id: crypto.randomUUID(),
        kind,
        headline: cleanHeadline,
        subtext: cleanSubtext,
        amount: cleanAmount,
        duration_seconds: durationSeconds,
        expires_at: expiresAt,
        triggered_at: nowIso,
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
        const latestSql = await readDedicatedRows(supabase, 'display_takeovers', venue_id, { limit: 1 });
        if (latestSql.available && latestSql.rows.length > 0) {
          takeoverIdToExpire = latestSql.rows[0]?.id || null;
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
      let takeoverIdToExpire = rawTakeover?.id || null;
      if (!takeoverIdToExpire) {
        const latestSql = await readDedicatedRows(supabase, 'display_takeovers', venue_id, { limit: 1 });
        if (latestSql.available && latestSql.rows.length > 0) {
          takeoverIdToExpire = latestSql.rows[0]?.id || null;
        }
      }
      if (takeoverIdToExpire) {
        await updateDedicatedRow(supabase, 'display_takeovers', takeoverIdToExpire, venue_id, {
          expires_at: nowIso,
        });
      }
      const nextNonce = String(nowMs);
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

      const { data: rows, error: listErr } = await supabase
        .from('commander_table_displays')
        .select('device_id, device_name, device_type, config, venue_id')
        .eq('venue_id', venue_id)
        .limit(200);
      if (listErr) {
        console.warn('TV reset list error:', listErr);
        return res.status(500).json({ success: false, error: 'Takeover Cleared, But The TV List Could Not Be Read' });
      }

      const tvDevices = (rows || []).filter(isTvDevice);
      const results = await runInBatches(tvDevices, 10, async (dev) => {
        const std = standardFor(dev);
        const cfg = dev.config && typeof dev.config === 'object' && !Array.isArray(dev.config) ? { ...dev.config } : null;
        if (cfg) delete cfg.schedule_hold_at;
        const patchRow = {
          display_mode: std.display_mode,
          rotation_screens: std.rotation_screens,
          rotation_interval: std.rotation_interval,
          ...(cfg ? { config: cfg } : {}),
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
          message: 'All TVs Reset To Standard',
          detail: `${results.length - failed} Of ${results.length} TVs Reset`,
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: { reload_nonce: nextNonce, results },
        });
        if (logInsertErr) console.warn('TV reset activity log insert warning:', logInsertErr?.message || logInsertErr);
      } catch (logErr) {
        console.warn('TV reset activity log warning:', logErr?.message || logErr);
      }

      return res.status(200).json({
        success: true,
        data: { active_takeover: null, reload_nonce: nextNonce, devices: results, failed },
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
