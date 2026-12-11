// The browser leg of the login-bridge incident issue (2026-12-11).
//
// .github/workflows/login-bridge-probe.yml keeps ONE open issue labelled
// `login-bridge-probe` while sign-in is or was broken. Until today only the
// HTTP probe job wrote it: the "Handshake works in a real browser (bridge &
// staff)" job (the bridge spec and the signed-in staff header census) could
// be red on every run for hours and nobody was told. This module gives that
// job its own section in the SAME issue:
//
//   <!-- login-bridge-census:start --> ... <!-- login-bridge-census:end -->
//
// - Browser leg fails: write the section (which legs failed, the census
//   FAILURES lines, the run link) into the open issue, or open one.
// - Browser leg passes: remove the section. If the HTTP probe also passed in
//   this run (and it is not a domain incident), close the issue.
// - The HTTP probe job never closes an issue that still carries a section
//   and keeps the section when it rewrites the body (inline in the workflow,
//   same START/END markers, pinned by the law test).
//
// Called from actions/github-script in the workflow. No external service,
// no schedule of its own (CLAUDE.md 3.2); the dispatcher SMS path is separate
// and untouched.

export const LABEL = 'login-bridge-probe';
export const START = '<!-- login-bridge-census:start -->';
export const END = '<!-- login-bridge-census:end -->';
export const CENSUS_MARKER = '<!-- login-bridge-incident:browser -->';
export const CENSUS_TITLE = 'Login bridge browser checks FAILING - staff pages or sign-in broken in production';
// GitHub caps an issue body at 65536 characters; leave room for the probe report.
export const MAX_FAILURE_CHARS = 30000;

const SECTION_RE = /\n*<!-- login-bridge-census:start -->[\s\S]*?<!-- login-bridge-census:end -->\n*/g;

export function isDomainIncident(body) {
  return /<!-- login-bridge-incident:(domain-outage|renewal-risk) -->/.test(String(body || ''));
}

export function hasCensusSection(body) {
  return typeof body === 'string' && body.includes(START) && body.includes(END);
}

export function censusSectionOf(body) {
  if (!hasCensusSection(body)) return '';
  return body.slice(body.indexOf(START), body.indexOf(END) + END.length);
}

export function stripCensusSection(body) {
  return String(body || '').replace(SECTION_RE, '\n\n').trim();
}

/** Put `section` (or keep the one in `previousBody`) at the end of `body`. */
export function withCensusSection(body, previousBody) {
  const section = censusSectionOf(previousBody);
  const base = stripCensusSection(body);
  return section ? `${base}\n\n${section}` : base;
}

/** Turn the `[staff-headers] FAILURES (n): a || b` log line into bullet lines. */
export function failureLines(failuresLine) {
  const text = String(failuresLine || '').replace(/^.*?\[staff-headers\] FAILURES \(\d+\):\s*/, '').trim();
  if (!text) return [];
  const out = [];
  let used = 0;
  const parts = text.split(' || ').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (used + part.length > MAX_FAILURE_CHARS) {
      out.push(`- ... ${parts.length - out.length} more (see the run log)`);
      break;
    }
    out.push(`- ${part.replace(/`/g, "'")}`);
    used += part.length;
  }
  return out;
}

export function buildCensusSection({ runUrl, eventName, bridgeOutcome, censusOutcome, visitedLine, failuresLine, at }) {
  const lines = failureLines(failuresLine);
  return [
    START,
    '## Browser checks (bridge & staff) FAILING',
    `**Run:** ${runUrl}`,
    `**Trigger:** ${eventName}`,
    `**At:** ${at}`,
    `**Bridge spec (login-bridge.spec.ts):** ${bridgeOutcome || 'unknown'}`,
    `**Staff header census (staff-headers.spec.ts):** ${censusOutcome || 'unknown'}`,
    ...(visitedLine ? ['', `Census: ${visitedLine.replace(/^.*?\[staff-headers\]\s*/, '')}`] : []),
    '',
    lines.length ? '**Census FAILURES:**' : '**Census FAILURES:** none printed (the failure is in a leg or step named above; see the run log).',
    ...lines,
    '',
    'Written by the browser job of `.github/workflows/login-bridge-probe.yml`. This section is removed, and an issue opened only for it is closed, when the browser checks pass again.',
    END,
  ].join('\n');
}

/**
 * Decide what the browser job does to the issue. Pure: returns an action
 * object the caller applies, so the unit test exercises every branch.
 */
export function planBrowserIncident({ failed, issue, section, probeResult }) {
  if (failed) {
    if (!issue) {
      return { action: 'create', title: CENSUS_TITLE, body: `${CENSUS_MARKER}\n\n${section}`, labels: [LABEL, 'incident'] };
    }
    const body = `${stripCensusSection(issue.body)}\n\n${section}`;
    // The probe passed in this run and the issue is not a domain incident: the
    // browser leg is now the reason it is open, so the title says so.
    const retitle = probeResult === 'success' && !isDomainIncident(issue.body);
    return {
      action: 'update',
      number: issue.number,
      title: retitle ? CENSUS_TITLE : issue.title,
      body: retitle && !String(issue.body || '').includes(CENSUS_MARKER) ? `${CENSUS_MARKER}\n\n${body}` : body,
    };
  }
  if (!issue || !hasCensusSection(issue.body)) return { action: 'none' };
  const remaining = stripCensusSection(issue.body);
  // The probe job left the issue open only because this section was there.
  // With the probe green in this run and no domain incident, nothing is left.
  if (probeResult === 'success' && !isDomainIncident(issue.body)) return { action: 'close', number: issue.number, body: remaining };
  return { action: 'update', number: issue.number, title: issue.title, body: remaining };
}

/** actions/github-script entry point for the browser job. */
export async function runBrowserIncident({ github, context, core, env }) {
  const { owner, repo } = context.repo;
  const runUrl = `https://github.com/${owner}/${repo}/actions/runs/${context.runId}`;
  const failed = env.JOB_STATUS !== 'success';
  const open = await github.rest.issues.listForRepo({ owner, repo, labels: LABEL, state: 'open', per_page: 1 });
  const issue = open.data[0] || null;
  const section = buildCensusSection({
    runUrl,
    eventName: context.eventName,
    bridgeOutcome: env.BRIDGE_OUTCOME,
    censusOutcome: env.CENSUS_OUTCOME,
    visitedLine: env.CENSUS_VISITED,
    failuresLine: env.CENSUS_FAILURES,
    at: new Date().toISOString(),
  });
  const plan = planBrowserIncident({ failed, issue, section, probeResult: env.PROBE_RESULT });
  core.info(`login-bridge incident (browser leg): ${plan.action}${plan.number ? ` #${plan.number}` : ''}`);
  if (plan.action === 'create') {
    const created = await github.rest.issues.create({ owner, repo, title: plan.title, body: plan.body, labels: plan.labels });
    core.notice(`Filed login-bridge incident #${created.data.number} for the failing browser checks.`);
  } else if (plan.action === 'update') {
    await github.rest.issues.update({ owner, repo, issue_number: plan.number, title: plan.title, body: plan.body });
  } else if (plan.action === 'close') {
    await github.rest.issues.createComment({ owner, repo, issue_number: plan.number,
      body: `Browser checks passed again at ${new Date().toISOString()} (run ${runUrl}). Closing.` });
    await github.rest.issues.update({ owner, repo, issue_number: plan.number, body: plan.body, state: 'closed' });
  }
  return plan;
}
