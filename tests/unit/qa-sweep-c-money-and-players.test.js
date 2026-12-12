/**
 * QA sweep C (2026-12-07): money and players.
 *
 * Each case pins a defect found by driving the live screens in test room 3708
 * and checking the rows they wrote. The finding id is in each title.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizePromotionFields } from '../../src/lib/commander/promotionFields.js';
import { totalsFromAwards } from '../../src/lib/commander/promotionTotals.js';
import { isCompAwardReversal } from '../../src/lib/commander/compVoids.js';
import { computeZReportCashier } from '../../src/lib/commander/reportExport.js';

const ROOT = process.cwd();
const src = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('C-1 time billing: a session needs a table and a seat', () => {
  it('the API answers 400 instead of letting the NOT NULL insert fail as a 500', () => {
    const api = src('pages/api/time-billing/sessions/index.js');
    expect(api).toContain("error: 'Seat Number Required'");
    expect(api).toContain("error: 'Table Number Required'");
    expect(api.indexOf("'Seat Number Required'")).toBeLessThan(api.indexOf(".from('commander_table_sessions')\n          .insert"));
  });
  it('the screen asks for a seat before it calls the API', () => {
    const page = src('pages/commander/time-billing.js');
    expect(page).toContain("text: 'Select A Seat'");
    expect(page).toContain("text: 'Select A Table'");
  });
});

describe('C-2 time billing stop: member auto-comp goes to the member comp ledger', () => {
  const stop = src('pages/api/time-billing/sessions/[id]/stop.js');
  it('uses commander_txn_award_comp with an idempotency key per session', () => {
    expect(stop).toContain("rpc('commander_txn_award_comp'");
    expect(stop).toContain("p_type: 'auto_hourly'");
    expect(stop).toContain('p_idempotency_key: `auto-comp:${session.id}`');
  });
  it('never writes a member id into the profile-keyed commander_comp_balances', () => {
    const memberBranch = stop.slice(stop.indexOf('if (compAward > 0 && session.member_id)'), stop.indexOf('} else if (compAward > 0 && session.player_id)'));
    expect(memberBranch).not.toContain('commander_comp_balances');
  });
});

describe('C-4 promotions: blank editor fields are not sent to typed columns', () => {
  it('blank date, time and number fields become null', () => {
    const { value, error } = normalizePromotionFields({
      name: 'X', start_time: '', end_time: '', start_date: '2026-12-07', end_date: '',
      prize_value: '', min_buyin: '', min_hours_played: '',
    });
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ start_time: null, end_time: null, end_date: null, prize_value: null, min_buyin: null, min_hours_played: null });
  });
  it('integer columns are rounded and bad values are reported', () => {
    expect(normalizePromotionFields({ prize_value: '12.6' }).value.prize_value).toBe(13);
    expect(normalizePromotionFields({ start_time: '25:99' }).error).toBe('Invalid Start Time');
    expect(normalizePromotionFields({ prize_value: 'abc' }).error).toBe('Invalid Prize Value');
    expect(normalizePromotionFields({ start_date: '2026-12-10', end_date: '2026-12-01' }).error).toMatch(/End Date/);
  });
  it('both the create and the update route use it', () => {
    expect(src('pages/api/promotions/index.js')).toContain('normalizePromotionFields(insertPayload)');
    expect(src('pages/api/promotions/[id].js')).toContain('normalizePromotionFields(updates)');
  });
});

describe('C-5 promotions: award counters come from the award rows', () => {
  it('counts every award that is not voided, once', () => {
    expect(totalsFromAwards([
      { status: 'paid', prize_value: 250 },
      { status: 'approved', prize_value: 100 },
      { status: 'void', prize_value: 999 },
    ])).toEqual({ total_awarded: 2, total_value_awarded: 350 });
  });
  it('both award routes recompute instead of adding by hand', () => {
    for (const f of ['pages/api/promotions/[id]/awards.js', 'pages/api/promotions/[id]/awards/[awardId].js']) {
      const s = src(f);
      expect(s).toContain('recomputePromotionTotals(');
      expect(s).not.toMatch(/total_awarded:\s*(nextAwarded|Math\.max)/);
    }
  });
});

describe('C-6 reports: a voided redemption does not reduce comps issued', () => {
  it('only a negative void (award reversal) counts', () => {
    expect(isCompAwardReversal({ type: 'void', amount: -15 })).toBe(true);
    expect(isCompAwardReversal({ type: 'void', amount: 6 })).toBe(false);
    expect(isCompAwardReversal({ type: 'redeem', amount: -6 })).toBe(false);
  });
  it('daily, revenue, export and close-day all use it', () => {
    // close-day.js reads comps through src/lib/commander/dayMoneySummary.js (2026-12-11).
    for (const f of ['pages/api/reports/daily.js', 'pages/api/reports/revenue.js', 'pages/api/reports/export.js', 'src/lib/commander/dayMoneySummary.js']) {
      const s = src(f);
      expect(s).toContain('isCompAwardReversal(c)');
      expect(s).not.toContain("(c) => c.type === 'void'");
    }
  });
});

describe('C-7 Z-report: one cashier void is counted once', () => {
  it('the audit row that names a voided original is not counted again', () => {
    const res = computeZReportCashier([
      { id: '58c11f72-004e-465b-84c8-dc80825b9d33', type: 'buy_in', amount: 200, voided_at: '2026-12-07T19:23:00Z' },
      { id: 'v1', type: 'void', amount: 200, notes: 'VOID - TX #58c11f72-004e-465b-84c8-dc80825b9d33: buy_in [By Cashier]' },
      { id: 'b1', type: 'buy_in', amount: 300, payment_method: 'cash' },
    ]);
    expect(res.voids.count).toBe(1);
    expect(res.totalVoids).toBe(200);
    expect(res.buyIn.total).toBe(300);
  });
});

describe('C-8 accounting journal: chip liability is issued for chip buy-ins only', () => {
  it('close-day and exports pass buy_ins_only, not the cage total with time and memberships', () => {
    expect(src('pages/commander/close-day.js')).toContain('cageStats.buy_ins_only');
    // exports.js maps through journalSummaryFromDayMoney (shared with the server journal post, 2026-12-11).
    expect(src('pages/commander/exports.js')).toContain('journalSummaryFromDayMoney(');
    expect(src('src/lib/commander/accountingExport.js')).toContain('cage.buy_ins_only');
  });
});

describe('C-9 cage money is not readable by dealer sessions', () => {
  it('arena ledger, close-day reads and tax records require a cage role', () => {
    expect(src('pages/api/arena-ledger.js')).toContain("denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Arena Ledger')");
    expect(src('pages/api/close-day.js')).toContain("denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Close Day Reports')");
    expect(src('pages/api/tax/w2g.js')).toContain("denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Tax Records')");
  });
});

describe('C-10 analytics rollup ignores chip fills and table credits', () => {
  it('tagged chip movements are skipped before cash in/out is summed', () => {
    const s = src('pages/api/analytics/daily.js');
    expect(s).toContain("/^\\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\\]/");
  });
});

describe('C-11 members: an email has to look like one', () => {
  it('create, edit and import refuse a malformed email', () => {
    expect(src('pages/api/members/index.js')).toContain("error: 'Invalid Email Address'");
    expect(src('pages/api/members/[id].js')).toContain("error: 'Invalid Email Address'");
    expect(src('pages/api/members/import.js')).toContain("reason: 'Invalid Email Address'");
  });
});

describe('C-12 revenue report counts billed minutes', () => {
  it('open-clock sessions contribute their stopped duration', () => {
    const s = src('pages/api/reports/revenue.js');
    expect(s).toContain('duration_minutes, started_at');
    expect(s).toContain('Number(s.duration_minutes)');
  });
});
