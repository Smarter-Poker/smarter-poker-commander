/**
 * One rule for changing a floor call (2026-12-23). PATCH /api/floor/requests
 * let any staff role resolve, cancel or reopen any call, over the head of the
 * operator who had claimed it. Both routes are driven through the same cases.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const requests = (await import('../../pages/api/floor/requests.js')).default;
const calls = (await import('../../pages/api/floor-calls.js')).default;

const FLOOR = staffRow('floor-1', 12, 'floor');
const OTHER = staffRow('floor-2', 12, 'floor');
const DEALER = staffRow('dealer-1', 12, 'dealer');
const MANAGER = staffRow('manager-1', 12, 'manager');
const FAR = staffRow('floor-9', 99, 'floor');

beforeEach(() => {
  harness.reset({
    commander_staff: [FLOOR, OTHER, DEALER, MANAGER, FAR],
    commander_floor_calls: [{
      id: 'call-1', venue_id: 12, table_number: 4, reason: 'chip_fill', description: '[CHIP_RUNNER]', priority: 'high',
      status: 'pending', responded_by: null, responded_at: null, resolution: null, created_at: '2026-12-23T10:00:00Z',
    }],
  });
});
const row = () => harness.db.tables.commander_floor_calls[0];

describe.each([['PATCH /floor/requests', requests, 'PATCH'], ['PUT /floor-calls', calls, 'PUT']])('%s', (_name, handler, method) => {
  const move = async (who, status, extra = {}) => call(handler, { method, headers: await staffHeader(who), body: { id: 'call-1', status, ...extra } });

  it('refuses a role with no floor dispatch access', async () => {
    for (const status of ['acknowledged', 'resolved', 'cancelled']) expect((await move(DEALER, status)).statusCode).toBe(403);
    expect(row().status).toBe('pending');
  });

  it('lets only the operator who claimed a call finish it', async () => {
    expect((await move(FLOOR, 'acknowledged')).statusCode).toBe(200);
    expect(row().responded_by).toBe('floor-1');
    expect((await move(OTHER, 'resolved')).statusCode).toBe(409);
    expect((await move(OTHER, 'cancelled')).statusCode).toBe(409);
    expect(row()).toMatchObject({ status: 'acknowledged', responded_by: 'floor-1' });
    expect((await move(FLOOR, 'resolved')).statusCode).toBe(200);
  });

  it('never reopens a finished call without its Undo token', async () => {
    await move(FLOOR, 'resolved');
    for (const status of ['pending', 'acknowledged', 'en_route', 'cancelled']) expect((await move(FLOOR, status)).statusCode).toBe(409);
    expect(row().status).toBe('resolved');
  });

  it('lets a manager release a claimed call', async () => {
    await move(FLOOR, 'en_route');
    expect((await move(MANAGER, 'pending')).statusCode).toBe(200);
    expect(row()).toMatchObject({ status: 'pending', responded_by: null, responded_at: null });
  });

  it('writes only over the row it read', async () => {
    const from = harness.db.client.from;
    let raced = false;
    harness.db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (p) => {
        // Another operator claims the call between our read and our write.
        if (name === 'commander_floor_calls' && !raced) { raced = true; Object.assign(row(), { status: 'acknowledged', responded_by: 'floor-2' }); }
        return update(p);
      };
      return b;
    };
    expect((await move(FLOOR, 'resolved')).statusCode).toBe(409);
    expect(row()).toMatchObject({ status: 'acknowledged', responded_by: 'floor-2' });
  });

  it('keeps another room out', async () => {
    expect((await move(FAR, 'resolved')).statusCode).toBe(403);
    expect(row().status).toBe('pending');
  });
});

it('the Undo token of the resolver still reopens the call', async () => {
  const headers = await staffHeader(FLOOR);
  const done = await call(calls, { method: 'PUT', headers, body: { id: 'call-1', status: 'resolved' } });
  const undone = await call(calls, { method: 'PUT', headers, body: { id: 'call-1', status: 'pending', undo_token: done.body.undo_token } });
  expect(undone.statusCode).toBe(200);
  expect(row()).toMatchObject({ status: 'pending', resolution: null });
});

it('neither route updates a floor call itself', () => {
  for (const file of ['pages/api/floor/requests.js', 'pages/api/floor-calls.js']) {
    expect(readFileSync(file, 'utf8')).not.toMatch(/from\('commander_floor_calls'\)\s*\.update\(/);
  }
});
