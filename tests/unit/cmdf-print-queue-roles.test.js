/**
 * Route audit 2026-12-10 (CMD-F), /api/print-jobs and /api/print-jobs/[id]:
 * any staff session could queue receipts of any type with any content and
 * read every queued payload (payout receipts carry names and amounts). The
 * queue is read and worked by the Print Station page (owner, manager, dual
 * rate, floor, brush); receipts are queued by the Tournament Director pages
 * (owner, manager, dual rate, floor) and, for payouts only, by the cage from
 * TD Results. Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDF_PRE=1 (see helpers/cmdfHarness.js).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { routePath } from './helpers/cmdfHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: queue } = await import(routePath('../../pages/api/print-jobs/index.js'));
const { default: job } = await import(routePath('../../pages/api/print-jobs/[id].js'));

const S = {
  dealer: staffRow('dealer-a', 12, 'dealer'),
  security: staffRow('sec-a', 12, 'security'),
  cashier: staffRow('cashier-a', 12, 'cashier'),
  brush: staffRow('brush-a', 12, 'brush'),
  floor: staffRow('floor-a', 12, 'floor'),
  dual: staffRow('dual-a', 12, 'dualrate'),
  manager: staffRow('mgr-a', 12, 'manager'),
  owner: staffRow('owner-a', 12, 'owner'),
};
const PAYOUT = { id: 'pj-1', venue_id: 12, tournament_id: null, job_type: 'payout', status: 'queued', title: 'Payouts', payload: { receipts: [{ player: 'Ada Lovelace', amount: 4200 }] }, receipt_count: 1, table_number: null, created_at: '2026-12-10T10:00:00Z' };

beforeEach(() => {
  resetWithExtras({ commander_staff: Object.values(S), commander_print_jobs: [{ ...PAYOUT }] });
});

const jobs = () => harness.db.tables.commander_print_jobs;
const list = async (row, query = {}) => call(queue, { method: 'GET', query, headers: await staffHeader(row) });
const create = async (row, job_type) => call(queue, { method: 'POST', headers: await staffHeader(row), body: { job_type, receipts: [{ line: 'Pay To Bearer 9,999' }], title: 'Slip', source: 'test' } });
const read = async (row) => call(job, { method: 'GET', query: { id: 'pj-1' }, headers: await staffHeader(row) });
const act = async (row, action) => call(job, { method: 'POST', query: { id: 'pj-1' }, headers: await staffHeader(row), body: { action } });

describe('the print queue answers the Print Station roles', () => {
  for (const who of ['dealer', 'security', 'cashier']) {
    it(`restricted: a ${who} session cannot read the queue or a job's receipts`, async () => {
      const all = await list(S[who]);
      expect(all.statusCode).toBe(403);
      expect(JSON.stringify(all.body)).not.toContain('Lovelace');
      const one = await read(S[who]);
      expect(one.statusCode).toBe(403);
      expect(JSON.stringify(one.body)).not.toContain('Lovelace');
    });

    it(`restricted: a ${who} session cannot void, claim or reprint a job`, async () => {
      for (const action of ['void', 'claim', 'reprint', 'printed', 'requeue']) {
        expect((await act(S[who], action)).statusCode).toBe(403);
      }
      expect(jobs()).toHaveLength(1);
      expect(jobs()[0].status).toBe('queued');
    });
  }

  for (const who of ['brush', 'floor', 'dual', 'manager', 'owner']) {
    it(`allowed: a ${who} session works the queue as the Print Station does`, async () => {
      const all = await list(S[who], { status: 'queued', limit: '100' });
      expect(all.statusCode).toBe(200);
      expect(all.body.data.jobs).toHaveLength(1);
      expect((await read(S[who])).body.data.job.payload.receipts[0].player).toBe('Ada Lovelace');
      expect((await act(S[who], 'claim')).statusCode).toBe(200);
      const printed = await call(job, {
        method: 'POST', query: { id: 'pj-1' }, headers: await staffHeader(S[who]),
        body: { action: 'printed', claimed_at: jobs()[0].claimed_at },
      });
      expect(printed.statusCode).toBe(200);
      expect((await act(S[who], 'reprint')).statusCode).toBe(201);
    });
  }
});

describe('queueing receipts answers the pages that queue them', () => {
  for (const who of ['dealer', 'security', 'brush']) {
    it(`restricted: a ${who} session cannot queue a payout receipt`, async () => {
      const res = await create(S[who], 'payout');
      expect(res.statusCode).toBe(403);
      expect(jobs()).toHaveLength(1);
    });
  }

  for (const type of ['buyin', 'addon', 'seat_change', 'table_break', 'chip_race', 'custom']) {
    it(`restricted: the cage cannot queue a ${type} receipt`, async () => {
      const res = await create(S.cashier, type);
      expect(res.statusCode).toBe(403);
      expect(jobs()).toHaveLength(1);
    });
  }

  it('allowed: the cage sends a rebuy receipt to the room printer when its own did not take it', async () => {
    expect((await create(S.cashier, 'rebuy')).statusCode).toBe(201);
    expect((await create(S.dealer, 'rebuy')).statusCode).toBe(403);
  });

  it('allowed: the cage queues payout receipts from TD Results', async () => {
    const res = await create(S.cashier, 'payout');
    expect(res.statusCode).toBe(201);
    expect(jobs()).toHaveLength(2);
  });

  for (const who of ['floor', 'dual', 'manager', 'owner']) {
    it(`allowed: a ${who} session queues every type the Tournament Director pages send`, async () => {
      for (const type of ['payout', 'chip_race', 'buyin', 'seat_change']) {
        expect((await create(S[who], type)).statusCode).toBe(201);
      }
      expect(jobs()).toHaveLength(5);
    });
  }

  it('unchanged: another room\'s job is still refused', async () => {
    const other = staffRow('mgr-b', 99, 'manager');
    harness.db.tables.commander_staff.push(other);
    expect((await read(other)).statusCode).toBe(403);
    expect((await act(other, 'void')).statusCode).toBe(403);
  });
});

it('keeps an uncertain batch on the original job and admits each missing copy only once across stations', async () => {
  harness.db.uniqueKeys = { commander_print_jobs: ['id'] };
  const run = async (row, action, args = {}) => call(job, {
    method: 'POST',
    query: { id: 'pj-1' },
    headers: await staffHeader(row),
    body: { action, claimed_at: jobs()[0].claimed_at, ...args },
  });
  const receipts = ['CUSTOMER COPY', 'DEALER COPY', 'CASINO COPY'].map((copyLabel) => ({
    receipt_kind: 'cashier_receipt', title: 'Official Receipt', copyLabel,
    lines: [{ label: 'Player', value: 'Ada Lovelace' }], total: '$42.00',
  }));
  jobs()[0].payload = { receipts };
  expect((await run(S.floor, 'claim')).statusCode).toBe(200);
  expect((await run(S.floor, 'review', {
    copy_count: 3, sent: 1, uncertain: true, role: 'tournament',
    copies: receipts.map((receipt) => ({ ...receipt, total: '$9000.00' })),
  })).statusCode).toBe(200);
  expect(jobs()[0].status).toBe('printing');
  expect(jobs()[0].payload.receipts).toEqual(receipts);
  expect(jobs()[0].payload.print_delivery_review.role).toBe('cage');
  expect((await run(S.manager, 'void')).statusCode).toBe(409);
  expect((await run(S.manager, 'requeue')).statusCode).toBe(409);
  expect((await run(S.manager, 'reprint')).statusCode).toBe(409);
  expect((await run(S.manager, 'recover_copy', { copy_index: 0, confirmed_missing: true })).statusCode).toBe(409);
  expect((await run(S.manager, 'recover_copy', { copy_index: 1 })).statusCode).toBe(409);
  const other = staffRow('mgr-b', 99, 'manager');
  harness.db.tables.commander_staff.push(other);
  expect((await run(other, 'recover_copy', { copy_index: 2 })).statusCode).toBe(403);
  const first = await run(S.manager, 'recover_copy', { copy_index: 2 });
  const repeat = await run(S.floor, 'recover_copy', { copy_index: 2 });
  expect(first.statusCode).toBe(200);
  expect(repeat.body.data.job.id).toBe(first.body.data.job.id);
  expect(jobs()).toHaveLength(2);
  expect(first.body.data.job.payload.receipts).toMatchObject([{ copyLabel: 'CASINO COPY', total: '$42.00' }]);
  expect((await read(S.owner)).body.data.job.recovery_jobs).toMatchObject([{ index: 2, status: 'queued' }]);
  expect((await run(S.manager, 'printed')).statusCode).toBe(409);
  const found = await run(S.manager, 'recover_copy', { copy_index: 1, copy_found: true });
  expect(found.statusCode).toBe(200);
  expect(found.body.data.job).toMatchObject({ status: 'printed', payload: { copy_found: true } });
  const retryFound = await run(S.floor, 'recover_copy', { copy_index: 1, confirmed_missing: true });
  expect(retryFound.body.data.job.id).toBe(found.body.data.job.id);
  expect(jobs()).toHaveLength(3);
  const voidChild = await call(job, {
    method: 'POST', query: { id: first.body.data.job.id }, body: { action: 'void' },
    headers: await staffHeader(S.floor),
  });
  expect(voidChild.statusCode).toBe(409);
  const markChild = await call(job, {
    method: 'POST', query: { id: first.body.data.job.id }, body: { action: 'printed' },
    headers: await staffHeader(S.floor),
  });
  expect(markChild.statusCode).toBe(200);
  expect((await run(S.manager, 'printed')).statusCode).toBe(200);
});

it('blocks full reprint of a claimed job before a review snapshot is saved', async () => {
  expect((await act(S.floor, 'claim')).statusCode).toBe(200);
  expect((await act(S.manager, 'reprint')).statusCode).toBe(409);
  expect((await act(S.manager, 'requeue')).statusCode).toBe(409);
  const review = await call(job, {
    method: 'POST',
    query: { id: 'pj-1' },
    headers: await staffHeader(S.floor),
    body: { action: 'review', claimed_at: jobs()[0].claimed_at, copy_count: 99, copies: [{ missing: 'required fields' }], sent: 0, uncertain: true },
  });
  expect(review.statusCode).toBe(200);
  expect(jobs()[0].error).toContain('Needs Review');
  expect((await act(S.manager, 'reprint')).statusCode).toBe(409);
  expect(jobs()).toHaveLength(1);
});

it('restores an expired print claim with every copy marked unknown and keeps the current claim authoritative', async () => {
  const expired = new Date(Date.now() - 6 * 60 * 1000).toISOString();
  const original = jobs()[0];
  Object.assign(original, { status: 'printing', claimed_at: expired, error: null });
  original.payload = {
    receipts: ['CUSTOMER COPY', 'DEALER COPY'].map((copyLabel) => ({
      receipt_kind: 'cashier_receipt', title: 'Cash Out', copyLabel, lines: [], total: '$42.00',
    })),
  };
  harness.db.tables.poker_venues = [{ id: original.venue_id, name: 'Fixture Poker Club' }];
  harness.db.tables.commander_venue_settings = [{ venue_id: original.venue_id, club_logo_url: 'https://example.com/logo.png' }];
  const run = async (action, extra = {}) => call(job, {
    method: 'POST', query: { id: 'pj-1' }, headers: await staffHeader(S.manager),
    body: { action, claimed_at: expired, ...extra },
  });
  const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
  expect((await run('printed', { claimed_at: old })).statusCode).toBe(409);
  expect((await run('requeue', { no_copies_sent: true })).statusCode).toBe(409);
  const response = await run('review', { claim_expired: true });
  expect(response.statusCode).toBe(200);
  expect(response.body.data.job.payload.print_delivery_review.copies).toMatchObject(
    ['CUSTOMER COPY', 'DEALER COPY'].map((copyLabel) => ({
      state: 'unknown', receipt: {
        copyLabel, venueName: 'Fixture Poker Club', venueLogoUrl: 'https://example.com/logo.png', total: '$42.00',
      },
    })),
  );
  expect((await run('printed')).statusCode).toBe(409);
});

it('refuses late acknowledgements from a claimed attempt after the row returns to queued', async () => {
  const old = new Date(Date.now() - 60_000).toISOString();
  const run = async (action) => call(job, {
    method: 'POST', query: { id: 'pj-1' }, headers: await staffHeader(S.manager),
    body: { action, claimed_at: old, no_copies_sent: true },
  });
  expect((await run('printed')).statusCode).toBe(409);
  expect((await run('requeue')).statusCode).toBe(409);
  expect(jobs()[0].status).toBe('queued');
});
