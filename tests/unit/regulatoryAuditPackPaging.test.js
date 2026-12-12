/**
 * The Regulatory Audit Pack reads every source in pages of 1,000 (2026-12-11,
 * round 3 lane 6). It used to ask for 5,000 rows in one request, which the
 * database API cut to 1,000, so a busy window came back short and unflagged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createSchemaAwareSupabaseMock } from '../helpers/schemaAwareSupabaseMock.js';

const boundary = vi.hoisted(() => ({ client: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({
  from: (...a) => boundary.client.from(...a),
  rpc: (...a) => boundary.client.rpc(...a),
}) }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'service-key' }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardManager: async () => ({ id: 'mgr', role: 'manager', venue_id: 7 }),
  guardStaff: async () => ({ id: 'mgr', role: 'manager', venue_id: 7 }),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: handler, AUDIT_PACK_ROW_LIMIT } = await import('../../pages/api/reports/regulatory-audit-pack.js');

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const pageLog = [];

/** A table that honours the keyset filter (gt on id), the id order and the limit, like PostgREST. */
function paged(rows, { failOnPage = null } = {}) {
  let page = 0;
  return (ctx) => {
    if (ctx.op && ctx.op !== 'select') return { data: ctx.payload ?? null, error: null };
    page += 1;
    if (failOnPage === page) return { data: null, error: { message: 'statement timeout' } };
    const after = ctx.filters.find((f) => f.op === 'gt' && f.col === 'id')?.val ?? null;
    const sorted = [...rows].sort((a, b) => a.id.localeCompare(b.id));
    const out = sorted.filter((r) => after === null || r.id > after).slice(0, ctx.limitCount ?? 1000);
    pageLog.push({ table: ctx.table, after, limit: ctx.limitCount, returned: out.length });
    return { data: out, error: null };
  };
}

function build({ audit = [], tax = [], cash = [], failAuditPage = null } = {}) {
  boundary.client = createSchemaAwareSupabaseMock({
    fixtures: {
      poker_venues: [{ id: 7, name: 'Club JAQK QA', timezone: 'America/Chicago' }],
      commander_audit_logs: paged(audit, { failOnPage: failAuditPage }),
      commander_tax_events: paged(tax),
      commander_cash_transactions: paged(cash),
    },
    rpcHandlers: {
      commander_verify_audit_chain: () => ({ data: [{ valid: true, checked: audit.length, head_seq: audit.length, head_hash: 'f'.repeat(64), historical_rows: 0 }], error: null }),
    },
  });
}

function call(query = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {}, body: null,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; resolve(this); return this; },
      send(b) { this.body = b; resolve(this); return this; },
    };
    handler({ method: 'GET', query: { venue_id: '7', startDate: '2026-12-01', endDate: '2026-12-10', ...query }, headers: {} }, res);
  });
}

beforeEach(() => { pageLog.length = 0; });

describe('Regulatory Audit Pack paged reads', () => {
  it('reads 2,500 audit rows and 1,200 cash rows in full, in pages of 1,000, and presents them in order', async () => {
    // Ids run against the chain order so the route has to sort.
    const audit = Array.from({ length: 2500 }, (_, i) => ({
      id: uuid(5000 - i), venue_id: 7, chain_seq: i + 1, prev_hash: 'a'.repeat(64), entry_hash: 'b'.repeat(64),
      action: 'cash_out', action_category: 'cashier', actor_name: 'Dana', actor_type: 'staff', status: 'success',
      changes: {}, metadata: {}, created_at: `2026-12-0${1 + (i % 9)}T12:00:00.000Z`,
    }));
    const cash = Array.from({ length: 1200 }, (_, i) => ({ id: uuid(i + 1), type: 'buy_in', amount: 100, created_at: `2026-12-02T${String(i % 24).padStart(2, '0')}:00:00.000Z` }));
    build({ audit, cash });
    const res = await call();
    expect(res.statusCode).toBe(200);
    const pack = res.body.data;
    expect(pack.summary.audit_log_count).toBe(2500);
    expect(pack.summary.cash_transaction_count).toBe(1200);
    expect(pack.summary.audit_logs_truncated).toBe(false);
    expect(pack.summary.cash_transactions_truncated).toBe(false);
    expect(pack.summary.row_limit_per_source).toBe(250000);
    expect(AUDIT_PACK_ROW_LIMIT).toBe(250000);
    expect(pack.audit_chain.map((r) => r.chain_seq)).toEqual(Array.from({ length: 2500 }, (_, i) => i + 1));
    expect(new Set(pack.cash_transactions.map((r) => r.id)).size).toBe(1200);
    const auditPages = pageLog.filter((p) => p.table === 'commander_audit_logs');
    expect(auditPages.map((p) => p.returned)).toEqual([1000, 1000, 500]);
    expect(auditPages.every((p) => p.limit === 1000)).toBe(true);
    expect(res.headers['x-audit-pack-truncated']).toBe('false');
  });

  it('a page that fails refuses the pack instead of issuing part of it', async () => {
    const audit = Array.from({ length: 1500 }, (_, i) => ({ id: uuid(i + 1), venue_id: 7, chain_seq: i + 1, created_at: '2026-12-02T12:00:00.000Z' }));
    build({ audit, failAuditPage: 2 });
    const res = await call();
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Database Error' });
  });

  it('the CSV states the per-source ceiling it marks incomplete', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../pages/api/reports/regulatory-audit-pack.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/\.limit\(5000\)/);
    expect(src).toMatch(/Passed The \$\{AUDIT_PACK_ROW_LIMIT\}-Row Limit/);
  });
});
