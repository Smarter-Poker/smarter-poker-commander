#!/usr/bin/env node
/**
 * VENDOR <-> UPSTREAM RATCHET
 * ═══════════════════════════════════════════════════════════════════════════
 * vendor/commander-shared/ is a COPY of Smarter-Poker/commander-shared. The
 * two trees drifted for weeks: on 2026-09-03 upstream still fabricated HTTP
 * 200s for 401s (a bug the vendor copy lost on 08-20), and every login fix
 * made here that day would have been overwritten by the next sync. Measured
 * 2026-09-04: 47 files / ~2,000 lines apart. Byte-equality cannot be enforced
 * from that starting point, so this is a RATCHET:
 *
 *   - scripts/ci/vendor-upstream-divergence.json lists every vendor file that
 *     is ALLOWED to differ from upstream main (the historical debt), each
 *     with the reason and the direction the fix should go.
 *   - A vendor file that differs from upstream and is NOT in that list fails
 *     CI. The fix is to land the change upstream first (commander-shared PR),
 *     then sync it here (scripts/sync-vendor-from-upstream.sh <path>). Adding
 *     a file to the baseline is possible but is a visible, reviewed choice.
 *   - A baseline entry whose file no longer differs is reported as
 *     RECONCILED so the list only ever shrinks.
 *
 * WHAT IT COMPARES AGAINST (2026-12-10). Until today every vendor file was
 * compared with upstream MAIN. So the moment any commander-shared pull request
 * merged, every vendor file it touched "differed", and every Commander pull
 * request and main went red at once until somebody synced - although nothing
 * in this repo had changed, and although the note at the bottom of this file
 * already said "upstream merges land on their own schedule and must not turn
 * this repo's main red". The blocking comparison is now against the upstream
 * commit the vendor copy was last SYNCED FROM, recorded in
 * vendor/commander-shared/UPSTREAM_SYNC.json (written by
 * scripts/sync-vendor-from-upstream.sh): `base` for the whole tree, and a
 * per-file commit in `files` for anything synced on its own since. A vendor
 * edit made in this repo still fails exactly as before, because it differs
 * from what was synced. Upstream being AHEAD of that commit is reported as a
 * non-blocking notice per file (`UPSTREAM AHEAD`), naming the sync to run.
 * Comparison is by git blob id, so no file contents are fetched.
 *
 * Upstream is read from:
 *   1. UPSTREAM_DIR (a git checkout; a plain directory is accepted only when
 *      there is no sync record, and is then read as upstream main), else
 *   2. ~/Documents/commander-shared if it exists (agent machines), else
 *   3. a blobless clone of github.com/Smarter-Poker/commander-shared using
 *      GH_PAT / GITHUB_TOKEN (CI). Blobless: the history and trees, which is
 *      all a blob-id comparison needs.
 *
 * Exit 0 = no new divergence. Exit 1 = new divergence (listed). Exit 2 = could
 * not obtain upstream, or the recorded sync commit is not in it (CI treats
 * that as failure too: an unverifiable gate is not a gate).
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { readFileSync, readdirSync, existsSync, mkdtempSync } from 'fs';
import { join, relative, sep } from 'path';
import { execFileSync } from 'child_process';
import { tmpdir, homedir } from 'os';
import { createHash } from 'crypto';

const ROOT = process.cwd();
const VENDOR_ROOT = process.env.VENDOR_DIR || join(ROOT, 'vendor/commander-shared');
const VENDOR_SRC = join(VENDOR_ROOT, 'src');
const BASELINE = process.env.BASELINE_FILE || join(ROOT, 'scripts/ci/vendor-upstream-divergence.json');
const SYNC_RECORD = process.env.SYNC_RECORD_FILE || join(VENDOR_ROOT, 'UPSTREAM_SYNC.json');
const UPSTREAM_REPO = 'Smarter-Poker/commander-shared';

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== 'node_modules') out.push(...walk(p)); }
    else if (ent.isFile()) out.push(p);
  }
  return out;
}
/** The git blob id of a file's bytes, so a vendor file compares with an upstream tree entry without reading it. */
const blobId = (p) => {
  const bytes = readFileSync(p);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });

/** { gitDir } for a git checkout of upstream, { plainSrc } for a plain directory, or null. */
function resolveUpstream() {
  const dir = process.env.UPSTREAM_DIR;
  if (dir) {
    if (existsSync(join(dir, '.git'))) return { gitDir: dir, main: process.env.UPSTREAM_MAIN_REF || 'HEAD' };
    if (existsSync(join(dir, 'src'))) return { plainSrc: join(dir, 'src') };
    return null;
  }
  const local = join(homedir(), 'Documents/commander-shared');
  if (!process.env.CI && existsSync(join(local, '.git'))) {
    try { git(local, ['fetch', '-q', 'origin', 'main']); } catch { /* offline: use what is there */ }
    return { gitDir: local, main: 'origin/main' };
  }
  const token = process.env.GH_PAT || process.env.GITHUB_TOKEN;
  if (!token) return null;
  const tmp = mkdtempSync(join(tmpdir(), 'cs-upstream-'));
  execFileSync('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', `https://x-access-token:${token}@github.com/${UPSTREAM_REPO}.git`, tmp], { stdio: 'ignore' });
  return { gitDir: tmp, main: 'HEAD' };
}

/** Map of src-relative path -> blob id for `rev`, or null when `rev` is not in the checkout. */
const treeCache = new Map();
function treeOf(upstream, rev) {
  if (treeCache.has(rev)) return treeCache.get(rev);
  let tree = null;
  try {
    const out = git(upstream.gitDir, ['ls-tree', '-r', '--full-tree', rev, '--', 'src']);
    tree = new Map();
    for (const line of out.split('\n')) {
      const m = line.match(/^\d+ blob ([0-9a-f]+)\tsrc\/(.+)$/);
      if (m) tree.set(m[2], m[1]);
    }
  } catch { tree = null; }
  treeCache.set(rev, tree);
  return tree;
}
function plainTree(src) {
  return new Map(walk(src).map((p) => [relative(src, p).split(sep).join('/'), blobId(p)]));
}

const upstream = resolveUpstream();
if (!upstream) {
  console.error('[vendor-upstream] cannot obtain upstream: set UPSTREAM_DIR, or GH_PAT/GITHUB_TOKEN with read access to ' + UPSTREAM_REPO);
  process.exit(2);
}

const record = existsSync(SYNC_RECORD) ? JSON.parse(readFileSync(SYNC_RECORD, 'utf8')) : null;
if (record && !/^[0-9a-f]{40}$/.test(record.base || '')) {
  console.error(`[vendor-upstream] ${relative(ROOT, SYNC_RECORD)} has no full 40-character "base" commit.`);
  process.exit(2);
}
if (record && upstream.plainSrc) {
  console.error('[vendor-upstream] a sync record exists, so upstream must be a git checkout (UPSTREAM_DIR is a plain directory).');
  process.exit(2);
}
const pinOf = (rel) => (record && record.files && record.files[rel]) || (record && record.base) || null;

/** The upstream blob id each path is held to, and the trees it came from. */
let mainTree = upstream.plainSrc ? plainTree(upstream.plainSrc) : treeOf(upstream, upstream.main);
if (!mainTree) {
  console.error(`[vendor-upstream] cannot read upstream ${upstream.main}.`);
  process.exit(2);
}
const expectedFor = new Map(); // rel -> blob id (undefined = absent at its pin)
if (record) {
  const revs = new Set([record.base, ...Object.values(record.files || {})]);
  for (const rev of revs) {
    if (!/^[0-9a-f]{40}$/.test(rev) || !treeOf(upstream, rev)) {
      console.error(`[vendor-upstream] the recorded sync commit ${rev} is not in upstream (force-pushed away, or a typo). Re-sync with scripts/sync-vendor-from-upstream.sh.`);
      process.exit(2);
    }
  }
}

const allowedDoc = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : { allowed: {} };
const allowed = new Map(Object.entries(allowedDoc.allowed || {}));

const vendorFiles = new Map(walk(VENDOR_SRC).map((p) => [relative(VENDOR_SRC, p).split(sep).join('/'), p]));
const pinnedPaths = new Set(vendorFiles.keys());
if (record) {
  for (const rel of treeOf(upstream, record.base).keys()) pinnedPaths.add(rel);
  for (const rel of Object.keys(record.files || {})) pinnedPaths.add(rel);
} else {
  for (const rel of mainTree.keys()) pinnedPaths.add(rel);
}
for (const rel of pinnedPaths) {
  const tree = record ? treeOf(upstream, pinOf(rel)) : mainTree;
  expectedFor.set(rel, tree.get(rel));
}

const divergent = []; // { path, kind }
for (const rel of pinnedPaths) {
  const vp = vendorFiles.get(rel);
  const up = expectedFor.get(rel);
  if (vp && !up) divergent.push({ path: rel, kind: 'vendor-only' });
  else if (!vp && up) divergent.push({ path: rel, kind: 'upstream-only' });
  else if (vp && up && blobId(vp) !== up) divergent.push({ path: rel, kind: 'differs' });
}

const against = record ? `the recorded sync (${record.base.slice(0, 12)}${Object.keys(record.files || {}).length ? ` + ${Object.keys(record.files).length} file pin(s)` : ''})` : 'upstream main';
const newDivergence = divergent.filter((d) => !allowed.has(d.path));
const reconciled = [...allowed.keys()].filter((p) => !divergent.some((d) => d.path === p));

console.log(`[vendor-upstream] ${divergent.length} file(s) differ from ${against}; ${allowed.size} allowed by baseline.`);

// Upstream ahead of what was synced: reported, never blocking. A merge in
// commander-shared must not turn this repo red; it names the sync to run.
if (record) {
  const ahead = [];
  const all = new Set([...pinnedPaths, ...mainTree.keys()]);
  for (const rel of all) {
    if (expectedFor.get(rel) !== mainTree.get(rel)) ahead.push(rel);
  }
  if (ahead.length) {
    console.log(`[vendor-upstream] UPSTREAM AHEAD (not blocking): ${ahead.length} file(s) changed in upstream main since they were synced. Bring them over with`);
    console.log(`    bash scripts/sync-vendor-from-upstream.sh ${ahead.map((r) => `src/${r}`).join(' ')}`);
    for (const rel of ahead) {
      const label = allowed.has(rel) ? ' (baselined divergence: reconcile by hand)' : '';
      console.log(`::notice file=vendor/commander-shared/src/${rel},title=Upstream commander-shared is ahead::src/${rel} changed in upstream main since it was synced${label}. Run scripts/sync-vendor-from-upstream.sh src/${rel}`);
    }
  }
}

if (reconciled.length) {
  console.log(`[vendor-upstream] RECONCILED (remove from baseline): ${reconciled.join(', ')}`);
}
if (newDivergence.length) {
  console.error('');
  console.error(`[vendor-upstream] NEW DIVERGENCE - a vendor file changed without upstream changing to match (compared with ${against}):`);
  for (const d of newDivergence) console.error(`    ${d.kind.padEnd(13)} vendor/commander-shared/src/${d.path}`);
  console.error('');
  console.error('  Land the change in Smarter-Poker/commander-shared FIRST (PR), then run');
  console.error('    bash scripts/sync-vendor-from-upstream.sh <path>');
  console.error('  (it copies upstream main and records the commit it synced from).');
  console.error('  If this is a deliberate vendor-only override, add it to');
  console.error('    scripts/ci/vendor-upstream-divergence.json  with a reason and an owner.');
  console.error('  See CLAUDE.md law 3.5.');
  process.exit(1);
}
if (reconciled.length) {
  // Not a failure: upstream merges land on their own schedule and must not
  // turn this repo's main red. Trim the baseline in your next PR.
  console.log('[vendor-upstream] NOTE: trim the reconciled entries above from the baseline (the ratchet only tightens).');
}
console.log('[vendor-upstream] PASSED - no new divergence.');
