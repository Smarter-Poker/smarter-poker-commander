/**
 * commanderFetch for the cage (2026-12-24): with no internet, a write is
 * refused here with one plain message and never leaves the device, so "nothing
 * was recorded" is a fact. Cage money is never kept for later: the price quote,
 * the PIN, the drawer, the expired-ID stop and the self-exclusion check all
 * need the server BEFORE money changes hands
 * (docs/changelog/2026-12-24-offline-desk.md).
 *
 * The refusal looks like a server refusal (4xx), so each window shows it in its
 * own place. A key still owed an answer from an earlier press is kept
 * (moneyAttempt.js), because this says nothing about that press.
 */
import { commanderFetch } from './commanderFetch';

export const OFFLINE_CAGE_TEXT = 'Offline: The Cashier Needs The Internet. Nothing Was Recorded.';
export const OFFLINE_ENROLL_TEXT = 'Offline: Enrollment Needs The Internet. Nothing Was Charged.';

/** The browser knows it has no connection. The practice cashier needs none. */
export function cageOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
    && !(typeof window !== 'undefined' && window.__cashierPractice);
}

export function cageFetch(url, init = {}) {
  const method = String(init?.method || 'GET').toUpperCase();
  if (method === 'GET' || !cageOffline()) return commanderFetch(url, init);
  const message = String(url).includes('/members/enroll') ? OFFLINE_ENROLL_TEXT : OFFLINE_CAGE_TEXT;
  return Promise.resolve(new Response(
    JSON.stringify({ success: false, not_posted: true, error: { code: 'OFFLINE', message } }),
    { status: 424, headers: { 'Content-Type': 'application/json' } },
  ));
}
