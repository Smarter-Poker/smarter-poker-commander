/**
 * Shared harness for the 2026-12-08 C2 security tests: a recording Supabase
 * mock, a response double, and real signed credentials. The route handlers
 * run for real against it, with the real src/lib/commander/auth.js.
 */
import { vi } from 'vitest';
import { clearDeviceRevocationCacheForTests } from '../../src/lib/commander/deviceCredential';
import { clearCommanderStaffCacheForTests } from '../../src/lib/commander/auth';

export function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader: vi.fn((k, v) => { headers[String(k).toLowerCase()] = v; }),
    getHeader: (k) => headers[String(k).toLowerCase()],
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
    end() { this.headersSent = true; return this; },
  };
}

/**
 * db.on(table, (calls, op) => ({ data, error })) decides each query's answer
 * from the filters it was given. db.calls is every finished query, in order:
 * { table, op, calls } where op is select | insert | update | upsert | delete.
 */
export function makeDb() {
  const handlers = {};
  clearDeviceRevocationCacheForTests();
  clearCommanderStaffCacheForTests();
  const db = {
    calls: [],
    rpcCalls: [],
    rpcHandler: () => ({ data: null, error: null }),
    on(table, fn) {
      handlers[table] = fn;
      if (table === 'commander_venue_settings') clearDeviceRevocationCacheForTests();
      if (table === 'commander_staff' || table === 'commander_subscriptions') clearCommanderStaffCacheForTests();
      return db;
    },
    writes(table) { return db.calls.filter((c) => c.table === table && c.op !== 'select'); },
    reads(table) { return db.calls.filter((c) => c.table === table && c.op === 'select'); },
    client: null,
  };
  function builder(table) {
    const calls = [];
    let op = 'select';
    const finish = () => {
      const record = { table, op, calls };
      db.calls.push(record);
      const fn = handlers[table];
      const out = fn ? fn(calls, op, record) : null;
      return Promise.resolve(out || { data: null, error: null });
    };
    const b = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'not', 'lt', 'lte', 'gt', 'gte', 'ilike', 'like', 'or', 'order', 'limit', 'range', 'filter', 'match']) {
      b[m] = (...a) => { calls.push([m, ...a]); return b; };
    }
    for (const m of ['insert', 'update', 'upsert', 'delete']) {
      b[m] = (...a) => { op = m; calls.push([m, ...a]); return b; };
    }
    b.maybeSingle = () => finish().then((r) => ({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }));
    b.then = (resolve, reject) => finish().then(resolve, reject);
    return b;
  }
  db.client = {
    from: (table) => builder(table),
    rpc: (fn, params) => { db.rpcCalls.push({ fn, params }); return Promise.resolve(db.rpcHandler(fn, params)); },
    auth: { getUser: async (token) => db.authUser ? db.authUser(token) : { data: { user: null }, error: { message: 'no user' } } },
  };
  return db;
}

/** The value a filter was called with, e.g. filterValue(calls, 'eq', 'venue_id'). */
export function filterValue(calls, method, column) {
  const hit = calls.find((c) => c[0] === method && c[1] === column);
  return hit ? hit[2] : undefined;
}

/** A commander_staff answer that makes verifyStaffSession accept PIN sessions for these rows. */
export function staffRows(rows) {
  return (calls) => {
    const id = filterValue(calls, 'eq', 'id');
    const row = rows.find((r) => String(r.id) === String(id));
    return { data: row ? { is_active: true, ...row } : null, error: null };
  };
}
