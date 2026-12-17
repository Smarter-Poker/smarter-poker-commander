/**
 * HOME GAMES LIVE CHECK - one signed-in pass of the Home Games player journey
 * against production, through the same smarter.poker /api/commander/* rewrite
 * and the same Supabase RPCs the World Hub uses (2026-12-17).
 *
 * Unit tests and the hub contract (tests/contracts/home-games-hub-contract.json)
 * guard the source. This guards the RUNNING system: a host and a player, both
 * dedicated probe identities, go through join, Seat 5, the host's view and
 * the player's board, then everything is undone.
 *
 *   1. sign both identities in (Supabase password grant)
 *   2. find, by the fixed name, the PRIVATE group the host owns, or accept
 *      the host terms (hg_accept_terms 'host' v1) and create it
 *   3. refuse to go on unless the group is private and its only members are
 *      the two probe identities with no followers (so no notification can
 *      reach anybody else), and cancel any game a failed run left behind
 *   4. schedule a game tomorrow (Chicago date)
 *   5. the player accepts the age terms (hg_accept_terms 'player_age' v1)
 *   6. the player joins with the invite code (the host approves if pending)
 *   7. the player says yes and reserves Seat 5 on table 1
 *   8. within 5 seconds the host's host-summary counts the seat and the
 *      player's board shows Seat 5 as theirs
 *   9. the player withdraws and the seat leaves the board
 *  10. cleanup, always, in CLEANUP_ORDER: release any seat still held,
 *      cancel the game, the player leaves the group
 *
 * It never touches another group (every write names the one group id it read
 * back by name AND owner), never lists the group, never broadcasts, and stores
 * no address or personal data: the group and game carry fixed probe text.
 *
 * Exactly one outcome word: pass | secret-missing | sign-in-refused |
 * terms-unavailable | setup-failed | seat-failed | cleanup-failed.
 * cleanup-failed outranks every other failure, because data left behind is
 * the state somebody must act on; the earlier failure is kept as `cause`.
 */
import { DEFAULTS } from './loginBridgeProbe.mjs';

export const LIVE_CHECK_GROUP = 'Smarter Poker Live Check';
export const LIVE_CHECK_GAME = 'Live Check Game';
export const SEAT = 5;
export const VISIBLE_WITHIN_MS = 5000;
export const OUTCOMES = ['pass', 'secret-missing', 'sign-in-refused', 'terms-unavailable', 'setup-failed', 'seat-failed', 'cleanup-failed'];
export const CLEANUP_ORDER = ['release-seat', 'cancel-game', 'leave-group'];
export const REQUIRED_ENV = ['HG_PROBE_HOST_EMAIL', 'HG_PROBE_HOST_PASSWORD', 'HG_PROBE_PLAYER_EMAIL', 'HG_PROBE_PLAYER_PASSWORD'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A failed step: `outcome` is the word it maps to, `detail` never carries a secret. */
export class CheckFailure extends Error {
  constructor(outcome, detail) {
    super(detail);
    this.outcome = outcome;
  }
}
const fail = (outcome, detail) => { throw new CheckFailure(outcome, detail); };

/** Names of required environment variables that are missing or blank. */
export function missingSecrets(env) {
  return REQUIRED_ENV.filter((name) => typeof env[name] !== 'string' || !env[name].trim());
}

/** The one outcome word for a run: the primary failure, overridden by a cleanup failure. */
export function classifyOutcome(error, cleanupFailures = []) {
  const primary = error ? (error instanceof CheckFailure && OUTCOMES.includes(error.outcome) ? error.outcome : 'setup-failed') : 'pass';
  if (cleanupFailures.length) return { outcome: 'cleanup-failed', cause: primary === 'pass' ? null : primary };
  return { outcome: primary, cause: null };
}

/** Tomorrow's calendar date in Chicago, the group's zone. */
export function tomorrowInChicago(now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(now + 86400000));
  return parts;
}

/** Only the two probe identities may belong to, be pending in, or follow the group. */
export function audienceProblem(members, allowedIds, followers) {
  for (const m of members || []) {
    // Only approved and pending rows can be notified; a roster-only row is a
    // name somebody typed, which the live check must never sit beside.
    if (!['approved', 'pending'].includes(m.status)) continue;
    if (!m.user_id) return 'the group has a roster-only member';
    if (!allowedIds.includes(m.user_id)) return 'the group has a member who is not a probe identity';
  }
  if (Number(followers || 0) > 0) return 'the group has followers';
  return null;
}

/** Find Seat N held by this reservation on the player's board, across every table of the game. */
export function boardShowsSeat(board, gameId, seat, reservationId) {
  const events = Array.isArray(board) ? board : board?.events;
  const event = (events || []).find((e) => e.id === gameId);
  return Boolean(event?.tables?.some((t) => (t.seats || []).some((s) => s.seat === seat && s.mine === reservationId && ['reserved', 'seated'].includes(s.status))));
}

export function tableOnBoard(board, gameId) {
  const events = Array.isArray(board) ? board : board?.events;
  const event = (events || []).find((e) => e.id === gameId);
  const table = (event?.tables || []).find((t) => t.status === 'open_for_rsvp' && t.id);
  return { table: table?.id || null, nextNumber: event?.nextNumber ?? 1, found: Boolean(event) };
}

/** Run the check. `fetchImpl`, `sleep` and `now` are injectable for tests. */
export async function runHomeGamesLiveCheck({
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(),
  log = () => {},
} = {}) {
  const hub = (env.HG_PROBE_HUB_ORIGIN || DEFAULTS.hub).replace(/\/$/, '');
  const supabaseUrl = (env.NEXT_PUBLIC_SUPABASE_URL || DEFAULTS.supabaseUrl).replace(/\/$/, '');
  const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY || DEFAULTS.supabaseAnon;
  const timeoutMs = Number(env.HG_PROBE_TIMEOUT_MS) || 15000;
  const timings = {};
  const steps = [];
  const state = { group: null, game: null, reservation: null, joined: false, released: false, cancelled: false, left: false };
  const started = now();

  async function step(name, fn) {
    const t0 = now();
    try {
      const value = await fn();
      timings[name] = now() - t0;
      steps.push({ name, ok: true, ms: timings[name] });
      log(`ok   ${name} ${timings[name]}ms`);
      return value;
    } catch (error) {
      timings[name] = now() - t0;
      steps.push({ name, ok: false, ms: timings[name], detail: error.message });
      log(`FAIL ${name} ${timings[name]}ms ${error.message}`);
      throw error;
    }
  }

  async function http(url, { method = 'GET', token, body, headers = {} } = {}) {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      return { status: 0, data: null, transport: error?.name || 'fetch failed' };
    }
    const text = await response.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { status: response.status, data };
  }
  const api = (path, opts) => http(`${hub}/api/commander/home-games${path}`, opts);
  const rpc = (fn, args, token) => http(`${supabaseUrl}/rest/v1/rpc/${fn}`, { method: 'POST', token, body: args, headers: { apikey: anon } });
  const ok = (r) => r.status >= 200 && r.status < 300;
  const said = (r) => `status=${r.status}${r.data?.code ? ` code=${r.data.code}` : ''}${typeof r.data?.message === 'string' ? ` ${r.data.message.slice(0, 120)}` : ''}${typeof r.data?.error === 'string' ? ` ${r.data.error.slice(0, 120)}` : ''}`;
  const key = (label) => `hg-live-${label}-${started}`;

  async function signIn(email, password, who) {
    const r = await http(`${supabaseUrl}/auth/v1/token?grant_type=password`, { method: 'POST', body: { email, password }, headers: { apikey: anon } });
    const token = r.data?.access_token;
    const id = r.data?.user?.id;
    if (!ok(r) || !token || !UUID.test(id || '')) fail('sign-in-refused', `${who} sign-in refused (status=${r.status})`);
    return { token, id };
  }

  let error = null;
  let host = null;
  let player = null;
  try {
    const missing = missingSecrets(env);
    if (missing.length) fail('secret-missing', `missing ${missing.join(', ')}`);

    [host, player] = await step('sign-in', async () => Promise.all([
      signIn(env.HG_PROBE_HOST_EMAIL.trim(), env.HG_PROBE_HOST_PASSWORD, 'host'),
      signIn(env.HG_PROBE_PLAYER_EMAIL.trim(), env.HG_PROBE_PLAYER_PASSWORD, 'player'),
    ]));
    if (host.id === player.id) fail('setup-failed', 'the host and player secrets name the same account');
    const allowed = [host.id, player.id];

    state.group = await step('find-or-create-group', async () => {
      const mine = await api('/groups?my_groups=true', { token: host.token });
      if (!ok(mine) || !Array.isArray(mine.data?.groups)) fail('setup-failed', `my groups unreadable (${said(mine)})`);
      const matches = mine.data.groups.filter((g) => g.name === LIVE_CHECK_GROUP && g.owner_id === host.id);
      if (matches.length > 1) fail('setup-failed', `${matches.length} groups named ${LIVE_CHECK_GROUP}; expected one`);
      if (matches.length === 1) return matches[0].id;
      // The database refuses a group whose owner has not accepted the current
      // host terms (HOST_TERMS_REQUIRED), so the host accepts them first.
      const terms = await rpc('hg_accept_terms', { p_kind: 'host', p_version: 1 }, host.token);
      if (terms.status === 404 || terms.data?.code === 'PGRST202' || terms.data?.code === '42883') fail('terms-unavailable', `hg_accept_terms is not installed (${said(terms)})`);
      if (!ok(terms)) fail('setup-failed', `host terms refused (${said(terms)})`);
      const made = await api('/groups', {
        method: 'POST', token: host.token, headers: { 'x-idempotency-key': key('group') },
        body: {
          name: LIVE_CHECK_GROUP,
          description: 'Automated Live Check. Private And Unlisted.',
          is_private: true,
          requires_approval: false,
          max_players: 9,
          default_game_type: 'nlhe',
          profile_photo_url: `${hub}/apple-touch-icon.png`,
          settings: {},
        },
      });
      if (!ok(made) || !UUID.test(made.data?.group?.id || '')) fail('setup-failed', `group create refused (${said(made)})`);
      return made.data.group.id;
    });

    const inviteCode = await step('check-group-is-private-and-probe-only', async () => {
      const g = await api(`/groups/${state.group}`, { token: host.token });
      const group = g.data?.group;
      if (!ok(g) || group?.id !== state.group || group.owner_id !== host.id) fail('setup-failed', `group unreadable (${said(g)})`);
      if (group.is_private !== true) fail('setup-failed', 'the live check group is not private; it will not run on a listed group');
      const members = await api(`/groups/${state.group}/members`, { token: host.token });
      if (!ok(members) || !Array.isArray(members.data?.members)) fail('setup-failed', `members unreadable (${said(members)})`);
      const summary = await api(`/host-summary?group_id=${state.group}`, { token: host.token });
      if (!ok(summary)) fail('setup-failed', `host summary unreadable (${said(summary)})`);
      if (summary.data?.listing !== 'Private') fail('setup-failed', `host summary lists the group as ${summary.data?.listing}`);
      const problem = audienceProblem(members.data.members, allowed, summary.data?.followers);
      if (problem) fail('setup-failed', `${problem}; nothing was sent`);
      // A game a failed run left behind is cancelled before a new one is made.
      for (const e of summary.data?.events || []) {
        if (e.title === LIVE_CHECK_GAME && ['scheduled', 'confirmed', 'in_progress'].includes(e.status)) {
          const c = await rpc('cancel_home_game', { p_game_id: e.id, p_caller_user_id: host.id, p_reason: 'Live Check Leftover' }, host.token);
          if (!ok(c) || c.data?.success !== true) fail('setup-failed', `leftover game could not be cancelled (${said(c)})`);
        }
      }
      const code = group.invite_code || group.club_code;
      if (!code) fail('setup-failed', 'the host read no invite code');
      return code;
    });

    state.game = await step('schedule-game-tomorrow', async () => {
      const r = await api('/events', {
        method: 'POST', token: host.token, headers: { 'x-idempotency-key': key('game') },
        body: { group_id: state.group, scheduled_date: tomorrowInChicago(now()), start_time: '19:00', title: LIVE_CHECK_GAME, max_players: 9, min_players: 2, game_type: 'nlhe', allow_guests: false },
      });
      if (!ok(r) || !UUID.test(r.data?.event?.id || '')) fail('setup-failed', `game schedule refused (${said(r)})`);
      return r.data.event.id;
    });

    await step('player-accepts-age-terms', async () => {
      const r = await rpc('hg_accept_terms', { p_kind: 'player_age', p_version: 1 }, player.token);
      if (r.status === 404 || r.data?.code === 'PGRST202' || r.data?.code === '42883') fail('terms-unavailable', `hg_accept_terms is not installed (${said(r)})`);
      if (!ok(r)) fail('setup-failed', `age terms refused (${said(r)})`);
    });

    await step('player-joins-with-invite-code', async () => {
      const r = await api(`/join/${encodeURIComponent(inviteCode)}`, { method: 'POST', token: player.token, headers: { 'x-idempotency-key': key('join') } });
      const status = r.data?.status || r.data?.membership?.status || r.data?.data?.membership?.status;
      if (ok(r) && ['approved', 'pending'].includes(status)) state.joined = true;
      else if (r.status === 400 && /already a member/i.test(String(r.data?.error || ''))) state.joined = true;
      else fail('setup-failed', `join refused (${said(r)})`);
      if (status === 'pending') {
        const memberId = r.data?.membership?.id || r.data?.member?.id;
        const approve = await api(`/groups/${state.group}/members`, { method: 'PUT', token: host.token, body: { member_id: memberId, action: 'approve' } });
        if (!ok(approve)) fail('setup-failed', `host could not approve the player (${said(approve)})`);
      }
    });

    state.reservation = await step('player-reserves-seat-5', async () => {
      const yes = await rpc('hg_lineup_action', { p_game: state.game, p_action: 'yes', p_input: {} }, player.token);
      if (!ok(yes)) fail('seat-failed', `RSVP yes refused (${said(yes)})`);
      let board = await rpc('hg_board', { p_group_id: state.group }, host.token);
      let found = tableOnBoard(board.data, state.game);
      if (!found.table) {
        const open = await rpc('hg_lineup_action', { p_game: state.game, p_action: 'open', p_input: { number: found.nextNumber, capacity: 9 } }, host.token);
        if (!ok(open)) fail('seat-failed', `host could not open a table (${said(open)})`);
        board = await rpc('hg_board', { p_group_id: state.group }, host.token);
        found = tableOnBoard(board.data, state.game);
      }
      if (!found.table) fail('seat-failed', 'no open table on the board');
      const claim = await rpc('rpc_hg_claim_seat', { p_table_id: found.table, p_seat_number: SEAT, p_is_guest: false }, player.token);
      if (!ok(claim) || !UUID.test(String(claim.data || ''))) fail('seat-failed', `Seat ${SEAT} refused (${said(claim)})`);
      return claim.data;
    });

    await step('seat-visible-to-host-and-board', async () => {
      const deadline = now() + VISIBLE_WITHIN_MS;
      let hostSees = false;
      let boardSees = false;
      do {
        if (!hostSees) {
          const s = await api(`/host-summary?group_id=${state.group}`, { token: host.token });
          hostSees = ok(s) && (s.data?.events || []).some((e) => e.id === state.game && Number(e.locked) >= 1);
        }
        if (!boardSees) {
          const b = await rpc('hg_board', { p_group_id: state.group }, player.token);
          boardSees = ok(b) && boardShowsSeat(b.data, state.game, SEAT, state.reservation);
        }
        if (hostSees && boardSees) return;
        await sleep(500);
      } while (now() < deadline);
      fail('seat-failed', `after ${VISIBLE_WITHIN_MS}ms host summary ${hostSees ? 'shows' : 'does not show'} the seat, board ${boardSees ? 'shows' : 'does not show'} Seat ${SEAT}`);
    });

    await step('player-withdraws', async () => {
      const r = await rpc('hg_lineup_action', { p_game: state.game, p_action: 'release', p_input: { reservation: state.reservation } }, player.token);
      if (!ok(r)) fail('seat-failed', `withdraw refused (${said(r)})`);
      state.released = true;
      const b = await rpc('hg_board', { p_group_id: state.group }, player.token);
      if (ok(b) && boardShowsSeat(b.data, state.game, SEAT, state.reservation)) fail('seat-failed', `Seat ${SEAT} still on the board after withdrawing`);
    });
  } catch (e) {
    error = e;
  }

  // Cleanup always runs, in CLEANUP_ORDER, and only for what this run made.
  const cleanupFailures = [];
  const actions = {
    'release-seat': async () => {
      if (!state.reservation || state.released) return 'skipped';
      const r = await rpc('hg_lineup_action', { p_game: state.game, p_action: 'release', p_input: { reservation: state.reservation } }, player.token);
      if (!ok(r)) throw new Error(`seat release refused (${said(r)})`);
      state.released = true;
      return 'done';
    },
    'cancel-game': async () => {
      if (!state.game || state.cancelled) return 'skipped';
      const r = await rpc('cancel_home_game', { p_game_id: state.game, p_caller_user_id: host.id, p_reason: 'Live Check Complete' }, host.token);
      if (!ok(r) || r.data?.success !== true) throw new Error(`game cancel refused (${said(r)})`);
      state.cancelled = true;
      return 'done';
    },
    'leave-group': async () => {
      if (!state.joined || state.left) return 'skipped';
      const r = await api(`/groups/${state.group}/members`, { method: 'DELETE', token: player.token, body: { action: 'leave' } });
      if (!ok(r)) throw new Error(`player could not leave (${said(r)})`);
      state.left = true;
      return 'done';
    },
  };
  const cleanup = [];
  for (const name of CLEANUP_ORDER) {
    const t0 = now();
    try {
      cleanup.push({ name, result: await actions[name](), ms: now() - t0 });
    } catch (e) {
      cleanup.push({ name, result: 'failed', ms: now() - t0, detail: e.message });
      cleanupFailures.push(`${name}: ${e.message}`);
    }
  }
  timings.total = now() - started;

  const { outcome, cause } = classifyOutcome(error, cleanupFailures);
  const detail = error?.message || null;
  const markdown = [
    `## Home Games Live Check: ${outcome}`,
    ...(cause ? [`Earlier failure: **${cause}**: ${detail}`] : detail ? [`Detail: ${detail}`] : []),
    '',
    '| Step | Result | ms |',
    '| --- | --- | --- |',
    ...steps.map((s) => `| ${s.name} | ${s.ok ? 'ok' : `FAILED: ${s.detail}`} | ${s.ms} |`),
    ...cleanup.map((c) => `| cleanup ${c.name} | ${c.result}${c.detail ? `: ${c.detail}` : ''} | ${c.ms} |`),
    '',
    `Total ${timings.total} ms. Group ${state.group || 'none'}, game ${state.game || 'none'}.`,
  ].join('\n');
  return { outcome, cause, detail, timings, steps, cleanup, state, markdown, ok: outcome === 'pass' };
}
