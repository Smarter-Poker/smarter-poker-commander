/**
 * The Regulatory Audit Pack reports the chain stored when each audit row was
 * written, and the database's own verdict on it (2026-12-11). It used to build
 * a chain at export time over whatever it read. Real route, schema-checked
 * in-memory database; the verification function is answered per test.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createSchemaAwareSupabaseMock } from '../helpers/schemaAwareSupabaseMock.js';

const boundary = vi.hoisted(() => ({ client: null }));
// The route keeps one client for its lifetime; this forwards to each test's database.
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

const { default: handler } = await import('../../pages/api/reports/regulatory-audit-pack.js');

const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
const H3 = 'c'.repeat(64);
const row = (seq, prev, hash, at) => ({
  id: `00000000-0000-4000-8000-00000000000${seq}`, venue_id: 7, chain_seq: seq, prev_hash: prev, entry_hash: hash,
  action: 'cash_out', action_category: 'cashier', actor_name: 'Dana', actor_type: 'staff', status: 'success',
  changes: { amount: 100 * seq }, metadata: {}, created_at: at,
});

let verify;
function build(auditRows) {
  boundary.client = createSchemaAwareSupabaseMock({
    fixtures: {
      poker_venues: [{ id: 7, name: 'Club JAQK QA', timezone: 'America/Chicago' }],
      commander_audit_logs: auditRows,
      commander_tax_events: [],
      commander_cash_transactions: [],
    },
    rpcHandlers: { commander_verify_audit_chain: (params) => { verify.calls.push(params); return verify.answer; } },
  });
}

function call(query) {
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

beforeEach(() => {
  verify = { calls: [], answer: { data: [{ valid: true, checked: 3, head_seq: 3, head_hash: H3, broken_seq: null, broken_id: null, reason: null }], error: null } };
  build([
    row(2, H1, H2, '2026-12-02T15:00:00Z'),
    row(3, H2, H3, '2026-12-03T15:00:00Z'),
  ]);
});

describe('regulatory audit pack', () => {
  it('exports each row with its stored link and the verified head', async () => {
    const res = await call({});
    expect(res.statusCode).toBe(200);
    const pack = res.body.data;
    expect(verify.calls).toEqual([{ p_venue_id: '7' }]);
    expect(pack.chain_source).toBe('stored-at-write');
    expect(pack.chain_valid).toBe(true);
    expect(pack.chain_head_hash).toBe(H3);
    expect(pack.chain_checked_count).toBe(3);
    expect(pack.chain_window).toEqual({ first_sequence: 2, last_sequence: 3, anchor_hash: H1, sealed_history_rows: 0, venue_sealed_history_rows: 0 });
    expect(pack.audit_chain.map((e) => [e.chain_seq, e.previous_hash, e.entry_hash])).toEqual([[2, H1, H2], [3, H2, H3]]);
    expect(pack.chain_break).toBeNull();
    expect(res.headers['x-audit-chain-head']).toBe(H3);
    expect(res.headers['x-audit-chain-valid']).toBe('true');
    expect(pack.pack_checksum_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('names the broken link the database found, in JSON and CSV', async () => {
    verify.answer = { data: [{ valid: false, checked: 2, head_seq: 1, head_hash: H1, broken_seq: 2,
      broken_id: '00000000-0000-4000-8000-000000000002', reason: 'A Row Was Changed After It Was Written' }], error: null };
    const json = await call({});
    expect(json.body.data.chain_valid).toBe(false);
    expect(json.body.data.chain_break).toEqual({
      sequence: 2, audit_log_id: '00000000-0000-4000-8000-000000000002', reason: 'A Row Was Changed After It Was Written',
    });
    expect(json.headers['x-audit-chain-break']).toBe('Link 2: A Row Was Changed After It Was Written');
    const csv = await call({ format: 'csv' });
    expect(csv.body).toContain('# Audit Chain Integrity Verified: FALSE');
    expect(csv.body).toContain('# Audit Chain Break: Link 2 (00000000-0000-4000-8000-000000000002): A Row Was Changed After It Was Written');
    expect(csv.body).toContain(`# Audit Chain Links In This Window: 2 To 3 (Anchor ${H1})`);
  });

  it('refuses the pack when the chain cannot be checked', async () => {
    verify.answer = { data: null, error: { message: 'function unavailable' } };
    const res = await call({});
    expect(res.statusCode).toBe(503);
    expect(res.body.success).toBe(false);
  });

  it('exports rows from before the chain as sealed history, valid only when the database says so', async () => {
    build([
      { ...row(9, null, null, '2026-12-01T15:00:00Z'), chain_seq: null, prev_hash: null, entry_hash: null },
      row(2, H1, H2, '2026-12-02T15:00:00Z'),
      row(3, H2, H3, '2026-12-03T15:00:00Z'),
    ]);
    verify.answer = { data: [{ valid: true, checked: 3, head_seq: 3, head_hash: H3, broken_seq: null, broken_id: null, reason: null, historical_rows: 40, historical_sealed: true }], error: null };
    const res = await call({});
    expect(res.statusCode).toBe(200);
    const pack = res.body.data;
    expect(pack.audit_chain.map((e) => e.chain_status)).toEqual(['sealed-history', 'linked', 'linked']);
    expect(pack.chain_window).toEqual({ first_sequence: 2, last_sequence: 3, anchor_hash: H1, sealed_history_rows: 1, venue_sealed_history_rows: 40 });
    verify.answer = { data: [{ valid: false, checked: 0, head_seq: null, head_hash: null, broken_seq: 1, broken_id: 'g', reason: 'History Before The Chain Was Changed', historical_rows: 40, historical_sealed: false }], error: null };
    const csv = await call({ format: 'csv' });
    expect(csv.body).toContain('# Audit Chain Integrity Verified: FALSE');
    expect(csv.body).toContain('History Before The Chain Was Changed');
    expect(csv.body).toContain('# Rows Written Before The Chain (Sealed By Link 1): 1');
  });
});
