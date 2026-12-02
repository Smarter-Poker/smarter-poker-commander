#!/usr/bin/env node
/**
 * Peak Friday Night Benchmark And Chaos Verification Script
 *
 * Models a peak Friday night poker room load (default: 40 tables, 360 players)
 * across public and health endpoints:
 *   - /api/health
 *   - /api/commander/public/embed-feed
 *   - /api/commander/public/venue-live-snapshot
 *
 * Defaults to `--dry-run` mode when `--live` is not supplied, validating the
 * concurrency model, chaos wave schedule, and latency percentile math locally
 * with zero network egress.
 *
 * Usage:
 *   node scripts/benchmark-peak-friday.mjs --base-url https://smarter.poker --tables 40 --players 360 --dry-run
 *   node scripts/benchmark-peak-friday.mjs --base-url http://127.0.0.1:3001 --venue-id 1 --tables 40 --players 360 --live
 */
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ENDPOINTS = Object.freeze([
  {
    key: 'health',
    label: 'Health Heartbeat',
    path: '/api/health',
    weight: 0.15,
    expectedCacheControl: null,
    syntheticBaseMs: 18,
    syntheticJitterMs: 22,
  },
  {
    key: 'embed_feed',
    label: 'Public Embed Feed',
    path: '/api/commander/public/embed-feed',
    weight: 0.45,
    expectedCacheControl: 'public',
    syntheticBaseMs: 36,
    syntheticJitterMs: 58,
  },
  {
    key: 'venue_live_snapshot',
    label: 'Public Venue Live Snapshot',
    path: '/api/commander/public/venue-live-snapshot',
    weight: 0.40,
    expectedCacheControl: 'public',
    syntheticBaseMs: 44,
    syntheticJitterMs: 74,
  },
]);

export const DEFAULT_SLO_THRESHOLDS = Object.freeze({
  p50MaxMs: 200,
  p95MaxMs: 500,
  p99MaxMs: 900,
  maxErrorRate: 0.01,
});

function round2(value) {
  return Math.round(value * 100) / 100;
}

function nearestRankPercentile(sorted, pct) {
  if (!sorted.length) return 0;
  const rank = Math.ceil((pct / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index];
}

/**
 * Compute summary and percentile latency metrics for an array of numeric
 * millisecond samples. Exported for direct unit testing.
 *
 * @param {number[]} samples
 * @returns {{ count: number, min: number, max: number, mean: number, p50: number, p95: number, p99: number }}
 */
export function computeLatencyStats(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return { count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0, p99: 0 };
  }

  const valid = samples.filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  if (valid.length === 0) {
    return { count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0, p99: 0 };
  }

  const sorted = [...valid].sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    total += sorted[i];
  }

  return {
    count: sorted.length,
    min: round2(sorted[0]),
    max: round2(sorted[sorted.length - 1]),
    mean: round2(total / sorted.length),
    p50: round2(nearestRankPercentile(sorted, 50)),
    p95: round2(nearestRankPercentile(sorted, 95)),
    p99: round2(nearestRankPercentile(sorted, 99)),
  };
}

function parsePositiveInt(raw, fallback, min = 1, max = 100_000) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(max, parsed);
}

export function parseCliArgs(argv = []) {
  const config = {
    baseUrl: 'http://127.0.0.1:3001',
    venueId: 1,
    tables: 40,
    players: 360,
    concurrency: null,
    waves: 3,
    timeoutMs: 8000,
    dryRun: true,
    live: false,
    chaos: true,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--base-url' && next) {
      config.baseUrl = next.replace(/\/+$/, '');
      i += 1;
    } else if (arg.startsWith('--base-url=')) {
      config.baseUrl = arg.slice('--base-url='.length).replace(/\/+$/, '');
    } else if (arg === '--venue-id' && next) {
      config.venueId = parsePositiveInt(next, 1, 1, 1_000_000);
      i += 1;
    } else if (arg.startsWith('--venue-id=')) {
      config.venueId = parsePositiveInt(arg.slice('--venue-id='.length), 1, 1, 1_000_000);
    } else if (arg === '--tables' && next) {
      config.tables = parsePositiveInt(next, 40, 1, 500);
      i += 1;
    } else if (arg.startsWith('--tables=')) {
      config.tables = parsePositiveInt(arg.slice('--tables='.length), 40, 1, 500);
    } else if (arg === '--players' && next) {
      config.players = parsePositiveInt(next, 360, 1, 10_000);
      i += 1;
    } else if (arg.startsWith('--players=')) {
      config.players = parsePositiveInt(arg.slice('--players='.length), 360, 1, 10_000);
    } else if (arg === '--concurrency' && next) {
      config.concurrency = parsePositiveInt(next, 20, 1, 256);
      i += 1;
    } else if (arg.startsWith('--concurrency=')) {
      config.concurrency = parsePositiveInt(arg.slice('--concurrency='.length), 20, 1, 256);
    } else if (arg === '--waves' && next) {
      config.waves = parsePositiveInt(next, 3, 1, 20);
      i += 1;
    } else if (arg.startsWith('--waves=')) {
      config.waves = parsePositiveInt(arg.slice('--waves='.length), 3, 1, 20);
    } else if (arg === '--timeout-ms' && next) {
      config.timeoutMs = parsePositiveInt(next, 8000, 250, 60_000);
      i += 1;
    } else if (arg.startsWith('--timeout-ms=')) {
      config.timeoutMs = parsePositiveInt(arg.slice('--timeout-ms='.length), 8000, 250, 60_000);
    } else if (arg === '--live') {
      config.live = true;
      config.dryRun = false;
    } else if (arg === '--dry-run') {
      config.dryRun = true;
      config.live = false;
    } else if (arg === '--no-chaos') {
      config.chaos = false;
    } else if (arg === '--chaos') {
      config.chaos = true;
    } else if (arg === '--json') {
      config.json = true;
    } else if (arg === '--help' || arg === '-h') {
      config.help = true;
    }
  }

  // Derive realistic peak concurrency from room capacity when not explicitly passed:
  // ~1 concurrent poller per 2 active tables plus lobby/kiosk/player burst factor.
  if (!config.concurrency) {
    const derived = Math.ceil(config.tables / 2) + Math.ceil(config.players / 60);
    config.concurrency = Math.min(64, Math.max(8, derived));
  }

  return config;
}

/**
 * Build a deterministic peak Friday night load plan for the configured room size.
 * Models steady-state polling, peak seating/waitlist rush, and an optional
 * chaos spike wave.
 */
export function buildPeakLoadPlan(options = {}) {
  const baseUrl = (options.baseUrl || 'http://127.0.0.1:3001').replace(/\/+$/, '');
  const venueId = parsePositiveInt(options.venueId, 1, 1, 1_000_000);
  const tables = parsePositiveInt(options.tables, 40, 1, 500);
  const players = parsePositiveInt(options.players, 360, 1, 10_000);
  const waves = parsePositiveInt(options.waves, 3, 1, 20);
  const timeoutMs = parsePositiveInt(options.timeoutMs, 8000, 250, 60_000);
  const chaos = options.chaos !== false;
  const concurrency = parsePositiveInt(
    options.concurrency,
    Math.min(64, Math.max(8, Math.ceil(tables / 2) + Math.ceil(players / 60))),
    1,
    256
  );

  // Scale total requests proportionally to tables and players so a 40-table /
  // 360-player room produces a substantial, bounded multi-wave workload.
  const baseWaveRequests = Math.max(24, Math.round(tables * 1.5 + players * 0.25));
  const tasks = [];
  let seq = 0;

  for (let waveIndex = 0; waveIndex < waves; waveIndex += 1) {
    const isChaosWave = chaos && waveIndex === waves - 1;
    const waveMultiplier = isChaosWave ? 1.5 : 1;
    const waveCount = Math.round(baseWaveRequests * waveMultiplier);

    for (let i = 0; i < waveCount; i += 1) {
      const slot = (i + waveIndex * 7) % 100;
      const endpoint =
        slot < 15
          ? DEFAULT_ENDPOINTS[0]
          : slot < 60
            ? DEFAULT_ENDPOINTS[1]
            : DEFAULT_ENDPOINTS[2];

      const query =
        endpoint.key === 'health'
          ? ''
          : `?venue_id=${encodeURIComponent(String(venueId))}`;

      tasks.push({
        id: seq,
        wave: waveIndex + 1,
        chaosWave: isChaosWave,
        endpointKey: endpoint.key,
        endpointLabel: endpoint.label,
        path: `${endpoint.path}${query}`,
        url: `${baseUrl}${endpoint.path}${query}`,
        expectedCacheControl: endpoint.expectedCacheControl,
        syntheticBaseMs: endpoint.syntheticBaseMs,
        syntheticJitterMs: endpoint.syntheticJitterMs,
      });
      seq += 1;
    }
  }

  return {
    baseUrl,
    venueId,
    tables,
    players,
    occupancyPerTable: round2(players / tables),
    concurrency,
    waves,
    chaos,
    timeoutMs,
    totalRequests: tasks.length,
    tasks,
  };
}

/**
 * Deterministic Mulberry32 PRNG so dry-run simulations are 100% reproducible.
 */
function createSeededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function summarizeResults(plan, outcomes, mode, elapsedMs, thresholds = DEFAULT_SLO_THRESHOLDS) {
  const byEndpoint = {};
  for (const ep of DEFAULT_ENDPOINTS) {
    byEndpoint[ep.key] = {
      label: ep.label,
      path: ep.path,
      samples: [],
      okCount: 0,
      errorCount: 0,
      statusCounts: {},
      cacheHeaderMatches: 0,
    };
  }

  const allSamples = [];
  let totalErrors = 0;

  for (const item of outcomes) {
    const bucket = byEndpoint[item.endpointKey];
    if (!bucket) continue;
    bucket.samples.push(item.latencyMs);
    allSamples.push(item.latencyMs);
    const statusKey = String(item.status);
    bucket.statusCounts[statusKey] = (bucket.statusCounts[statusKey] || 0) + 1;
    if (item.ok) {
      bucket.okCount += 1;
    } else {
      bucket.errorCount += 1;
      totalErrors += 1;
    }
    if (item.cacheHeaderMatched) {
      bucket.cacheHeaderMatches += 1;
    }
  }

  const overallStats = computeLatencyStats(allSamples);
  const errorRate = outcomes.length > 0 ? round2((totalErrors / outcomes.length) * 10000) / 10000 : 0;

  const endpoints = {};
  for (const [key, bucket] of Object.entries(byEndpoint)) {
    endpoints[key] = {
      label: bucket.label,
      path: bucket.path,
      requests: bucket.samples.length,
      okCount: bucket.okCount,
      errorCount: bucket.errorCount,
      statusCounts: bucket.statusCounts,
      cacheHeaderMatches: bucket.cacheHeaderMatches,
      latency: computeLatencyStats(bucket.samples),
    };
  }

  const violations = [];
  if (overallStats.p50 > thresholds.p50MaxMs) {
    violations.push(`Overall P50 ${overallStats.p50}ms Exceeds Budget ${thresholds.p50MaxMs}ms`);
  }
  if (overallStats.p95 > thresholds.p95MaxMs) {
    violations.push(`Overall P95 ${overallStats.p95}ms Exceeds Budget ${thresholds.p95MaxMs}ms`);
  }
  if (overallStats.p99 > thresholds.p99MaxMs) {
    violations.push(`Overall P99 ${overallStats.p99}ms Exceeds Budget ${thresholds.p99MaxMs}ms`);
  }
  if (errorRate > thresholds.maxErrorRate) {
    violations.push(`Error Rate ${(errorRate * 100).toFixed(2)}% Exceeds Budget ${(thresholds.maxErrorRate * 100).toFixed(2)}%`);
  }

  return {
    mode,
    passed: violations.length === 0,
    roomProfile: {
      baseUrl: plan.baseUrl,
      venueId: plan.venueId,
      tables: plan.tables,
      players: plan.players,
      occupancyPerTable: plan.occupancyPerTable,
      concurrency: plan.concurrency,
      waves: plan.waves,
      chaos: plan.chaos,
      totalRequests: plan.totalRequests,
    },
    elapsedMs: round2(elapsedMs),
    overall: {
      requests: outcomes.length,
      okCount: outcomes.length - totalErrors,
      errorCount: totalErrors,
      errorRate,
      latency: overallStats,
    },
    endpoints,
    thresholds,
    violations,
  };
}

/**
 * Execute the concurrency model and latency math locally with zero network egress.
 */
export async function runDryBenchmark(plan, thresholds = DEFAULT_SLO_THRESHOLDS) {
  const startedAt = performance.now();
  const rng = createSeededRandom(plan.tables * 1009 + plan.players * 37 + plan.waves * 13);
  const outcomes = new Array(plan.tasks.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < plan.tasks.length) {
      const index = cursor;
      cursor += 1;
      const task = plan.tasks[index];
      const u1 = rng();
      const u2 = rng();
      const chaosFactor = task.chaosWave ? 1.45 : 1.0;
      const tailSpike = u2 > 0.96 ? 120 * u1 : 0;
      const simulatedMs = round2(
        (task.syntheticBaseMs + task.syntheticJitterMs * u1 * u1) * chaosFactor + tailSpike
      );
      outcomes[index] = {
        id: task.id,
        endpointKey: task.endpointKey,
        status: 200,
        ok: true,
        latencyMs: simulatedMs,
        cacheHeaderMatched: true,
      };
    }
  };

  const workers = Array.from({ length: Math.min(plan.concurrency, Math.max(1, plan.tasks.length)) }, () => worker());
  await Promise.all(workers);

  const elapsedMs = performance.now() - startedAt;
  return summarizeResults(plan, outcomes, 'dry-run', elapsedMs, thresholds);
}

/**
 * Execute live concurrent HTTP requests against the target base URL.
 */
export async function runLiveBenchmark(plan, thresholds = DEFAULT_SLO_THRESHOLDS) {
  const startedAt = performance.now();
  const outcomes = new Array(plan.tasks.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < plan.tasks.length) {
      const index = cursor;
      cursor += 1;
      const task = plan.tasks[index];
      const reqStart = performance.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), plan.timeoutMs);

      try {
        const response = await fetch(task.url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        await response.arrayBuffer();
        const latencyMs = round2(performance.now() - reqStart);
        const cacheHeader = response.headers.get('cache-control') || '';
        const cacheHeaderMatched =
          !task.expectedCacheControl ||
          cacheHeader.toLowerCase().includes(task.expectedCacheControl);

        outcomes[index] = {
          id: task.id,
          endpointKey: task.endpointKey,
          status: response.status,
          ok: response.ok,
          latencyMs,
          cacheHeaderMatched,
        };
      } catch (err) {
        const latencyMs = round2(performance.now() - reqStart);
        const isAbort = err && err.name === 'AbortError';
        outcomes[index] = {
          id: task.id,
          endpointKey: task.endpointKey,
          status: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
          ok: false,
          latencyMs,
          cacheHeaderMatched: false,
        };
      } finally {
        clearTimeout(timer);
      }
    }
  };

  const workers = Array.from({ length: Math.min(plan.concurrency, Math.max(1, plan.tasks.length)) }, () => worker());
  await Promise.all(workers);

  const elapsedMs = performance.now() - startedAt;
  return summarizeResults(plan, outcomes, 'live', elapsedMs, thresholds);
}

function formatTextReport(report) {
  const lines = [];
  lines.push('Peak Friday Night Benchmark Report');
  lines.push(`Mode: ${report.mode === 'live' ? 'Live Network' : 'Dry Run (Zero Network Egress)'}`);
  lines.push(`Target: ${report.roomProfile.baseUrl} (Venue ${report.roomProfile.venueId})`);
  lines.push(
    `Room Profile: ${report.roomProfile.tables} Tables | ${report.roomProfile.players} Players (${report.roomProfile.occupancyPerTable} Per Table) | Concurrency ${report.roomProfile.concurrency} | Waves ${report.roomProfile.waves}`
  );
  lines.push(
    `Overall: ${report.overall.okCount}/${report.overall.requests} Passed | Errors ${report.overall.errorCount} | P50 ${report.overall.latency.p50}ms | P95 ${report.overall.latency.p95}ms | P99 ${report.overall.latency.p99}ms | Max ${report.overall.latency.max}ms`
  );
  lines.push('Endpoint Breakdown:');
  for (const ep of Object.values(report.endpoints)) {
    lines.push(
      `  - ${ep.label} (${ep.path}): ${ep.okCount}/${ep.requests} OK | Mean ${ep.latency.mean}ms | P50 ${ep.latency.p50}ms | P95 ${ep.latency.p95}ms | P99 ${ep.latency.p99}ms`
    );
  }
  if (report.violations.length > 0) {
    lines.push('Threshold Violations:');
    for (const violation of report.violations) {
      lines.push(`  - ${violation}`);
    }
  } else {
    lines.push('SLO Status: All Latency And Error Budgets Passed');
  }
  return lines.join('\n');
}

function printHelp() {
  console.log([
    'Peak Friday Night Benchmark CLI',
    '',
    'Usage:',
    '  node scripts/benchmark-peak-friday.mjs [options]',
    '',
    'Options:',
    '  --base-url <url>      Target Base URL (Default: http://127.0.0.1:3001)',
    '  --venue-id <id>       Venue ID Query Parameter (Default: 1)',
    '  --tables <n>          Active Poker Tables To Model (Default: 40)',
    '  --players <n>         Active Seated And Waitlist Players (Default: 360)',
    '  --concurrency <n>     Max Concurrent Workers (Default: Derived From Room Size)',
    '  --waves <n>           Traffic Waves Including Chaos Burst (Default: 3)',
    '  --timeout-ms <n>      Per Request Timeout In Milliseconds (Default: 8000)',
    '  --dry-run             Simulate Concurrency And Latency Math Locally (Default)',
    '  --live                Execute Live HTTP Requests Against Base URL',
    '  --no-chaos            Disable Final Chaos Burst Wave',
    '  --json                Emit Structured JSON Output',
    '  --help                Show This Help Message',
  ].join('\n'));
}

async function main() {
  const config = parseCliArgs(process.argv.slice(2));
  if (config.help) {
    printHelp();
    return;
  }

  const plan = buildPeakLoadPlan(config);
  const report = config.live
    ? await runLiveBenchmark(plan)
    : await runDryBenchmark(plan);

  if (config.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTextReport(report));
  }

  if (!report.passed) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('Peak Friday Night Benchmark Failed:', err?.message || err);
    process.exitCode = 1;
  });
}
