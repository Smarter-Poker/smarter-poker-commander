#!/usr/bin/env node
/**
 * Club Commander Busy-Night Load & Concurrency Benchmark CLI (P6-20)
 *
 * Usage:
 *   node scripts/ops/busy-night-load-test.mjs --mode harness
 *   node scripts/ops/busy-night-load-test.mjs --base-url http://127.0.0.1:3004 --concurrency 25 --duration-sec 10
 *   node scripts/ops/busy-night-load-test.mjs --base-url https://commander.smarter.poker --read-only-health
 *
 * Safety Invariant (Exit Code 2):
 *   Refuses any non-loopback or live production target (`commander.smarter.poker`,
 *   `smarter.poker`, `*.supabase.co`, `*.vercel.app`, or any non-127.0.0.1/localhost
 *   origin) for write/mixed workloads so synthetic traffic can NEVER touch live players
 *   or production financial ledgers.
 */
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  deadlineElapsed,
  nextCallTimestamp,
  callWindowMinutes,
} from '../../src/lib/commander/waitlistDeadline.js';
import {
  isPendingKioskMembership,
  kioskMembershipNeedsPayment,
} from '../../src/lib/commander/kioskMembership.js';

export const PRODUCTION_SAFETY_EXIT_CODE = 2;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const BLOCKED_PRODUCTION_HOST_RE = /(?:^|\.)(?:smarter\.poker|supabase\.co|vercel\.app)$/i;

/**
 * Parse CLI arguments into normalized benchmark configuration.
 */
export function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    mode: null,
    baseUrl: '',
    concurrency: 25,
    totalRequests: 240,
    durationSec: 0,
    jitterMs: 3,
    readOnlyHealth: false,
    json: false,
    venueId: 9601,
    tournamentId: '11111111-9601-4111-8111-000000009601',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '').trim();
    const next = () => (i + 1 < argv.length ? String(argv[(i += 1)] || '').trim() : '');
    if (arg === '--mode') opts.mode = next().toLowerCase();
    else if (arg.startsWith('--mode=')) opts.mode = arg.slice('--mode='.length).toLowerCase();
    else if (arg === '--base-url') opts.baseUrl = next();
    else if (arg.startsWith('--base-url=')) opts.baseUrl = arg.slice('--base-url='.length);
    else if (arg === '--concurrency') opts.concurrency = Number(next());
    else if (arg.startsWith('--concurrency=')) opts.concurrency = Number(arg.slice('--concurrency='.length));
    else if (arg === '--total-requests') opts.totalRequests = Number(next());
    else if (arg.startsWith('--total-requests=')) opts.totalRequests = Number(arg.slice('--total-requests='.length));
    else if (arg === '--duration-sec') opts.durationSec = Number(next());
    else if (arg.startsWith('--duration-sec=')) opts.durationSec = Number(arg.slice('--duration-sec='.length));
    else if (arg === '--jitter-ms') opts.jitterMs = Number(next());
    else if (arg.startsWith('--jitter-ms=')) opts.jitterMs = Number(arg.slice('--jitter-ms='.length));
    else if (arg === '--read-only-health') opts.readOnlyHealth = true;
    else if (arg === '--json') opts.json = true;
  }

  if (!opts.mode) {
    opts.mode = opts.baseUrl ? 'external' : 'harness';
  }
  opts.concurrency = Math.max(1, Math.min(200, Math.round(Number(opts.concurrency) || 25)));
  opts.totalRequests = Math.max(1, Math.min(20_000, Math.round(Number(opts.totalRequests) || 240)));
  opts.durationSec = Math.max(0, Math.min(120, Number(opts.durationSec) || 0));
  opts.jitterMs = Math.max(0, Math.min(50, Number(opts.jitterMs) ?? 3));
  return opts;
}

/**
 * Hard production safety gate.
 * Returns `{ allowed: true, parsedUrl, isLoopback, allowWrites }` or
 * `{ allowed: false, exitCode: 2, reason }`.
 */
export function validateTargetSafety({ mode = 'harness', baseUrl = '', readOnlyHealth = false } = {}) {
  const normalizedMode = String(mode || '').trim().toLowerCase();
  if (normalizedMode === 'harness' && !baseUrl) {
    return {
      allowed: true,
      isLoopback: true,
      allowWrites: true,
      parsedUrl: null,
      reason: 'in_memory_loopback_harness',
    };
  }

  const rawUrl = String(baseUrl || '').trim();
  if (!rawUrl) {
    return {
      allowed: false,
      exitCode: PRODUCTION_SAFETY_EXIT_CODE,
      reason: 'Missing --base-url For External Mode (Or Pass --mode harness)',
    };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      allowed: false,
      exitCode: PRODUCTION_SAFETY_EXIT_CODE,
      reason: `Invalid Target URL: ${rawUrl}`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      exitCode: PRODUCTION_SAFETY_EXIT_CODE,
      reason: `Unsupported URL Protocol: ${parsed.protocol}`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host);
  const isKnownProd = BLOCKED_PRODUCTION_HOST_RE.test(host);

  if (!isLoopback) {
    if (readOnlyHealth) {
      return {
        allowed: true,
        isLoopback: false,
        allowWrites: false,
        parsedUrl: parsed,
        reason: 'read_only_health_probe_only',
      };
    }
    return {
      allowed: false,
      exitCode: PRODUCTION_SAFETY_EXIT_CODE,
      reason: isKnownProd
        ? `Refusing Busy-Night Synthetic Traffic Against Live Production Host "${host}" (Exit 2). Use --mode harness Or Loopback 127.0.0.1.`
        : `Refusing Busy-Night Write/Concurrency Workload Against Non-Loopback Host "${host}" (Exit 2). Only 127.0.0.1 / localhost Are Permitted.`,
    };
  }

  return {
    allowed: true,
    isLoopback: true,
    allowWrites: !readOnlyHealth,
    parsedUrl: parsed,
    reason: 'verified_loopback_target',
  };
}

/**
 * Compute deterministic latency percentiles (p50, p95, p99, min, max, mean) in ms.
 */
export function computePercentiles(samplesMs = []) {
  const valid = samplesMs
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);

  if (valid.length === 0) {
    return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, meanMs: 0 };
  }

  const pick = (pct) => {
    const rank = Math.ceil((pct / 100) * valid.length) - 1;
    const idx = Math.max(0, Math.min(valid.length - 1, rank));
    return Number(valid[idx].toFixed(2));
  };

  const sum = valid.reduce((acc, v) => acc + v, 0);
  return {
    count: valid.length,
    minMs: Number(valid[0].toFixed(2)),
    p50Ms: pick(50),
    p95Ms: pick(95),
    p99Ms: pick(99),
    maxMs: Number(valid[valid.length - 1].toFixed(2)),
    meanMs: Number((sum / valid.length).toFixed(2)),
  };
}

function roundMoney(val) {
  return Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Create an isolated in-memory busy-night poker room fixture (18 active tables,
 * 72 waitlist entries, 140-entry running tournament clock, 96 cage transactions,
 * and 40 checked-in kiosk members) with configurable async DB jitter.
 */
export function createBusyNightInMemoryRoom({
  venueId = 9601,
  tournamentId = '11111111-9601-4111-8111-000000009601',
  jitterMs = 3,
} = {}) {
  const nowMs = Date.now();
  const tables = Array.from({ length: 18 }, (_, idx) => ({
    id: `tbl-${idx + 1}`,
    venue_id: venueId,
    table_number: idx + 1,
    max_seats: 9,
    status: 'in_use',
    mode: idx < 14 ? 'cash' : 'tournament',
  }));

  const games = Array.from({ length: 14 }, (_, idx) => ({
    id: `game-${idx + 1}`,
    venue_id: venueId,
    table_id: `tbl-${idx + 1}`,
    game_type: idx % 3 === 0 ? 'PLO' : 'NLH',
    stakes: idx % 2 === 0 ? '1/3' : '2/5',
    current_players: 8 + (idx % 2),
    max_players: 9,
    status: 'running',
  }));

  const waitlist = Array.from({ length: 72 }, (_, idx) => {
    const isCalled = idx < 6;
    const calledAt = isCalled ? new Date(nowMs - 90_000).toISOString() : null;
    const expiresAt = isCalled ? new Date(nowMs + 390_000).toISOString() : null;
    return {
      id: `00000000-9601-4111-8111-${String(idx + 1).padStart(12, '0')}`,
      venue_id: venueId,
      player_name: `Patron ${idx + 1}`,
      player_phone: `512555${String(1000 + idx).slice(-4)}`,
      game_type: idx % 3 === 0 ? 'PLO' : 'NLH',
      stakes: idx % 2 === 0 ? '1/3' : '2/5',
      position: idx + 1,
      status: isCalled ? 'called' : 'waiting',
      call_count: isCalled ? 1 : 0,
      last_called_at: calledAt,
      call_expires_at: expiresAt,
      hold_expires_at: null,
      created_at: new Date(nowMs - (72 - idx) * 60_000).toISOString(),
    };
  });

  const tournament = {
    id: tournamentId,
    venue_id: venueId,
    name: 'Friday Night $300 Monster Stack',
    status: 'running',
    buyin_amount: 260,
    buyin_fee: 40,
    current_level: 6,
    current_entries: 140,
    players_remaining: 63,
    starting_chips: 30000,
    level_started_at: new Date(nowMs - 8 * 60_000).toISOString(),
    blind_structure: [
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { level: 2, small_blind: 200, big_blind: 300, ante: 300, duration: 20 },
      { level: 3, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
      { is_break: true, duration: 15, label: 'Color-Up Break' },
      { level: 4, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
      { level: 5, small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
      { level: 6, small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
      { level: 7, small_blind: 600, big_blind: 1200, ante: 1200, duration: 20 },
    ],
  };

  const sessions = Array.from({ length: 36 }, (_, idx) => ({
    id: `sess-${idx + 1}`,
    venue_id: venueId,
    table_number: (idx % 12) + 1,
    seat_number: (idx % 9) + 1,
    member_id: `mbr-${idx + 1}`,
    status: 'active',
    started_at: new Date(nowMs - 7200_000).toISOString(),
  }));

  const cashTransactions = Array.from({ length: 96 }, (_, idx) => ({
    id: `tx-${idx + 1}`,
    venue_id: venueId,
    session_id: `sess-${(idx % 36) + 1}`,
    table_number: (idx % 12) + 1,
    type: idx % 4 === 3 ? 'cash_out' : 'buy_in',
    amount: idx % 4 === 3 ? 425 : 300,
    payment_method: 'cash',
    voided_at: null,
    notes: `[member:mbr-${(idx % 36) + 1}]`,
    created_at: new Date(nowMs - (96 - idx) * 45_000).toISOString(),
  }));

  const members = Array.from({ length: 40 }, (_, idx) => ({
    id: `mbr-${idx + 1}`,
    venue_id: venueId,
    qr_code: `CMD-${venueId}-CARD-${idx + 1}`,
    first_name: `Member${idx + 1}`,
    last_name: 'Player',
    membership_status: 'active',
    membership_active: true,
    membership_expires: new Date(nowMs + 30 * 86_400_000).toISOString(),
    time_balance_minutes: 240,
    comp_balance: 38.5,
  }));

  let jitterCounter = 0;
  const simulateDbIo = async () => {
    if (jitterMs <= 0) return;
    jitterCounter = (jitterCounter + 1) % 5;
    const delay = Math.max(0, Math.round(jitterMs * (0.5 + jitterCounter * 0.25)));
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  };

  return {
    venueId,
    tournamentId,
    tables,
    games,
    waitlist,
    tournament,
    sessions,
    cashTransactions,
    members,
    simulateDbIo,
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 65_536) {
        reject(new Error('Payload Too Large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Start an isolated loopback (`127.0.0.1:0`) HTTP harness server executing the
 * 5 busy-night poker-room workloads against `createBusyNightInMemoryRoom`.
 */
export async function startBusyNightHarnessServer(roomOptions = {}) {
  const room = createBusyNightInMemoryRoom(roomOptions);
  const needsPaidMembership = kioskMembershipNeedsPayment('poker_club');

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, mode: 'harness', venue_id: room.venueId });
      }

      // 1. Waitlist Polling (Desk + Lobby TV + Kiosk)
      if (req.method === 'GET' && pathname === '/api/commander/waitlist') {
        await room.simulateDbIo();
        const now = Date.now();
        const active = [];
        for (const entry of room.waitlist) {
          if (entry.venue_id !== room.venueId) continue;
          if (entry.status !== 'waiting' && entry.status !== 'called') continue;
          if (entry.status === 'called' && deadlineElapsed(entry, now)) {
            entry.status = 'passed';
            continue;
          }
          const estMinutes = Math.max(5, entry.position * 4);
          active.push({
            id: entry.id,
            player_name: entry.player_name,
            game_type: entry.game_type,
            stakes: entry.stakes,
            position: entry.position,
            status: entry.status,
            call_window_minutes: callWindowMinutes(entry, 8),
            estimated_wait_minutes: estMinutes,
          });
        }
        return sendJson(res, 200, {
          success: true,
          data: { waitlist: active, active_games: room.games.length },
        });
      }

      // 2. Tournament Clock Status (Wall TVs + TD Tablets + Player Phones)
      if (req.method === 'GET' && pathname === `/api/commander/tournaments/${room.tournamentId}/clock`) {
        await room.simulateDbIo();
        const t = room.tournament;
        const structure = t.blind_structure;
        const idx = Math.max(0, Math.min(structure.length - 1, t.current_level));
        const currentBlind = structure[idx];
        const nextBlind = structure[idx + 1] || null;
        const elapsedSec = Math.floor((Date.now() - Date.parse(t.level_started_at)) / 1000);
        const durationSec = (Number(currentBlind.duration) || 20) * 60;
        const remainingSec = Math.max(0, durationSec - (elapsedSec % durationSec));
        const chipTotal = t.current_entries * t.starting_chips;
        const avgStack = t.players_remaining > 0 ? Math.round(chipTotal / t.players_remaining) : 0;

        return sendJson(res, 200, {
          success: true,
          data: {
            tournament_id: t.id,
            name: t.name,
            status: t.status,
            current_level_index: idx,
            small_blind: currentBlind.small_blind || 0,
            big_blind: currentBlind.big_blind || 0,
            ante: currentBlind.ante || 0,
            next_small_blind: nextBlind?.small_blind || 0,
            next_big_blind: nextBlind?.big_blind || 0,
            seconds_remaining: remainingSec,
            entries: t.current_entries,
            players_remaining: t.players_remaining,
            average_stack: avgStack,
            prize_pool: t.current_entries * t.buyin_amount,
          },
        });
      }

      // 3. Brush Seat Call (Floor / Waitlist Desk write with optimistic version check)
      if (req.method === 'POST' && pathname === '/api/commander/waitlist/call') {
        const body = await readJsonBody(req);
        await room.simulateDbIo();
        const entry = room.waitlist.find((w) => w.id === body.waitlist_id && w.venue_id === room.venueId);
        if (!entry) {
          return sendJson(res, 404, {
            success: false,
            error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' },
          });
        }
        if (entry.status !== 'waiting' && entry.status !== 'called') {
          return sendJson(res, 409, {
            success: false,
            error: { code: 'WAITLIST_CHANGED', message: 'Waitlist Entry Status Changed' },
          });
        }
        const calledAt = nextCallTimestamp(entry);
        const expiresAt = new Date(Date.parse(calledAt) + 8 * 60_000).toISOString();
        entry.status = 'called';
        entry.call_count = (entry.call_count || 0) + 1;
        entry.last_called_at = calledAt;
        entry.call_expires_at = expiresAt;
        entry.called_table_number = Number(body.table_number) || 1;

        return sendJson(res, 200, {
          success: true,
          data: {
            entry_id: entry.id,
            status: entry.status,
            call_count: entry.call_count,
            last_called_at: entry.last_called_at,
            call_expires_at: entry.call_expires_at,
            delivery_mode: 'webpush_first',
          },
        });
      }

      // 4. Cage Session Totals Ledger Read (Cashier Window + Table Reconciliation)
      if (req.method === 'GET' && pathname === '/api/commander/cashier/session-totals') {
        await room.simulateDbIo();
        const tableNum = Number(url.searchParams.get('table_number') || 1);
        const tableSessions = room.sessions.filter(
          (s) => s.venue_id === room.venueId && s.table_number === tableNum && s.status === 'active'
        );
        const sessionIds = new Set(tableSessions.map((s) => s.id));
        let totalBuyIn = 0;
        let totalCashOut = 0;
        let txCount = 0;
        for (const tx of room.cashTransactions) {
          if (tx.voided_at || !sessionIds.has(tx.session_id)) continue;
          txCount += 1;
          if (tx.type === 'buy_in') totalBuyIn = roundMoney(totalBuyIn + tx.amount);
          else if (tx.type === 'cash_out') totalCashOut = roundMoney(totalCashOut + tx.amount);
        }
        return sendJson(res, 200, {
          success: true,
          data: {
            table_number: tableNum,
            active_sessions: tableSessions.length,
            transaction_count: txCount,
            total_buy_in: totalBuyIn,
            total_cash_out: totalCashOut,
            net_table_drop: roundMoney(totalBuyIn - totalCashOut),
          },
        });
      }

      // 5. Self-Service Kiosk Card Balance Lookup
      if (req.method === 'POST' && pathname === '/api/commander/kiosk/account') {
        const body = await readJsonBody(req);
        await room.simulateDbIo();
        const member = room.members.find((m) => m.qr_code === body.qr_code && m.venue_id === room.venueId);
        if (!member) {
          return sendJson(res, 404, { success: false, error: 'Card Not Found' });
        }
        return sendJson(res, 200, {
          success: true,
          data: {
            member: {
              id: member.id,
              first_name: member.first_name,
              membership_active: member.membership_active,
              membership_payment_required: needsPaidMembership && isPendingKioskMembership(member),
              time_balance_minutes: member.time_balance_minutes,
              comp_balance: member.comp_balance,
            },
          },
        });
      }

      return sendJson(res, 404, { success: false, error: 'Route Not Found' });
    } catch (err) {
      return sendJson(res, 500, {
        success: false,
        error: { code: 'HARNESS_INTERNAL_ERROR', message: err?.message || 'Internal Error' },
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    room,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function performHttpRequest(agent, fullUrl, { method = 'GET', body = null } = {}) {
  return new Promise((resolve) => {
    const startMs = performance.now();
    const parsed = new URL(fullUrl);
    const payload = body ? JSON.stringify(body) : null;

    const req = http.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        agent,
        headers: {
          Accept: 'application/json',
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
        },
        timeout: 10_000,
      },
      (res) => {
        res.resume();
        res.on('end', () => {
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 500,
            statusCode: res.statusCode || 0,
            latencyMs: performance.now() - startMs,
            networkError: null,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request Timeout'));
    });

    req.on('error', (err) => {
      resolve({
        ok: false,
        statusCode: 0,
        latencyMs: performance.now() - startMs,
        networkError: err?.message || 'Socket Error',
      });
    });

    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Execute the bounded busy-night concurrency benchmark.
 */
export async function runBusyNightBenchmark(rawOptions = {}) {
  const opts = {
    mode: rawOptions.mode || (rawOptions.baseUrl ? 'external' : 'harness'),
    baseUrl: rawOptions.baseUrl || '',
    concurrency: Math.max(1, Math.min(200, Math.round(Number(rawOptions.concurrency) || 25))),
    totalRequests: Math.max(1, Math.min(20_000, Math.round(Number(rawOptions.totalRequests) || 240))),
    durationSec: Math.max(0, Math.min(120, Number(rawOptions.durationSec) || 0)),
    jitterMs: Math.max(0, Math.min(50, Number(rawOptions.jitterMs) ?? 3)),
    readOnlyHealth: Boolean(rawOptions.readOnlyHealth),
    venueId: Number(rawOptions.venueId) || 9601,
    tournamentId: rawOptions.tournamentId || '11111111-9601-4111-8111-000000009601',
  };

  const safety = validateTargetSafety(opts);
  if (!safety.allowed) {
    return {
      ok: false,
      exitCode: safety.exitCode,
      error: safety.reason,
    };
  }

  let harnessServer = null;
  const agent = new http.Agent({ keepAlive: true, maxSockets: opts.concurrency * 2 });

  try {
    let targetBaseUrl = opts.baseUrl.replace(/\/+$/, '');
    if (opts.mode === 'harness') {
      harnessServer = await startBusyNightHarnessServer({
        venueId: opts.venueId,
        tournamentId: opts.tournamentId,
        jitterMs: opts.jitterMs,
      });
      targetBaseUrl = harnessServer.baseUrl;
    }

    const buildOperation = (seq) => {
      if (opts.readOnlyHealth) {
        return {
          workload: 'health_probe',
          method: 'GET',
          url: `${targetBaseUrl}/api/health`,
          body: null,
        };
      }
      const slot = seq % 10;
      // Realistic busy-night traffic mix:
      //  30% waitlist polling, 30% tournament clock reads, 10% brush seat calls,
      //  20% cage session-totals reads, 10% self-service kiosk card scans
      if (slot < 3) {
        return {
          workload: 'waitlist_poll',
          method: 'GET',
          url: `${targetBaseUrl}/api/commander/waitlist?venue_id=${opts.venueId}`,
          body: null,
        };
      }
      if (slot < 6) {
        return {
          workload: 'tournament_clock',
          method: 'GET',
          url: `${targetBaseUrl}/api/commander/tournaments/${opts.tournamentId}/clock`,
          body: null,
        };
      }
      if (slot === 6) {
        const wlIdx = (seq % 60) + 7;
        const waitlistId = `00000000-9601-4111-8111-${String(wlIdx).padStart(12, '0')}`;
        return {
          workload: 'brush_seat_call',
          method: 'POST',
          url: `${targetBaseUrl}/api/commander/waitlist/call`,
          body: { waitlist_id: waitlistId, table_number: (seq % 12) + 1 },
        };
      }
      if (slot < 9) {
        const tableNum = (seq % 12) + 1;
        return {
          workload: 'cage_ledger_read',
          method: 'GET',
          url: `${targetBaseUrl}/api/commander/cashier/session-totals?table_number=${tableNum}&venue_id=${opts.venueId}`,
          body: null,
        };
      }
      const cardNum = (seq % 40) + 1;
      return {
        workload: 'kiosk_card_read',
        method: 'POST',
        url: `${targetBaseUrl}/api/commander/kiosk/account`,
        body: { venue_id: opts.venueId, action: 'read', qr_code: `CMD-${opts.venueId}-CARD-${cardNum}` },
      };
    };

    const memBefore = process.memoryUsage();
    const startedAt = performance.now();
    const deadlineMs = opts.durationSec > 0 ? startedAt + opts.durationSec * 1000 : null;

    let issued = 0;
    const allLatencies = [];
    const byWorkload = new Map();
    const statusCounts = { '2xx': 0, '4xx': 0, '5xx': 0, network_errors: 0 };

    const recordResult = (workload, res) => {
      allLatencies.push(res.latencyMs);
      if (!byWorkload.has(workload)) byWorkload.set(workload, []);
      byWorkload.get(workload).push(res.latencyMs);

      if (res.networkError || res.statusCode === 0) {
        statusCounts.network_errors += 1;
      } else if (res.statusCode >= 500) {
        statusCounts['5xx'] += 1;
      } else if (res.statusCode >= 400) {
        statusCounts['4xx'] += 1;
      } else if (res.statusCode >= 200 && res.statusCode < 300) {
        statusCounts['2xx'] += 1;
      }
    };

    const shouldContinue = () => {
      if (deadlineMs !== null) return performance.now() < deadlineMs;
      return issued < opts.totalRequests;
    };

    const worker = async () => {
      while (shouldContinue()) {
        const seq = issued;
        issued += 1;
        const op = buildOperation(seq);
        const result = await performHttpRequest(agent, op.url, op);
        recordResult(op.workload, result);
      }
    };

    await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));

    const elapsedMs = Math.max(1, performance.now() - startedAt);
    const memAfter = process.memoryUsage();

    const overall = computePercentiles(allLatencies);
    const workloadBreakdown = {};
    for (const [name, list] of byWorkload.entries()) {
      workloadBreakdown[name] = computePercentiles(list);
    }

    const throughputReqPerSec = Number(((overall.count / elapsedMs) * 1000).toFixed(2));
    const rssDeltaMb = Number(((memAfter.rss - memBefore.rss) / (1024 * 1024)).toFixed(2));
    const heapUsedDeltaMb = Number(((memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024)).toFixed(2));
    const errors5xx = statusCounts['5xx'];
    const failedRequests = errors5xx + statusCounts.network_errors;

    return {
      ok: failedRequests === 0 && overall.count > 0,
      exitCode: failedRequests === 0 ? 0 : 1,
      mode: opts.mode,
      targetBaseUrl,
      concurrency: opts.concurrency,
      totalCompleted: overall.count,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      throughputReqPerSec,
      latency: overall,
      workloads: workloadBreakdown,
      statusCounts,
      errors5xx,
      failedRequests,
      memory: {
        rssDeltaMb,
        heapUsedDeltaMb,
      },
    };
  } finally {
    agent.destroy();
    if (harnessServer) {
      await harnessServer.close();
    }
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const summary = await runBusyNightBenchmark(opts);

  if (!summary.ok && summary.exitCode === PRODUCTION_SAFETY_EXIT_CODE) {
    console.error(`[busy-night-load-test] PRODUCTION SAFETY LOCK: ${summary.error}`);
    process.exit(PRODUCTION_SAFETY_EXIT_CODE);
  }

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('=== Club Commander Busy-Night Concurrency Benchmark ===');
    console.log(`Mode:              ${summary.mode} (${summary.targetBaseUrl})`);
    console.log(`Concurrency:       ${summary.concurrency} workers`);
    console.log(`Completed:         ${summary.totalCompleted} requests in ${summary.elapsedMs} ms`);
    console.log(`Throughput:        ${summary.throughputReqPerSec} req/s`);
    console.log(
      `Latency (ms):      p50=${summary.latency.p50Ms} | p95=${summary.latency.p95Ms} | p99=${summary.latency.p99Ms} | max=${summary.latency.maxMs} | mean=${summary.latency.meanMs}`
    );
    console.log(
      `HTTP Statuses:     2xx=${summary.statusCounts['2xx']} | 4xx=${summary.statusCounts['4xx']} | 5xx=${summary.errors5xx} | netErr=${summary.statusCounts.network_errors}`
    );
    console.log(
      `Memory Delta:      RSS ${summary.memory.rssDeltaMb} MB | HeapUsed ${summary.memory.heapUsedDeltaMb} MB`
    );
    console.log('Workload Breakdown:');
    for (const [name, stats] of Object.entries(summary.workloads || {})) {
      console.log(
        `  - ${name.padEnd(18)} n=${String(stats.count).padStart(3)} | p50=${stats.p50Ms}ms | p95=${stats.p95Ms}ms | p99=${stats.p99Ms}ms`
      );
    }
  }

  process.exit(summary.exitCode);
}

const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  main().catch((err) => {
    console.error('[busy-night-load-test] fatal error:', err?.message || err);
    process.exit(1);
  });
}
