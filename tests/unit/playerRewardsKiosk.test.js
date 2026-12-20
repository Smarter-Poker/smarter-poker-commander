/**
 * Phase 4 (2026-12-14): player points activity, kiosk ladder cache, kiosk
 * perk vouchers and the player EN/ES dictionary.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

process.env.COMMANDER_STAFF_SESSION_SECRET = process.env.COMMANDER_STAFF_SESSION_SECRET || 'p4b-test-staff-session-secret';

const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const MEMBER = { id: '40000000-0000-4000-8000-000000000001', venue_id: 7, user_id: '50000000-0000-4000-8000-000000000001', first_name: 'Mo', last_name: 'Lane', membership_status: 'active' };
const ITEM = '60000000-0000-4000-8000-000000000001';
const OP = '70000000-0000-4000-8000-000000000001';
const RED = '80000000-0000-4000-8000-0000000000aa';

// A small Supabase stand-in: records every query and answers from `state`.
const state = vi.hoisted(() => ({ queries: [], rpcs: [], answers: {}, rpcAnswers: {} }));
function makeQuery(table) {
  const q = { table, filters: [], selected: '' };
  const chain = new Proxy(q, {
    get(target, prop) {
      if (prop === 'then') {
        const answer = state.answers[table] ?? { data: [], error: null };
        return (resolve) => resolve(typeof answer === 'function' ? answer(target) : answer);
      }
      if (prop === 'maybeSingle') {
        return () => {
          const answer = state.answers[table] ?? { data: null, error: null };
          const a = typeof answer === 'function' ? answer(target) : answer;
          return Promise.resolve({ data: Array.isArray(a.data) ? a.data[0] ?? null : a.data, error: a.error });
        };
      }
      if (prop in target) return target[prop];
      return (...args) => {
        if (prop === 'select') target.selected = args[0];
        else target.filters.push([prop, ...args]);
        return chain;
      };
    },
  });
  state.queries.push(q);
  return chain;
}
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (t) => makeQuery(t),
    rpc: async (name, args) => {
      state.rpcs.push([name, args]);
      const a = state.rpcAnswers[name];
      return typeof a === 'function' ? a(args) : (a ?? { data: null, error: null });
    },
  }),
}));
// 2026-12-20: src/lib/commander/rateLimit.js counts on this limiter now (it ran the
// vendored one through a re-export shim), so the mock keeps the real counter.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({ rateLimit: (await orig()).rateLimit, applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/auth', async (orig) => ({
  ...(await orig()),
  guardStaff: async (req, res) => {
    if (!req.headers['x-staff-session']) { res.status(401).json({ success: false }); return null; }
    return { id: '30000000-0000-4000-8000-000000000009', venue_id: 7, role: 'kiosk', display_name: 'Front Kiosk Staff Name' };
  },
}));
vi.mock('../../src/lib/commander/memberQrLookup', async (orig) => ({
  ...(await orig()),
  lookupVenueMemberByScan: vi.fn(async (_db, { rawInput }) => (String(rawInput).startsWith('CMD-7-')
    ? { ok: true, member: MEMBER }
    : { ok: false, status: 404, code: 'NOT_FOUND', error: 'nope' })),
  checkMemberScanEligibility: vi.fn(async () => ({ ok: true })),
}));

const { buildRewardActivity, adjustmentLabelKey, sessionHours, loadPlayerRewardActivity } = await import('../../src/lib/commander/playerRewardActivity.js');
const { rt, PLAYER_REWARDS_DICTIONARY, normalizePlayerRewardsLang } = await import('../../src/lib/commander/playerRewardsI18n.js');
const { saveCachedLadder, readCachedLadder, LADDER_CACHE_PREFIX, LADDER_CACHE_MAX_AGE_MS } = await import('../../src/lib/commander/kioskLadderCache.js');
const { signReceiptVerificationToken, verifyReceiptVerificationToken } = await import('../../src/lib/commander/receiptVerification.js');
const { default: kioskRewards, voucherCode, KIOSK_REDEEM_COOLDOWN_MINUTES } = await import('../../pages/api/kiosk/rewards.js');

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
async function call(body, headers = { 'x-staff-session': 'signed' }) {
  const res = mockRes();
  await kioskRewards({ method: 'POST', body, headers, query: {}, socket: { remoteAddress: '1.2.3.4' } }, res);
  return res;
}

beforeEach(() => {
  state.queries.length = 0;
  state.rpcs.length = 0;
  state.answers = {
    commander_venue_reward_rules: { data: { enabled: true, store_enabled: true, points_per_tournament: 5, max_session_hours: 12 }, error: null },
    commander_reward_store_items: { data: [{ id: ITEM, name: 'Drink', description: '', cost_points: 10, stock: null }], error: null },
    commander_table_sessions: { data: [{ id: 's1', status: 'ended', started_at: '2026-12-10T18:00:00Z', ended_at: '2026-12-10T21:30:00Z', total_paused_minutes: 30 }], error: null },
    commander_tournament_entries: { data: [{ id: 'e1', status: 'registered', registered_at: '2026-12-11T18:00:00Z', commander_tournaments: { name: 'Friday Deep Stack', status: 'scheduled' } }], error: null },
    commander_reward_point_adjustments: { data: [{ id: 'a1', points_delta: 100, source: 'auto:referral:9', created_at: '2026-12-12T18:00:00Z' }], error: null },
    commander_reward_redemptions: { data: [{ id: 'r1', item_name: 'Hat', cost_points: 50, created_at: '2026-12-13T18:00:00Z', voided_at: null }], error: null },
  };
  state.rpcAnswers = {
    commander_member_play_rewards: { data: [{ tier: 'Gold', points: 300 }], error: null },
    commander_reward_spendable: { data: { spendable: 120 }, error: null },
    commander_reward_kiosk_redeem: { data: { redemption: { id: RED, item_name: 'Drink', cost_points: 10, created_at: '2026-12-14T10:00:00Z', created_by_name: 'Player Kiosk' }, spendable: 110, replayed: false }, error: null },
  };
});

describe('points activity', () => {
  it('merges sessions, tournaments, bonuses and redemptions newest first', () => {
    const items = buildRewardActivity({
      sessions: [{ id: 's1', status: 'ended', started_at: '2026-12-10T18:00:00Z', ended_at: '2026-12-10T21:30:00Z', total_paused_minutes: 30 },
        { id: 's2', status: 'active', started_at: '2026-12-14T18:00:00Z' }],
      entries: [{ id: 'e1', status: 'registered', registered_at: '2026-12-11T18:00:00Z', commander_tournaments: { name: 'Deep Stack' } },
        { id: 'e2', status: 'cancelled', registered_at: '2026-12-11T18:00:00Z' },
        { id: 'e3', status: 'registered', cancelled_at: '2026-12-11T19:00:00Z', registered_at: '2026-12-11T18:00:00Z' }],
      adjustments: [{ id: 'a1', points_delta: 100, source: 'auto:referral:x', reason: 'Referral: Secret Person', created_at: '2026-12-12T18:00:00Z' },
        { id: 'a2', points_delta: 0, source: 'status_match', created_at: '2026-12-12T18:00:00Z' }],
      redemptions: [{ id: 'r1', item_name: 'Hat', cost_points: 50, created_at: '2026-12-13T18:00:00Z', voided_at: '2026-12-13T19:00:00Z' }],
      pointsPerTournament: 5,
    });
    expect(items.map((i) => i.id)).toEqual(['s-s2', 'r-r1', 'b-a1', 't-e1', 's-s1']);
    expect(items[0]).toMatchObject({ in_progress: true, hours: null });
    expect(items[1]).toMatchObject({ points: -50, voided: true, label: 'Hat' });
    expect(items[2]).toMatchObject({ points: 100, label_key: 'bonusReferral' });
    expect(JSON.stringify(items)).not.toMatch(/Secret Person/);
    expect(items[3]).toMatchObject({ points: 5, label: 'Deep Stack' });
    expect(items[4].hours).toBe(3);
  });
  it('labels bonuses by source and caps session hours', () => {
    expect(adjustmentLabelKey('auto:session:abc')).toBe('bonusPlay');
    expect(adjustmentLabelKey('auto:streak:2026-W50')).toBe('bonusStreak');
    expect(adjustmentLabelKey('auto:birthday:x:2026')).toBe('bonusBirthday');
    expect(adjustmentLabelKey('csv_import')).toBe('bonusTransfer');
    expect(adjustmentLabelKey('manager_bonus')).toBe('bonusManager');
    expect(sessionHours({ status: 'ended', started_at: '2026-12-10T00:00:00Z', ended_at: '2026-12-11T12:00:00Z' }, 12)).toBe(12);
    expect(sessionHours({ status: 'ended', started_at: '2026-12-10T00:00:00Z', ended_at: '2026-12-10T05:00:00Z', duration_minutes: 120 })).toBe(2);
    expect(buildRewardActivity({ adjustments: Array.from({ length: 40 }, (_, i) => ({ id: String(i), points_delta: 1, created_at: '2026-12-01T00:00:00Z' })) })).toHaveLength(15);
  });
  it('reads only the verified member at that club and never a staff column', async () => {
    const db = { from: (t) => makeQuery(t) };
    state.queries.length = 0;
    const out = await loadPlayerRewardActivity(db, { venueId: 7, member: MEMBER });
    expect(out.items.length).toBe(4);
    for (const q of state.queries) {
      expect(q.selected).not.toMatch(/created_by|staff|reason/);
      if (q.table === 'commander_tournament_entries') {
        expect(q.filters).toContainEqual(['eq', 'commander_tournaments.venue_id', 7]);
        expect(JSON.stringify(q.filters)).toContain(MEMBER.id);
      } else {
        expect(q.filters).toContainEqual(['eq', 'venue_id', 7]);
        expect(q.filters).toContainEqual(['eq', 'member_id', MEMBER.id]);
      }
    }
    expect(await loadPlayerRewardActivity(db, { venueId: 7, member: { id: 'not-a-uuid' } })).toEqual({ items: [], unavailable: [] });
  });
});

describe('Check My Rewards wiring', () => {
  it('activity is returned only after the existing card or account verification', () => {
    const src = read('pages/api/memberships/public-rewards.js');
    const verified = src.indexOf("db.rpc('commander_member_play_rewards'");
    expect(src.indexOf('loadPlayerRewardActivity(db')).toBeGreaterThan(src.indexOf('Member Card Not Recognized'));
    expect(src.indexOf('loadPlayerRewardActivity(db')).toBeGreaterThan(verified - 1);
    // The public GET (ladder only) never carries member data.
    const get = src.slice(src.indexOf("if (req.method === 'GET')"), src.indexOf('// POST - Member lookup'));
    expect(get).not.toMatch(/activity/);
    const page = read('pages/commander/rewards/[venueId].js');
    expect(page).toMatch(/<RewardActivityList/);
    expect(page).toMatch(/<PlayerLangToggle/);
  });
});

describe('player EN/ES dictionary', () => {
  it('Spanish covers every English key and fills placeholders', () => {
    expect(Object.keys(PLAYER_REWARDS_DICTIONARY.es).sort()).toEqual(Object.keys(PLAYER_REWARDS_DICTIONARY.en).sort());
    expect(rt('es', 'seasonDays', { n: 4 })).toBe('La Temporada Se Reinicia En 4 Días');
    expect(rt('en', 'cooldown', { n: 10, m: 3 })).toBe('One Kiosk Redemption Every 10 Minutes. Try Again In 3 Min.');
    expect(rt('zh', 'redeem')).toBe('Redeem');
    expect(normalizePlayerRewardsLang('vi')).toBe('en');
  });
  it('player screens never read the staff language', () => {
    for (const rel of ['src/lib/commander/playerRewardsI18n.js', 'pages/commander/rewards/[venueId].js', 'src/components/commander/kiosk/KioskRewardsPanel.jsx', 'src/components/commander/player/PlayerLangToggle.jsx']) {
      const src = read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(src, rel).not.toMatch(/commander_staff_lang|staffTranslate|staff-es/);
    }
  });
});

describe('kiosk ladder cache', () => {
  it('stores the public ladder under a versioned key and survives broken storage', () => {
    const store = new Map();
    globalThis.window = { localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) } };
    const payload = { venue: { id: 7 }, enabled: true, ladder: { program_name: 'Club Rewards', tiers: [] }, member: 'never stored' };
    expect(saveCachedLadder(7, payload, 1000)).toBe(true);
    expect([...store.keys()]).toEqual([`${LADDER_CACHE_PREFIX}7`]);
    expect(store.get(`${LADDER_CACHE_PREFIX}7`)).not.toMatch(/never stored/);
    expect(readCachedLadder(7, 2000)).toEqual({ payload: { venue: { id: 7 }, enabled: true, ladder: payload.ladder }, savedAt: 1000 });
    expect(readCachedLadder(7, 1000 + LADDER_CACHE_MAX_AGE_MS + 1)).toBeNull();
    store.set(`${LADDER_CACHE_PREFIX}7`, JSON.stringify({ v: 0, saved_at: 1000, payload }));
    expect(readCachedLadder(7, 2000)).toBeNull();
    store.set(`${LADDER_CACHE_PREFIX}7`, '{not json');
    expect(readCachedLadder(7, 2000)).toBeNull();
    expect(saveCachedLadder('7; drop', payload)).toBe(false);
    globalThis.window = { localStorage: { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } } };
    expect(saveCachedLadder(7, payload)).toBe(false);
    expect(readCachedLadder(7)).toBeNull();
    delete globalThis.window;
  });
});

describe('perk voucher signing', () => {
  it('uses the existing receipt token with the new perk kind', () => {
    const token = signReceiptVerificationToken({ k: 'perk', id: RED, v: 7, a: 10 });
    expect(verifyReceiptVerificationToken(token)).toEqual({ valid: true, payload: { k: 'perk', id: RED, v: 7, a: 10 } });
    expect(voucherCode(RED)).toBe('80000000');
  });
  it('verify API reads the redemption and reports a used voucher as not valid', () => {
    const src = read('pages/api/public/verify-receipt.js');
    expect(src).toMatch(/k === 'perk'/);
    expect(src).toMatch(/!record\.used/);
    expect(read('pages/api/memberships/loyalty.js')).toMatch(/commander_reward_voucher_honor/);
  });
});

describe('kiosk rewards API', () => {
  it('refuses without the paired kiosk session or the card', async () => {
    expect((await call({ venue_id: 7, qr_code: 'CMD-7-ABCDEF', action: 'read' }, {})).statusCode).toBe(401);
    expect((await call({ venue_id: 7, action: 'read' })).statusCode).toBe(400);
    expect((await call({ venue_id: 7, qr_code: 'CMD-9-ABCDEF', action: 'read' })).statusCode).toBe(404);
    expect((await call({ venue_id: 8, qr_code: 'CMD-7-ABCDEF', action: 'read' })).statusCode).toBe(403);
    expect(state.rpcs).toEqual([]);
  });
  it('reads tier, store and activity for the scanned card only', async () => {
    const res = await call({ venue_id: 7, qr_code: 'CMD-7-ABCDEF', action: 'read' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.data).toMatchObject({ member_first_name: 'Mo', spendable: 120, store_enabled: true, cooldown_minutes: 10 });
    expect(res.body.data.activity).toHaveLength(4);
    expect(JSON.stringify(res.body)).not.toMatch(/Lane|Front Kiosk Staff Name|created_by/);
  });
  it('redeems through commander_reward_kiosk_redeem with the cooldown and returns a signed voucher', async () => {
    const res = await call({ venue_id: 7, qr_code: 'CMD-7-ABCDEF', action: 'redeem', item_id: ITEM, operation_id: OP });
    expect(res.statusCode).toBe(200);
    const [name, args] = state.rpcs.at(-1);
    expect(name).toBe('commander_reward_kiosk_redeem');
    expect(args).toMatchObject({ p_venue: 7, p_member: MEMBER.id, p_item: ITEM, p_operation: OP, p_cooldown_minutes: KIOSK_REDEEM_COOLDOWN_MINUTES });
    const v = res.body.data.voucher;
    expect(v).toMatchObject({ redemption_id: RED, voucher_code: '80000000', cost_points: 10, spendable: 110 });
    expect(verifyReceiptVerificationToken(v.verification_token).payload).toEqual({ k: 'perk', id: RED, v: 7, a: 10 });
    expect(v.verification_url).toMatch(/\/commander\/verify-receipt\?t=/);
    expect(JSON.stringify(res.body)).not.toMatch(/Player Kiosk|created_by/);
  });
  it('answers the cooldown with 429 and Retry-After', async () => {
    state.rpcAnswers.commander_reward_kiosk_redeem = { data: { cooldown: true, retry_after_seconds: 125, replayed: false }, error: null };
    const res = await call({ venue_id: 7, qr_code: 'CMD-7-ABCDEF', action: 'redeem', item_id: ITEM, operation_id: OP });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('125');
    expect(res.body).toMatchObject({ code: 'KIOSK_COOLDOWN', retry_after_seconds: 125 });
  });
  it('store off, bad ids and database refusals', async () => {
    expect((await call({ venue_id: 7, qr_code: 'CMD-7-ABCDEF', action: 'redeem', item_id: 'x', operation_id: OP })).statusCode).toBe(400);
    state.rpcAnswers.commander_reward_kiosk_redeem = { data: null, error: { code: '22023', message: 'Not Enough Points: 5 Available, 10 Needed' } };
    const short = await call({ venue_id: 7, qr_code: 'CMD-7-ABCDEF', action: 'redeem', item_id: ITEM, operation_id: OP });
    expect(short.statusCode).toBe(409);
    expect(short.body.error).toMatch(/Not Enough Points/);
    state.rpcAnswers.commander_reward_kiosk_redeem = { data: null, error: { code: 'XX000', message: 'internal detail' } };
    const broken = await call({ venue_id: 7, qr_code: 'CMD-7-ABCDEF', action: 'redeem', item_id: ITEM, operation_id: OP });
    expect(broken.statusCode).toBe(500);
    expect(broken.body.error).not.toMatch(/internal detail/);
    state.answers.commander_venue_reward_rules = { data: { enabled: true, store_enabled: false }, error: null };
    expect((await call({ venue_id: 7, qr_code: 'CMD-7-ABCDEF', action: 'redeem', item_id: ITEM, operation_id: OP })).statusCode).toBe(409);
  });
});

describe('kiosk wiring and database proof', () => {
  it('kiosk opens the rewards view from Redeem Points and Check Balances', () => {
    const kiosk = read('pages/commander/kiosk.js');
    expect(kiosk).toMatch(/mode === 'rewards' && \(/);
    expect(kiosk).toMatch(/onOpenRewards=\{\(\) => openRewardsView\(accountCard\)\}/);
    expect(kiosk).toMatch(/onLangChange=\{handleLangChange\}/);
    const panel = read('src/components/commander/kiosk/KioskRewardsPanel.jsx');
    expect(panel).toMatch(/readCachedLadder/);
    expect(panel).toMatch(/autoPrintReceipt/);
    expect(panel).toMatch(/kiosk-ladder-last-updated/);
  });
  it('the PostgreSQL proof runs in CI', () => {
    expect(read('.github/workflows/ci.yml')).toMatch(/bash scripts\/ci\/test-reward-kiosk-vouchers\.sh/);
    expect(read('supabase/migrations/20261214134001_commander_reward_kiosk_vouchers.sql').split('\n')[0]).toMatch(/^-- @live-proof: /);
  });
});
