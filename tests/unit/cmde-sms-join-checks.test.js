vi.mock('../../src/lib/commander/venuePush', () => ({ sendVenuePush: vi.fn(async () => {}) }));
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
import { Readable } from 'node:stream';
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

const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.PRELUDE_WEBHOOK_PUBLIC_KEY = pair.publicKey.export({ type: 'spki', format: 'pem' });
process.env.PRELUDE_API_KEY = 'unit-prelude-key';
process.env.PRELUDE_INBOUND_VENUE_MAP = JSON.stringify({ '+13125550000': 12 });
const { default: inbound } = await import(routePath('pages/api/webhooks/prelude/inbound.js'));

const HOST = 'commander.example.invalid';
const URL_PATH = '/api/commander/webhooks/twilio/inbound';
let db;

let sequence = 0;
async function text(from, body, { token } = {}) {
  const event = { id: 'evt_test', type: 'inbound.message.received', payload: {
    message_id: 'im_' + (++sequence), channel: 'sms', from, to: '+13125550000', content: { text: body } } };
  const raw = Buffer.from(JSON.stringify(event));
  const sig = crypto.sign('sha256', raw, { key: pair.privateKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_MAX_SIGN }).toString('base64url');
  const req = Readable.from([raw]); Object.assign(req, { method: 'POST', headers: { 'x-webhook-signature': token ? 'bad' : 'rsassa-pss-sha256=' + sig }, socket: {} });
  let replyText = '';
  vi.stubGlobal('fetch', vi.fn(async (_url, options) => { replyText = JSON.parse(options.body).text; return { ok: true, status: 200, json: async () => ({ id: 'msg_test' }) }; }));
  const res = mockRes(); await inbound(req, res); res.smsText = replyText; return res;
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
  db.rpcHandlers.commander_sms_join_waitlist = async p => {
    const max = db.tables.commander_venue_settings[0]?.max_waitlist_size;
    if (max > 0 && db.tables.commander_waitlist.filter(w => w.venue_id === p.p_venue && ['waiting', 'called'].includes(w.status)).length >= max) return { data: { joined: false, reason: 'full' }, error: null };
    const game = db.tables.commander_games.find(g => g.id === p.p_game && g.venue_id === p.p_venue);
    const result = await db.client.from('commander_waitlist').insert({ venue_id: p.p_venue, game_type: game.game_type,
      stakes: game.stakes, player_name: p.p_name, player_phone: p.p_phone, status: 'waiting', signup_method: 'phone', notes: '[SMS JOIN]' });
    return { data: { joined: !result.error }, error: result.error };
  };

};
beforeEach(() => { seed(); db.uniqueKeys = { commander_sms_inbound_receipts: ['message_id'] }; });

describe('POST /api/webhooks/twilio/inbound, JOIN', () => {
  for (const status of ['self_excluded', 'banned', 'suspended']) {
    it(`restricted: a ${status} member cannot join the waitlist by text`, async () => {
      seed({ members: [{ id: 'm-1', venue_id: 12, first_name: 'Ex', last_name: 'Cluded', phone: '(713) 555-0100', membership_status: status }] });
      const res = await text('+17135550100', 'JOIN 1/2 NLH');
      expect(res.statusCode).toBe(200);
      expect(joins()).toEqual([]);
      expect(res.smsText).toContain('See The Front Desk');
      expect(res.smsText).not.toMatch(/exclu|banned|suspend/i);
    });
  }

  it('restricted: a text cannot take the waitlist past the room\'s Max Waitlist Size', async () => {
    seed({ list: waiting(5), max: 5 });
    const res = await text('+17735550199', 'JOIN 1/2 NLH');
    expect(res.statusCode).toBe(200);
    expect(joins()).toEqual([]);
    expect(res.smsText).toContain('Waitlist Is Full');
  });

  it('allowed: a member in good standing still joins by text', async () => {
    seed({ members: [{ id: 'm-2', venue_id: 12, first_name: 'Good', last_name: 'Standing', phone: '713-555-0142', membership_status: 'active' }], list: waiting(2), max: 5 });
    const res = await text('+17135550142', 'JOIN 1/2 NLH');
    expect(res.statusCode).toBe(200);
    expect(joins()).toHaveLength(1);
    expect(joins()[0].payload.venue_id).toBe(12);
    expect(res.smsText).toContain('Joined The');
  });

  it('allowed: a number the room has never seen still joins when there is room', async () => {
    const res = await text('+17735550177', 'JOIN 1/2 NLH');
    expect(joins()).toHaveLength(1);
    expect(res.smsText).toContain('Joined The');
  });

  it('unchanged: a request with a bad signature is refused', async () => {
    const res = await text('+17735550177', 'JOIN 1/2 NLH', { token: 'wrong-token' });
    expect(res.statusCode).toBe(403);
    expect(joins()).toEqual([]);
  });
});
