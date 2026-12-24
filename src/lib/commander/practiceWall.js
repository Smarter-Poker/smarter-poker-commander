/**
 * The wall around the practice cashier (2026-12-18). While it stands:
 *
 *  1. commanderFetch asks window.__cashierPractice before anything else and
 *     gets the practice room's answer. The network is not reachable that way.
 *  2. Every other fetch is refused unless it is on the short list below. A
 *     refusal is an ordinary 403 answer, never a thrown network error: the
 *     cashier would put a network error in the offline queue and send it later.
 *  3. Nothing is posted to other tabs, printed by the browser, opened in a
 *     window of its own, or saved as a Commander preference of this station.
 *
 * Why the second and third parts exist: a screen may call fetch, or a shared
 * helper that does, without commanderFetch. The wall is closed to whatever
 * nobody thought of, and it is gone when uninstall() is called.
 */
import { PRACTICE_REFUSAL } from './practiceRoom';

const PRINT_OFF = 'Printing Is Off In Practice';
const OUTSIDE = 'That Opens The Real Room. Leave Practice First';

/** Real room configuration the page layout reads: no player, no money. */
const READABLE = new Set(['/api/commander/settings', '/api/commander/health']);
/** Signing out ends the admin PIN cookie on the server. It must work from any screen. */
const SIGN_OUT = '/api/commander/admin/pin-logout';
/** Channels that are not room data: sign-in, theme and portrait. */
const OPEN_CHANNEL = /auth|theme|avatar/i;
/** Commander keys that belong to the session or the screen, not to the cage. */
const OPEN_STORAGE = /^commander_(staff|venue|subscription|security_gate|menu_|ui_)/;

const answerJson = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refusal = () => answerJson(403, { success: false, error: { code: 'PRACTICE_ONLY', message: PRACTICE_REFUSAL } });

function lowerHeaders(raw) {
  const out = {};
  new Headers(raw || {}).forEach((value, key) => { out[key.toLowerCase()] = value; });
  return out;
}

function parseBody(body) {
  if (typeof body !== 'string') return body && typeof body === 'object' ? body : {};
  try { return JSON.parse(body); } catch { return {}; }
}

/** May a request that did not come through commanderFetch reach the network? */
export function practiceAllowsFetch(input, init, base) {
  let url;
  try { url = new URL(typeof input === 'string' ? input : input?.url || String(input), base); } catch { return false; }
  const method = String(init?.method || input?.method || 'GET').toUpperCase();
  // Pages are served from commander.smarter.poker and through smarter.poker.
  if (url.origin === new URL(base).origin || /(^|\.)smarter\.poker$/.test(url.hostname)) {
    if (!/^\/api(\/|$)/.test(url.pathname)) return method === 'GET';
    return method === 'GET' ? READABLE.has(url.pathname) : method === 'POST' && url.pathname === SIGN_OUT;
  }
  // The sign-in session is kept alive by Supabase. Its database is not.
  return url.protocol === 'https:' && url.hostname.endsWith('.supabase.co') && url.pathname.startsWith('/auth/v1/');
}

/**
 * Puts the wall up around `room`. `note` receives a line for the practice bar
 * (a print that was not sent). Returns uninstall().
 */
export function installPracticeWall({ room, note = () => {} }) {
  let standing = true;

  const handler = async (url, opts = {}) => {
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const target = new URL(String(url), window.location.href);
    const path = target.origin === window.location.origin && target.pathname.match(/^\/api\/commander\/(.+?)\/?$/)?.[1];
    if (!path) return refusal();
    const { status, body } = room.answer({
      method: opts.method || 'GET', path: path.split('/').map(decodeURIComponent).join('/'),
      query: Object.fromEntries(target.searchParams), body: parseBody(opts.body), headers: lowerHeaders(opts.headers),
    });
    return answerJson(status, body);
  };
  // The printer code asks for this answer instead of printing (escposPrinter.js, receiptTemplates.js).
  handler.printOff = () => { note(PRINT_OFF); return { ok: false, printed: false, kicked: false, connected: false, fallback: false, error: PRINT_OFF }; };
  // A cashier key that opens another screen asks this first (staysInPractice.js).
  handler.outside = () => { note(OUTSIDE); return true; };

  const undo = [];
  /** Replaces target[name]; a copy someone kept passes through once the wall is down. */
  const wrap = (target, name, make) => {
    const real = target?.[name];
    if (typeof real !== 'function') return;
    const guarded = make(real);
    target[name] = guarded;
    undo.push(() => { if (target[name] === guarded) target[name] = real; });
  };
  wrap(window, 'fetch', (real) => function practiceFetch(input, init) {
    return !standing || practiceAllowsFetch(input, init, window.location.href) ? real.call(window, input, init) : Promise.resolve(refusal());
  });
  // A beacon is a request nobody waits for; a copy of the fetch rule decides it.
  wrap(window.navigator, 'sendBeacon', (real) => function practiceBeacon(url, data) {
    return standing && !practiceAllowsFetch(url, { method: 'POST' }, window.location.href) ? false : real.call(window.navigator, url, data);
  });
  wrap(window, 'print', (real) => function practicePrint() { if (standing) handler.printOff(); else real.call(window); });
  // A window of its own prints with its own print(), which the line above cannot see.
  wrap(window, 'open', (real) => function practiceOpen(...args) { return standing ? null : real.apply(window, args); });
  wrap(window.BroadcastChannel?.prototype, 'postMessage', (real) => function practicePost(message) {
    if (!standing || OPEN_CHANNEL.test(this.name)) real.call(this, message);
  });
  wrap(window.Storage?.prototype, 'setItem', (real) => function practiceSetItem(key, value) {
    const station = this === window.localStorage && /^commander[_.-]/.test(String(key)) && !OPEN_STORAGE.test(String(key));
    if (!standing || !station) real.call(this, key, value);
  });

  window.__cashierPractice = handler;
  return function uninstall() {
    if (!standing) return;
    standing = false;
    undo.reverse().forEach((restore) => restore());
    if (window.__cashierPractice === handler) delete window.__cashierPractice;
  };
}
