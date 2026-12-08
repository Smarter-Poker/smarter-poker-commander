/**
 * NEXT.JS SECURITY FLOOR (2026-12-08)
 *
 * The 2026-12-08 OWASP ZAP scan of production (retire.js rule) flagged the
 * shipped Next.js runtime, 14.2.35, as HIGH: it carries published advisories
 * (critical in `npm audit`, vulnerable range `<=16.3.0-preview.10`) and 14.2.35
 * is the last 14.x release, so there was no patch inside 14. The fix was the
 * upgrade to the patched 16.5.1 line (docs/changelog/
 * 2026-12-08-zap-next-16-upgrade.md).
 *
 * This file keeps that fix from being undone. It reads what actually gets
 * installed (package-lock.json) and what package.json is allowed to resolve
 * to, and fails when either can put a `next` below the floor back in the
 * build. It is wired into `npm test`, which the required `build` check runs.
 *
 * To move the floor: raise NEXT_SECURITY_FLOOR to the new patched release in
 * the same change that upgrades `next`. Never lower it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));

// The release installed by the 2026-12-08 ZAP remediation.
export const NEXT_SECURITY_FLOOR = '16.5.1';

/** Parses `major.minor.patch[-prerelease]`; throws on anything else. */
export function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version));
  if (!match) throw new Error(`not a plain semver version: ${JSON.stringify(version)}`);
  return { parts: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4] || null };
}

/**
 * True when `version` is the floor or newer. A prerelease of the floor itself
 * (16.5.1-canary.0) is BELOW the floor, as in semver; a prerelease of a later
 * release is above it.
 */
export function meetsFloor(version, floor = NEXT_SECURITY_FLOOR) {
  const v = parseVersion(version);
  const f = parseVersion(floor);
  for (let i = 0; i < 3; i += 1) {
    if (v.parts[i] !== f.parts[i]) return v.parts[i] > f.parts[i];
  }
  return v.prerelease === null;
}

/** The lowest version a `^x.y.z`, `~x.y.z`, `>=x.y.z` or exact range admits. */
export function lowestVersionOfRange(range) {
  const match = /^(?:\^|~|>=)?\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(String(range).trim());
  if (!match) {
    throw new Error(`package.json "next" range ${JSON.stringify(range)} is not a single ^, ~, >= or exact version; this test cannot prove its floor`);
  }
  return match[1];
}

test('the comparison itself tells patched from vulnerable', () => {
  assert.equal(meetsFloor('16.5.1'), true);
  assert.equal(meetsFloor('16.5.2'), true);
  assert.equal(meetsFloor('16.6.0-canary.9'), true);
  assert.equal(meetsFloor('17.0.0'), true);
  // What the ZAP scan found, and the rest of the vulnerable range.
  assert.equal(meetsFloor('14.2.35'), false);
  assert.equal(meetsFloor('15.5.29'), false);
  assert.equal(meetsFloor('16.3.0-preview.10'), false);
  assert.equal(meetsFloor('16.5.0'), false);
  assert.equal(meetsFloor('16.5.1-canary.0'), false);
  assert.throws(() => meetsFloor('latest'));
  assert.equal(lowestVersionOfRange('^16.5.1'), '16.5.1');
  assert.equal(lowestVersionOfRange('16.5.1'), '16.5.1');
  assert.throws(() => lowestVersionOfRange('*'));
  assert.throws(() => lowestVersionOfRange('14 || 16'));
});

test('package-lock.json resolves next at or above the 2026-12-08 ZAP floor', () => {
  const lock = readJson('package-lock.json');
  assert.ok(lock.packages && typeof lock.packages === 'object', 'package-lock.json must be lockfileVersion 2 or 3 (a "packages" map)');

  const resolved = lock.packages['node_modules/next'];
  assert.ok(resolved && resolved.version, 'package-lock.json has no node_modules/next entry');
  assert.ok(
    meetsFloor(resolved.version),
    `package-lock.json resolves next@${resolved.version}, below the security floor ${NEXT_SECURITY_FLOOR} set after the 2026-12-08 ZAP scan`
  );

  // A second, nested copy (some-package/node_modules/next) would ship too.
  const copies = Object.keys(lock.packages).filter((key) => /(^|\/)node_modules\/next$/.test(key));
  for (const key of copies) {
    assert.ok(
      meetsFloor(lock.packages[key].version),
      `${key} is next@${lock.packages[key].version}, below the security floor ${NEXT_SECURITY_FLOOR}`
    );
  }
});

test('package.json cannot resolve next below the floor, and the lockfile agrees with it', () => {
  const pkg = readJson('package.json');
  const lock = readJson('package-lock.json');
  const declared = pkg.dependencies && pkg.dependencies.next;
  assert.ok(declared, 'package.json must list next under dependencies');
  assert.ok(
    meetsFloor(lowestVersionOfRange(declared)),
    `package.json allows next ${declared}, which admits versions below the security floor ${NEXT_SECURITY_FLOOR}`
  );
  // Vercel installs with `npm install`, which follows the lockfile only while
  // the lockfile's own record of package.json still matches package.json.
  assert.equal(lock.packages[''].dependencies.next, declared, 'package-lock.json was not regenerated after package.json changed "next"');
});

test('this floor runs in the required check, and CI builds with the bundler production uses', () => {
  const pkg = readJson('package.json');
  assert.match(
    pkg.scripts.test,
    /(^|&& )npm run test:security-floor( &&|$)/,
    'npm test must run test:security-floor: the required build check only runs `npm test`'
  );
  assert.match(pkg.scripts['test:security-floor'], /node --test tests\/integrity\/next-security-floor\.test\.mjs/);
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /^\s+run: npm test$/m, 'ci.yml must still run `npm test` as a blocking step');

  // Next 16 builds with Turbopack unless told otherwise. The first-load budget
  // and the login-bridge probe read the webpack build CI makes; production
  // (vercel.json buildCommand) must be built by the same bundler CI proved.
  const vercel = readJson('vercel.json');
  const bundlerFlag = (command) => (/\bnext build\b[^&|;]*--webpack\b/.test(command) ? 'webpack' : 'default');
  assert.equal(
    bundlerFlag(vercel.buildCommand),
    bundlerFlag(pkg.scripts.build),
    'package.json "build" and vercel.json "buildCommand" must pick the same bundler'
  );
});

test('next dev is not allowed to write into the owner-policy AGENTS.md', () => {
  // Next 16 `next dev` appends managed blocks to AGENTS.md unless both
  // switches are off. AGENTS.md is the policy entrypoint here.
  const config = readFileSync(join(root, 'next.config.js'), 'utf8');
  assert.match(config, /^\s+agentRules: false,$/m, 'next.config.js must keep agentRules: false');
  assert.match(config, /^\s+agentUpgrade: false,$/m, 'next.config.js must keep experimental.agentUpgrade: false');
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.doesNotMatch(agents, /BEGIN:nextjs-agent-/, 'AGENTS.md carries a block written by next dev');
});
