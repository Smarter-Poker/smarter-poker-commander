#!/usr/bin/env node
/**
 * Local-LAN Tournament Clock & Waitlist Failover Mirror (Phase 5 - P5-16)
 *
 * Lightweight zero-dependency Node HTTP + SSE server for building-LAN failover
 * during a WAN outage:
 *  - Deterministic local tournament clock ticking (`computeDeterministicClockState`)
 *    without drift across reconnects
 *  - Local waitlist snapshot & mutation journal (`GET /state`, `POST /waitlist`, `POST /clock`)
 *  - Server-Sent Events stream (`GET /events`) for wall TVs & brush tablets
 *  - Clean HMAC-SHA256 signed `failover_reconcile` payload (`POST /reconcile-payload`)
 *    for `POST /api/system/lan-relay-sync` upon WAN restore
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const MAX_BODY_BYTES = 256 * 1024;

function stableJson(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

/**
 * Pure deterministic tournament clock calculator during WAN outage.
 * Advances across blind levels using wall-clock delta from `anchor_ms`
 * without setInterval drift.
 */
export function computeDeterministicClockState(clockState, nowMs = Date.now()) {
  if (!clockState || typeof clockState !== 'object') {
    return {
      tournament_id: null,
      status: 'idle',
      paused: true,
      current_level: 1,
      small_blind: 100,
      big_blind: 200,
      ante: 0,
      remaining_sec: 0,
      levels: [],
      computed_at_ms: nowMs,
    };
  }

  const levels = Array.isArray(clockState.levels) && clockState.levels.length > 0
    ? clockState.levels
    : [{
        level: Number(clockState.current_level) || 1,
        small_blind: Number(clockState.small_blind) || 100,
        big_blind: Number(clockState.big_blind) || 200,
        ante: Number(clockState.ante) || 0,
        duration_sec: Math.max(60, Number(clockState.level_duration_sec) || 1200),
      }];

  let levelIdx = Math.max(
    0,
    Math.min(
      levels.length - 1,
      Number.isInteger(clockState.current_level_index)
        ? clockState.current_level_index
        : Math.max(0, (Number(clockState.current_level) || 1) - 1),
    ),
  );

  let remainingSec = Math.max(0, Math.floor(Number(clockState.remaining_sec ?? levels[levelIdx].duration_sec) || 0));
  const paused = clockState.paused === true || clockState.status === 'paused';
  const anchorMs = Number.isFinite(Number(clockState.anchor_ms)) ? Number(clockState.anchor_ms) : nowMs;

  if (!paused) {
    let elapsedSec = Math.max(0, Math.floor((nowMs - anchorMs) / 1000));
    while (elapsedSec > 0) {
      if (elapsedSec < remainingSec) {
        remainingSec -= elapsedSec;
        elapsedSec = 0;
      } else {
        elapsedSec -= remainingSec;
        if (levelIdx + 1 < levels.length) {
          levelIdx += 1;
          remainingSec = Math.max(1, Math.floor(Number(levels[levelIdx].duration_sec) || 1200));
        } else {
          remainingSec = 0;
          elapsedSec = 0;
        }
      }
    }
  }

  const activeLevel = levels[levelIdx] || levels[0];
  return {
    tournament_id: clockState.tournament_id ?? null,
    tournament_name: clockState.tournament_name || 'Local Failover Tournament',
    status: paused ? 'paused' : (remainingSec === 0 && levelIdx === levels.length - 1 ? 'finished' : 'running'),
    paused,
    current_level_index: levelIdx,
    current_level: Number(activeLevel.level) || (levelIdx + 1),
    small_blind: Number(activeLevel.small_blind) || 0,
    big_blind: Number(activeLevel.big_blind) || 0,
    ante: Number(activeLevel.ante) || 0,
    remaining_sec: remainingSec,
    levels,
    computed_at_ms: nowMs,
  };
}

/**
 * Computes canonical HMAC-SHA256 manifest for a `failover_reconcile` payload.
 */
export function computeFailoverManifestSha256(payload, signingSecret) {
  const secret = String(signingSecret || '');
  if (!secret) throw new Error('LAN failover signing secret is required');
  const canonical = stableJson({
    schema: 'commander.lan_failover_reconcile.v1',
    venue_id: Number(payload.venue_id),
    batch_id: String(payload.batch_id || ''),
    relay_node_id: String(payload.relay_node_id || ''),
    outage_started_at: String(payload.outage_started_at || ''),
    clock_snapshot: payload.clock_snapshot || null,
    waitlist_events: Array.isArray(payload.waitlist_events) ? payload.waitlist_events : [],
  });
  return crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

/**
 * Builds a clean, signed `failover_reconcile` payload for WAN restore.
 */
export function buildFailoverReconcilePayload({
  venueId,
  batchId = null,
  relayNodeId = 'lan-failover-bridge',
  outageStartedAt = new Date().toISOString(),
  clockState = null,
  waitlistEvents = [],
  signingSecret,
  nowMs = Date.now(),
} = {}) {
  const resolvedBatchId = String(batchId || `failover-${venueId}-${nowMs}-${crypto.randomBytes(4).toString('hex')}`);
  const clockSnapshot = clockState ? computeDeterministicClockState(clockState, nowMs) : null;
  const base = {
    action: 'failover_reconcile',
    venue_id: Number(venueId),
    batch_id: resolvedBatchId,
    relay_node_id: String(relayNodeId || 'lan-failover-bridge'),
    outage_started_at: String(outageStartedAt),
    reconciled_at: new Date(nowMs).toISOString(),
    clock_snapshot: clockSnapshot,
    waitlist_events: Array.isArray(waitlistEvents) ? waitlistEvents : [],
  };
  return {
    ...base,
    manifest_sha256: computeFailoverManifestSha256(base, signingSecret),
  };
}

/**
 * Verifies a `failover_reconcile` payload manifest in constant time.
 */
export function verifyFailoverReconcilePayload(payload, signingSecret) {
  if (!payload || typeof payload !== 'object') {
    return { valid: false, code: 'INVALID_PAYLOAD', error: 'Reconcile payload is required' };
  }
  const actual = String(payload.manifest_sha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(actual)) {
    return { valid: false, code: 'INVALID_MANIFEST', error: 'manifest_sha256 must be a 64-char hex HMAC' };
  }
  const expected = computeFailoverManifestSha256(payload, signingSecret);
  const actualBuf = Buffer.from(actual, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { valid: false, code: 'MANIFEST_MISMATCH', error: 'Failover reconcile HMAC signature mismatch' };
  }
  return { valid: true, manifest_sha256: expected };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(data));
}

/**
 * Creates a lightweight HTTP + SSE LAN failover mirror server.
 */
export function createLanFailoverRelayServer({
  venueId = 1,
  relayNodeId = 'lan-failover-bridge',
  signingSecret = process.env.COMMANDER_LAN_RELAY_SECRET || 'local-dev-lan-secret',
  initialClock = null,
  initialWaitlist = [],
} = {}) {
  const startedAt = Date.now();
  const outageStartedAt = new Date(startedAt).toISOString();
  let clockState = initialClock ? { ...initialClock, anchor_ms: initialClock.anchor_ms ?? startedAt } : null;
  let waitlist = Array.isArray(initialWaitlist) ? initialWaitlist.map((w) => ({ ...w })) : [];
  const waitlistEvents = [];
  const sseClients = new Set();

  function broadcastSse(eventName, payload) {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function snapshotNow() {
    return {
      venue_id: Number(venueId),
      relay_node_id: relayNodeId,
      outage_started_at: outageStartedAt,
      clock: clockState ? computeDeterministicClockState(clockState, Date.now()) : null,
      waitlist,
      pending_events_count: waitlistEvents.length,
      server_now: new Date().toISOString(),
    };
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        mode: 'lan_failover',
        venue_id: Number(venueId),
        relay_node_id: relayNodeId,
        uptime_ms: Date.now() - startedAt,
      });
    }

    if (req.method === 'GET' && url.pathname === '/state') {
      return sendJson(res, 200, { success: true, data: snapshotNow() });
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      sseClients.add(res);
      res.write(`event: snapshot\ndata: ${JSON.stringify(snapshotNow())}\n\n`);
      const timer = setInterval(() => {
        try {
          res.write(`event: clock_tick\ndata: ${JSON.stringify(snapshotNow())}\n\n`);
        } catch {
          clearInterval(timer);
          sseClients.delete(res);
        }
      }, 1000);
      req.on('close', () => {
        clearInterval(timer);
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/waitlist') {
      try {
        const body = await readJsonBody(req);
        const op = String(body.op || 'waitlist_join');
        const eventId = `lan-wl-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        const clientTs = new Date().toISOString();

        if (op === 'waitlist_join') {
          const entry = {
            id: String(body.entry_id || eventId),
            player_name: String(body.player_name || 'Walk-In').slice(0, 80),
            game_type: String(body.game_type || 'nlh').toLowerCase(),
            stakes: String(body.stakes || '1/3').slice(0, 32),
            status: 'waiting',
            created_at: clientTs,
          };
          waitlist.push(entry);
          waitlistEvents.push({ event_id: eventId, event_type: 'waitlist_join', client_ts: clientTs, payload: entry });
        } else if (op === 'waitlist_call' && body.entry_id) {
          const target = waitlist.find((w) => String(w.id) === String(body.entry_id));
          if (target) target.status = 'called';
          waitlistEvents.push({ event_id: eventId, event_type: 'waitlist_call', client_ts: clientTs, payload: { entry_id: String(body.entry_id) } });
        } else if (op === 'waitlist_remove' && body.entry_id) {
          waitlist = waitlist.filter((w) => String(w.id) !== String(body.entry_id));
          waitlistEvents.push({ event_id: eventId, event_type: 'waitlist_remove', client_ts: clientTs, payload: { entry_id: String(body.entry_id) } });
        } else {
          return sendJson(res, 400, { success: false, error: 'Unsupported waitlist operation' });
        }

        const snap = snapshotNow();
        broadcastSse('waitlist_update', snap);
        return sendJson(res, 200, { success: true, data: snap });
      } catch (err) {
        return sendJson(res, 400, { success: false, error: err?.message || 'Bad Request' });
      }
    }

    if (req.method === 'POST' && url.pathname === '/clock') {
      try {
        const body = await readJsonBody(req);
        const nowMs = Date.now();
        if (body.action === 'sync_from_wan' && body.clock) {
          clockState = { ...body.clock, anchor_ms: nowMs };
        } else if (clockState) {
          const computed = computeDeterministicClockState(clockState, nowMs);
          if (body.action === 'pause') {
            clockState = { ...computed, paused: true, anchor_ms: nowMs };
          } else if (body.action === 'resume') {
            clockState = { ...computed, paused: false, anchor_ms: nowMs };
          } else if (body.action === 'advance_level') {
            const nextIdx = Math.min((computed.levels.length || 1) - 1, computed.current_level_index + 1);
            clockState = {
              ...computed,
              current_level_index: nextIdx,
              remaining_sec: computed.levels[nextIdx]?.duration_sec || 1200,
              anchor_ms: nowMs,
            };
          }
        }
        const snap = snapshotNow();
        broadcastSse('clock_tick', snap);
        return sendJson(res, 200, { success: true, data: snap });
      } catch (err) {
        return sendJson(res, 400, { success: false, error: err?.message || 'Bad Request' });
      }
    }

    if (req.method === 'POST' && url.pathname === '/reconcile-payload') {
      const payload = buildFailoverReconcilePayload({
        venueId,
        relayNodeId,
        outageStartedAt,
        clockState,
        waitlistEvents,
        signingSecret,
      });
      return sendJson(res, 200, { success: true, data: payload });
    }

    return sendJson(res, 404, { success: false, error: 'Not Found' });
  });

  return { server, snapshotNow, getWaitlistEvents: () => [...waitlistEvents] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const venueArgIdx = process.argv.indexOf('--venue');
  const portArgIdx = process.argv.indexOf('--port');
  const venueId = venueArgIdx !== -1 ? Number(process.argv[venueArgIdx + 1]) : 1;
  const port = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : 8788;
  const { server } = createLanFailoverRelayServer({ venueId });
  server.listen(port, '0.0.0.0', () => {
    console.log(`[lan-failover-relay] listening on 0.0.0.0:${port} for venue ${venueId}`);
  });
}
