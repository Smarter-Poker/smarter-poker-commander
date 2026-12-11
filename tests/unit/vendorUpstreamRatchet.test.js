/**
 * The vendor <-> upstream ratchet (scripts/check-vendor-upstream-sync.mjs)
 * must fail on NEW divergence, pass on baselined divergence, and never fail
 * merely because a baselined file was reconciled. Exercised against throwaway
 * fixture trees so it needs no network and no upstream checkout.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

function fixture({ vendor, upstream, baseline }) {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-'));
  const write = (base, files) => {
    for (const [rel, content] of Object.entries(files)) {
      const p = join(base, 'src', rel);
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, content);
    }
  };
  write(join(root, 'vendor'), vendor);
  write(join(root, 'upstream'), upstream);
  const baselineFile = join(root, 'baseline.json');
  writeFileSync(baselineFile, JSON.stringify({ allowed: baseline || {} }));
  return { root, baselineFile };
}

function run(fx) {
  return spawnSync('node', ['scripts/check-vendor-upstream-sync.mjs'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, VENDOR_DIR: join(fx.root, 'vendor'), UPSTREAM_DIR: join(fx.root, 'upstream'), BASELINE_FILE: fx.baselineFile, CI: '1' },
  });
}

describe('vendor <-> upstream ratchet', () => {
  it('passes when the trees are identical', () => {
    const fx = fixture({ vendor: { 'a.js': 'x' }, upstream: { 'a.js': 'x' } });
    const r = run(fx);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/PASSED/);
  });

  it('fails on a vendor file that differs and is not baselined (differs, vendor-only, upstream-only)', () => {
    const fx = fixture({ vendor: { 'a.js': 'x', 'only-here.js': 'v' }, upstream: { 'a.js': 'y', 'only-there.js': 'u' } });
    const r = run(fx);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/NEW DIVERGENCE/);
    expect(r.stderr).toMatch(/differs\s+vendor\/commander-shared\/src\/a\.js/);
    expect(r.stderr).toMatch(/vendor-only\s+vendor\/commander-shared\/src\/only-here\.js/);
    expect(r.stderr).toMatch(/upstream-only\s+vendor\/commander-shared\/src\/only-there\.js/);
  });

  it('passes when every divergence is baselined, and only reports a reconciled entry', () => {
    const fx = fixture({
      vendor: { 'a.js': 'x', 'b.js': 'same' }, upstream: { 'a.js': 'y', 'b.js': 'same' },
      baseline: { 'a.js': { kind: 'differs', reason: 'test' }, 'b.js': { kind: 'differs', reason: 'reconciled since' } },
    });
    const r = run(fx);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/RECONCILED.*b\.js/);
    expect(r.stdout).toMatch(/PASSED/);
  });

  it('exits 2 (not silently green) when upstream cannot be obtained', () => {
    const fx = fixture({ vendor: { 'a.js': 'x' }, upstream: {} });
    const r = spawnSync('node', ['scripts/check-vendor-upstream-sync.mjs'], {
      cwd: process.cwd(), encoding: 'utf8',
      env: { ...process.env, VENDOR_DIR: join(fx.root, 'vendor'), UPSTREAM_DIR: join(fx.root, 'does-not-exist'), BASELINE_FILE: fx.baselineFile, CI: '1', GH_PAT: '', GITHUB_TOKEN: '' },
    });
    expect(r.status).toBe(2);
  });

  it('the real sync record names a full upstream commit, and the sync script writes it', () => {
    const doc = JSON.parse(require('fs').readFileSync('vendor/commander-shared/UPSTREAM_SYNC.json', 'utf8'));
    expect(doc.base).toMatch(/^[0-9a-f]{40}$/);
    for (const [path, sha] of Object.entries(doc.files || {})) expect(sha, path).toMatch(/^[0-9a-f]{40}$/);
    const sync = require('fs').readFileSync('scripts/sync-vendor-from-upstream.sh', 'utf8');
    expect(sync).toMatch(/UPSTREAM_SYNC\.json/);
    expect(sync).toMatch(/rev-parse origin\/main/);
  });

  it('the real baseline is well-formed and every entry names a reason', () => {
    const doc = JSON.parse(require('fs').readFileSync('scripts/ci/vendor-upstream-divergence.json', 'utf8'));
    for (const [path, entry] of Object.entries(doc.allowed)) {
      expect(entry.reason, path).toBeTruthy();
      expect(['differs', 'vendor-only', 'upstream-only']).toContain(entry.kind);
    }
  });
});

/**
 * 2026-12-10: every commander-shared merge turned every Commander pull request
 * and main red until somebody synced, because vendor was compared with upstream
 * MAIN. It is now compared with the upstream commit it was synced from
 * (vendor/commander-shared/UPSTREAM_SYNC.json); upstream being ahead is a
 * notice. These run against a real throwaway git repository.
 */
describe('vendor <-> upstream ratchet against the recorded sync commit', () => {
  const g = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  const writeTree = (base, files) => {
    for (const [rel, content] of Object.entries(files)) {
      const p = join(base, 'src', rel);
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, content);
    }
  };
  /** upstream commit A (synced), then commit B (an upstream merge nobody has synced). */
  function gitFixture({ synced, later, vendor, files, base }) {
    const root = mkdtempSync(join(tmpdir(), 'ratchet-git-'));
    const up = join(root, 'upstream');
    mkdirSync(up);
    g(up, 'init', '-q', '-b', 'main');
    writeTree(up, synced);
    g(up, 'add', '-A');
    g(up, 'commit', '-q', '-m', 'A');
    const a = g(up, 'rev-parse', 'HEAD');
    writeTree(up, later);
    g(up, 'add', '-A');
    g(up, 'commit', '-q', '--allow-empty', '-m', 'B');
    const b = g(up, 'rev-parse', 'HEAD');
    writeTree(join(root, 'vendor'), vendor);
    const resolve = (v) => (v === 'A' ? a : v === 'B' ? b : v);
    const record = join(root, 'vendor', 'UPSTREAM_SYNC.json');
    writeFileSync(record, JSON.stringify({ base: resolve(base || 'A'), files: Object.fromEntries(Object.entries(files || {}).map(([k, v]) => [k, resolve(v)])) }));
    const baselineFile = join(root, 'baseline.json');
    writeFileSync(baselineFile, JSON.stringify({ allowed: {} }));
    return { root, up, baselineFile, a, b };
  }
  const runGit = (fx) => spawnSync('node', ['scripts/check-vendor-upstream-sync.mjs'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, VENDOR_DIR: join(fx.root, 'vendor'), UPSTREAM_DIR: fx.up, BASELINE_FILE: fx.baselineFile, CI: '1' },
  });

  it('an upstream merge after the sync is reported, never a failure (it failed every PR before 2026-12-10)', () => {
    const fx = gitFixture({ synced: { 'a.js': 'x', 'b.js': 'y' }, later: { 'a.js': 'x2', 'new.js': 'n' }, vendor: { 'a.js': 'x', 'b.js': 'y' } });
    const r = runGit(fx);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/UPSTREAM AHEAD \(not blocking\): 2 file/);
    expect(r.stdout).toMatch(/::notice file=vendor\/commander-shared\/src\/a\.js/);
    expect(r.stdout).toMatch(/sync-vendor-from-upstream\.sh .*src\/a\.js/);
    expect(r.stdout).toMatch(/PASSED/);
  });

  it('a vendor edit made in this repo still fails, compared with the synced commit', () => {
    const fx = gitFixture({ synced: { 'a.js': 'x' }, later: { 'a.js': 'x2' }, vendor: { 'a.js': 'edited here', 'mine.js': 'v' } });
    const r = runGit(fx);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/NEW DIVERGENCE/);
    expect(r.stderr).toMatch(/differs\s+vendor\/commander-shared\/src\/a\.js/);
    expect(r.stderr).toMatch(/vendor-only\s+vendor\/commander-shared\/src\/mine\.js/);
  });

  it('a file deleted from vendor that the synced commit has still fails', () => {
    const fx = gitFixture({ synced: { 'a.js': 'x', 'b.js': 'y' }, later: {}, vendor: { 'a.js': 'x' } });
    const r = runGit(fx);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/upstream-only\s+vendor\/commander-shared\/src\/b\.js/);
  });

  it('a file synced on its own from a later commit is held to that commit', () => {
    const fx = gitFixture({ synced: { 'a.js': 'x', 'b.js': 'y' }, later: { 'a.js': 'x2', 'b.js': 'y2' }, vendor: { 'a.js': 'x2', 'b.js': 'y' }, files: { 'a.js': 'B' } });
    const r = runGit(fx);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/UPSTREAM AHEAD \(not blocking\): 1 file/);
    expect(r.stdout).toMatch(/src\/b\.js/);
    // and the same vendor content WITHOUT the per-file record is new divergence
    const bare = gitFixture({ synced: { 'a.js': 'x', 'b.js': 'y' }, later: { 'a.js': 'x2', 'b.js': 'y2' }, vendor: { 'a.js': 'x2', 'b.js': 'y' } });
    expect(runGit(bare).status).toBe(1);
  });

  it('a recorded commit that upstream does not have is "could not tell" (exit 2), never green', () => {
    const fx = gitFixture({ synced: { 'a.js': 'x' }, later: {}, vendor: { 'a.js': 'x' }, base: 'f'.repeat(40) });
    const r = runGit(fx);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/not in upstream/);
  });

  it('a sync record with a plain (non-git) upstream directory is "could not tell"', () => {
    const fx = fixture({ vendor: { 'a.js': 'x' }, upstream: { 'a.js': 'x' } });
    writeFileSync(join(fx.root, 'vendor', 'UPSTREAM_SYNC.json'), JSON.stringify({ base: 'a'.repeat(40) }));
    expect(run(fx).status).toBe(2);
  });
});
