/**
 * A red browser leg is visible immediately, and a red CI browser pass keeps
 * its evidence (2026-12-11).
 *
 * 1. The staff header census ("Handshake works in a real browser (bridge &
 *    staff)") was red on every Login Bridge Probe run for over two hours and
 *    no issue was filed: only the HTTP probe job wrote the `login-bridge-probe`
 *    issue. scripts/ci/login-bridge-incident.mjs now gives the browser job a
 *    section in that same issue. These tests run every branch of its plan
 *    against fake GitHub calls and pin the workflow wiring.
 * 2. The post-merge CI browser pass once failed on an admin-metric timeout and
 *    kept no artifacts. ci.yml now uploads the Playwright report and
 *    test-results/ on failure with the pinned upload-artifact.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import {
  START, END, LABEL, CENSUS_MARKER, CENSUS_TITLE,
  buildCensusSection, planBrowserIncident, withCensusSection, stripCensusSection,
  hasCensusSection, failureLines, runBrowserIncident,
} from '../../scripts/ci/login-bridge-incident.mjs';

const read = (f) => fs.readFileSync(f, 'utf8');
const FAILS = '[staff-headers] FAILURES (2): /commander/settings: expected one image header Received: 2 || /commander/comps: page error TypeError: x is undefined';
const section = buildCensusSection({
  runUrl: 'https://github.com/o/r/actions/runs/1', eventName: 'schedule',
  bridgeOutcome: 'success', censusOutcome: 'failure',
  visitedLine: '[staff-headers] visited 85 of 85 staff routes', failuresLine: FAILS, at: '2026-12-11T20:00:00Z',
});
const probeIssue = { number: 7, title: 'Login bridge probe FAILING - Commander sign-in may be broken in production', body: '<!-- login-bridge-incident:bridge -->\nreport' };
const domainIssue = { number: 8, title: 'Domain renewal risk - x', body: '<!-- login-bridge-incident:renewal-risk -->\nreport' };

describe('the census section', () => {
  it('lists every census FAILURES line and the failing legs', () => {
    expect(section.startsWith(START)).toBe(true);
    expect(section.endsWith(END)).toBe(true);
    expect(section).toContain('- /commander/settings: expected one image header Received: 2');
    expect(section).toContain('- /commander/comps: page error TypeError: x is undefined');
    expect(section).toContain('**Staff header census (staff-headers.spec.ts):** failure');
    expect(section).toContain('Census: visited 85 of 85 staff routes');
  });

  it('caps a huge failure list below the issue body limit', () => {
    const many = '[staff-headers] FAILURES (999): ' + Array.from({ length: 999 }, (_, i) => `/commander/p${i}: ${'x'.repeat(200)}`).join(' || ');
    const lines = failureLines(many);
    expect(lines.join('\n').length).toBeLessThan(40000);
    expect(lines.at(-1)).toMatch(/more \(see the run log\)/);
  });

  it('survives a probe rewrite and is removed cleanly', () => {
    const withSection = `${probeIssue.body}\n\n${section}`;
    const rewritten = withCensusSection('new probe report', withSection);
    expect(rewritten.startsWith('new probe report')).toBe(true);
    expect(hasCensusSection(rewritten)).toBe(true);
    expect(stripCensusSection(rewritten)).toBe('new probe report');
    expect(withCensusSection('plain', probeIssue.body)).toBe('plain');
  });
});

describe('what the browser job does to the issue', () => {
  it('opens the issue when none is open and the browser leg failed', () => {
    const plan = planBrowserIncident({ failed: true, issue: null, section, probeResult: 'success' });
    expect(plan).toMatchObject({ action: 'create', title: CENSUS_TITLE, labels: [LABEL, 'incident'] });
    expect(plan.body).toContain(CENSUS_MARKER);
    expect(plan.body).toContain('/commander/settings');
  });

  it('adds its section to an open probe issue without dropping the probe report', () => {
    const plan = planBrowserIncident({ failed: true, issue: probeIssue, section, probeResult: 'failure' });
    expect(plan).toMatchObject({ action: 'update', number: 7, title: probeIssue.title });
    expect(plan.body).toContain('report');
    expect(plan.body.match(/login-bridge-census:start/g)).toHaveLength(1);
  });

  it('replaces, never stacks, its own earlier section', () => {
    const issue = { ...probeIssue, body: `${probeIssue.body}\n\n${section}` };
    const plan = planBrowserIncident({ failed: true, issue, section, probeResult: 'failure' });
    expect(plan.body.match(/login-bridge-census:start/g)).toHaveLength(1);
  });

  it('retitles to the browser failure when the probe itself passed', () => {
    const plan = planBrowserIncident({ failed: true, issue: probeIssue, section, probeResult: 'success' });
    expect(plan.title).toBe(CENSUS_TITLE);
  });

  it('never retitles or closes a domain incident', () => {
    expect(planBrowserIncident({ failed: true, issue: domainIssue, section, probeResult: 'success' }).title).toBe(domainIssue.title);
    const cleared = planBrowserIncident({ failed: false, issue: { ...domainIssue, body: `${domainIssue.body}\n\n${section}` }, section, probeResult: 'success' });
    expect(cleared.action).toBe('update');
    expect(hasCensusSection(cleared.body)).toBe(false);
  });

  it('closes when the browser leg and the probe are both green again', () => {
    const issue = { number: 9, title: CENSUS_TITLE, body: `${CENSUS_MARKER}\n\n${section}` };
    expect(planBrowserIncident({ failed: false, issue, section, probeResult: 'success' })).toMatchObject({ action: 'close', number: 9 });
  });

  it('only clears its section while the probe is still red', () => {
    const issue = { ...probeIssue, body: `${probeIssue.body}\n\n${section}` };
    const plan = planBrowserIncident({ failed: false, issue, section, probeResult: 'failure' });
    expect(plan).toMatchObject({ action: 'update', number: 7 });
    expect(hasCensusSection(plan.body)).toBe(false);
  });

  it('leaves an issue it did not write alone', () => {
    expect(planBrowserIncident({ failed: false, issue: probeIssue, section, probeResult: 'failure' }).action).toBe('none');
    expect(planBrowserIncident({ failed: false, issue: null, section, probeResult: 'success' }).action).toBe('none');
  });

  it('runBrowserIncident files the issue through the GitHub API on a failed job', async () => {
    const calls = [];
    const github = { rest: { issues: {
      listForRepo: async (a) => { calls.push(['list', a]); return { data: [] }; },
      create: async (a) => { calls.push(['create', a]); return { data: { number: 42 } }; },
      update: async (a) => { calls.push(['update', a]); },
      createComment: async (a) => { calls.push(['comment', a]); },
    } } };
    const core = { info() {}, notice() {} };
    const context = { repo: { owner: 'o', repo: 'r' }, runId: 5, eventName: 'schedule' };
    const plan = await runBrowserIncident({ github, context, core, env: { JOB_STATUS: 'failure', PROBE_RESULT: 'success', CENSUS_OUTCOME: 'failure', BRIDGE_OUTCOME: 'success', CENSUS_FAILURES: FAILS } });
    expect(plan.action).toBe('create');
    expect(calls[0][1]).toMatchObject({ labels: LABEL, state: 'open' });
    const created = calls.find((c) => c[0] === 'create')[1];
    expect(created.body).toContain('/commander/comps: page error');
    expect(created.body).toContain('https://github.com/o/r/actions/runs/5');
  });
});

describe('login-bridge-probe.yml wiring', () => {
  const wf = read('.github/workflows/login-bridge-probe.yml');
  const probe = wf.slice(wf.indexOf('\n  probe:'), wf.indexOf('\n  e2e:'));
  const e2e = wf.slice(wf.indexOf('\n  e2e:'), wf.indexOf('\n  e2e_player:'));

  it('the browser job reports every run that was not cancelled, with the census lines', () => {
    const step = e2e.slice(e2e.indexOf('File, refresh or clear the browser incident'));
    expect(step).toMatch(/if: \$\{\{ !cancelled\(\) \}\}/);
    expect(step).toMatch(/actions\/github-script@[0-9a-f]{40} # v7\./);
    expect(step).toMatch(/JOB_STATUS: \$\{\{ job\.status \}\}/);
    expect(step).toMatch(/PROBE_RESULT: \$\{\{ needs\.probe\.result \}\}/);
    expect(step).toMatch(/CENSUS_FAILURES: \$\{\{ steps\.staff_headers\.outputs\.failures \}\}/);
    expect(step).toMatch(/runBrowserIncident\(/);
    expect(step).not.toMatch(/continue-on-error/);
  });

  it('the census step keeps its exit status and exports its FAILURES line', () => {
    const step = e2e.slice(e2e.indexOf('every staff page shows its #SmarterDesign header'), e2e.indexOf('Upload staff page screenshots'));
    expect(step).toMatch(/staff-headers\.spec\.ts --project=chromium --reporter=line 2>&1 \| tee staff-headers\.log\n\s+status=\$\{PIPESTATUS\[0\]\}/);
    expect(step).toMatch(/echo "failures<</);
    expect(step).toMatch(/exit "\$status"/);
    expect(e2e).toMatch(/id: bridge\n/);
  });

  // Same harness as tests/unit/domainHealth.test.js: run the probe job's
  // github-script bodies against fake issue calls.
  const scriptForStep = (name) => {
    const step = wf.split(`      - name: ${name}\n`)[1]?.split('\n      - name: ')[0];
    const script = step?.split('          script: |\n')[1];
    return script.split('\n').filter((line) => !line.trim() || line.startsWith('            '))
      .map((line) => line.slice(12)).join('\n');
  };
  const runStep = async (name, issue, env) => {
    const calls = { update: [], create: [], comment: [], notice: [] };
    const issues = {
      listForRepo: async () => ({ data: issue ? [issue] : [] }),
      create: async (a) => { calls.create.push(a); }, update: async (a) => { calls.update.push(a); },
      createComment: async (a) => { calls.comment.push(a); },
    };
    const core = { warning() {}, notice: (m) => calls.notice.push(m) };
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    await new AsyncFunction('github', 'context', 'process', 'core', scriptForStep(name))(
      { rest: { issues } }, { repo: { owner: 'o', repo: 'r' }, runId: 3, eventName: 'schedule' }, { env }, core);
    return calls;
  };

  it('the probe job uses the same section markers as the module', () => {
    expect(probe).toContain(`'${START}'`);
    expect(probe).toContain(`'${END}'`);
  });

  it('the probe job keeps the browser section when it rewrites the issue', async () => {
    const issue = { number: 7, title: 't', body: `<!-- login-bridge-incident:bridge -->\nold\n\n${section}` };
    const calls = await runStep('File or refresh the incident issue', issue, { REPORT: 'new report', INCIDENT_KIND: 'bridge' });
    expect(calls.update).toHaveLength(1);
    expect(calls.update[0].body).toContain('new report');
    expect(calls.update[0].body).toContain(section);
    expect(calls.update[0].body).not.toContain('\nold\n');
  });

  it('the probe job does not close the issue while the browser section is there', async () => {
    const issue = { number: 7, title: 't', body: `<!-- login-bridge-incident:bridge -->\n\n${section}` };
    const calls = await runStep('Close the incident issue when green again', issue, {});
    expect(calls.update).toHaveLength(0);
    expect(calls.comment).toHaveLength(0);
    expect(calls.notice[0]).toMatch(/stays open for the browser checks/);
    const plain = await runStep('Close the incident issue when green again', { number: 8, title: 't', body: '<!-- login-bridge-incident:bridge -->' }, {});
    expect(plain.update[0]).toMatchObject({ issue_number: 8, state: 'closed' });
  });

  it('adds no schedule, no external service and no second label', () => {
    expect(wf.match(/cron:/g)).toHaveLength(1);
    const mod = read('scripts/ci/login-bridge-incident.mjs');
    expect(mod).not.toMatch(/fetch\(|https?:\/\/(?!github\.com)/);
    expect(mod).not.toMatch(/sentry|datadog|pagerduty|twilio/i);
  });
});

describe('the CI browser pass keeps its evidence on failure', () => {
  const ci = read('.github/workflows/ci.yml');
  const config = read('playwright.config.ts');

  it('every job that runs Playwright uploads the report and test-results on failure, with the same pinned action', () => {
    const pinned = read('.github/workflows/login-bridge-probe.yml').match(/actions\/upload-artifact@([0-9a-f]{40}) # (v[\d.]+)/);
    const jobs = ci.split(/\n  (?=[a-z_-]+:\n)/).filter((j) => /npx playwright test/.test(j));
    expect(jobs.length).toBeGreaterThanOrEqual(2);
    const names = [];
    for (const job of jobs) {
      const at = job.indexOf('Upload browser report, traces and screenshots on failure');
      expect(at, 'a Playwright job without the failure upload').toBeGreaterThan(job.lastIndexOf('npx playwright test'));
      const step = job.slice(at, job.indexOf('\n      - ', at + 10) === -1 ? undefined : job.indexOf('\n      - ', at + 10));
      expect(step).toMatch(/if: failure\(\)/);
      expect(step).toContain(`actions/upload-artifact@${pinned[1]} # ${pinned[2]}`);
      expect(step).toMatch(/playwright-report\//);
      expect(step).toMatch(/test-results\//);
      names.push(step.match(/name: (.+)/)[1].trim());
    }
    // upload-artifact v4 refuses a second artifact with the same name in one run.
    expect(new Set(names).size).toBe(names.length);
    expect(names.some((n) => n.includes('${{ matrix.shard }}'))).toBe(true);
  });

  it('the browser steps write an HTML report as well as the line output', () => {
    const runs = ci.match(/npx playwright test [^\n]*/g);
    expect(runs.length).toBeGreaterThanOrEqual(2);
    for (const r of runs) expect(r).toMatch(/--reporter=line,html/);
  });

  it('Playwright retains traces, screenshots and video on failure and retries in CI', () => {
    expect(config).toMatch(/trace: SIGNED_IN \? 'off' : 'retain-on-failure'/);
    expect(config).toMatch(/screenshot: 'only-on-failure'/);
    expect(config).toMatch(/video: SIGNED_IN \? 'off' : 'retain-on-failure'/);
    expect(config).toMatch(/retries: process\.env\.CI \? 2 : 0/);
  });
});
