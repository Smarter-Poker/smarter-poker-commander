/**
 * A small in-memory stand-in for the Supabase client, for handler tests that
 * must show what a route WROTE, not only what it answered (2026-12-08).
 *
 * Rows live in db.tables[name]; filters are applied for real, so a handler
 * that forgets a filter changes rows a test can see. Supports the builder
 * calls the security handlers use: select / insert / update / delete / upsert,
 * eq / neq / like / ilike / in / is / or / gt / gte / lt / limit / order /
 * maybeSingle, rpc, and auth.getUser / auth.admin.*.
 *
 * fn_commander_desk_patch and fn_commander_record_tournament_payouts are
 * installed by default (helpers/cmdRpcHarness.js, 2026-12-10 lane CMD-RPC):
 * Commander writes desk_customization and tournament payouts only through
 * them, as production does once Club Arena migrations 20261210071232 and
 * 20261210071238 are installed.
 */
import { isDeepStrictEqual } from 'node:util';
import { installDeskPatch, installTournamentPayouts, installPhase4AtomicRpcs } from './cmdRpcHarness';

/**
 * Returns a strict PromiseLike (implements ONLY .then, with NO .catch or
 * .finally), matching real @supabase/postgrest-js query builders.
 */
export function promiseLike(value) {
  return {
    then(ok, bad) {
      return Promise.resolve(value).then(ok, bad);
    },
  };
}

export function createMemoryDb(seed = {}) {
  const db = {
    tables: {},
    writes: [],
    rpcCalls: [],
    rpcHandlers: {},
    failTables: {},
    users: {},
    nextId: 1000,
    authAdmin: { created: [], deleted: [], updated: [] },
  };
  for (const [name, rows] of Object.entries(seed)) db.tables[name] = rows.map((r) => ({ ...r }));
  db.rpcHandlers.commander_record_member_visit = ({ p_member_id, p_venue_id, p_visited_at, p_self_checkin }) => {
    const row = db.tables.commander_members?.find(m => m.id === p_member_id && String(m.venue_id) === String(p_venue_id));
    if (!row || db.failTables.commander_members) return { data: null, error: { message: 'Member Visit Update Failed' } };
    const last = Date.parse(row.last_visit);
    const next = Date.parse(p_visited_at);
    if (p_self_checkin && last >= next - 6 * 60 * 60 * 1000) return { data: { recorded: false }, error: null };
    row.total_visits = (row.total_visits || 0) + 1;
    if (!(last > next)) row.last_visit = p_visited_at;
    return { data: { recorded: true, total_visits: row.total_visits, last_visit: row.last_visit }, error: null };
  };
  // commander_member_cash_tag as migration 20261218024235 defines it: this
  // venue's member by id, else the single member of this venue on the player
  // account (only when no member id is given), else ''.
  db.rpcHandlers.commander_member_cash_tag = ({ p_venue_id, p_member_id, p_player_id }) => {
    if (db.failTables.commander_members) return { data: null, error: { message: 'commander_members unavailable' } };
    const members = db.tables.commander_members || [];
    const memberText = String(p_member_id ?? '').trim();
    if (p_venue_id == null) return { data: '', error: null };
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(memberText)) {
      const hit = members.find((m) => String(m.venue_id) === String(p_venue_id) && String(m.id).toLowerCase() === memberText.toLowerCase());
      if (hit) return { data: `[MEMBER:${String(hit.id).toLowerCase()}]`, error: null };
    }
    if (memberText === '' && p_player_id) {
      const linked = members.filter((m) => String(m.venue_id) === String(p_venue_id) && m.user_id != null && String(m.user_id) === String(p_player_id));
      if (linked.length === 1) return { data: `[MEMBER:${String(linked[0].id).toLowerCase()}]`, error: null };
    }
    return { data: '', error: null };
  };
  installDeskPatch(db);
  installTournamentPayouts(db);
  installPhase4AtomicRpcs(db);

function splitPostgrestList(expr) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(expr.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = expr.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function evalPostgrestAtom(row, atom) {
  const trimmed = String(atom || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('and(') && trimmed.endsWith(')')) {
    return splitPostgrestList(trimmed.slice(4, -1)).every((sub) => evalPostgrestAtom(row, sub));
  }
  if (trimmed.startsWith('or(') && trimmed.endsWith(')')) {
    return splitPostgrestList(trimmed.slice(3, -1)).some((sub) => evalPostgrestAtom(row, sub));
  }
  const [c, op, ...rest] = trimmed.split('.');
  if (op === 'not' && rest.length >= 2) {
    const negOp = rest[0];
    const negVal = rest.slice(1).join('.');
    return !evalPostgrestAtom(row, `${c}.${negOp}.${negVal}`);
  }
  const v = rest.join('.');
  if (op === 'eq') return String(row[c]) === v;
  if (op === 'neq') return row[c] != null && String(row[c]) !== v;
  if (op === 'like' || op === 'ilike') {
    if (row[c] == null) return false;
    const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
    const re = new RegExp(`^${escaped}$`, op === 'ilike' ? 'i' : '');
    return re.test(String(row[c]));
  }
  if (op === 'gt') return row[c] != null && row[c] > v;
  if (op === 'gte') return row[c] != null && row[c] >= v;
  if (op === 'lt') return row[c] != null && row[c] < v;
  if (op === 'lte') return row[c] != null && row[c] <= v;
  if (op === 'is' && v === 'null') return row[c] === null || row[c] === undefined;
  // `col.in.(a,b)` inside or(): PostgREST's list filter (2026-12-17, Home Games hub contract).
  if (op === 'in') return row[c] != null && v.replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')).includes(String(row[c]));
  return false;
}

function jsonContains(cell, want) {
  if (Array.isArray(want)) return Array.isArray(cell) && want.every((w) => cell.some((c) => jsonContains(c, w)));
  if (want && typeof want === 'object') return Boolean(cell) && typeof cell === 'object' && Object.entries(want).every(([k, v]) => jsonContains(cell[k], v));
  return cell === want;
}

function evalPgImatch(cell, pattern) {
  if (cell === null || cell === undefined) return false;
  const normalizedPattern = String(pattern || '').replace(/\[\[:space:\]\]/g, '\\s').replace(/\[:space:\]/g, '\\s');
  try {
    return new RegExp(normalizedPattern, 'i').test(String(cell));
  } catch {
    return String(cell).toLowerCase() === String(pattern).toLowerCase();
  }
}

  const matches = (row, filters) => filters.every(([kind, col, val, extra]) => {
    const cell = typeof col === 'string' && col.startsWith('metadata->>')
      ? row.metadata?.[col.slice(11)]
      : typeof col === 'string' && col.startsWith('config->>')
        ? row.config?.[col.slice(9)]
        // Any other `column->>key` on a jsonb column (details->>device_id, ...).
        : typeof col === 'string' && /^[a-z_]+->>[a-z_]+$/.test(col)
          ? (row[col.split('->>')[0]] || {})[col.split('->>')[1]]
          : row[col];
    // PostgREST accepts a JSON-encoded filter for equality on a jsonb column.
    if (kind === 'eq' && ['metadata', 'settings', 'totals'].includes(col) && cell && typeof cell === 'object' && typeof val === 'string') {
      try { return isDeepStrictEqual(cell, JSON.parse(val)); } catch { return false; }
    }
    // jsonb @>: every key of an object, every element of a list, scalars equal.
    if (kind === 'contains') return jsonContains(cell, val);
    if (kind === 'eq') return cell !== null && cell !== undefined && String(cell) === String(val);
    if (kind === 'neq') return String(cell) !== String(val);
    if (kind === 'ilike') {
      if (typeof cell !== 'string') return false;
      // An unescaped % matches any run of characters, as in Postgres.
      const parts = String(val).split(/(?<!\\)%/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      return parts.length === 1 ? cell.toLowerCase() === String(val).toLowerCase() : new RegExp(`^${parts.join('.*')}$`, 'is').test(cell);
    }
    if (kind === 'like') return typeof cell === 'string' && new RegExp(`^${String(val).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 's').test(cell);
    if (kind === 'in') return val.map(String).includes(String(cell));
    if (kind === 'not') {
      if (val === 'is') return extra === null ? cell != null : cell !== extra;
      if (val === 'in') return cell != null && !String(extra).replace(/^\(|\)$/g, '').split(',').map(v => v.replace(/^"|"$/g, '')).includes(String(cell));
      throw new Error(`Unsupported memory DB negation: ${val}`);
    }
    if (kind === 'is') return val === null ? (cell === null || cell === undefined) : cell === val;
    if (kind === 'gt') return cell > val;
    if (kind === 'gte') return cell >= val;
    if (kind === 'lte') return cell != null && cell <= val;
    if (kind === 'lt') return cell < val;
    if (kind === 'filter') {
      if (val === 'imatch') return evalPgImatch(cell, extra);
      if (val === 'eq') return cell !== null && cell !== undefined && String(cell) === String(extra);
      if (val === 'ilike') return typeof cell === 'string' && cell.toLowerCase() === String(extra).toLowerCase();
      return true;
    }
    if (kind === 'or') {
      return splitPostgrestList(String(col)).some((part) => evalPostgrestAtom(row, part));
    }
    return true;
  });

  function from(name) {
    const ctx = { op: 'select', filters: [], payload: null, order: [], limit: null, returning: false };
    const run = () => {
      if (db.failTables[name]) return { data: null, error: { message: `forced failure on ${name}` } };
      const rows = (db.tables[name] = db.tables[name] || []);
      if (ctx.op === 'select') {
        let out = rows.filter((r) => matches(r, ctx.filters)).map((r) => ({ ...r }));
        out.sort((left, right) => {
          for (const [column, { ascending = true, nullsFirst = false }] of ctx.order) {
            const a = left[column], b = right[column];
            if (a == null && b == null) continue;
            if (a == null || b == null) return a == null ? (nullsFirst ? -1 : 1) : (nullsFirst ? 1 : -1);
            if (a !== b) return (a < b ? -1 : 1) * (ascending ? 1 : -1);
          }
          return 0;
        });
        const total = out.length;
        if (ctx.range) out = out.slice(ctx.range[0], ctx.range[1] + 1);
        if (ctx.limit !== null) out = out.slice(0, ctx.limit);
        return { data: out, error: null, count: ctx.count === 'exact' ? total : out.length };
      }
      if (ctx.op === 'insert' || ctx.op === 'upsert') {
        const list = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
        const made = list.map((p) => ({ id: db.nextId++, ...p }));
        if (ctx.unique) {
          for (const m of made) {
            if (rows.some((r) => ctx.unique.every((c) => String(r[c]) === String(m[c])))) {
              return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
            }
          }
        }
        rows.push(...made);
        db.writes.push({ table: name, op: ctx.op, payload: ctx.payload });
        return { data: made.map((r) => ({ ...r })), error: null };
      }
      if (ctx.op === 'update') {
        const hit = rows.filter((r) => matches(r, ctx.filters));
        // Opt-in: uq_commander_entries_live_seat, checked before anything changes.
        if (db.liveSeatIndex && name === 'commander_tournament_entries') {
          const live = (r) => ['registered', 'seated', 'active'].includes(r.status) && r.table_number != null && r.seat_number != null;
          const after = rows.map((r) => (hit.includes(r) ? { ...r, ...ctx.payload } : r));
          const keys = after.filter(live).map((r) => `${r.tournament_id}:${r.table_number}:${r.seat_number}`);
          if (new Set(keys).size !== keys.length) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_commander_entries_live_seat"' } };
          }
        }
        hit.forEach((r) => Object.assign(r, ctx.payload));
        db.writes.push({ table: name, op: 'update', payload: ctx.payload, filters: ctx.filters, matched: hit.length });
        return { data: hit.map((r) => ({ ...r })), error: null };
      }
      if (ctx.op === 'delete') {
        const removed = rows.filter((r) => matches(r, ctx.filters));
        const keep = rows.filter((r) => !matches(r, ctx.filters));
        db.tables[name] = keep;
        db.writes.push({ table: name, op: 'delete', filters: ctx.filters, matched: removed.length });
        return { data: ctx.returning ? removed.map((r) => ({ ...r })) : null, error: null };
      }
      return { data: null, error: null };
    };
    const one = () => {
      const res = run();
      if (res.error) return res;
      const list = res.data || [];
      if (list.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
      return { data: list[0] || null, error: null };
    };
    const oneStrict = () => {
      const res = run();
      if (res.error) return res;
      const list = res.data || [];
      if (list.length !== 1) {
        return {
          data: null,
          error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' },
        };
      }
      return { data: list[0], error: null };
    };
    const b = {
      select(_columns, options) { ctx.returning = true; ctx.count = options?.count; return b; },
      insert(p) { ctx.op = 'insert'; ctx.payload = p; ctx.unique = (db.uniqueKeys || {})[name] || null; return b; },
      upsert(p) { ctx.op = 'upsert'; ctx.payload = p; return b; },
      update(p) { ctx.op = 'update'; ctx.payload = p; return b; },
      delete() { ctx.op = 'delete'; return b; },
      eq(c, v) { ctx.filters.push(['eq', c, v]); return b; },
      neq(c, v) { ctx.filters.push(['neq', c, v]); return b; },
      like(c, v) { ctx.filters.push(['like', c, v]); return b; },
      ilike(c, v) { ctx.filters.push(['ilike', c, v]); return b; },
      filter(c, op, v) { ctx.filters.push(['filter', c, op, v]); return b; },
      in(c, v) { ctx.filters.push(['in', c, v]); return b; },
      contains(c, v) { ctx.filters.push(['contains', c, v]); return b; },
      not(c, op, v) { ctx.filters.push(['not', c, op, v]); return b; },
      is(c, v) { ctx.filters.push(['is', c, v]); return b; },
      or(v) { ctx.filters.push(['or', v]); return b; },
      gt(c, v) { ctx.filters.push(['gt', c, v]); return b; },
      gte(c, v) { ctx.filters.push(['gte', c, v]); return b; },
      lte(c, v) { ctx.filters.push(['lte', c, v]); return b; },
      lt(c, v) { ctx.filters.push(['lt', c, v]); return b; },
      order(column, options = {}) { ctx.order.push([column, options]); return b; },
      range(from, to) { ctx.range = [from, to]; return b; },
      limit(n) { ctx.limit = n; return b; },
      // Match real @supabase/postgrest-js: PostgrestBuilder is a PromiseLike
      // with ONLY .then() (no .catch() or .finally()). Returning a native
      // Promise here hid the verify-pin.js `.maybeSingle().catch()` 500 crash.
      maybeSingle() { return { then(ok, bad) { return Promise.resolve(one()).then(ok, bad); } }; },
      single() { return { then(ok, bad) { return Promise.resolve(oneStrict()).then(ok, bad); } }; },
      then(ok, bad) { return Promise.resolve(run()).then(ok, bad); },
    };
    return b;
  }

  db.client = {
    from,
    rpc: (fn, args) => ({
      then(ok, bad) {
        return Promise.resolve().then(async () => {
          db.rpcCalls.push({ fn, args });
          const h = db.rpcHandlers[fn];
          if (!h) return { data: null, error: null };
          return h(args);
        }).then(ok, bad);
      },
    }),
    auth: {
      getUser: async (token) => {
        const user = db.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'invalid token' } };
      },
      resend: async () => ({ data: null, error: null }),
      admin: {
        createUser: async (p) => {
          const user = { id: `new-user-${db.authAdmin.created.length + 1}`, email: p.email };
          db.authAdmin.created.push(user);
          return { data: { user }, error: null };
        },
        deleteUser: async (id) => { db.authAdmin.deleted.push(id); return { data: null, error: null }; },
        updateUserById: async (id, p) => { db.authAdmin.updated.push({ id, ...p }); return { data: null, error: null }; },
        listUsers: async () => ({ data: { users: [] }, error: null }),
      },
    },
  };
  return db;
}

export function mockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    headersSent: false,
    setHeader(k, v) { res.headers[String(k).toLowerCase()] = v; return res; },
    getHeader(k) { return res.headers[String(k).toLowerCase()]; },
    status(c) { res.statusCode = c; return res; },
    json(b) { res.body = b; res.headersSent = true; return res; },
    send(b) { res.body = b; res.headersSent = true; return res; },
    end() { res.headersSent = true; return res; },
  };
  return res;
}
