/**
 * P6-20: Busy-Night Load & Concurrency Benchmark Unit & Safety Law Suite
 *
 * Verifies:
 *  1. Hard production-domain safety refusal (`commander.smarter.poker`, `smarter.poker`,
 *     `*.supabase.co`, `*.vercel.app`, non-loopback LAN/public IPs) with exit code `2`
 *     both via direct `validateTargetSafety`/`runBusyNightBenchmark` calls AND via
 *     actual CLI subprocess exit code verification.
 *  2. Deterministic latency percentile math (`computePercentiles`) across empty,
 *     singleton, uniform 1..100, and skewed-tail distributions.
 *  3. Bounded `--mode harness` concurrency benchmark (`200+` concurrent HTTP requests
 *     across waitlist polling, tournament clock, brush seat calls, cage ledger reads,
 *     and kiosk card lookups) completing with `0` unhandled `5xx` errors.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  PRODUCTION_SAFETY_EXIT_CODE,
  parseCliArgs,
  validateTargetSafety,
  computePercentiles,
  runBusyNightBenchmark,
} from '../../scripts/ops/busy-night-load-test.mjs';

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT_PATH = path.join(ROOT, 'scripts/ops/busy-night-load-test.mjs');

describe('P6-20: Busy-Night Load Test Production Safety Lock & Concurrency Harness', () => {
  it('refuses live production and non-loopback hosts for write workloads with exit code 2', async () => {
    const blockedTargets = [
      'https://commander.smarter.poker',
      'https://smarter.poker',
      'https://club-arena.smarter.poker',
      'https://kuklfnapbkmacvwxktbh.supabase.co',
      'https://smarter-poker-commander.vercel.app',
      'http://192.168.1.44:3000',
      'http://10.0.0.12:3001',
      'ftp://127.0.0.1:3004',
      'not-a-valid-url',
    ];

    for (const target of blockedTargets) {
      const verdict = validateTargetSafety({ mode: 'external', baseUrl: target, readOnlyHealth: false });
      expect(verdict.allowed, `Target must be blocked: ${target}`).toBe(false);
      expect(verdict.exitCode, `Exit code must be 2 for: ${target}`).toBe(PRODUCTION_SAFETY_EXIT_CODE);

      const runRes = await runBusyNightBenchmark({ mode: 'external', baseUrl: target });
      expect(runRes.ok).toBe(false);
      expect(runRes.exitCode).toBe(2);
    }

    // Read-only health mode allows non-loopback health probe ONLY with allowWrites: false
    const healthOnly = validateTargetSafety({
      mode: 'external',
      baseUrl: 'https://commander.smarter.poker',
      readOnlyHealth: true,
    });
    expect(healthOnly.allowed).toBe(true);
    expect(healthOnly.allowWrites).toBe(false);

    // Loopback targets are permitted for local isolated builds
    for (const localUrl of ['http://127.0.0.1:3004', 'http://localhost:3199']) {
      const okLocal = validateTargetSafety({ mode: 'external', baseUrl: localUrl });
      expect(okLocal.allowed).toBe(true);
      expect(okLocal.isLoopback).toBe(true);
      expect(okLocal.allowWrites).toBe(true);
    }
  });

  it('exits with process status code 2 when CLI is invoked against commander.smarter.poker', () => {
    const proc = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--base-url', 'https://commander.smarter.poker', '--concurrency', '10'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    expect(proc.status).toBe(2);
    expect(proc.stderr).toContain('PRODUCTION SAFETY LOCK');
  });

  it('parses CLI flags deterministically and computes accurate p50/p95/p99 percentiles', () => {
    const parsed = parseCliArgs(['--base-url=http://127.0.0.1:3004', '--concurrency', '30', '--duration-sec=8', '--json']);
    expect(parsed).toMatchObject({
      mode: 'external',
      baseUrl: 'http://127.0.0.1:3004',
      concurrency: 30,
      durationSec: 8,
      json: true,
    });

    expect(computePercentiles([])).toEqual({
      count: 0,
      minMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
      meanMs: 0,
    });

    expect(computePercentiles([7.25])).toEqual({
      count: 1,
      minMs: 7.25,
      p50Ms: 7.25,
      p95Ms: 7.25,
      p99Ms: 7.25,
      maxMs: 7.25,
      meanMs: 7.25,
    });

    const oneToHundred = Array.from({ length: 100 }, (_, i) => 100 - i);
    const stats = computePercentiles(oneToHundred);
    expect(stats).toEqual({
      count: 100,
      minMs: 1,
      p50Ms: 50,
      p95Ms: 95,
      p99Ms: 99,
      maxMs: 100,
      meanMs: 50.5,
    });
  });

  it('completes a bounded 220-request busy-night harness benchmark across all 5 workloads with 0 5xx errors', async () => {
    const summary = await runBusyNightBenchmark({
      mode: 'harness',
      concurrency: 25,
      totalRequests: 220,
      jitterMs: 2,
    });

    expect(summary.ok).toBe(true);
    expect(summary.exitCode).toBe(0);
    expect(summary.totalCompleted).toBeGreaterThanOrEqual(220);
    expect(summary.errors5xx).toBe(0);
    expect(summary.failedRequests).toBe(0);
    expect(summary.statusCounts['2xx']).toBe(summary.totalCompleted);
    expect(summary.throughputReqPerSec).toBeGreaterThan(50);

    expect(summary.latency.p50Ms).toBeGreaterThan(0);
    expect(summary.latency.p50Ms).toBeLessThanOrEqual(summary.latency.p95Ms);
    expect(summary.latency.p95Ms).toBeLessThanOrEqual(summary.latency.p99Ms);
    expect(summary.latency.p99Ms).toBeLessThanOrEqual(summary.latency.maxMs);

    expect(Object.keys(summary.workloads).sort()).toEqual([
      'brush_seat_call',
      'cage_ledger_read',
      'kiosk_card_read',
      'tournament_clock',
      'waitlist_poll',
    ]);
    for (const wlStats of Object.values(summary.workloads)) {
      expect(wlStats.count).toBeGreaterThan(0);
    }
  });
});
