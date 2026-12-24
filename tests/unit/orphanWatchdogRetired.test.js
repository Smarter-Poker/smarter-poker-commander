import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve('.github/scripts/orphan-work-watchdog.sh');

/** A repo with two finished branches and no pull requests; `gh` is a stub. */
function sweep(retiredFor, { merged = () => '', issue = '', stacked = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orphans-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: join(dir, 'work'), encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'origin.git')]);
  execFileSync('git', ['init', '-q', '-b', 'main', join(dir, 'work')]);
  git('remote', 'add', 'origin', join(dir, 'origin.git'));
  const env = { ...process.env, GIT_COMMITTER_DATE: '2026-07-29T00:00:00Z' };
  const commit = (name) => {
    writeFileSync(join(dir, 'work', name), name);
    git('add', '.');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', name], { cwd: join(dir, 'work'), env });
    return git('rev-parse', 'HEAD');
  };
  commit('base'); git('push', '-q', 'origin', 'main');
  const tips = {};
  for (const b of ['old-one', 'live-one']) {
    git('checkout', '-q', '-b', b, ...(stacked && tips['old-one'] ? ['old-one'] : ['main'])); tips[b] = commit(b); git('push', '-q', 'origin', b);
  }
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'gh'), `#!/usr/bin/env bash
echo "$@" >> '${join(dir, 'gh.log')}'
case "$*" in *"--state merged"*) echo '${merged(tips)}' ;; "issue list"*) echo '${issue}' ;; esac
exit 0
`);
  chmodSync(join(dir, 'bin', 'gh'), 0o755);
  writeFileSync(join(dir, 'retired.txt'), retiredFor(tips));
  const out = execFileSync('bash', [SCRIPT], {
    cwd: join(dir, 'work'), encoding: 'utf8',
    env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, GITHUB_REPOSITORY: 'x/y', RETIRED_FILE: join(dir, 'retired.txt') },
  });
  return issue ? { out, calls: readFileSync(join(dir, 'gh.log'), 'utf8') } : out;
}

describe('a branch can be retired from the orphan report', () => {
  it('a retired tip is quiet and every other branch is still reported', () => {
    const out = sweep((tips) => `old-one ${tips['old-one']} on main\n`);
    expect(out).not.toContain('branch old-one');
    expect(out).toContain('stranded: branch live-one');
  });

  it('a new commit, or a line with no reason, does not hide the branch', () => {
    const out = sweep((tips) => `old-one ${'0'.repeat(40)} on main\nlive-one ${tips['live-one']}\n`);
    expect(out).toContain('stranded: branch old-one');
    expect(out).toContain('stranded: branch live-one');
  });

  it('a branch whose tip a merged pull request ended on has shipped', () => {
    const out = sweep(() => '', { merged: (tips) => tips['old-one'] });
    expect(out).not.toContain('branch old-one');
    expect(out).toContain('stranded: branch live-one');
  });

  it('a branch merged into another that shipped has shipped too', () => {
    // live-one is built on old-one; only live-one's own pull request was merged.
    const out = sweep(() => '', { stacked: true, merged: (tips) => tips['live-one'] });
    expect(out).not.toContain('stranded:');
  });

  it('an open report is rewritten, not commented on again', () => {
    const { out, calls } = sweep(() => '', { issue: '82' });
    expect(out).toContain('updated #82');
    expect(calls).toContain('issue edit 82');
    expect(calls).not.toContain('issue comment');
  });

  it('every line in the real file has a branch, a full commit and a reason', () => {
    const lines = readFileSync('.github/retired-branches.txt', 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    for (const line of lines) expect(line).toMatch(/^\S+ [0-9a-f]{40} \S.+/);
  });
});
