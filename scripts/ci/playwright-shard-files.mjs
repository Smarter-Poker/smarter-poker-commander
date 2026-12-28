#!/usr/bin/env node
/**
 * Duration-Weighted Playwright CI Shard Assigner (Phase-5 P5-04)
 *
 * Reads `scripts/ci/browser-specs.txt` and distributes specs across N shards
 * (default 8) using deterministic Longest-Processing-Time-First (LPT)
 * bin-packing. This prevents heavy soak/enterprise specs (`tv-soak*.spec.ts`,
 * `phase4-enterprise-surfaces.spec.ts`, `waitlist-boards.spec.ts`, etc.) from
 * clumping alphabetically onto shards 1 and 8.
 *
 * Usage:
 *   node scripts/ci/playwright-shard-files.mjs --shard=1 --total=8
 *   node scripts/ci/playwright-shard-files.mjs --shard=3/8
 *   node scripts/ci/playwright-shard-files.mjs --summary --total=8
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const DEFAULT_SPECS_FILE = join(ROOT, 'scripts/ci/browser-specs.txt');

/**
 * Known heavy specs with measured relative duration weights (seconds).
 * Any spec not listed here gets a deterministic size-based weight so newly
 * added specs are automatically balanced without requiring manual tuning.
 */
export const SPEC_WEIGHT_OVERRIDES = Object.freeze({
  'tests/e2e/tv-soak.spec.ts': 120,
  'tests/e2e/tv-soak-b.spec.ts': 120,
  'tests/e2e/tv-soak-c.spec.ts': 120,
  'tests/e2e/tv-soak-d.spec.ts': 120,
  'tests/e2e/tablet-soak.spec.ts': 95,
  'tests/e2e/phase4-enterprise-surfaces.spec.ts': 90,
  'tests/e2e/tv-phase2-burnin-4k-portrait.spec.ts': 85,
  'tests/e2e/waitlist-boards.spec.ts': 85,
  'tests/e2e/tournament-clock-screen.spec.ts': 80,
  'tests/e2e/table-tablets-wave4-workflows.spec.ts': 70,
  'tests/e2e/waitlist-merge.spec.ts': 65,
  'tests/e2e/tv-firestick-fullscreen-fit.spec.ts': 55,
  'tests/e2e/qr-chaos-stress.spec.ts': 55,
  'tests/e2e/table-tablet-qr-and-verify.spec.ts': 50,
  'tests/e2e/tv-pair-device.spec.ts': 45,
  'tests/e2e/reports-systems-r4-r5-workflows.spec.ts': 45,
});

/**
 * Parse a spec list file (one spec path per line, `#` comments stripped).
 * @param {string} [filePath]
 * @returns {string[]}
 */
export function loadSpecList(filePath = DEFAULT_SPECS_FILE) {
  const raw = readFileSync(filePath, 'utf8');
  return raw
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter(Boolean);
}

/**
 * Compute deterministic weight for a single spec path.
 * @param {string} specPath
 * @param {string} [rootDir]
 * @returns {number}
 */
export function weightForSpec(specPath, rootDir = ROOT) {
  if (Object.prototype.hasOwnProperty.call(SPEC_WEIGHT_OVERRIDES, specPath)) {
    return SPEC_WEIGHT_OVERRIDES[specPath];
  }
  const fullPath = join(rootDir, specPath);
  if (existsSync(fullPath)) {
    try {
      const bytes = statSync(fullPath).size;
      return Math.max(10, Math.round(bytes / 1500));
    } catch {
      return 15;
    }
  }
  return 15;
}

/**
 * Assign specs across `totalShards` using deterministic LPT greedy bin-packing.
 * Every input spec is assigned to exactly 1 shard; zero specs are dropped or
 * duplicated.
 *
 * @param {string[]} specs
 * @param {number} [totalShards=8]
 * @param {{ rootDir?: string, weightFn?: (spec: string) => number }} [options]
 * @returns {Array<{ shard: number, weight: number, specs: string[] }>}
 */
export function assignShards(specs, totalShards = 8, options = {}) {
  const total = Number(totalShards);
  if (!Number.isInteger(total) || total < 1) {
    throw new RangeError(`totalShards must be a positive integer, got ${totalShards}`);
  }
  const rootDir = options.rootDir || ROOT;
  const weightFn = options.weightFn || ((s) => weightForSpec(s, rootDir));

  const weighted = specs.map((spec) => ({
    spec,
    weight: Number(weightFn(spec)) || 10,
  }));

  // Deterministic LPT order: heaviest first, alphabetical tie-break.
  weighted.sort((a, b) => (b.weight - a.weight) || a.spec.localeCompare(b.spec));

  const shards = Array.from({ length: total }, (_, idx) => ({
    shard: idx + 1,
    weight: 0,
    specs: [],
  }));

  for (const item of weighted) {
    let target = shards[0];
    for (let i = 1; i < shards.length; i += 1) {
      if (shards[i].weight < target.weight) {
        target = shards[i];
      }
    }
    target.specs.push(item.spec);
    target.weight += item.weight;
  }

  return shards;
}

/**
 * Return the specs assigned to 1-indexed `shardIndex` of `totalShards`.
 *
 * @param {string[]} specs
 * @param {number} shardIndex
 * @param {number} [totalShards=8]
 * @param {{ rootDir?: string, weightFn?: (spec: string) => number }} [options]
 * @returns {string[]}
 */
export function specsForShard(specs, shardIndex, totalShards = 8, options = {}) {
  const shard = Number(shardIndex);
  const total = Number(totalShards);
  if (!Number.isInteger(shard) || shard < 1 || shard > total) {
    throw new RangeError(`shardIndex must be between 1 and ${total}, got ${shardIndex}`);
  }
  const shards = assignShards(specs, total, options);
  return shards[shard - 1].specs;
}

function parseArgs(argv) {
  let shard = null;
  let total = 8;
  let specsFile = DEFAULT_SPECS_FILE;
  let summary = false;

  for (const arg of argv) {
    if (arg === '--summary') {
      summary = true;
    } else if (arg.startsWith('--shard=')) {
      const val = arg.slice('--shard='.length);
      if (val.includes('/')) {
        const [s, t] = val.split('/');
        shard = Number(s);
        total = Number(t);
      } else {
        shard = Number(val);
      }
    } else if (arg.startsWith('--total=')) {
      total = Number(arg.slice('--total='.length));
    } else if (arg.startsWith('--specs=')) {
      specsFile = resolve(arg.slice('--specs='.length));
    }
  }
  return { shard, total, specsFile, summary };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { shard, total, specsFile, summary } = parseArgs(process.argv.slice(2));
  const specs = loadSpecList(specsFile);
  if (specs.length === 0) {
    console.error(`[playwright-shard-files] No specs found in ${specsFile}`);
    process.exit(1);
  }
  const shards = assignShards(specs, total);
  if (summary) {
    for (const s of shards) {
      console.log(`shard ${s.shard}/${total}: weight=${s.weight} count=${s.specs.length} top=${s.specs[0] || '-'}`);
    }
    process.exit(0);
  }
  if (!Number.isInteger(shard) || shard < 1 || shard > total) {
    console.error(`[playwright-shard-files] Invalid --shard=${shard} for --total=${total}`);
    process.exit(1);
  }
  const assigned = shards[shard - 1].specs;
  if (assigned.length === 0) {
    console.error(`[playwright-shard-files] Shard ${shard}/${total} received 0 specs`);
    process.exit(1);
  }
  for (const spec of assigned) {
    console.log(spec);
  }
}
