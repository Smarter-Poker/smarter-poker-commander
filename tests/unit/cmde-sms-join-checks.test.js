/**
 * Route audit 2026-12-10 (CMD-E), POST /api/webhooks/twilio/inbound: a text
 * reading JOIN <game> put the sender straight onto the waitlist. A
 * self-excluded, banned or suspended member joined by texting, and the room's
 * Max Waitlist Size did not apply. The route now runs the two checks the
 * public join route runs, finding the member by the last ten digits of the
 * sending number.
 * Real handler with a real Twilio signature, in-memory database.
 * Pre-fix run: CMDE_PRE=<copy of the tree before this lane>
 */
import crypto from 'node:crypto';
import { mockRes } from './helpers/memoryDb';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetCmde, routePath, bearer } from './helpers/cmdeHarness';

process.env.TWILIO_AUTH_TOKEN = 'cmde-test-twilio-token';
const { default: inbound } = await import(routePath('pages/api/webhooks/twilio/inbound.js'));

const HOST = 'commander.example.invalid';
const URL_PATH = '/api/commander/webhooks/twilio/inbound';
let db;

function signed(params, token = process.env.TWILIO_AUTH_TOKEN) {
  const data = `https://${HOST}${URL_PATH}` + Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], '');
  return crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
}

async function text(from, body, { token } = {}) {
  const params = { From: from, Body: body, MessageSid: 'SM1' };
  const res = mockRes();
  await inbound({ method: 'POST', url: URL_PATH, body: params, query: {}, socket: { remoteAddress: '203.0.113.9' },
    headers: { host: HOST, 'x-forwarded-proto': 'https', 'x-twilio-signature': signed(params, token) } }, res);
  return res;
}

const waiting = (n) => Array.from({ length: n }, (_, i) => ({ id: `w-${i}`, venue_id: 12, player_name: `Player ${i}`, player_phone: `+1312555${String(1000 + i)}`, game_type: 'nlh', stakes: '1/2', status: 'waiting', created_at: '2026-12-10T00:00:00Z' }));
const joins = () => db.writes.filter((w) => w.table === 'commander_waitlist' && w.op === 'insert');

const seed = ({ members = [], list = [], max = null } = {}) => {
  db = resetCmde({
    commander_games: [{ id: 'g-1', venue_id: 12, game_type: 'nlh', stakes: '1/2', status: 'running' }],
    commander_members: members,
    commander_waitlist: list,
    commander_venue_settings: [{ venue_id: 12, max_waitlist_size: max, desk_customization: {} }],
    commander_self_exclusions: [],
  });
};
beforeEach(() => seed());

describe('POST /api/webhooks/twilio/inbound, JOIN', () => {
  for (const status of ['self_excluded', 'banned', 'suspended']) {
    it(`restricted: a ${status} member cannot join the waitlist by text`, async () => {
      seed({ members: [{ id: 'm-1', venue_id: 12, first_name: 'Ex', last_name: 'Cluded', phone: '(713) 555-0100', membership_status: status }] });
      const res = await text('+17135550100', 'JOIN 1/2 NLH');
      expect(res.statusCode).toBe(200);
      expect(joins()).toEqual([]);
      expect(String(res.body)).toContain('See The Front Desk');
      expect(String(res.body)).not.toMatch(/exclu|banned|suspend/i);
    });
  }

  it('restricted: a text cannot take the waitlist past the room\'s Max Waitlist Size', async () => {
    seed({ list: waiting(5), max: 5 });
    const res = await text('+17735550199', 'JOIN 1/2 NLH');
    expect(res.statusCode).toBe(200);
    expect(joins()).toEqual([]);
    expect(String(res.body)).toContain('Waitlist Is Full');
  });

  it('allowed: a member in good standing still joins by text', async () => {
    seed({ members: [{ id: 'm-2', venue_id: 12, first_name: 'Good', last_name: 'Standing', phone: '713-555-0142', membership_status: 'active' }], list: waiting(2), max: 5 });
    const res = await text('+17135550142', 'JOIN 1/2 NLH');
    expect(res.statusCode).toBe(200);
    expect(joins()).toHaveLength(1);
    expect(joins()[0].payload.venue_id).toBe(12);
    expect(String(res.body)).toContain('Joined The');
  });

  it('allowed: a number the room has never seen still joins when there is room', async () => {
    const res = await text('+17735550177', 'JOIN 1/2 NLH');
    expect(joins()).toHaveLength(1);
    expect(String(res.body)).toContain('Joined The');
  });

  it('unchanged: a request with a bad signature is refused', async () => {
    const res = await text('+17735550177', 'JOIN 1/2 NLH', { token: 'wrong-token' });
    expect(res.statusCode).toBe(403);
    expect(joins()).toEqual([]);
  });
});
