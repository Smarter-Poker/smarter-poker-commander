// Phase 4 + 5 wiring (2026-12-14): the pieces built separately work together.
// - automatic loyalty awards (session, streak, referral, birthday) write a
//   reward.adjustment_created member event, keyed by the adjustment id;
// - the kiosk applies the sister-club tier floor and Responsible Gaming
//   suppression, and writes reward.redeemed;
// - the bulk bonus writes one reward.adjustment_created per granted member.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../../src/lib/commander/memberEvents', () => ({ emitMemberEvents: vi.fn() }));
const echoRows = async (_db, rows) => rows.map((r, i) => ({ id: i + 1, event_type: r.type }));

import { emitMemberEvents } from '../../src/lib/commander/memberEvents';
import { awardSessionBonus, awardReferral, checkBirthday, emitAwardEvents } from '../../src/lib/commander/loyaltyAwards';

/** A Supabase-like client: rpc results by name, table reads answered by a function of the filters. */
function fakeDb({ rpc = {}, rows = () => [] } = {}) {
  const calls = [];
  return {
    calls,
    rpc: vi.fn(async (name) => rpc[name] || { data: null, error: null }),
    from(table) {
      const q = { table, filters: [] };
      const b = {
        select() { return b; },
        eq(c, v) { q.filters.push(['eq', c, v]); return b; },
        in(c, v) { q.filters.push(['in', c, v]); return b; },
        like(c, v) { q.filters.push(['like', c, v]); return b; },
        order() { return b; },
        limit() { calls.push(q); return Promise.resolve({ data: rows(q), error: null }); },
        maybeSingle() { calls.push(q); return Promise.resolve({ data: rows(q)[0] || null, error: null }); },
      };
      return b;
    },
  };
}

const MEMBER = '40000000-0000-4000-8000-000000000001';
const SESSION = '60000000-0000-4000-8000-000000000001';

beforeEach(() => { vi.mocked(emitMemberEvents).mockReset(); vi.mocked(emitMemberEvents).mockImplementation(echoRows); });

describe('automatic loyalty awards write member events', () => {
  it('a paid session and streak bonus each become one event keyed by the adjustment id', async () => {
    const db = fakeDb({
      rpc: { commander_reward_session_bonus: { data: { awarded: [{ kind: 'session', points: 20 }, { kind: 'streak', points: 50 }] }, error: null } },
      rows: (q) => {
        if (q.table === 'commander_table_sessions') return [{ member_id: MEMBER }];
        const kind = q.filters.find((f) => f[0] === 'in') ? 'session' : 'streak';
        return kind === 'session'
          ? [{ id: 'a1', member_id: MEMBER, points_delta: 20, source: `auto:session:${SESSION}` }]
          : [{ id: 'a2', member_id: MEMBER, points_delta: 50, source: `auto:streak:${MEMBER}:2026-51` }];
      },
    });
    await awardSessionBonus(db, 1, SESSION);
    const rows = vi.mocked(emitMemberEvents).mock.calls[0][1];
    expect(rows.map((r) => r.dedupeKey).sort()).toEqual(['reward.adjustment_created:a1', 'reward.adjustment_created:a2']);
    expect(rows.every((r) => r.type === 'reward.adjustment_created' && r.payload.automatic === true && r.venueId === 1)).toBe(true);
    const streakRead = db.calls.find((q) => q.filters.some((f) => f[0] === 'like'));
    expect(streakRead.filters).toContainEqual(['like', 'source', `auto:streak:${MEMBER}:%`]);
    expect(streakRead.filters).toContainEqual(['eq', 'member_id', MEMBER]);
  });

  it('nothing paid means no read and no event', async () => {
    const db = fakeDb({ rpc: { commander_reward_session_bonus: { data: { awarded: [] }, error: null } } });
    await awardSessionBonus(db, 1, SESSION);
    expect(db.calls).toHaveLength(0);
    expect(emitMemberEvents).not.toHaveBeenCalled();
  });

  it('referral and birthday emit only when the award actually paid', async () => {
    const paid = fakeDb({
      rpc: { commander_reward_award_referral: { data: { awarded: true }, error: null } },
      rows: () => [{ id: 'r1', member_id: 'referrer', points_delta: 100, source: `auto:referral:${MEMBER}` }],
    });
    await awardReferral(paid, 1, MEMBER);
    expect(vi.mocked(emitMemberEvents).mock.calls[0][1][0].dedupeKey).toBe('reward.adjustment_created:r1');
    expect(paid.calls[0].filters).toContainEqual(['in', 'source', [`auto:referral:${MEMBER}`]]);

    vi.mocked(emitMemberEvents).mockClear();
    vi.mocked(emitMemberEvents).mockImplementation(echoRows);
    const unpaid = fakeDb({ rpc: { commander_reward_award_birthday: { data: { birthday_week: true, awarded: false }, error: null } } });
    await checkBirthday(unpaid, 1, MEMBER);
    expect(emitMemberEvents).not.toHaveBeenCalled();
  });

  it('an award event failure never fails the award', async () => {
    const db = fakeDb({ rpc: { commander_reward_award_referral: { data: { awarded: true }, error: null } } });
    db.from = () => { throw new Error('network down'); };
    await expect(awardReferral(db, 1, MEMBER)).resolves.toEqual({ awarded: true });
    await expect(emitAwardEvents(db, 1, { exact: ['auto:referral:x'] })).resolves.toBe(0);
  });
});

describe('kiosk and bulk bonus are wired into the shared rewards rules', () => {
  const read = (p) => readFileSync(resolve(__dirname, '../..', p), 'utf8');

  it('the kiosk reads tiers through the sister-club floor, honours RG suppression and emits reward.redeemed', () => {
    const src = read('pages/api/kiosk/rewards.js');
    expect(src).toMatch(/readMemberPlayRewards\(sb, venueId, member\.id\)/);
    expect(src).not.toMatch(/rpc\('commander_member_play_rewards'/);
    expect(src).toMatch(/checkRgSuppression\(sb,/);
    expect(src).toMatch(/stripRewardsEncouragement\(earned\)/);
    expect(src).toMatch(/type: 'reward\.redeemed'[\s\S]*dedupeKey: `reward\.redeemed:\$\{red\.id\}`/);
  });

  it('the bulk bonus emits one adjustment event per granted member, read by its operation id', () => {
    const src = read('pages/api/memberships/member-tiers.js');
    expect(src).toMatch(/\.eq\('operation_id', parsed\.value\.operationId\)/);
    expect(src).toMatch(/emitMemberEvents\(db\(\), granted\.rows\.map/);
    expect(src).toMatch(/dedupeKey: `reward\.adjustment_created:\$\{row\.id\}`/);
  });

  it('every rewards view a member sees applies the sister-club floor', () => {
    for (const p of ['pages/api/memberships/public-rewards.js', 'pages/api/checkin/self.js', 'pages/api/kiosk/rewards.js']) {
      expect(read(p), p).toMatch(/readMemberPlayRewards\(/);
    }
  });
});
