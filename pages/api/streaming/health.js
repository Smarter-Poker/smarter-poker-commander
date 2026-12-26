/**
 * Broadcast Telemetry Health & Lobby TV Auto-Switch API
 * GET  /api/commander/streaming/health?venue_id=...
 * POST /api/commander/streaming/health { action: 'sync_lobby_tv', ... }
 *
 * Inspects configured stream watch URLs for a venue's feature tables.
 * - Uses official YouTube Data API v3 or Twitch Helix API when credentials are
 *   configured, with strict 4-second timeouts.
 * - Falls back to public YouTube oEmbed validation or safe HTTPS reachability
 *   checks when API keys are absent, honestly reporting
 *   telemetry_mode: 'api' | 'oembed' | 'manual' and NEVER fabricating viewer counts.
 * - POST action 'sync_lobby_tv' assigns a paired room TV to stream_overlay when
 *   a feature table goes live or restores its saved standard board off air.
 */
import dns from 'node:dns/promises';
import https from 'node:https';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isTvDevice, standardFor } from '../../../src/lib/commander/tvSchedule';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';
import {
  nextUpdatedAt,
  readExpectedUpdatedAt,
  timestampsMatch,
  sendConcurrentModification,
} from '../../../src/lib/commander/optimisticConcurrency';

export const STREAM_HEALTH_TIMEOUT_MS = 4000;
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('streaming/health');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isPrivateOrBlockedHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost'
    || host === '0.0.0.0'
    || host === '::1'
    || host === '::'
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.localhost')
  ) {
    return true;
  }
  // IPv4 literal checks (loopback, RFC1918, link-local / cloud metadata, CGNAT, reserved/benchmark)
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c, d] = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }
  // IPv6 literal checks: unconditionally block loopback, unspecified, IPv4-mapped
  // (including hex-canonicalized ::ffff:a9fe:a9fe), NAT64, ULA, link-local,
  // multicast, 6to4, Teredo, documentation, and any non-global-unicast literal.
  if (host.includes(':')) {
    if (/^(::1|::|::ffff:|0*:|64:ff9b:|fc|fd|fe[89ab]|ff|100:|2001:db8:|2001:0?:|2001::|2002:)/i.test(host)) {
      return true;
    }
    if (!/^[23][0-9a-f]{3}:/i.test(host)) {
      return true;
    }
  }
  return false;
}

/**
 * Validate that a configured broadcast URL is a safe public HTTPS URL
 * (SSRF-hardened: blocks private IPs, localhost, credentials, non-HTTPS schemes).
 */
export function isSafePublicStreamUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 500) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    if (isPrivateOrBlockedHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/** Detect broadcast platform from a public watch URL. */
export function detectStreamProvider(rawUrl) {
  if (!isSafePublicStreamUrl(rawUrl)) return 'none';
  try {
    const host = new URL(String(rawUrl).trim()).hostname.toLowerCase();
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
      return 'youtube';
    }
    if (host === 'twitch.tv' || host.endsWith('.twitch.tv')) {
      return 'twitch';
    }
    if (host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.watch') {
      return 'facebook';
    }
    return 'custom';
  } catch {
    return 'none';
  }
}

/** Extract an 11-character YouTube video ID from watch, live, or youtu.be URLs. */
export function parseYouTubeVideoId(rawUrl) {
  if (detectStreamProvider(rawUrl) !== 'youtube') return null;
  try {
    const parsed = new URL(String(rawUrl).trim());
    const host = parsed.hostname.toLowerCase();
    let candidate = '';
    if (host === 'youtu.be') {
      candidate = parsed.pathname.split('/').filter(Boolean)[0] || '';
    } else if (parsed.pathname === '/watch') {
      candidate = parsed.searchParams.get('v') || '';
    } else {
      const m = parsed.pathname.match(/^\/(?:live|embed|shorts)\/([A-Za-z0-9_-]{11})(?:\/|$)/);
      candidate = m ? m[1] : '';
    }
    return /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/** Extract a Twitch channel login slug from https://twitch.tv/<channel>. */
export function parseTwitchChannel(rawUrl) {
  if (detectStreamProvider(rawUrl) !== 'twitch') return null;
  try {
    const parsed = new URL(String(rawUrl).trim());
    const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
    if (!seg || ['videos', 'directory', 'settings', 'downloads'].includes(seg.toLowerCase())) {
      return null;
    }
    return /^[A-Za-z0-9_]{2,32}$/.test(seg) ? seg.toLowerCase() : null;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(fetchFn, url, options = {}, timeoutMs = STREAM_HEALTH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      ...options,
      signal: controller.signal,
      redirect: 'error',
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * M-25: Perform an HTTPS HEAD probe pinned directly to the verified public IP
 * returned by `verifySafePublicHostDns` (preserving TLS SNI via `servername` and
 * HTTP `Host` header, while refusing all 3xx redirects) so DNS rebinding between
 * `dns.lookup` and TCP connect can never hit private/loopback/metadata addresses.
 */
export function probePinnedHttpsHead(parsedUrl, pinnedIp, timeoutMs = STREAM_HEALTH_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const ip = String(pinnedIp || '').trim();
    if (!ip || isPrivateOrBlockedHost(ip)) {
      reject(new Error('BLOCKED_PINNED_IP'));
      return;
    }
    const family = ip.includes(':') ? 6 : 4;
    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsedUrl.hostname,
        servername: parsedUrl.hostname,
        port: parsedUrl.port ? Number(parsedUrl.port) : 443,
        method: 'HEAD',
        path: `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`,
        headers: {
          Host: parsedUrl.hostname,
          'User-Agent': 'SmarterPoker-Commander-StreamHealth/1.0',
        },
        lookup: (_hostname, opts, cb) => {
          if (typeof opts === 'function') {
            return opts(null, ip, family);
          }
          if (opts && opts.all) {
            return cb(null, [{ address: ip, family }]);
          }
          return cb(null, ip, family);
        },
      },
      (res) => {
        res.resume();
        const status = Number(res.statusCode) || 0;
        if (status >= 300 && status < 400) {
          reject(new Error('REDIRECT_BLOCKED'));
          return;
        }
        resolve({ status, ok: status >= 200 && status < 300, pinnedIp: ip });
      }
    );
    const timer = setTimeout(() => {
      req.destroy(new Error('STREAM_PROBE_TIMEOUT'));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.on('close', () => {
      clearTimeout(timer);
    });
    req.end();
  });
}

/**
 * Resolve a hostname's A/AAAA records via `dns.lookup(..., { all: true })` and
 * reject if ANY resolved IP falls inside loopback, RFC1918, link-local/metadata,
 * CGNAT, ULA, or non-global-unicast ranges (prevents DNS-rebinding SSRF).
 * Fails closed on DNS lookup error, empty answer, or timeout.
 */
export async function verifySafePublicHostDns(
  hostname,
  { lookupImpl = dns.lookup, timeoutMs = STREAM_HEALTH_TIMEOUT_MS } = {}
) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || isPrivateOrBlockedHost(host)) {
    return { safe: false, reason: 'BLOCKED_HOST', addresses: [] };
  }
  if (typeof lookupImpl !== 'function') {
    return { safe: false, reason: 'DNS_UNAVAILABLE', addresses: [] };
  }
  const dnsBudgetMs = Math.max(200, Math.min(Number(timeoutMs) || STREAM_HEALTH_TIMEOUT_MS, 2000));
  let timer = null;
  try {
    const records = await Promise.race([
      Promise.resolve(lookupImpl(host, { all: true, verbatim: true })),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), dnsBudgetMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    if (!Array.isArray(records) || records.length === 0) {
      return { safe: false, reason: 'DNS_EMPTY', addresses: [] };
    }
    const addresses = records
      .map((rec) => (typeof rec === 'string' ? rec : rec?.address))
      .filter((addr) => typeof addr === 'string' && addr.trim().length > 0)
      .map((addr) => addr.trim());
    if (addresses.length === 0) {
      return { safe: false, reason: 'DNS_EMPTY', addresses: [] };
    }
    for (const addr of addresses) {
      if (isPrivateOrBlockedHost(addr)) {
        return { safe: false, reason: 'PRIVATE_IP_RESOLVED', addresses };
      }
    }
    return { safe: true, reason: 'OK', addresses };
  } catch {
    return { safe: false, reason: 'DNS_LOOKUP_FAILED', addresses: [] };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Inspect a single feature table's broadcast URL with strict timeout and
 * truthful telemetry_mode ('api' | 'oembed' | 'manual'). Never fakes viewers.
 */
export async function inspectSingleStreamHealth(
  streamRow,
  {
    env = process.env,
    fetchImpl = globalThis.fetch,
    lookupImpl = dns.lookup,
    timeoutMs = STREAM_HEALTH_TIMEOUT_MS,
    nowIso = new Date().toISOString(),
  } = {}
) {
  const overlay = streamRow?.overlay_config && typeof streamRow.overlay_config === 'object'
    ? streamRow.overlay_config
    : {};
  const watchUrl = typeof (overlay.watchUrl || overlay.watch_url) === 'string'
    ? String(overlay.watchUrl || overlay.watch_url).trim()
    : '';
  const hasWatchUrl = watchUrl.length > 0;
  const safeUrl = isSafePublicStreamUrl(watchUrl);
  const provider = safeUrl ? detectStreamProvider(watchUrl) : 'none';
  const commanderStatus = streamRow?.status === 'live' ? 'live' : 'offline';

  const base = {
    table_id: streamRow?.table_id || null,
    table_number: streamRow?.table_number ?? null,
    commander_status: commanderStatus,
    stream_title: typeof overlay.streamTitle === 'string' ? overlay.streamTitle : '',
    watch_url: safeUrl ? watchUrl : '',
    provider,
    telemetry_mode: 'manual',
    live_status: commanderStatus === 'live' ? 'marked_live' : 'offline',
    concurrent_viewers: null,
    reachable: null,
    oembed_title: null,
    oembed_author: null,
    checked_at: nowIso,
    note: '',
  };

  if (!hasWatchUrl) {
    return {
      ...base,
      note: 'No Public Watch URL Configured. Using Manual Status Tracking.',
    };
  }

  if (!safeUrl) {
    return {
      ...base,
      reachable: false,
      note: 'Watch URL Must Be A Valid Public HTTPS Link.',
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ...base,
      note: 'HTTP Client Unavailable For Stream Health Check.',
    };
  }

  const ytKey = typeof env?.YOUTUBE_API_KEY === 'string' ? env.YOUTUBE_API_KEY.trim() : '';
  const twitchClientId = typeof env?.TWITCH_CLIENT_ID === 'string' ? env.TWITCH_CLIENT_ID.trim() : '';
  const twitchToken = typeof env?.TWITCH_ACCESS_TOKEN === 'string' ? env.TWITCH_ACCESS_TOKEN.trim() : '';

  // 1. Official YouTube Data API v3 when YOUTUBE_API_KEY is configured and video ID is present
  if (provider === 'youtube' && ytKey) {
    const videoId = parseYouTubeVideoId(watchUrl);
    if (videoId) {
      try {
        const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails,snippet&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(ytKey)}`;
        const resp = await fetchWithTimeout(fetchImpl, apiUrl, { method: 'GET' }, timeoutMs);
        if (resp?.ok) {
          const payload = await resp.json().catch(() => null);
          const item = Array.isArray(payload?.items) ? payload.items[0] : null;
          if (item) {
            const details = item.liveStreamingDetails || {};
            const rawConcurrent = details.concurrentViewers;
            const parsedViewers = rawConcurrent !== undefined && rawConcurrent !== null && /^\d+$/.test(String(rawConcurrent))
              ? Number(rawConcurrent)
              : null;
            const liveContent = String(item.snippet?.liveBroadcastContent || '').toLowerCase();
            const isLive = liveContent === 'live' || (Boolean(details.actualStartTime) && !details.actualEndTime);
            const liveStatus = isLive ? 'live' : (liveContent === 'upcoming' ? 'upcoming' : 'offline');
            return {
              ...base,
              telemetry_mode: 'api',
              live_status: liveStatus,
              concurrent_viewers: isLive ? parsedViewers : null,
              reachable: true,
              oembed_title: item.snippet?.title || null,
              oembed_author: item.snippet?.channelTitle || null,
              note: isLive ? 'Verified Live Via YouTube API.' : 'YouTube Broadcast Is Not Currently Live.',
            };
          }
          return {
            ...base,
            telemetry_mode: 'api',
            live_status: 'offline',
            concurrent_viewers: null,
            reachable: false,
            note: 'YouTube Video Not Found.',
          };
        }
      } catch {
        // Fall through cleanly to oEmbed / manual without leaking API keys
      }
    }
  }

  // 2. Official Twitch Helix API when TWITCH_CLIENT_ID + TWITCH_ACCESS_TOKEN are configured
  if (provider === 'twitch' && twitchClientId && twitchToken) {
    const channel = parseTwitchChannel(watchUrl);
    if (channel) {
      try {
        const apiUrl = `https://api.twitch.tv/helix/streams?user_login=${encodeURIComponent(channel)}`;
        const resp = await fetchWithTimeout(
          fetchImpl,
          apiUrl,
          {
            method: 'GET',
            headers: {
              'Client-Id': twitchClientId,
              Authorization: `Bearer ${twitchToken}`,
            },
          },
          timeoutMs
        );
        if (resp?.ok) {
          const payload = await resp.json().catch(() => null);
          const stream = Array.isArray(payload?.data) ? payload.data[0] : null;
          if (stream && String(stream.type || '').toLowerCase() === 'live') {
            const vc = Number(stream.viewer_count);
            return {
              ...base,
              telemetry_mode: 'api',
              live_status: 'live',
              concurrent_viewers: Number.isFinite(vc) && vc >= 0 ? Math.round(vc) : null,
              reachable: true,
              oembed_title: stream.title || null,
              oembed_author: stream.user_name || channel,
              note: 'Verified Live Via Twitch API.',
            };
          }
          return {
            ...base,
            telemetry_mode: 'api',
            live_status: 'offline',
            concurrent_viewers: null,
            reachable: true,
            oembed_author: channel,
            note: 'Twitch Channel Is Currently Offline.',
          };
        }
      } catch {
        // Fall through cleanly without exposing credentials
      }
    }
  }

  // 3. Public YouTube oEmbed validation (no API key required; never fakes viewers)
  if (provider === 'youtube') {
    try {
      const oembedUrl = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`;
      const resp = await fetchWithTimeout(fetchImpl, oembedUrl, { method: 'GET' }, timeoutMs);
      if (resp?.ok) {
        const meta = await resp.json().catch(() => null);
        return {
          ...base,
          telemetry_mode: 'oembed',
          live_status: commanderStatus === 'live' ? 'marked_live' : 'offline',
          concurrent_viewers: null,
          reachable: true,
          oembed_title: typeof meta?.title === 'string' ? meta.title : null,
          oembed_author: typeof meta?.author_name === 'string' ? meta.author_name : null,
          note: 'Watch URL Verified Via YouTube oEmbed. Add YOUTUBE_API_KEY For Live Viewer Count.',
        };
      }
      return {
        ...base,
        telemetry_mode: 'oembed',
        live_status: commanderStatus === 'live' ? 'marked_live' : 'offline',
        concurrent_viewers: null,
        reachable: false,
        note: 'YouTube Watch URL Could Not Be Verified Via oEmbed.',
      };
    } catch {
      return {
        ...base,
        telemetry_mode: 'oembed',
        live_status: commanderStatus === 'live' ? 'marked_live' : 'offline',
        concurrent_viewers: null,
        reachable: false,
        note: 'YouTube oEmbed Check Timed Out Or Was Unreachable.',
      };
    }
  }

  // 4. Safe public HTTPS HEAD reachability check for non-YouTube URLs when API keys are absent.
  // Resolve DNS via dns.lookup({ all: true }) FIRST and reject any private/loopback/metadata IP
  // before making any outbound network connection, and reject all 3xx redirects.
  try {
    const parsedWatch = new URL(watchUrl);
    const dnsVerdict = await verifySafePublicHostDns(parsedWatch.hostname, {
      lookupImpl,
      timeoutMs,
    });
    if (!dnsVerdict.safe) {
      return {
        ...base,
        telemetry_mode: 'manual',
        reachable: false,
        concurrent_viewers: null,
        note: 'Watch URL Resolved To A Private Or Blocked Network Address.',
      };
    }

    const pinnedIp = dnsVerdict.addresses[0];
    let resp;
    if (fetchImpl === globalThis.fetch) {
      resp = await probePinnedHttpsHead(parsedWatch, pinnedIp, timeoutMs);
    } else {
      resp = await fetchWithTimeout(
        fetchImpl,
        watchUrl,
        {
          method: 'HEAD',
          redirect: 'error',
          headers: { Host: parsedWatch.hostname, 'x-pinned-ip': pinnedIp },
        },
        timeoutMs
      );
    }
    const ok = Boolean(resp && !resp.redirected && resp.status >= 200 && resp.status < 300);
    return {
      ...base,
      telemetry_mode: 'manual',
      reachable: ok,
      concurrent_viewers: null,
      note: ok
        ? 'Watch URL Reachable. Add Platform API Keys For Live Viewer Telemetry.'
        : 'Watch URL Returned An Error Or Redirected.',
    };
  } catch {
    return {
      ...base,
      telemetry_mode: 'manual',
      reachable: false,
      concurrent_viewers: null,
      note: 'Watch URL Reachability Check Timed Out.',
    };
  }
}

/** Choose overall venue telemetry mode across inspected tables. */
export function resolveOverallTelemetryMode(items) {
  const list = Array.isArray(items) ? items : [];
  if (list.some((item) => item.telemetry_mode === 'api')) return 'api';
  if (list.some((item) => item.telemetry_mode === 'oembed')) return 'oembed';
  return 'manual';
}

// Auth: STAFF - requires valid staff session + SUPERVISOR_ROLES + venue isolation
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const _staff = await guardStaff(req, res);
    if (!_staff) return;
    if (denyUnlessRole(res, _staff, SUPERVISOR_ROLES, 'Streaming Health')) return;

    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? _staff.venue_id)
      : (req.body?.venue_id ?? req.query?.venue_id ?? _staff.venue_id);
    if (rawVenueId === undefined || rawVenueId === null || rawVenueId === '') {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, _staff, { venue_id: rawVenueId }, 'Streaming Health')) return;
    const venueId = _staff.venue_id;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const [tablesRes, streamsRes] = await Promise.all([
        supabase
          .from('commander_tables')
          .select('id, table_number, status')
          .eq('venue_id', venueId)
          .order('table_number')
          .limit(100),
        supabase
          .from('commander_streams')
          .select('id, table_id, status, platforms, delay_minutes, overlay_config, started_at, ended_at')
          .eq('venue_id', venueId)
          .limit(100),
      ]);

      if (tablesRes.error) {
        console.warn('[streaming/health] tables query error:', tablesRes.error.message || tablesRes.error);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Load Streaming Health' },
        });
      }
      if (streamsRes.error) {
        console.warn('[streaming/health] streams query error:', streamsRes.error.message || streamsRes.error);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Load Streaming Health' },
        });
      }

      const tableById = new Map((tablesRes.data || []).map((t) => [String(t.id), t]));
      const streamRows = (streamsRes.data || []).map((s) => {
        const tbl = tableById.get(String(s.table_id));
        return {
          ...s,
          table_number: tbl?.table_number ?? null,
        };
      });

      const checkedAt = new Date().toISOString();
      const targets = streamRows.slice(0, 12);
      const checks = await Promise.all(
        targets.map((row) => inspectSingleStreamHealth(row, { nowIso: checkedAt }))
      );

      const telemetryMode = resolveOverallTelemetryMode(checks);
      const apiConfigured = {
        youtube: Boolean(process.env.YOUTUBE_API_KEY && String(process.env.YOUTUBE_API_KEY).trim()),
        twitch: Boolean(
          process.env.TWITCH_CLIENT_ID
          && String(process.env.TWITCH_CLIENT_ID).trim()
          && process.env.TWITCH_ACCESS_TOKEN
          && String(process.env.TWITCH_ACCESS_TOKEN).trim()
        ),
      };

      return res.status(200).json({
        success: true,
        data: {
          telemetry_mode: telemetryMode,
          api_configured: apiConfigured,
          checked_at: checkedAt,
          streams: checks,
        },
      });
    }

    // POST /api/commander/streaming/health - Lobby TV Auto-Switch Sync
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.action !== 'sync_lobby_tv') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unsupported Streaming Health Action' },
      });
    }

    const deviceId = typeof body.device_id === 'string' ? body.device_id.trim().slice(0, 128) : '';
    if (!deviceId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Lobby TV Device ID Required' },
      });
    }

    const modeRaw = String(body.mode || (body.go_live === true ? 'live' : body.go_live === false ? 'off_air' : '')).trim().toLowerCase();
    if (!['live', 'off_air'].includes(modeRaw)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Sync Mode Must Be Live Or Off Air' },
      });
    }

    const { data: display, error: dispErr } = await supabase
      .from('commander_table_displays')
      .select('id, device_id, device_name, device_type, venue_id, display_mode, rotation_screens, rotation_interval, clock_tournament_id, config, updated_at')
      .eq('device_id', deviceId)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (dispErr) {
      console.warn('[streaming/health] display read error:', dispErr.message || dispErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Lobby TV' },
      });
    }
    if (!display || isInternalPairingRow(display)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Lobby TV Display Not Found' },
      });
    }
    if (!isTvDevice(display)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Target Device Must Be A Room TV Display' },
      });
    }
    if (denyCrossVenue(res, _staff, display, 'Lobby TV')) return;

    const expectedUpdatedAt = readExpectedUpdatedAt(body, req.headers);
    if (expectedUpdatedAt && !timestampsMatch(display.updated_at, expectedUpdatedAt)) {
      return sendConcurrentModification(res, display.updated_at);
    }

    const currentCfg = display.config && typeof display.config === 'object' && !Array.isArray(display.config)
      ? { ...display.config }
      : {};

    let updates;
    let syncedAction;

    if (modeRaw === 'live') {
      const nextCfg = { ...currentCfg };
      if (display.display_mode !== 'stream_overlay' && !nextCfg.pre_stream_restore) {
        nextCfg.pre_stream_restore = {
          display_mode: display.display_mode || 'rotation',
          rotation_screens: Array.isArray(display.rotation_screens) ? display.rotation_screens : [],
          rotation_interval: Number(display.rotation_interval) || 30,
          clock_tournament_id: display.clock_tournament_id || null,
        };
      }
      let cleanTournamentId = null;
      if (body.tournament_id !== undefined && body.tournament_id !== null && String(body.tournament_id).trim() !== '') {
        const rawTid = typeof body.tournament_id === 'string' ? body.tournament_id.trim() : '';
        if (!UUID_RE.test(rawTid)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Invalid Tournament ID' },
          });
        }
        const { data: ev, error: evErr } = await supabase
          .from('commander_tournaments')
          .select('id')
          .eq('id', rawTid)
          .eq('venue_id', venueId)
          .maybeSingle();
        if (evErr) {
          console.warn('[streaming/health] tournament lookup error:', evErr.message || evErr);
          return res.status(500).json({
            success: false,
            error: { code: 'SERVER_ERROR', message: 'Failed To Verify Tournament' },
          });
        }
        if (!ev) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Unavailable In This Venue' },
          });
        }
        cleanTournamentId = rawTid;
      }
      const tableNum = body.table_number != null && Number.isFinite(Number(body.table_number))
        ? Math.round(Number(body.table_number))
        : null;
      nextCfg.stream_overlay = {
        ...(cleanTournamentId ? { tournament_id: cleanTournamentId } : {}),
        ...(tableNum !== null ? { table_number: tableNum } : {}),
        bg: body.bg === 'chroma' ? 'chroma' : 'transparent',
        position: body.position === 'top' ? 'top' : 'bottom',
      };
      if (JSON.stringify(nextCfg).length > 4000) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Display Configuration Exceeds Size Limit' },
        });
      }
      updates = {
        display_mode: 'stream_overlay',
        ...(cleanTournamentId ? { clock_tournament_id: cleanTournamentId } : {}),
        config: nextCfg,
        updated_at: nextUpdatedAt(display.updated_at),
      };
      syncedAction = 'assigned_overlay';
    } else {
      const nextCfg = { ...currentCfg };
      const savedRestore = nextCfg.pre_stream_restore && typeof nextCfg.pre_stream_restore === 'object'
        ? nextCfg.pre_stream_restore
        : null;
      delete nextCfg.pre_stream_restore;
      delete nextCfg.stream_overlay;
      const fallback = standardFor(display);
      const restoredTournamentId = savedRestore && Object.prototype.hasOwnProperty.call(savedRestore, 'clock_tournament_id')
        ? (savedRestore.clock_tournament_id ?? null)
        : (display.clock_tournament_id ?? null);
      updates = {
        display_mode: savedRestore?.display_mode || fallback.display_mode || 'rotation',
        rotation_screens: Array.isArray(savedRestore?.rotation_screens)
          ? savedRestore.rotation_screens
          : fallback.rotation_screens,
        rotation_interval: Number(savedRestore?.rotation_interval) || fallback.rotation_interval || 30,
        clock_tournament_id: restoredTournamentId,
        config: nextCfg,
        updated_at: nextUpdatedAt(display.updated_at),
      };
      syncedAction = 'restored_board';
    }

    let casUpdate = supabase
      .from('commander_table_displays')
      .update(updates)
      .eq('device_id', deviceId)
      .eq('venue_id', venueId);
    casUpdate = display.updated_at != null
      ? casUpdate.eq('updated_at', display.updated_at)
      : casUpdate.is('updated_at', null);

    const { data: updated, error: updateErr } = await casUpdate
      .select()
      .maybeSingle();

    if (updateErr) {
      console.warn('[streaming/health] display update error:', updateErr?.message || updateErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Sync Lobby TV' },
      });
    }
    if (!updated) {
      return sendConcurrentModification(res, null);
    }

    return res.status(200).json({
      success: true,
      data: {
        display: updated,
        synced_action: syncedAction,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error /streaming/health]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
