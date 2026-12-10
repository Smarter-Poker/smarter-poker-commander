import { expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
import handler from '../../pages/api/test-batches';

it('requires the owner, matching club and reviewed fingerprint before sending a retirement', async () => {
  const owner = staffRow('owner-a', 12, 'owner');
  const floor = staffRow('floor-a', 12, 'floor');
  harness.reset({ commander_staff: [owner, floor] });
  const body = {venue_id: 12, batch: 'test-week'};
  async function post(staff, fields) {
    return call(handler, {method:'POST', headers: await staffHeader(staff), body: {...body,...fields}});
  }
  expect((await post(floor,{})).statusCode).toBe(403);
  expect((await post(owner,{venue_id: 13})).statusCode).toBe(403);
  expect((await post(owner,{})).statusCode).toBe(400);
  expect(harness.db.rpcCalls.filter(c=>c.fn==='commander_test_batch_review')).toHaveLength(0);
  harness.db.rpcHandlers.commander_test_batch_review = () => ({data:{retired:true}});
  expect((await post(owner,{confirm:'a'.repeat(32)})).statusCode).toBe(200);
  expect(harness.db.rpcCalls.at(-1).args).toMatchObject({p_venue:12, p_operator:owner.id, p_confirm:'a'.repeat(32)});
});
