/**
 * Route audit 2026-12-10 (CMD-G):
 *  - POST /api/broadcasts/fill-table and POST /api/broadcasts/weekly-recap
 *    post to the room's public social page (fill-table also pushes to every
 *    subscribed player) with text the caller writes; any staff session could.
 *    They now need Send Notifications, as the Notifications page does.
 * Real handlers, real auth.js, in-memory database; the social publisher and
 * push sender are replaced so the test sees whether they were called.
 * Pre-fix run: CMDG_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg, routePath } from './helpers/cmdgHarness';

const posted = [];
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock(process.env.CMDG_PRE ? `${process.env.CMDG_PRE}/src/lib/commander/socialAutoPost` : '../../src/lib/commander/socialAutoPost', () => ({
  publishVenueSocialEvent: vi.fn(async (_s, e) => { posted.push(e); return { published: true }; }),
}));
vi.mock(process.env.CMDG_PRE ? `${process.env.CMDG_PRE}/src/lib/commander/webPushSender` : '../../src/lib/commander/webPushSender', () => ({
  sendWebPushToVenue: vi.fn(async () => ({ sent: 0 })),
}));

const { default: fillTable } = await import(routePath('pages/api/broadcasts/fill-table.js'));
const { default: weeklyRecap } = await import(routePath('pages/api/broadcasts/weekly-recap.js'));

const S = {
  dealer: staffRow('dealer-a', 12, 'dealer'),
  cashier: staffRow('cash-a', 12, 'cashier'),
  security: staffRow('sec-a', 12, 'security'),
  brush: staffRow('brush-a', 12, 'brush'),
  floor: staffRow('floor-a', 12, 'floor'),
  dual: staffRow('dual-a', 12, 'dualrate'),
  manager: staffRow('mgr-a', 12, 'manager'),
};

beforeEach(() => {
  posted.length = 0;
  resetCmdg({
    commander_staff: Object.values(S),
    poker_venues: [{ id: 12, name: 'Room 12', slug: 'room-12' }],
    commander_self_exclusions: [],
    commander_members: [],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_audit_logs: [],
  });
});

const blast = async (row) => call(fillTable, { method: 'POST', headers: await staffHeader(row), body: { venue_id: 12, game_type: 'nlhe', stakes: '1/3', players_needed: 2, note: 'Free Money At Table 9' } });

describe('POST /api/broadcasts/fill-table needs Send Notifications', () => {
  for (const who of ['dealer', 'cashier', 'security', 'brush']) {
    it(`restricted: a ${who} session cannot post to the room's public page`, async () => {
      const res = await blast(S[who]);
      expect(res.statusCode).toBe(403);
      expect(posted).toEqual([]);
    });
  }
  for (const who of ['floor', 'manager']) {
    it(`allowed: a ${who} session posts`, async () => {
      const res = await blast(S[who]);
      expect(res.statusCode).toBe(200);
      expect(posted).toHaveLength(1);
    });
  }
});

describe('POST /api/broadcasts/weekly-recap needs Send Notifications', () => {
  for (const who of ['dealer', 'cashier', 'security']) {
    it(`restricted: a ${who} session cannot publish the weekly recap`, async () => {
      const res = await call(weeklyRecap, { method: 'POST', headers: await staffHeader(S[who]), body: { venue_id: 12 } });
      expect(res.statusCode).toBe(403);
      expect(posted).toEqual([]);
    });
  }
});
