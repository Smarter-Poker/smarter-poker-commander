/**
 * Home Games cross-app contract (2026-12-17).
 *
 * The World Hub calls these Commander routes through the smarter.poker
 * /api/commander/* rewrite. Until now nothing tied the two repositories
 * together: a Commander route could rename a request or response field and
 * every test here stayed green while the Hub page that read it broke (the
 * history is in the Hub's comments: "members API only allows PUT (was PATCH
 * -> 405)", "the events API requires scheduled_date and start_time as SEPARATE
 * fields", "read BOTH response shapes").
 *
 * tests/contracts/home-games-hub-contract.json lists, per route and method,
 * what the World Hub sends and what it reads. This file proves:
 *  (a) each listed request reaches the REAL Commander handler (in-memory
 *      database behind the real auth) and is answered 2xx with every listed
 *      response field present;
 *  (b) every Commander route file under pages/api/home-games is either in the
 *      contract or named in `not_called_by_hub` with a reason, and, when a
 *      World Hub checkout is available (WORLD_HUB_DIR, or the sibling
 *      ../smarter-poker-world-hub), no Hub call site reaches a Commander route
 *      or method the contract does not list.
 * The World Hub holds a byte-identical copy of the JSON and its own test that
 * scans its call sites against it.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync } from 'fs';
import { join, relative, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONTRACT_PATH = join(ROOT, 'tests/contracts/home-games-hub-contract.json');
const contract = JSON.parse(readFileSync(CONTRACT_PATH, 'utf8'));

const GROUP = '11111111-1111-4111-8111-111111111111';
const GAME = '22222222-2222-4222-8222-222222222222';
const PAST_GAME = '22222222-2222-4222-8222-222222222223';
const RSVP_PENDING = '33333333-3333-4333-8333-333333333331';
const RSVP_PLAYER = '33333333-3333-4333-8333-333333333332';
const HOST = '44444444-4444-4444-8444-444444444441';
const PLAYER = '44444444-4444-4444-8444-444444444442';
const PENDING = '44444444-4444-4444-8444-444444444443';
const NEWCOMER = '44444444-4444-4444-8444-444444444444';
const HOST_MEMBER = '55555555-5555-4555-8555-555555555551';
const PLAYER_MEMBER = '55555555-5555-4555-8555-555555555552';
const PENDING_MEMBER = '55555555-5555-4555-8555-555555555553';
const INVITE = 'ABCD2345';
const CONVERSATION = '66666666-6666-4666-8666-666666666661';

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const TOMORROW = day(1);
const PLACEHOLDERS = {
  $GROUP: GROUP, $TOMORROW: TOMORROW, $PLAYER: PLAYER, $PLAYER_MEMBER: PLAYER_MEMBER, $PENDING_MEMBER: PENDING_MEMBER,
};
const fill = (value) => {
  if (typeof value === 'string' && value in PLACEHOLDERS) return PLACEHOLDERS[value];
  if (Array.isArray(value)) return value.map(fill);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
  return value;
};

const profile = (id, name) => ({ id, username: name.toLowerCase(), display_name: name, avatar_url: null });

function seed() {
  const db = resetCmdh({
    commander_home_groups: [{
      id: GROUP, owner_id: HOST, name: 'Contract Check Game', slug: 'contract-check-game', description: 'Thursday Cash',
      is_private: true, is_active: true, requires_approval: true, invite_code: INVITE, club_code: 'CC1234',
      city: 'Chicago', state: 'IL', timezone: 'America/Chicago', updated_at: '2026-12-01T00:00:00Z', default_game_type: 'nlhe', default_stakes: '1/2', max_players: 9, member_count: 3,
      contact_phone: '+13125550100', website_url: 'https://example.invalid', settings: {}, created_at: '2026-12-01T00:00:00Z',
    }],
    commander_home_members: [
      { id: HOST_MEMBER, group_id: GROUP, user_id: HOST, role: 'owner', status: 'approved', can_host: true, profiles: profile(HOST, 'Host') },
      { id: PLAYER_MEMBER, group_id: GROUP, user_id: PLAYER, role: 'member', status: 'approved', profiles: profile(PLAYER, 'Player') },
      { id: PENDING_MEMBER, group_id: GROUP, user_id: PENDING, role: 'member', status: 'pending', profiles: profile(PENDING, 'Pending') },
    ],
    commander_home_games: [
      { id: GAME, group_id: GROUP, host_id: HOST, title: 'Thursday Cash', scheduled_date: TOMORROW, start_time: '19:00',
        status: 'scheduled', rsvp_yes: 1, max_players: 9, min_players: 2, address: '1 Main St', game_type: 'nlhe', stakes: '1/2',
        commander_home_groups: { id: GROUP, name: 'Contract Check Game', owner_id: HOST } },
      { id: PAST_GAME, group_id: GROUP, host_id: HOST, title: 'Last Week', scheduled_date: day(-7), start_time: '19:00',
        status: 'completed', rsvp_yes: 1, max_players: 9, game_type: 'nlhe' },
    ],
    commander_home_rsvps: [
      { id: RSVP_PENDING, game_id: GAME, user_id: PENDING, response: 'yes', is_confirmed: false, bringing_guests: 0, profiles: profile(PENDING, 'Pending') },
      { id: RSVP_PLAYER, game_id: PAST_GAME, user_id: PLAYER, response: 'yes', is_confirmed: true, bringing_guests: 0, attended: true, profiles: profile(PLAYER, 'Player') },
    ],
    commander_home_reviews: [],
    profiles: [profile(HOST, 'Host'), profile(PLAYER, 'Player'), profile(PENDING, 'Pending'), profile(NEWCOMER, 'Newcomer')],
    social_pages: [],
  }, {
    'tok-host': { id: HOST, email: 'host@example.invalid' },
    'tok-player': { id: PLAYER, email: 'player@example.invalid' },
    'tok-new': { id: NEWCOMER, email: 'new@example.invalid' },
  });
  const counts = { success: true, members_notified: 2, followers_notified: 0, total: 2 };
  Object.assign(db.rpcHandlers, {
    join_home_group: (a) => {
      const member = { id: 'joined-member', group_id: a.p_group_id, user_id: a.p_caller_user_id, role: 'member', status: 'pending' };
      db.tables.commander_home_members.push(member);
      return { data: { success: true, status: 'pending', membership: member, member_id: member.id }, error: null };
    },
    manage_home_group_member: (a) => {
      const row = db.tables.commander_home_members.find((m) => m.user_id === a.p_member_user_id || m.id === a.p_member_user_id);
      if (row && a.p_action === 'approve') row.status = 'approved';
      return { data: { success: true }, error: null };
    },
    commander_home_announce: () => ({ data: counts, error: null }),
    // Production shapes read with pg_get_functiondef on 2026-12-17.
    start_home_group_roster_dm: () => ({ data: { success: true, conversation_id: CONVERSATION, created: true, message_sent: false, target_relationship: 'member', context_group_id: GROUP }, error: null }),
    get_home_group_roster: () => ({ data: db.tables.commander_home_members.filter((m) => m.group_id === GROUP).map((m) => ({ user_id: m.user_id, member_role: m.role, member_status: m.status, display_name: m.profiles?.display_name })), error: null }),
  });
  return db;
}

/** Per-route test inputs the JSON cannot express: who calls, path params, extra database answers. */
const CASES = {
  'groups-list-mine': { token: 'tok-player' },
  'groups-create': { token: 'tok-new' },
  'group-read': { token: 'tok-host', params: { id: GROUP } },
  'group-update': { token: 'tok-host', params: { id: GROUP } },
  'group-delete': { token: 'tok-host', params: { id: GROUP } },
  'members-list': { token: 'tok-host', params: { id: GROUP } },
  'members-join': { token: 'tok-new', params: { id: GROUP } },
  'members-approve': { token: 'tok-host', params: { id: GROUP } },
  'members-remove': { token: 'tok-host', params: { id: GROUP } },
  'roster-read': { token: 'tok-host', params: { id: GROUP } },
  'dm-player': { token: 'tok-host', params: { id: GROUP } },
  broadcast: { token: 'tok-host', params: { id: GROUP }, headers: { 'x-idempotency-key': 'idem_contract_0001' } },
  'events-list': { token: 'tok-player' },
  'events-list-upcoming': { token: 'tok-player' },
  'events-create': { token: 'tok-host' },
  'event-start': { token: 'tok-host', params: { id: GAME } },
  'event-complete': { token: 'tok-host', params: { id: GAME }, before: (db) => { db.tables.commander_home_games[0].status = 'in_progress'; } },
  'event-delete': { token: 'tok-host', params: { id: GAME } },
  'event-rsvps-read': { token: 'tok-host', params: { id: GAME } },
  'event-rsvp-submit': { token: 'tok-player', params: { id: GAME } },
  'rsvp-approve': { token: 'tok-host', params: { id: RSVP_PENDING } },
  'rsvp-status': { token: 'tok-host', params: { id: RSVP_PENDING } },
  'event-reviews-read': { token: 'tok-player', params: { id: PAST_GAME } },
  'event-review-submit': { token: 'tok-player', params: { id: PAST_GAME } },
  'join-by-code': { token: 'tok-new', params: { code: INVITE } },
  'group-post-create': { token: 'tok-player', params: { id: GROUP } },
  'home-game-matchmaker': { token: 'tok-player' },
};

/** Read a dotted path; `a[].b` means "b on every element of array a" (at least one element). */
export function readPath(value, path) {
  const [head, ...rest] = path.split('.');
  const tail = rest.join('.');
  if (head.endsWith('[]')) {
    const list = value?.[head.slice(0, -2)];
    if (!Array.isArray(list) || list.length === 0) return { ok: false, why: `${head} is not a non-empty array` };
    for (const item of list) {
      const r = tail ? readPath(item, tail) : { ok: item !== undefined };
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  if (value == null || !(head in Object(value)) || value[head] === undefined) return { ok: false, why: `${head} missing` };
  return tail ? readPath(value[head], tail) : { ok: true, value: value[head] };
}

// Every contract handler is imported once in beforeAll, never inside a test
// body. A cold transform of one route took 15-40 s under load and blew the 5 s
// per-test timeout of whichever case happened to import it first (Phase 6
// P6-02, seen on rsvp-approve). The hook gets its own explicit timeout.
const HANDLER_IMPORT_TIMEOUT_MS = 180_000;
const handlers = new Map();
beforeAll(async () => {
  for (const rel of new Set(contract.routes.map((r) => r.handler))) {
    handlers.set(rel, (await import(/* @vite-ignore */ join(ROOT, rel))).default);
  }
}, HANDLER_IMPORT_TIMEOUT_MS);
function load(rel) {
  if (!handlers.has(rel)) throw new Error(`${rel} was not preloaded: add it to the contract routes`);
  return handlers.get(rel);
}

beforeEach(() => { seed(); });

describe('every route the World Hub calls answers the World Hub contract', () => {
  it('has one test case per contract route and no stale cases', () => {
    expect(Object.keys(CASES).sort()).toEqual(contract.routes.map((r) => r.id).sort());
    expect(new Set(contract.routes.map((r) => r.id)).size).toBe(contract.routes.length);
  });

  for (const route of contract.routes) {
    it(`${route.method} ${route.hub_path} (${route.id})`, async () => {
      const kase = CASES[route.id];
      kase.before?.(harness.db);
      const handler = load(route.handler);
      const headers = { authorization: `Bearer ${kase.token}`, 'content-type': 'application/json', ...(kase.headers || {}) };
      if ((route.headers || []).includes('X-Idempotency-Key') && !headers['x-idempotency-key']) {
        headers['x-idempotency-key'] = `idem_contract_${route.id}`.slice(0, 64);
      }
      const body = fill(route.body);
      const res = await call(handler, {
        method: route.method,
        query: { ...(kase.params || {}), ...fill(route.query) },
        headers,
        body: route.method === 'GET' ? undefined : body,
      });
      const detail = JSON.stringify(res.body)?.slice(0, 400);
      expect(res.statusCode, detail).toBeGreaterThanOrEqual(200);
      expect(res.statusCode, detail).toBeLessThan(300);
      for (const path of route.response) {
        const r = readPath(res.body, path);
        expect(r.ok, `${path}: ${r.why} in ${detail}`).toBe(true);
      }
      for (const group of route.response_one_of || []) {
        expect(group.some((path) => readPath(res.body, path).ok), `none of ${group.join(', ')} in ${detail}`).toBe(true);
      }
      for (const [path, expected] of Object.entries(route.response_equals || {})) {
        expect(readPath(res.body, path).value, path).toEqual(expected);
      }
      for (const key of route.response_absent || []) {
        expect(res.body?.[key], `${key} present in ${detail}`).toBeFalsy();
      }
    });
  }
});

/* ---------------- database trust refusals reach the World Hub as client errors ---------------- */

/** Make the next insert or update on `table` fail the way PostgREST reports a RAISE. */
function failWrite(db, table, error) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    if (name !== table) return b;
    let writing = false;
    for (const op of ['insert', 'update', 'upsert']) {
      const orig = b[op];
      b[op] = (...args) => { writing = true; orig(...args); return b; };
    }
    const fake = () => Promise.resolve({ data: null, error });
    const baseMaybe = b.maybeSingle;
    b.maybeSingle = () => (writing ? { then: (ok, bad) => fake().then(ok, bad) } : baseMaybe());
    const baseThen = b.then;
    b.then = (ok, bad) => (writing ? fake().then(ok, bad) : baseThen(ok, bad));
    return b;
  };
}

const INJECT = {
  'groups-create': (db, e) => failWrite(db, 'commander_home_groups', e),
  'group-update': (db, e) => failWrite(db, 'commander_home_groups', e),
  'members-join': (db, e) => { db.rpcHandlers.join_home_group = () => ({ data: null, error: e }); },
  'join-by-code': (db, e) => { db.rpcHandlers.join_home_group = () => ({ data: null, error: e }); },
  broadcast: (db, e) => { db.rpcHandlers.commander_home_announce = () => ({ data: null, error: e }); },
};

describe('database trust refusals answer the World Hub with the contract error body', () => {
  const codes = Object.entries(contract.error_codes.codes);
  it('every route named for a code has an injection here and is a contract route', () => {
    for (const [, spec] of codes) for (const id of spec.routes) {
      expect(INJECT[id], id).toBeTypeOf('function');
      expect(contract.routes.some((r) => r.id === id), id).toBe(true);
    }
  });
  for (const [code, spec] of codes) {
    for (const id of spec.routes) {
      it(`${code} on ${id} is ${spec.status}, not 500`, async () => {
        const route = contract.routes.find((r) => r.id === id);
        const kase = CASES[id];
        const raised = { code: 'P0001', message: code, details: code === 'LISTING_TEXT_NOT_ALLOWED' ? 'house cut' : (code === 'RATE_LIMITED' ? 'join' : null), hint: 'Read This Hint' };
        INJECT[id](harness.db, raised);
        const handler = load(route.handler);
        const res = await call(handler, {
          method: route.method,
          query: { ...(kase.params || {}), ...fill(route.query) },
          headers: { authorization: `Bearer ${kase.token}`, 'content-type': 'application/json', 'x-idempotency-key': `idem_contract_err_${id}`.slice(0, 64), ...(kase.headers || {}) },
          body: fill(route.body),
        });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(spec.status);
        expect(Object.keys(res.body).sort()).toEqual([...contract.error_codes.body].sort());
        expect(res.body).toEqual({ success: false, error: code, details: raised.details, message: 'Read This Hint' });
      });
    }
  }
});

/* ---------------- (b) coverage: Commander route files and World Hub call sites ---------------- */

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(js|jsx|mjs|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

/** The text of a call starting at the `(` at index `open`, balanced over parens, strings and templates. */
export function callText(src, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '(') depth += 1;
    else if (c === ')') { depth -= 1; if (depth === 0) return src.slice(open, i + 1); }
  }
  return src.slice(open);
}

/** Normalise a call's first argument to a path: literal parts kept, interpolations become `:param`, query dropped. */
export function callPath(text) {
  const arg = text.slice(1);
  let out = '';
  let i = 0;
  while (i < arg.length) {
    const c = arg[i];
    if (c === "'" || c === '"') {
      const end = arg.indexOf(c, i + 1);
      out += arg.slice(i + 1, end);
      i = end + 1;
    } else if (c === '`') {
      let j = i + 1;
      while (j < arg.length && arg[j] !== '`') {
        if (arg[j] === '$' && arg[j + 1] === '{') {
          let depth = 1;
          j += 2;
          while (j < arg.length && depth) { if (arg[j] === '{') depth += 1; else if (arg[j] === '}') depth -= 1; j += 1; }
          out += ':param';
        } else { out += arg[j]; j += 1; }
      }
      i = j + 1;
    } else if (c === '+' || /\s/.test(c)) {
      i += 1;
    } else if (c === ',' || c === ')') {
      break;
    } else {
      let depth = 0;
      while (i < arg.length) {
        const d = arg[i];
        if (d === '(' || d === '[' || d === '{') depth += 1;
        else if (d === ')' || d === ']' || d === '}') { if (depth === 0) break; depth -= 1; }
        else if ((d === '+' || d === ',') && depth === 0) break;
        i += 1;
      }
      out += ':param';
    }
  }
  return out.split('?')[0].replace(/(:param)+/g, ':param');
}

export function scanHubCalls(source, prefix) {
  const calls = [];
  const re = /\b(fetch|apiFetch|fetchImpl)\s*\(\s*[`'"]/g;
  let m;
  while ((m = re.exec(source))) {
    const open = source.indexOf('(', m.index);
    const text = callText(source, open);
    // The Hub routes invite codes through a signed, rate-limited relay
    // outside its wide Commander rewrite. Validate the upstream call using
    // the same mapping as __tests__/home-games-hub-contract.test.mjs.
    const path = callPath(text).replace(/^\/api\/commander-home-join\//, '/api/commander/home-games/join/');
    if (!path.startsWith(prefix)) continue;
    const method = (/\bmethod\s*:\s*['"`]([A-Z]+)['"`]/.exec(text) || [])[1] || 'GET';
    const stringified = /JSON\.stringify\(\s*\{/.exec(text);
    let bodyKeys = null;
    if (stringified) bodyKeys = topLevelKeys(callText(text, text.indexOf('(', stringified.index)).slice(1, -1));
    else if (/\bbody\s*:\s*\{/.test(text)) bodyKeys = topLevelKeys(text.slice(text.search(/\bbody\s*:\s*\{/)).replace(/^body\s*:\s*/, ''));
    calls.push({ path, method, bodyKeys, line: source.slice(0, m.index).split('\n').length });
  }
  return calls;
}

/** Keys of the object literal at the start of `text` (depth one only). */
export function topLevelKeys(text) {
  const start = text.indexOf('{');
  let depth = 0;
  let quote = null;
  let token = '';
  const keys = [];
  let expectKey = true;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (quote) { if (c === '\\') { i += 1; continue; } if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if ('{[('.includes(c)) { depth += 1; if (depth === 1) { expectKey = true; token = ''; } continue; }
    if ('}])'.includes(c)) {
      if (depth === 1 && expectKey && /^[A-Za-z_$][\w$]*$/.test(token.trim())) keys.push(token.trim());
      depth -= 1;
      if (depth === 0) break;
      continue;
    }
    if (depth !== 1) continue;
    if (c === ':' && expectKey) { keys.push(token.trim().replace(/^['"]|['"]$/g, '')); expectKey = false; token = ''; continue; }
    if (c === ',') { if (expectKey && /^[A-Za-z_$][\w$]*$/.test(token.trim())) keys.push(token.trim()); expectKey = true; token = ''; continue; }
    if (expectKey) token += c;
  }
  return keys.filter((k) => !k.startsWith('...'));
}

const routeRegex = (hubPath) => new RegExp(`^${hubPath.split('/').map((s) => (s.startsWith(':') ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`);

export function classifyCall(call, file) {
  const dynamic = (contract.dynamic_calls || []).find((d) => d.file === file && d.path === call.path && d.method === call.method);
  if (dynamic) return { kind: 'dynamic', routes: dynamic.routes };
  if ((contract.hub_served || []).some((h) => routeRegex(h.hub_path).test(call.path) && (h.method === '*' || h.method === call.method))) {
    return { kind: 'hub' };
  }
  const routes = contract.routes.filter((r) => routeRegex(r.hub_path).test(call.path) && r.method === call.method);
  return routes.length ? { kind: 'commander', routes } : { kind: 'missing' };
}

describe('the contract covers every Commander Home Games route', () => {
  it('every route file is in the contract or named as not called by the World Hub', () => {
    const files = walk(join(ROOT, 'pages/api/home-games')).map((p) => relative(ROOT, p)).sort();
    const named = new Set([...contract.routes.map((r) => r.handler), ...Object.keys(contract.not_called_by_hub)]);
    expect(files.filter((f) => !named.has(f)), 'add these routes to tests/contracts/home-games-hub-contract.json').toEqual([]);
    for (const f of named) expect(existsSync(join(ROOT, f)), `${f} is named in the contract but does not exist`).toBe(true);
    for (const [f, why] of Object.entries(contract.not_called_by_hub)) expect(why.length, f).toBeGreaterThan(10);
  });

  it('every contract route maps to a Commander handler under the rewrite', () => {
    for (const r of contract.routes) {
      const commanderPath = r.hub_path.replace(/^\/api\/commander\//, '/api/');
      const file = `pages${commanderPath.replace(/:(\w+)/g, '[$1]')}`;
      const candidates = [`${file}.js`, `${file}/index.js`];
      expect(candidates, r.id).toContain(r.handler);
    }
  });

  it('the scanner reads the call shapes the World Hub uses', () => {
    const src = [
      "await fetch('/api/commander/home-games/events/'+encodeURIComponent(game.id)+'/rsvp',{headers,cache:'no-store'});",
      'await fetch(`/api/commander/home-games/groups/${id}/members`, { method: \'DELETE\', body: JSON.stringify({ member_id: member.id }) });',
      "apiFetch(`/api/commander/home-games/events?group_id=${group.id}&limit=${N}`, token)",
      "fetch('/api/commander/home-games/'+path,{headers})",
      "fetch('/api/other')",
    ].join('\n');
    const calls = scanHubCalls(src, contract.hub_prefix);
    expect(calls.map((c) => [c.method, c.path, c.bodyKeys])).toEqual([
      ['GET', '/api/commander/home-games/events/:param/rsvp', null],
      ['DELETE', '/api/commander/home-games/groups/:param/members', ['member_id']],
      ['GET', '/api/commander/home-games/events', null],
      ['GET', '/api/commander/home-games/:param', null],
    ]);
    expect(classifyCall(calls[1], 'x').kind).toBe('commander');
    expect(classifyCall({ path: '/api/commander/home-games/events/:param', method: 'PATCH' }, 'x').kind).toBe('missing');
  });

  it('recognizes both join relay callers and still rejects an unsupported method', () => {
    const calls = scanHubCalls([
      "fetch('/api/commander-home-join/'+encodeURIComponent(code), {method:'POST'})",
      "fetch(`/api/commander-home-join/${encodeURIComponent(code)}`, { method: 'POST' })",
      "fetch('/api/commander-home-join/ABC123', {method:'DELETE'})",
    ].join('\n'), contract.hub_prefix);
    expect(calls.map(c => classifyCall(c, 'caller').kind)).toEqual(['commander', 'commander', 'missing']);
    for (const call of calls.slice(0, 2)) {
      expect(classifyCall(call, 'caller').routes.map(route => route.id)).toEqual(['join-by-code']);
    }
  });

  // The optional cross-checkout scan cannot catch a stale caller in a
  // Commander-only CI checkout. The host desk and event tab own this list.
  it('keeps the RSVP list in the two existing Commander management views', () => {
    const list = contract.routes.find(route => route.id === 'event-rsvps-read');
    expect(list?.callers.slice().sort()).toEqual([
      'src/components/home-games/GameDesk.jsx',
      'src/components/home-games/manage/EventsTab.jsx',
    ]);
    for (const route of contract.routes) {
      expect(route.callers, route.id).not.toContain('src/components/commander/home-games/HomeGameHostRsvpShieldPanel.jsx');
    }
  });

  const hubDir = [process.env.WORLD_HUB_DIR, join(ROOT, '../smarter-poker-world-hub'), join(ROOT, '../../smarter-poker-world-hub')]
    .find((d) => d && existsSync(join(d, 'pages/hub/commander/home-games')));
  it.skipIf(!hubDir)('uses the same contract as the World Hub checkout', () => {
    const peer = join(hubDir, '__tests__/contracts/home-games-hub-contract.json');
    expect(readFileSync(peer, 'utf8')).toBe(readFileSync(CONTRACT_PATH, 'utf8'));
  });

  it.skipIf(!hubDir)('no World Hub call site reaches a Commander Home Games route or method missing from the contract', () => {
    const problems = [];
    const seen = new Set();
    for (const root of contract.hub_source_roots) {
      for (const p of walk(join(hubDir, root))) {
        const file = relative(hubDir, p);
        if (file.startsWith('pages/api/')) continue; // the Hub's own forwarding routes, not call sites
        for (const c of contract.hub_prefixes.flatMap((prefix) => scanHubCalls(readFileSync(p, 'utf8'), prefix))) {
          const k = classifyCall(c, file);
          if (k.kind === 'missing') problems.push(`${file}:${c.line} ${c.method} ${c.path}`);
          for (const r of k.routes || []) seen.add(`${typeof r === 'string' ? r : r.id}|${file}`);
          if (k.kind === 'commander' && c.bodyKeys) {
            const allowed = new Set(k.routes.flatMap((r) => Object.keys(r.body)));
            const extra = c.bodyKeys.filter((key) => !allowed.has(key));
            if (extra.length) problems.push(`${file}:${c.line} sends ${extra.join(', ')} not in the contract`);
          }
        }
      }
    }
    // A caller the contract names must still call the route (no stale entries).
    for (const r of contract.routes) {
      for (const file of r.callers) if (!seen.has(`${r.id}|${file}`)) problems.push(`${file} no longer calls ${r.id}`);
    }
    expect(problems).toEqual([]);
  });
});
