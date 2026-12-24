import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { assessDomainRegistration, probeDomainHealth, runLoginBridgeObservation } from '../../src/lib/probe/domainHealth.mjs';

const NOW = Date.parse('2026-12-09T16:30:00Z');
const DAY_MS = 86400000;
const nameservers = [{ ldhName: 'ns1.vercel-dns.com' }, { ldhName: 'ns2.vercel-dns.com' }];
const registration = (days = 90, changes = {}) => ({
  objectClassName: 'domain', ldhName: 'smarter.poker', nameservers,
  events: [{ eventAction: 'registrar expiration', eventDate: new Date(NOW + days * DAY_MS).toISOString() }],
  ...changes,
});
const jsonResponse = (document) => new Response(JSON.stringify(document), { status: 200 });
const dependencies = (document) => ({ nowMs: NOW, fetchImpl: vi.fn(async () => jsonResponse(document)) });
const appPass = () => ({
  ok: true, results: [{ leg: 'structural', name: 'unsigned app check', ok: true, detail: 'status=200', warnOnly: false }],
  failures: [], warnings: [], markdown: '## Login-bridge probe - all passed',
  hub: 'https://smarter.poker', commander: 'https://commander.smarter.poker', check_latencies_ms: { page: 9 },
});
afterEach(() => vi.useRealTimers());

describe('Namecheap registrar evidence', () => {
  it('uses the registrar expiration even when registry auto-renew grace adds a later date', () => {
    const result = assessDomainRegistration(registration(-1, {
      status: ['auto renew period'],
      events: [
        { eventAction: 'expiration', eventDate: '2027-12-09T15:58:59Z' },
        { eventAction: 'registrar expiration', eventDate: '2026-12-09T15:58:59Z' },
      ],
    }), NOW);
    expect(result.credentialsBlocked).toBe(true);
    expect(result.results[0]).toMatchObject({ ok: false, warnOnly: false, code: 'domain_registration_expired' });
    expect(result.results[0].detail).toContain('2026-12-09T15:58:59.000Z');
    expect(result.results[0].detail).not.toContain('2027');
  });

  it('never treats a registry-only date as a verified registrar renewal', () => {
    const result = assessDomainRegistration(registration(90, {
      events: [{ eventAction: 'expiration', eventDate: '2027-12-09T15:58:59Z' }],
    }), NOW);
    expect(result.results[0]).toMatchObject({ ok: false, warnOnly: true, code: 'domain_registration_unknown' });
    expect(result.credentialsBlocked).toBe(false);
    expect(result.recoveryVerified).toBe(false);
  });

  it.each([
    ['expired at boundary', 0, 'domain_registration_expired', false, true],
    ['30-day urgent window', 30, 'domain_renewal_due', false, false],
    ['60-day warning window', 60, 'domain_registration_window', true, false],
    ['outside warning window', 61, 'domain_registration_window', false, false],
  ])('%s is classified without inventing current login failure', (_label, days, code, warnOnly, blocked) => {
    const result = assessDomainRegistration(registration(days), NOW);
    expect(result.results[0]).toMatchObject({ code, warnOnly, ok: days > 60 });
    expect(result.credentialsBlocked).toBe(blocked);
    if (days > 0 && days <= 60) expect(result.results[0].detail).toContain('not proof that login is currently broken');
  });

  it('detects the actual parked delegation without relying on Vercel edge IPs', () => {
    const result = assessDomainRegistration(registration(90, {
      nameservers: [{ ldhName: 'dns101.registrar-servers.com' }, { ldhName: 'dns102.registrar-servers.com' }],
    }), NOW);
    expect(result.credentialsBlocked).toBe(true);
    expect(result.results[1]).toMatchObject({ code: 'domain_registrar_delegation', ok: false, warnOnly: false });
    expect(result.results[1].detail).toContain('preserve the stored DNS zone');
  });

  it('accepts case, order and trailing-dot variations of the expected delegation', () => {
    const result = assessDomainRegistration(registration(90, {
      nameservers: [{ ldhName: 'NS2.VERCEL-DNS.COM.' }, { ldhName: 'ns1.vercel-dns.com.' }],
    }), NOW);
    expect(result.results.every((result) => result.ok)).toBe(true);
    expect(result.credentialsBlocked).toBe(false);
    expect(result.recoveryVerified).toBe(true);
  });

  it.each([
    { ldhName: 'unrelated.example' }, { objectClassName: 'entity' },
    { events: [{ eventAction: 'registrar expiration', eventDate: 'bad' }] },
    { events: [{ eventAction: 'registrar expiration', eventDate: '2027-01-01' }, { eventAction: 'registrar expiration', eventDate: '2028-01-01' }] },
  ])('reports malformed or ambiguous record as unknown: %j', (changes) => {
    const result = assessDomainRegistration(registration(90, changes), NOW);
    expect(result.results[0]).toMatchObject({ warnOnly: true, code: 'domain_registration_unknown' });
    expect(result.credentialsBlocked).toBe(false);
  });
});

describe('bounded, public registrar lookup', () => {
  it('requests only the fixed registrar URL with no caller credentials and no redirect following', async () => {
    const deps = dependencies(registration());
    await probeDomainHealth({ email: 'never-send@example.test', password: 'never-send-secret', requestId: 'private' }, deps);
    expect(deps.fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = deps.fetchImpl.mock.calls[0];
    expect(url).toBe('https://rdap.namecheap.com/domain/smarter.poker');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' });
    expect(Object.keys(init.headers)).toEqual(['accept']);
    expect(JSON.stringify(init)).not.toMatch(/never-send|private|authorization|cookie/);
  });

  it.each([{ local: true }, { commander: 'http://127.0.0.1:3199' }, { hub: 'https://preview.example' }])('skips production registrar checks for local/custom origins: %j', async (opts) => {
    const deps = dependencies(registration());
    expect(await probeDomainHealth(opts, deps)).toEqual({ results: [], credentialsBlocked: false, recoveryVerified: false });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
  });

  it('treats RDAP HTTP failures as unknown and does not disclose response content', async () => {
    const result = await probeDomainHealth({}, { fetchImpl: async () => new Response('sensitive-remote-body', { status: 503 }) });
    expect(result.results[0]).toMatchObject({ warnOnly: true, code: 'domain_registration_unknown' });
    expect(result.results[0].detail).toContain('HTTP 503');
    expect(JSON.stringify(result)).not.toContain('sensitive-remote-body');
    expect(result.credentialsBlocked).toBe(false);
  });

  it.each([
    () => new Response('private-non-json-body'),
    () => new Response('x'.repeat(128 * 1024 + 1)),
    () => new Response('{}', { headers: { 'content-length': '9999999' } }),
  ])('rejects invalid/oversized bodies as unknown', async (response) => {
    const result = await probeDomainHealth({}, { fetchImpl: async () => response() });
    expect(result.results[0]).toMatchObject({ warnOnly: true, code: 'domain_registration_unknown' });
    expect(result.credentialsBlocked).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private-non-json-body');
  });

  it('bounds a stalled body, not just the initial HTTP response', async () => {
    vi.useFakeTimers();
    const request = probeDomainHealth({}, {
      timeoutMs: 250,
      fetchImpl: async (_url, { signal }) => new Response(new ReadableStream({
        start(controller) { signal.addEventListener('abort', () => controller.error(new Error('private-timeout')), { once: true }); },
      })),
    });
    await vi.advanceTimersByTimeAsync(250);
    const result = await request;
    expect(result.results[0].detail).toContain('deadline expired');
    expect(result.credentialsBlocked).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private-timeout');
  });

  it('returns unknown at the deadline even if a transport ignores abort', async () => {
    vi.useFakeTimers();
    const request = probeDomainHealth({}, { timeoutMs: 250, fetchImpl: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(250);
    expect((await request).results[0].detail).toContain('deadline expired');
  });

  it('does not wait indefinitely for an oversized response cancellation', async () => {
    const response = new Response(new ReadableStream({ cancel: () => new Promise(() => {}) }), {
      headers: { 'content-length': '9999999' },
    });
    const result = await probeDomainHealth({}, { fetchImpl: async () => response });
    expect(result.results[0]).toMatchObject({ warnOnly: true, code: 'domain_registration_unknown' });
  });
});

describe('domain and login evidence are reported together', () => {
  it('keeps unsigned application evidence and withholds credentials only for confirmed domain failure', async () => {
    const app = vi.fn(async () => appPass());
    const opts = { email: 'test@example.test', password: 'private-password', requestId: 'rid' };
    const report = await runLoginBridgeObservation(opts, app, dependencies(registration(-1)));
    expect(app).toHaveBeenCalledWith({ ...opts, email: undefined, password: undefined });
    expect(opts.password).toBe('private-password');
    expect(report).toMatchObject({ ok: false, incidentKind: 'domain-outage', credentialsBlocked: true, registrarRecoveryVerified: false });
    expect(report.results.some((result) => result.name === 'unsigned app check')).toBe(true);
    expect(report.warnings.some((result) => result.code === 'domain_auth_probe_blocked')).toBe(true);
    expect(report.markdown).toContain('domain registration has not expired');
    expect(report.markdown).toContain('unsigned app check');
    expect(report.markdown).toContain('page=9ms');
    expect(report.markdown).not.toContain('private-password');
  });

  it('distinguishes upcoming renewal risk from a current application outage', async () => {
    const app = vi.fn(async () => appPass());
    const opts = { email: 'test@example.test', password: 'private-password' };
    const report = await runLoginBridgeObservation(opts, app, dependencies(registration(29)));
    expect(app).toHaveBeenCalledWith(opts);
    expect(report).toMatchObject({ ok: false, incidentKind: 'renewal-risk', credentialsBlocked: false, registrarRecoveryVerified: false });
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0].code).toBe('domain_renewal_due');
    expect(report.markdown).toContain('domain renewal risk; application checks passed');
  });

  it('unknown RDAP neither suppresses authentication nor erases a real app failure', async () => {
    const failed = { leg: 'structural', name: 'TLS check', ok: false, detail: 'TLS failure', warnOnly: false, code: 'transport_tls' };
    const app = vi.fn(async () => ({ ...appPass(), ok: false, results: [failed], failures: [failed] }));
    const opts = { email: 'test@example.test', password: 'private-password' };
    const report = await runLoginBridgeObservation(opts, app, { fetchImpl: async () => { throw new Error('secret-token'); } });
    expect(app).toHaveBeenCalledWith(opts);
    expect(report).toMatchObject({ ok: false, incidentKind: 'login-failure' });
    expect(report.failures).toEqual([failed]);
    expect(report.warnings).toHaveLength(1);
    expect(report.registrarRecoveryVerified).toBe(false);
    expect(report.markdown).toContain('TLS check');
    expect(report.markdown).not.toContain('secret-token');
  });

  it('calls unavailable registrar evidence unknown even when the available app checks pass', async () => {
    const report = await runLoginBridgeObservation({}, async () => appPass(), {
      fetchImpl: async () => new Response('', { status: 503 }),
    });
    expect(report).toMatchObject({ ok: true, incidentKind: 'domain-unknown', credentialsBlocked: false, registrarRecoveryVerified: false });
    expect(report.warnings).toHaveLength(1);
  });

  it('wires both maintained callers and classifies the existing issue without adding a schedule', () => {
    const cli = readFileSync(new URL('../../scripts/probe-login-bridge.mjs', import.meta.url), 'utf8');
    const route = readFileSync(new URL('../../pages/api/internal/login-bridge-probe.js', import.meta.url), 'utf8');
    const workflow = readFileSync(new URL('../../.github/workflows/login-bridge-probe.yml', import.meta.url), 'utf8');
    for (const source of [cli, route]) {
      expect(source).toMatch(/runLoginBridgeObservation\(/);
    }
    // The command line may repeat a dropped read; the hourly route has a time budget and does not.
    expect(cli).toContain('(probeOptions) => runLoginBridgeProbe({ fetchImpl: steadyRead(), ...probeOptions })');
    expect(route).toMatch(/\(probeOptions\) => runLoginBridgeProbe\(probeOptions\)/);
    expect(cli).toContain('incident_kind=${report.incidentKind}');
    expect(route).toContain('incident_kind: report.incidentKind');
    expect(workflow).toContain('INCIDENT_KIND: ${{ steps.probe.outputs.incident_kind }}');
    expect(workflow).toContain("kind === 'renewal-risk'");
    expect(workflow.match(/cron:/g)).toHaveLength(1);
  });
});

describe('existing incident workflow preserves domain failure evidence', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/login-bridge-probe.yml', import.meta.url), 'utf8');
  const scriptForStep = (name) => {
    const step = workflow.split(`      - name: ${name}\n`)[1]?.split('\n      - name: ')[0];
    const script = step?.split('          script: |\n')[1];
    if (!script) throw new Error(`Missing workflow script: ${name}`);
    return script.split('\n').filter((line) => !line.trim() || line.startsWith('            '))
      .map((line) => line.slice(12)).join('\n');
  };
  const runStep = async (name, issue, env) => {
    const issues = {
      listForRepo: vi.fn(async () => ({ data: issue ? [issue] : [] })),
      create: vi.fn(), update: vi.fn(), createComment: vi.fn(),
    };
    const core = { warning: vi.fn() };
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    await new AsyncFunction('github', 'context', 'process', 'core', scriptForStep(name))(
      { rest: { issues } }, { repo: { owner: 'test-owner', repo: 'test-repo' }, runId: 42, eventName: 'schedule' }, { env }, core,
    );
    return { issues, core };
  };

  it.each(['domain-outage', 'renewal-risk'])('does not close an existing %s incident when RDAP becomes unknown', async (kind) => {
    const issue = { number: 281, title: 'Prior incident', body: `<!-- login-bridge-incident:${kind} -->` };
    const { issues, core } = await runStep('Close the incident issue when green again', issue, { REGISTRAR_RECOVERY_VERIFIED: 'false' });
    expect(issues.update).not.toHaveBeenCalled();
    expect(issues.createComment).not.toHaveBeenCalled();
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('Keeping the domain incident open'));
  });

  it('closes the domain incident only after positive registrar recovery and successful application checks', async () => {
    const { issues } = await runStep('Close the incident issue when green again', {
      number: 281, body: '<!-- login-bridge-incident:domain-outage -->',
    }, { REGISTRAR_RECOVERY_VERIFIED: 'true' });
    expect(issues.update).toHaveBeenCalledWith(expect.objectContaining({ issue_number: 281, state: 'closed' }));
    expect(issues.createComment).toHaveBeenCalledOnce();
    const step = workflow.split('      - name: Close the incident issue when green again')[1].split('      - name:')[0];
    expect(step).toContain("if: steps.probe.outcome == 'success'");
  });

  it('preserves a previous domain incident across a later application failure with unknown registrar state', async () => {
    const { issues } = await runStep('File or refresh the incident issue', {
      number: 281, body: '<!-- login-bridge-incident:domain-outage -->',
    }, { INCIDENT_KIND: 'login-failure', REGISTRAR_RECOVERY_VERIFIED: 'false', REPORT: 'Application: TLS failure; RDAP: unknown' });
    const update = issues.update.mock.calls[0][0];
    expect(update.body).toContain('<!-- login-bridge-incident:domain-outage -->');
    expect(update.body).toContain('Registrar recovery remains unverified');
    expect(update.body).toContain('Application: TLS failure; RDAP: unknown');
  });

  it('escalates an earlier renewal warning to a newly confirmed registration outage', async () => {
    const { issues } = await runStep('File or refresh the incident issue', {
      number: 281, body: '<!-- login-bridge-incident:renewal-risk -->',
    }, { INCIDENT_KIND: 'domain-outage', REGISTRAR_RECOVERY_VERIFIED: 'false', REPORT: 'Domain has expired' });
    const update = issues.update.mock.calls[0][0];
    expect(update.title).toMatch(/^Domain registration or delegation failure/);
    expect(update.body).toContain('<!-- login-bridge-incident:domain-outage -->');
    expect(update.body).not.toContain('<!-- login-bridge-incident:renewal-risk -->');
  });

  it('allows an ordinary application incident to close when the application recovers despite unknown RDAP', async () => {
    const { issues } = await runStep('Close the incident issue when green again', {
      number: 281, body: '<!-- login-bridge-incident:login-failure -->',
    }, { REGISTRAR_RECOVERY_VERIFIED: 'false' });
    expect(issues.update).toHaveBeenCalledWith(expect.objectContaining({ state: 'closed' }));
  });

  it('both browser jobs withhold credentials only for the confirmed block output, even when the probe fails', () => {
    const probe = workflow.split('\n  probe:\n')[1].split('\n  e2e:\n')[0];
    expect(probe).toContain('credentials_blocked: ${{ steps.probe.outputs.credentials_blocked }}');
    expect(probe).toContain('registrar_recovery_verified: ${{ steps.probe.outputs.registrar_recovery_verified }}');
    for (const jobName of ['e2e', 'e2e_player']) {
      const job = workflow.split(`\n  ${jobName}:\n`)[1];
      expect(job).toContain('    needs: probe');
      const condition = job.match(/^    if: (.*)$/m)?.[1];
      expect(condition).toBe("always() && needs.probe.outputs.credentials_blocked != 'true'");
      const decide = new Function('always', 'needs', `return ${condition};`);
      expect(decide(() => true, { probe: { result: 'failure', outputs: { credentials_blocked: 'true' } } })).toBe(false);
      expect(decide(() => true, { probe: { result: 'failure', outputs: { credentials_blocked: 'false' } } })).toBe(true);
      expect(decide(() => true, { probe: { result: 'failure', outputs: {} } })).toBe(true);
    }
    const cli = readFileSync(new URL('../../scripts/probe-login-bridge.mjs', import.meta.url), 'utf8');
    expect(cli).toContain('credentials_blocked=${report.credentialsBlocked}');
    expect(cli).toContain('registrar_recovery_verified=${report.registrarRecoveryVerified}');
    expect(cli).toContain('Signed-in browser probes: SKIPPED');
    expect(cli).toContain('the domain failure remains FAILED');
  });
});
