/**
 * Route audit 2026-12-10 (CMD-H): POST, PATCH and DELETE /api/announcements
 * answered any staff session. Announcements run on the room's TVs, the dealer
 * ticker and the staff banner; the pages that write them are open to owner,
 * manager, admin, dual rate, floor and brush.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: announcements } = await import(routePath('pages/api/announcements.js'));
const S = { dealer: staffRow('d', 12, 'dealer'), cashier: staffRow('c', 12, 'cashier'), security: staffRow('s', 12, 'security'), brush: staffRow('b', 12, 'brush'), floor: staffRow('f', 12, 'floor') };

beforeEach(() => {
  resetCmdh({ commander_staff: Object.values(S), commander_club_announcements: [{ id: 'a-1', venue_id: 12, message: 'Welcome', priority: 'normal' }] });
});

describe('/api/announcements writes need a Displays or Notifications role', () => {
  for (const who of ['dealer', 'cashier', 'security']) {
    it(`restricted: a ${who} session cannot post to the room's TVs`, async () => {
      const res = await call(announcements, { method: 'POST', headers: await staffHeader(S[who]), body: { message: 'Free Chips At The Cage' } });
      expect(res.statusCode).toBe(403);
      expect(harness.db.tables.commander_club_announcements).toHaveLength(1);
    });
    it(`restricted: a ${who} session cannot delete an announcement`, async () => {
      const res = await call(announcements, { method: 'DELETE', query: { id: 'a-1' }, headers: await staffHeader(S[who]) });
      expect(res.statusCode).toBe(403);
      expect(harness.db.tables.commander_club_announcements).toHaveLength(1);
    });
  }
  for (const who of ['brush', 'floor']) {
    it(`allowed: a ${who} session posts`, async () => {
      const res = await call(announcements, { method: 'POST', headers: await staffHeader(S[who]), body: { message: 'Big Game Tonight' } });
      expect(res.statusCode).toBe(200);
    });
  }
  it('allowed: any staff session still reads them (ticker, banner)', async () => {
    const res = await call(announcements, { method: 'GET', headers: await staffHeader(S.dealer) });
    expect(res.statusCode).toBe(200);
  });
});
