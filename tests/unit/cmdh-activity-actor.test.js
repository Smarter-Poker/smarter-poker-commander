/**
 * Route audit 2026-12-10 (CMD-H): POST /api/activity took actor_id and
 * actor_name from the body, so any staff session could write an entry in the
 * room's activity log (read by managers) under another person's name. The
 * actor is now the signed session.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: activity } = await import(routePath('pages/api/activity.js'));
const DEALER = staffRow('dealer-a', 12, 'dealer');

beforeEach(() => { resetCmdh({ commander_staff: [DEALER, staffRow('mgr-a', 12, 'manager')], commander_activity_log: [] }); });

describe('POST /api/activity records the session as the actor', () => {
  it('restricted: a body naming the manager as actor is ignored', async () => {
    const res = await call(activity, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: { event_type: 'comp_issued', message: 'Approved A Comp', actor_id: 'mgr-a', actor_name: 'manager mgr-a' },
    });
    expect(res.statusCode).toBe(201);
    const row = harness.db.tables.commander_activity_log[0];
    expect(row.actor_id).toBe('dealer-a');
    expect(row.actor_name).toBe('dealer dealer-a');
  });
});
