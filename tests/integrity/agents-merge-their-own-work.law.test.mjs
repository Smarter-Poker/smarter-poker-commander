import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = fileURLToPath(new URL('../../', import.meta.url));
const read = p => readFileSync(resolve(root, p), 'utf8');
const guard = resolve(root, 'scripts/ci/check-sensitive-paths-reviewed.mjs');
test('author documents security review without a separate session; missing reviews fail closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'commander-review-'));
  try {
    const paths = join(dir, 'files'), body = join(dir, 'body');
    const env = { ...process.env };
    for (const k of ['GITHUB_TOKEN','GITHUB_REPOSITORY','GITHUB_EVENT_NAME','GITHUB_EVENT_PATH','PR_BASE_SHA','PR_HEAD_SHA','PR_NUMBER','PR_BODY']) delete env[k];
    const run = text => {
      writeFileSync(body, text);
      return spawnSync(process.execPath, [guard, '--files', paths, '--body', body], { cwd: root, env, encoding: 'utf8' });
    };
    for (const p of ['pages/api/cashier/example.js','pages/api/auth/login.js','supabase/migrations/example.sql','.github/workflows/example.yml','scripts/ci/check-sensitive-paths-reviewed.mjs']) {
      writeFileSync(paths, p + '\n');
      assert.equal(run('## Summary\nNo review').status, 1, p);
      assert.equal(run('## Security review:\nTODO').status, 1, p);
      const ok = run('## Security review:\nChecked caller authority, tenant isolation, explicit refusal tests and existing required security checks.');
      assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('release policy law runs in CI and cannot require an independent-session receipt', () => {
  assert.ok(!existsSync(resolve(root, 'scripts/ci/independent-security-review.mjs')));
  assert.doesNotMatch(read('scripts/ci/check-sensitive-paths-reviewed.mjs'), /fetchPullRequestEvidence|evaluateIndependentReview|authorSessions/);
  assert.doesNotMatch(read('.github/CODEOWNERS'), /^# independent-review:/m);
  assert.match(read('.github/workflows/ci.yml'), /node --test tests\/integrity\/agents-merge-their-own-work\.law\.test\.mjs/);
  assert.match(read('.github/workflows/ci.yml'), /node scripts\/ci\/check-sensitive-paths-reviewed\.mjs/);
  assert.match(read('.github/workflows/ci.yml'), /node --test tests\/integrity\/supply-chain-and-sensitive-paths\.test\.mjs/);
});
