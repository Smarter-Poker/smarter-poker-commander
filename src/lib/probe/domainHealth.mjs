/**
 * Registrar evidence for the existing, outside-the-domain login observer.
 * This reports risk; it never renews a domain, edits DNS, or repairs a release.
 * Namecheap's registrar expiration is deliberate: the registry can add a year
 * during auto-renew grace while the registrar is still parking an unpaid domain.
 */
import { formatLoginBridgeReport } from './loginBridgeProbe.mjs';

const DOMAIN = 'smarter.poker';
const RDAP_URL = 'https://rdap.namecheap.com/domain/smarter.poker';
const EXPECTED_NAMESERVERS = ['ns1.vercel-dns.com', 'ns2.vercel-dns.com'];
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RESPONSE_BYTES = 128 * 1024;

function row(name, ok, detail, { warnOnly = false, code } = {}) {
  return { leg: 'domain', name, ok, detail, warnOnly, code };
}

function isCanonical(opts) {
  if (opts.local === true) return false;
  try {
    const hub = new URL(opts.hub || 'https://smarter.poker');
    const commander = new URL(opts.commander || 'https://commander.smarter.poker');
    return hub.href === 'https://smarter.poker/' && commander.href === 'https://commander.smarter.poker/';
  } catch {
    return false;
  }
}

function unknown(detail) {
  return row('registrar evidence is available', false, detail, { warnOnly: true, code: 'domain_registration_unknown' });
}

function validHostname(value) {
  if (typeof value !== 'string' || value.length > 254) return null;
  const host = value.toLowerCase().replace(/\.$/, '');
  return /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) ? host : null;
}

/** Parse only the public fields used by the observer, never contacts or notices. */
export function assessDomainRegistration(document, nowMs = Date.now()) {
  const results = [];
  let credentialsBlocked = false;
  let renewedBeyondRiskWindow = false;
  let delegationMatches = false;
  if (!Number.isFinite(nowMs) || document?.objectClassName !== 'domain' || validHostname(document.ldhName) !== DOMAIN) {
    return { results: [unknown('Namecheap returned no matching domain record; registration state is unknown.')], credentialsBlocked, recoveryVerified: false };
  }

  const expirationDates = Array.isArray(document.events)
    ? document.events.filter((event) => event?.eventAction === 'registrar expiration')
      .map((event) => typeof event.eventDate === 'string' ? Date.parse(event.eventDate) : NaN)
    : [];
  const uniqueDates = [...new Set(expirationDates)];
  if (uniqueDates.length !== 1 || !Number.isFinite(uniqueDates[0])) {
    results.push(unknown('Namecheap registrar expiration is missing or ambiguous; registry auto-renew dates are not proof of paid renewal.'));
  } else {
    const expiresMs = uniqueDates[0];
    const remainingDays = (expiresMs - nowMs) / DAY_MS;
    const expiration = new Date(expiresMs).toISOString();
    const expired = remainingDays <= 0;
    const urgent = remainingDays <= 30;
    const warning = remainingDays <= 60;
    credentialsBlocked = expired;
    renewedBeyondRiskWindow = !urgent;
    results.push(row(
      expired ? 'domain registration has not expired' : urgent ? 'domain renewal risk: more than 30 days remain' : 'domain renewal window',
      !warning,
      expired
        ? `Namecheap registrar expiration was ${expiration}. Renew/reactivate ${DOMAIN} at Namecheap; an application deployment cannot restore registration.`
        : `Namecheap registrar expiration is ${expiration} (${Math.ceil(remainingDays)} days remaining).${warning ? ' Verify renewal, auto-renew setting, and payment method at Namecheap. This is a renewal risk, not proof that login is currently broken.' : ''}`,
      { warnOnly: warning && !urgent, code: expired ? 'domain_registration_expired' : urgent ? 'domain_renewal_due' : 'domain_registration_window' },
    ));
  }

  const nameservers = Array.isArray(document.nameservers) ? document.nameservers.map((ns) => validHostname(ns?.ldhName)) : [];
  if (nameservers.length === 0 || nameservers.some((ns) => !ns)) {
    results.push(unknown('Namecheap nameservers are missing or invalid; delegation state is unknown.'));
  } else {
    const actual = [...new Set(nameservers)].sort();
    const matches = actual.length === EXPECTED_NAMESERVERS.length && actual.every((ns, index) => ns === EXPECTED_NAMESERVERS[index]);
    delegationMatches = matches;
    credentialsBlocked ||= !matches;
    results.push(row('registrar delegates to the configured Vercel nameservers', matches,
      `Namecheap lists ${actual.join(', ')}; expected ${EXPECTED_NAMESERVERS.join(', ')}.${matches ? '' : ' Verify registration and restore the existing Vercel delegation; preserve the stored DNS zone.'}`,
      { code: 'domain_registrar_delegation' }));
  }
  return { results, credentialsBlocked, recoveryVerified: renewedBeyondRiskWindow && delegationMatches };
}

async function readBoundedJson(response) {
  const declaredLength = Number(response.headers?.get('content-length'));
  if (declaredLength > MAX_RESPONSE_BYTES) {
    response.body?.cancel().catch(() => {});
    throw new Error('response_too_large');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('response_body_unavailable');
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error('response_too_large');
      chunks.push(value);
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(body));
}

/** No bearer token, SSO URL, cookies or user-specific data is sent to RDAP. */
export async function probeDomainHealth(opts = {}, { fetchImpl = fetch, nowMs = Date.now(), timeoutMs = 4000 } = {}) {
  if (!isCanonical(opts)) return { results: [], credentialsBlocked: false, recoveryVerified: false };
  const controller = new AbortController();
  const deadline = Number.isFinite(Number(timeoutMs)) ? Math.max(250, Math.min(10000, Number(timeoutMs))) : 4000;
  let timer;
  const timedOut = new Promise((_resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('deadline')); }, deadline);
  });
  try {
    return await Promise.race([timedOut, (async () => {
      const response = await fetchImpl(RDAP_URL, {
        method: 'GET', redirect: 'error', credentials: 'omit',
        headers: { accept: 'application/rdap+json, application/json' },
        signal: controller.signal,
      });
      if (response.status !== 200) {
        response.body?.cancel().catch(() => {});
        return { results: [unknown(`Namecheap RDAP returned HTTP ${response.status}; registration state is unknown. Application checks still run.`)], credentialsBlocked: false, recoveryVerified: false };
      }
      const document = await readBoundedJson(response);
      return assessDomainRegistration(document, nowMs);
    })()]);
  } catch {
    // Errors may contain response bodies/URLs. Only fixed diagnostics are emitted.
    return { results: [unknown(controller.signal.aborted
      ? 'Namecheap RDAP deadline expired; registration state is unknown. Application checks still run.'
      : 'Namecheap RDAP could not be read safely; registration state is unknown. Application checks still run.')], credentialsBlocked: false, recoveryVerified: false };
  } finally {
    clearTimeout(timer);
  }
}

/** Compose with the maintained application probe without changing its contract. */
export async function runLoginBridgeObservation(opts, runApplicationProbe, dependencies) {
  const domain = await probeDomainHealth(opts, dependencies);
  const appOptions = domain.credentialsBlocked ? { ...opts, email: undefined, password: undefined } : opts;
  const app = await runApplicationProbe(appOptions);
  const domainRows = [...domain.results];
  if (domain.credentialsBlocked) {
    domainRows.push(row('signed-in probe waits for registration and delegation recovery', false,
      'Credentials were withheld because the registrar reports an expired registration or unexpected delegation. Unsigned application checks still ran.',
      { warnOnly: true, code: 'domain_auth_probe_blocked' }));
  }
  const evidence = { credentialsBlocked: domain.credentialsBlocked, registrarRecoveryVerified: domain.recoveryVerified };
  if (!domainRows.length) return { ...app, ...evidence, incidentKind: app.ok ? 'healthy' : 'login-failure' };

  const results = [...domainRows, ...app.results];
  const failures = results.filter((result) => !result.ok && !result.warnOnly);
  const warnings = results.filter((result) => !result.ok && result.warnOnly);
  const registrarUnknown = domain.results.some((result) => result.code === 'domain_registration_unknown');
  const incidentKind = domain.credentialsBlocked ? 'domain-outage' : !app.ok ? 'login-failure'
    : failures.length ? 'renewal-risk' : registrarUnknown ? 'domain-unknown' : 'healthy';
  return {
    ...app, ...evidence, ok: failures.length === 0, results, failures, warnings, incidentKind,
    markdown: `${formatLoginBridgeReport({
      ...app, results,
      ...(incidentKind === 'renewal-risk' ? { title: 'domain renewal risk; application checks passed' } : {}),
    })}\n\nRegistrar source: ${RDAP_URL}. Registry auto-renew grace is not treated as a completed renewal.`,
  };
}
