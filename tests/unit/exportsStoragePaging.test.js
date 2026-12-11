/**
 * Lane 6 (2026-12-11): export files in private Storage, paged reads, the
 * expired-file purge route. Storage and the database are an in-memory fake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Writable } from 'node:stream';

const state = vi.hoisted(() => ({
  staff: null,
  tables: {},
  objects: {},
  removed: [],
  removeError: null,
  queries: [],
}));

vi.mock('../../src/lib/commander/auth', () => {
  const guard = async (_req, res) => {
    if (!state.staff) { res.status(401).json({ success: false, error: 'Unauthorized' }); return null; }
    return state.staff;
  };
  return { guardManager: guard, guardStaff: guard, guardWriteStaff: guard };
});
vi.mock('../../src/lib/commander/rateLimit', () => ({ withRateLimit: (fn) => fn }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { read: {}, write: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/audit', () => ({
  AuditActions: { EXPORT_REQUEST: 'export_request', EXPORT_DOWNLOAD: 'export_download' },
  logAction: async () => {},
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

function fakeQuery(table) {
  const filters = [];
  const orders = [];
  let limitVal = null;
  let mode = 'select';
  let payload = null;
  const matches = (row) => filters.every(([op, col, val]) => {
    const v = row[col];
    switch (op) {
      case 'eq': return String(v) === String(val);
      case 'in': return val.map(String).includes(String(v));
      case 'gt': return v !== null && v !== undefined && String(v) > String(val);
      case 'gte': return v !== null && v !== undefined && String(v) >= String(val);
      case 'lt': return v !== null && v !== undefined && String(v) < String(val);
      case 'lte': return v !== null && v !== undefined && String(v) <= String(val);
      case 'notnull': return v !== null && v !== undefined;
      case 'isnull': return v === null || v === undefined;
      default: return true;
    }
  });
  const run = () => {
    const rows = state.tables[table] || (state.tables[table] = []);
    if (mode === 'insert') {
      rows.push({ ...payload });
      return { data: { ...rows[rows.length - 1] }, error: null };
    }
    if (mode === 'update') {
      const hit = rows.filter(matches);
      hit.forEach((r) => Object.assign(r, payload));
      return { data: hit, error: null };
    }
    let out = rows.filter(matches);
    for (const [col, asc] of [...orders].reverse()) {
      out = [...out].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (asc ? 1 : -1));
    }
    if (limitVal !== null) out = out.slice(0, limitVal);
    state.queries.push({ table, filters: [...filters], orders: [...orders], limit: limitVal, returned: out.length });
    return { data: out.map((r) => ({ ...r })), error: null };
  };
  const q = {
    select() { return q; },
    eq(c, v) { filters.push(['eq', c, v]); return q; },
    in(c, v) { filters.push(['in', c, v]); return q; },
    gt(c, v) { filters.push(['gt', c, v]); return q; },
    gte(c, v) { filters.push(['gte', c, v]); return q; },
    lt(c, v) { filters.push(['lt', c, v]); return q; },
    lte(c, v) { filters.push(['lte', c, v]); return q; },
    not(c, op, v) { if (op === 'is' && v === null) filters.push(['notnull', c]); return q; },
    is(c, v) { if (v === null) filters.push(['isnull', c]); return q; },
    order(c, opts = {}) { orders.push([c, opts.ascending !== false]); return q; },
    limit(n) { limitVal = n; return q; },
    insert(v) { mode = 'insert'; payload = v; return q; },
    update(v) { mode = 'update'; payload = v; return q; },
    maybeSingle: async () => {
      const r = run();
      return { data: Array.isArray(r.data) ? (r.data[0] || null) : r.data, error: r.error };
    },
    then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
  };
  return q;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => fakeQuery(table),
    storage: {
      from: (bucket) => ({
        upload: async (path, body, opts) => {
          if (state.objects[`${bucket}/${path}`] && !opts?.upsert) return { data: null, error: { message: 'The resource already exists' } };
          state.objects[`${bucket}/${path}`] = { body: Buffer.from(body), contentType: opts?.contentType };
          return { data: { path }, error: null };
        },
        download: async (path) => {
          const obj = state.objects[`${bucket}/${path}`];
          if (!obj) return { data: null, error: { message: 'Object not found' } };
          return { data: new Blob([obj.body], { type: obj.contentType }), error: null };
        },
        remove: async (paths) => {
          if (state.removeError) return { data: null, error: { message: state.removeError } };
          for (const p of paths) { state.removed.push(`${bucket}/${p}`); delete state.objects[`${bucket}/${p}`]; }
          return { data: paths.map((name) => ({ name })), error: null };
        },
      }),
    },
  }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_JWT_SECRET = 'lane6-test-secret';

const { readAllPages, sortRows, READ_PAGE_SIZE } = await import('../../src/lib/commander/pagedRead.js');
const storage = await import('../../src/lib/commander/exportStorage.js');
const { default: exportsRoute } = await import('../../pages/api/exports/index.js');
const { default: downloadRoute } = await import('../../pages/api/exports/[id]/download.js');
const purgeRouteModule = await import('../../pages/api/internal/purge-expired-export-files.js');
const purgeRoute = purgeRouteModule.default;
const { mintRelayTicket } = await import('../../src/lib/relay/relayTicket.js');

const VENUE = 42;
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MANAGER = { id: 'staff-1', venue_id: VENUE, role: 'manager' };

function mockRes() {
  const chunks = [];
  const res = new Writable({ write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
  res.statusCode = 200;
  res.headers = {};
  res.body = undefined;
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (d) => { res.body = d; res.headersSent = true; return res; };
  res.send = (d) => { res.body = d; res.headersSent = true; return res; };
  res.streamed = () => Buffer.concat(chunks).toString('utf8');
  return res;
}
const req = ({ method = 'GET', query = {}, body = {}, headers = {} } = {}) => ({ method, query, body, headers, socket: { remoteAddress: '127.0.0.1' } });

beforeEach(() => {
  state.staff = MANAGER;
  state.tables = {};
  state.objects = {};
  state.removed = [];
  state.removeError = null;
  state.queries = [];
});

describe('readAllPages', () => {
  const source = (n) => Array.from({ length: n }, (_, i) => ({ id: uuid(i + 1), v: i }));
  const build = (rows) => () => {
    state.tables.src = rows;
    return fakeQuery('src');
  };

  it('reads 2,500 rows in three pages of 1,000 by key, with no duplicate and nothing missed', async () => {
    const rows = source(2500);
    const out = await readAllPages(build(rows));
    expect(READ_PAGE_SIZE).toBe(1000);
    expect(out.pages).toBe(3);
    expect(out.truncated).toBe(false);
    expect(out.rows).toHaveLength(2500);
    expect(new Set(out.rows.map((r) => r.id)).size).toBe(2500);
    const pageQueries = state.queries.filter((q) => q.table === 'src');
    expect(pageQueries.map((q) => q.limit)).toEqual([1000, 1000, 1000]);
    expect(pageQueries[0].filters.some(([op]) => op === 'gt')).toBe(false);
    expect(pageQueries[1].filters).toContainEqual(['gt', 'id', uuid(1000)]);
    expect(pageQueries[2].filters).toContainEqual(['gt', 'id', uuid(2000)]);
  });

  it('a source of exactly the ceiling is complete; one row more is truncated at the ceiling', async () => {
    const exact = await readAllPages(build(source(30)), { pageSize: 10, maxRows: 30 });
    expect(exact.truncated).toBe(false);
    expect(exact.rows).toHaveLength(30);
    const over = await readAllPages(build(source(31)), { pageSize: 10, maxRows: 30 });
    expect(over.truncated).toBe(true);
    expect(over.rows).toHaveLength(30);
  });

  it('a failed page fails the read instead of returning part of it', async () => {
    let calls = 0;
    const failing = () => ({
      gt() { return this; },
      order() { return this; },
      limit() {
        calls += 1;
        return Promise.resolve(calls === 1
          ? { data: Array.from({ length: 2 }, (_, i) => ({ id: uuid(i + 1) })), error: null }
          : { data: null, error: new Error('page 2 timed out') });
      },
    });
    await expect(readAllPages(failing, { pageSize: 2 })).rejects.toThrow('page 2 timed out');
  });

  it('sortRows puts nulls first ascending and last descending', () => {
    const rows = [{ a: 2 }, { a: null }, { a: 1 }];
    expect(sortRows([...rows], [['a', 'asc']]).map((r) => r.a)).toEqual([null, 1, 2]);
    expect(sortRows([...rows], [['a', 'desc']]).map((r) => r.a)).toEqual([2, 1, null]);
  });
});

describe('export object paths', () => {
  it('builds <venue_id>/<job_id>.<ext> and refuses anything that could leave the venue folder', () => {
    expect(storage.EXPORT_BUCKET).toBe('commander-exports');
    expect(storage.exportObjectPath(42, uuid(7), 'csv')).toBe(`42/${uuid(7)}.csv`);
    expect(storage.exportObjectPath('42', uuid(7).toUpperCase(), 'JSON')).toBe(`42/${uuid(7)}.json`);
    expect(() => storage.exportObjectPath(42, '../43/x', 'csv')).toThrow();
    expect(() => storage.exportObjectPath(0, uuid(7), 'csv')).toThrow();
    expect(() => storage.exportObjectPath('42/../43', uuid(7), 'csv')).toThrow();
    expect(storage.isExportObjectPathForVenue(`42/${uuid(7)}.csv`, 42)).toBe(true);
    expect(storage.isExportObjectPathForVenue(`43/${uuid(7)}.csv`, 42)).toBe(false);
    expect(storage.isExportObjectPathForVenue(`42/../43/${uuid(7)}.csv`, 42)).toBe(false);
    expect(storage.isExportObjectPathForVenue(`42/${uuid(7)}.exe`, 42)).toBe(false);
  });
});

describe('POST /api/exports writes the file to private Storage', () => {
  it('pages a 2,345-row source, stores the CSV at <venue>/<job>.csv and leaves file_url null', async () => {
    state.tables.commander_cash_transactions = Array.from({ length: 2345 }, (_, i) => ({
      id: uuid(i + 1), venue_id: VENUE, amount: i, created_at: `2026-12-01T${String(10 + (i % 10)).padStart(2, '0')}:00:00Z`,
    }));
    let n = 100;
    // The insert in this fake keeps the id the route did not send; give the job one.
    state.tables.commander_export_jobs = [];
    const insertHook = state.tables.commander_export_jobs;
    const push = insertHook.push.bind(insertHook);
    insertHook.push = (row) => push({ id: uuid(n++), ...row });

    const res = mockRes();
    await exportsRoute(req({ method: 'POST', body: { venue_id: VENUE, export_type: 'cashier_ledger', format: 'csv' } }), res);
    expect(res.statusCode).toBe(201);
    const job = state.tables.commander_export_jobs[0];
    expect(job.status).toBe('completed');
    expect(job.row_count).toBe(2345);
    expect(job.row_limit_reached).toBe(false);
    expect(job.file_url).toBeNull();
    expect(job.storage_path).toBe(`${VENUE}/${job.id}.csv`);
    const stored = state.objects[`commander-exports/${job.storage_path}`];
    expect(stored.contentType).toBe('text/csv; charset=utf-8');
    expect(stored.body.toString('utf8').split('\n')).toHaveLength(2346);
    const pages = state.queries.filter((q) => q.table === 'commander_cash_transactions');
    expect(pages.map((q) => q.limit)).toEqual([1000, 1000, 1000]);
    expect(res.body.export).not.toHaveProperty('file_url');
    expect(res.body.export).not.toHaveProperty('storage_path');
  });

  it('a failed upload fails the job with a reason, never a job that claims a file', async () => {
    state.tables.commander_promotions = [{ id: uuid(1), venue_id: VENUE, created_at: '2026-12-01T00:00:00Z' }];
    state.tables.commander_export_jobs = [];
    const jobs = state.tables.commander_export_jobs;
    const push = jobs.push.bind(jobs);
    jobs.push = (row) => push({ id: uuid(500), ...row });
    state.objects[`commander-exports/${VENUE}/${uuid(500)}.csv`] = { body: Buffer.from('old') };

    const res = mockRes();
    await exportsRoute(req({ method: 'POST', body: { venue_id: VENUE, export_type: 'promotions', format: 'csv' } }), res);
    expect(res.statusCode).toBe(500);
    expect(jobs[0].status).toBe('failed');
    expect(jobs[0].error_message).toMatch(/Export File Could Not Be Stored/);
    expect(jobs[0].storage_path ?? null).toBeNull();
  });
});

describe('GET /api/exports/[id]/download', () => {
  const stored = (over = {}) => ({
    id: uuid(9), venue_id: VENUE, export_type: 'cashier_ledger', format: 'csv', status: 'completed',
    file_url: null, storage_path: `${VENUE}/${uuid(9)}.csv`, storage_purged_at: null, row_count: 1,
    expires_at: new Date(Date.now() + 86400000).toISOString(), created_at: '2026-12-01T15:00:00Z', ...over,
  });

  it('streams a stored file to a manager of the same room', async () => {
    state.tables.commander_export_jobs = [stored()];
    state.objects[`commander-exports/${VENUE}/${uuid(9)}.csv`] = { body: Buffer.from('id,amount\n1,500'), contentType: 'text/csv' };
    const res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['content-length']).toBe(15);
    expect(res.streamed()).toBe('id,amount\n1,500');
  });

  it('refuses another room, no session, an expired job and a purged one', async () => {
    state.tables.commander_export_jobs = [stored({ venue_id: 43, storage_path: `43/${uuid(9)}.csv` })];
    let res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(403);

    state.staff = null;
    res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(401);
    state.staff = MANAGER;

    state.tables.commander_export_jobs = [stored({ expires_at: new Date(Date.now() - 1000).toISOString() })];
    res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(410);

    state.tables.commander_export_jobs = [stored({ storage_purged_at: new Date().toISOString() })];
    res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(410);
  });

  it('refuses a stored path outside the job room and answers a missing object with an error', async () => {
    state.tables.commander_export_jobs = [stored({ storage_path: `43/${uuid(9)}.csv` })];
    state.objects[`commander-exports/43/${uuid(9)}.csv`] = { body: Buffer.from('other room') };
    let res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(409);
    expect(res.streamed()).toBe('');

    state.tables.commander_export_jobs = [stored()];
    res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(500);
  });

  it('a job made before the move still downloads from file_url; an empty export is an empty file', async () => {
    state.tables.commander_export_jobs = [stored({ storage_path: null, file_url: `data:text/csv;base64,${Buffer.from('a,b').toString('base64')}` })];
    let res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.toString('utf8')).toBe('a,b');

    state.tables.commander_export_jobs = [stored({ storage_path: null, file_url: null, row_count: 0 })];
    res = mockRes();
    await downloadRoute(req({ query: { id: uuid(9) } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.length).toBe(0);
  });
});

describe('expired file purge', () => {
  const past = new Date(Date.now() - 3600000).toISOString();
  const future = new Date(Date.now() + 3600000).toISOString();
  const seed = () => {
    state.tables.commander_export_jobs = [
      { id: uuid(1), venue_id: 42, storage_path: `42/${uuid(1)}.csv`, storage_purged_at: null, expires_at: past },
      { id: uuid(2), venue_id: 43, storage_path: `43/${uuid(2)}.json`, storage_purged_at: null, expires_at: past },
      { id: uuid(3), venue_id: 42, storage_path: `42/${uuid(3)}.csv`, storage_purged_at: null, expires_at: future },
      { id: uuid(4), venue_id: 42, storage_path: null, file_url: 'data:text/csv;base64,YQ==', expires_at: past },
      { id: uuid(5), venue_id: 42, storage_path: `42/${uuid(5)}.csv`, storage_purged_at: past, expires_at: past },
    ];
    for (const j of state.tables.commander_export_jobs) if (j.storage_path) state.objects[`commander-exports/${j.storage_path}`] = { body: Buffer.from('x') };
  };
  const call = async ({ ticket, payload = '' } = {}) => {
    const res = mockRes();
    await purgeRoute(req({ method: 'POST', body: { payload }, headers: ticket ? { 'x-relay-ticket': ticket } : {} }), res);
    return res;
  };

  it('refuses a call with no ticket, a bad ticket and a ticket minted for another relay', async () => {
    seed();
    expect((await call()).statusCode).toBe(401);
    expect((await call({ ticket: 'r1.1.' + 'a'.repeat(64) })).statusCode).toBe(401);
    const other = mintRelayTicket(process.env.SUPABASE_JWT_SECRET, 'commander-weekly-owner-report', '');
    expect((await call({ ticket: other })).statusCode).toBe(401);
    expect(state.removed).toEqual([]);
    const log = state.tables.cron_execution_log || [];
    expect(log).toHaveLength(2);
    expect(log.every((r) => r.job_name === '/commander/internal/purge-expired-export-files' && r.status === 'error')).toBe(true);
    expect((await call({ ticket: mintRelayTicket('wrong-secret', purgeRouteModule.RELAY_PURPOSE_EXPORT_PURGE, '') })).statusCode).toBe(401);
  });

  it('a valid ticket removes only expired, unpurged objects, stamps them and records the run', async () => {
    seed();
    const res = await call({ ticket: mintRelayTicket(process.env.SUPABASE_JWT_SECRET, purgeRouteModule.RELAY_PURPOSE_EXPORT_PURGE, '') });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, purged: 2, failed: 0 });
    expect(state.removed.sort()).toEqual([`commander-exports/42/${uuid(1)}.csv`, `commander-exports/43/${uuid(2)}.json`]);
    const jobs = Object.fromEntries(state.tables.commander_export_jobs.map((j) => [j.id, j]));
    expect(jobs[uuid(1)].storage_purged_at).toBeTruthy();
    expect(jobs[uuid(2)].storage_purged_at).toBeTruthy();
    expect(jobs[uuid(3)].storage_purged_at).toBeNull();
    expect(state.objects[`commander-exports/42/${uuid(3)}.csv`]).toBeTruthy();
    const [run] = state.tables.cron_execution_log;
    expect(run).toMatchObject({ job_name: '/commander/internal/purge-expired-export-files', status: 'success', result: { purged: 2, failed: 0 } });
  });

  it('a Storage failure leaves the jobs unstamped for the next run and records an error', async () => {
    seed();
    state.removeError = 'storage unavailable';
    const res = await call({ ticket: mintRelayTicket(process.env.SUPABASE_JWT_SECRET, purgeRouteModule.RELAY_PURPOSE_EXPORT_PURGE, '') });
    expect(res.statusCode).toBe(500);
    expect(state.tables.commander_export_jobs.filter((j) => j.storage_path && !j.storage_purged_at)).toHaveLength(3);
    expect(state.tables.cron_execution_log[0]).toMatchObject({ status: 'error', error: 'storage unavailable' });
  });

  it('the room-scoped purge after an export touches only that room', async () => {
    seed();
    const { createClient } = await import('../../src/lib/supabaseServerClient');
    const out = await storage.purgeExpiredExportObjects(createClient(), { venueId: 42 });
    expect(out.purged).toBe(1);
    expect(state.removed).toEqual([`commander-exports/42/${uuid(1)}.csv`]);
  });
});
