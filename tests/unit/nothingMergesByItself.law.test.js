/**
 * NOTHING HERE MERGES BY ITSELF, AND NO WORKFLOW WAITS FOR AN EVENT GITHUB
 * REFUSES (2026-12-24).
 *
 * The owner retired Agent Autopilot on 2026-09-17: the agent that owns a pull
 * request merges it. The file stayed, listening for `pull_request_target`, and
 * on 2026-12-02 GitHub began refusing that event in public repositories by
 * default. Every pull request for three weeks then left a `startup_failure`
 * run with no job and no log. The file is deleted; these keep it that way.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(__dirname, '..', '..', '.github', 'workflows');
const workflows = readdirSync(DIR)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, code: readFileSync(join(DIR, name), 'utf8').split('\n').filter((line) => !/^\s*#/.test(line)) }));

describe('the workflows', () => {
  it('never merge a pull request or arm auto-merge', () => {
    expect(workflows.length).toBeGreaterThan(3);
    const mergers = workflows.filter(({ code }) => /gh pr merge|enablePullRequestAutoMerge|pulls\/[^\s"']+\/merge\b|queue-pr\.sh/.test(code.join('\n')));
    expect(mergers.map((w) => w.name)).toEqual([]);
  });

  it('never wait for pull_request_target, which GitHub blocks in public repositories', () => {
    const waiting = workflows.filter(({ code }) => code.some((line) => /^\s+pull_request_target\b|^on:.*\bpull_request_target\b/.test(line)));
    expect(waiting.map((w) => w.name)).toEqual([]);
  });
});
