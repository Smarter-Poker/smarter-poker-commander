/**
 * Comps and High Hands page audit, 2026-12-11
 * (docs/changelog/2026-12-11-comps-high-hands-audit.md).
 *
 * Pure rules are imported and run; the two API routes run for real against the
 * in-memory database; page wiring that cannot run here is pinned by reading
 * the source.
 * Pre-fix run of the route tests: AUDIT_BALANCES=<path to the origin/main copy
 * of pages/api/comps/balances.js> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import { resetWithExtras } from './helpers/cmdbHarness';
import {
  cashTimeMinutes,
  compLogSign,
  membershipAfterCompVoid,
  membershipCompDays,
  membershipCompNotes,
  unitLabelForRateType,
} from '../../src/lib/commander/compRules';
import { computeIntervalCountdown } from '../../src/lib/commander/highHandCountdown';

const { default: comps } = await import(process.env.AUDIT_BALANCES || '../../pages/api/comps/balances.js');

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
const DAY = 24 * 60 * 60 * 1000;

describe('compRules: membership comp void', () => {
  const now = new Date('2026-12-11T18:00:00.000Z');

  it('reads the days from new notes, numbered reasons and the page duration labels', () => {
    expect(membershipCompNotes(30, 'Birthday')).toBe('30 days - Birthday');
    expect(membershipCompNotes(7, '')).toBe('7 days');
    expect(membershipCompDays({ notes: '30 days - Birthday' })).toBe(30);
    expect(membershipCompDays({ notes: null, reason: 'Free Membership - 45 Days' })).toBe(45);
    expect(membershipCompDays({ notes: 'Promo', reason: 'Free Membership - 1 Week - Promo' })).toBe(7);
    expect(membershipCompDays({ reason: 'Free Membership - 3 Months' })).toBe(90);
    expect(membershipCompDays({ reason: 'Free Membership' })).toBe(0);
    expect(membershipCompDays(null)).toBe(0);
  });

  it('takes only the comped days off a membership that has time left', () => {
    const expires = new Date(now.getTime() + 200 * DAY).toISOString();
    const out = membershipAfterCompVoid(expires, 1, now);
    expect(out.membership_status).toBeUndefined();
    expect(Math.round((new Date(out.membership_expires) - now) / DAY)).toBe(199);
  });

  it('ends the membership when the comp was all the member had, or the days are unknown', () => {
    const expires = new Date(now.getTime() + 5 * DAY).toISOString();
    expect(membershipAfterCompVoid(expires, 7, now)).toEqual({ membership_status: 'expired', membership_expires: now.toISOString() });
    expect(membershipAfterCompVoid(expires, 0, now).membership_status).toBe('expired');
    expect(membershipAfterCompVoid(null, 30, now).membership_status).toBe('expired');
    expect(membershipAfterCompVoid('not a date', 30, now).membership_status).toBe('expired');
  });
});

describe('compRules: cash time, log sign, rate units', () => {
  it('prices cash time at the room rate and gives nothing when there is no rate', () => {
    expect(cashTimeMinutes(24, 12)).toBe(120);
    expect(cashTimeMinutes(0.01, 60)).toBe(1);
    expect(cashTimeMinutes(10, 0)).toBe(0);
    expect(cashTimeMinutes(10, null)).toBe(0);
    expect(cashTimeMinutes(-5, 12)).toBe(0);
  });

  it('shows a voided redemption as comps given back, not taken', () => {
    expect(compLogSign({ type: 'award', amount: 25 })).toBe('+');
    expect(compLogSign({ type: 'redeem', amount: -6 })).toBe('-');
    expect(compLogSign({ type: 'void', amount: -25 })).toBe('-');
    expect(compLogSign({ type: 'void', amount: 6 })).toBe('+');
  });

  it('quotes a rate in the unit of its type', () => {
    expect(unitLabelForRateType('hourly')).toBe('hr');
    expect(unitLabelForRateType('session')).toBe('session');
    expect(unitLabelForRateType('tournament')).toBe('entry');
    expect(unitLabelForRateType('bonus')).toBe('bonus');
    expect(unitLabelForRateType('nonsense')).toBe('hr');
  });
});

describe('PATCH /api/comps/balances: voiding a membership comp', () => {
  const MANAGER = staffRow('mgr-a', 12, 'manager', { display_name: 'Morgan Manager' });
  let awarded;
  const seed = (expires, logRow) => {
    resetWithExtras({
      commander_staff: [MANAGER],
      commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', comp_balance: 0, time_balance_minutes: 0, membership_status: 'active', membership_expires: expires }],
      commander_venue_settings: [{ venue_id: 12, time_billing_rate: 12 }],
      commander_member_comp_log: [{ id: 'log-m', member_id: 'm-1', venue_id: 12, amount: 0, type: 'award', comp_category: 'free_membership', ...logRow }],
    });
    awarded = [];
    harness.db.rpcHandlers.commander_txn_award_comp = (a) => { awarded.push(a); return { data: { replayed: false, member: null }, error: null }; };
  };
  beforeEach(() => seed(null, {}));

  const voidIt = async () => call(comps, {
    method: 'PATCH',
    headers: await staffHeader(MANAGER),
    body: { comp_log_id: 'log-m', void_reason: 'Void By Morgan Manager' },
  });

  it('a member with paid time left keeps it when a one-day comp is voided', async () => {
    const expires = new Date(Date.now() + 300 * DAY).toISOString();
    seed(expires, { reason: 'Free Membership - 1 Day', notes: '1 days' });
    const res = await voidIt();
    expect(res.statusCode).toBe(200);
    const member = harness.db.tables.commander_members[0];
    expect(member.membership_status).toBe('active');
    expect(Math.round((new Date(member.membership_expires) - Date.now()) / DAY)).toBe(299);
    expect(awarded).toHaveLength(1);
    expect(awarded[0].p_type).toBe('void');
  });

  it('a membership that was only the comp ends when the comp is voided', async () => {
    const expires = new Date(Date.now() + 20 * DAY).toISOString();
    seed(expires, { reason: 'Free Membership - 1 Month', notes: null });
    const res = await voidIt();
    expect(res.statusCode).toBe(200);
    const member = harness.db.tables.commander_members[0];
    expect(member.membership_status).toBe('expired');
    expect(new Date(member.membership_expires).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('a membership comp writes its days at the start of the ledger notes', async () => {
    const res = await call(comps, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { member_id: 'm-1', type: 'award', comp_category: 'free_membership', membership_days: 30, amount: 0, notes: 'Birthday', idempotency_key: 'audit-m-1' },
    });
    expect(res.statusCode).toBe(200);
    expect(awarded[0].p_notes).toBe('30 days - Birthday');
    expect(membershipCompDays({ notes: awarded[0].p_notes })).toBe(30);
  });
});

describe('High hand interval countdown', () => {
  const promo = { start_time: '10:00', end_time: '22:00', settings: { interval_minutes: 60 } };

  it('reads the clock in the room time zone when one is given', () => {
    // 16:20:30 UTC is 10:20:30 in Chicago (CST) and 11:20:30 in New York.
    const instant = new Date('2026-12-11T16:20:30.000Z');
    const chicago = computeIntervalCountdown(promo, instant, 'America/Chicago');
    expect(chicago.status).toBe('running');
    expect(chicago.display).toBe('39:30');
    // 03:20 UTC is 21:20 the evening before in Chicago: still inside the
    // window there, though it is outside 10:00 to 22:00 on a UTC clock.
    const late = computeIntervalCountdown(promo, new Date('2026-12-12T03:20:00.000Z'), 'America/Chicago');
    expect(late.status).toBe('running');
    expect(late.display).toBe('40:00');
    const closed = computeIntervalCountdown(promo, new Date('2026-12-12T05:00:00.000Z'), 'America/Chicago');
    expect(closed.status).toBe('inactive_window');
  });

  it('still answers from the device clock when no zone is known', () => {
    const local = new Date(2026, 11, 11, 10, 20, 30);
    expect(computeIntervalCountdown(promo, local).display).toBe('39:30');
  });
});

describe('Page wiring (source)', () => {
  const compsSrc = [
    'pages/commander/comps.js',
    'src/components/commander/comps/tabs/compsShared.js',
    'src/components/commander/comps/tabs/CompsSharedWidgets.jsx',
    'src/components/commander/comps/tabs/CompsDashboardTab.jsx',
    'src/components/commander/comps/tabs/CompsIssueTab.jsx',
    'src/components/commander/comps/tabs/CompsRedeemTab.jsx',
    'src/components/commander/comps/tabs/CompsLogTab.jsx',
    'src/components/commander/comps/tabs/CompsRatesTab.jsx',
    'src/components/commander/comps/tabs/CompsModals.jsx',
  ].map(read).join('\n');
  const hhSrc = [
    'pages/commander/high-hands.js',
    'src/components/commander/high-hands/highHandsShared.js',
    'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
    'src/components/commander/high-hands/HighHandsHistoryPanel.jsx',
    'src/components/commander/high-hands/HighHandsPayoutModal.jsx',
  ].map(read).join('\n');
  const ledgerSrc = read('src/components/commander/promotions/JackpotPoolLedgerPanel.jsx');
  const redeemSrc = read('pages/api/comps/redeem.js');
  const balancesSrc = read('pages/api/comps/balances.js');

  it('comp log: debounced search, newest answer wins, more rows can be loaded', () => {
    expect(compsSrc).toContain('useDebounce(logSearch, 300)');
    expect(compsSrc).toContain("params.set('search', debouncedLogSearch.trim())");
    expect(compsSrc).not.toContain("params.set('search', logSearch.trim())");
    expect(compsSrc).toContain('if (seq !== fetchSeqRef.current) return;');
    expect(compsSrc).toContain("limit: String(tab === 'log' ? logLimit : LOG_PAGE_SIZE)");
    expect(compsSrc).toContain('Show More (');
  });

  it('comp log: the sign comes from the row, and a void in flight locks the buttons', () => {
    expect(compsSrc).toContain('{compLogSign(t)}${amtVal.toFixed(2)}');
    expect(compsSrc).not.toContain("{isVoidEntry || isRedeemEntry ? '-' : '+'}");
    expect(compsSrc).toContain('disabled={voidingId !== null}');
  });

  it('member search says so when nothing matches or the search fails', () => {
    expect(compsSrc).toContain('No Members Found.');
    expect(compsSrc).toContain('Member Search Failed');
  });

  it('cash time cannot be redeemed with no room rate, on the page or the server', () => {
    expect(compsSrc).toContain("redeemCategory === 'cash_time' && settingsLoaded && timeBillingRate <= 0");
    expect(compsSrc).toMatch(/\|\| redeemExceedsBalance\s*\|\| cashTimeUnavailable;/);
    expect(redeemSrc).toContain('if (earnedMinutes <= 0) {');
    expect(redeemSrc.indexOf('if (earnedMinutes <= 0) {')).toBeLessThan(redeemSrc.indexOf("rpc('commander_txn_award_comp'"));
  });

  it('comp rate form sets the unit with the type; KPI rows are read newest first', () => {
    expect(compsSrc).toContain('unit_label: unitLabelForRateType(e.target.value)');
    // Since 2026-12-11 the KPI rows are read in pages (readEveryCompLogRow),
    // still newest first; promotions-displays-backlog.test.js runs it.
    const agg = balancesSrc.slice(balancesSrc.indexOf(".select('id, amount, type, notes, created_at')"));
    expect(agg.slice(0, agg.indexOf('.range(from, from + COMP_LOG_PAGE_SIZE - 1)'))).toContain(".order('created_at', { ascending: false })");
  });

  it('high hands: controls follow the roles the routes answer', () => {
    // Since 2026-12-11 both sides read promotionRoles.js.
    expect(hhSrc).toContain("const canSupervise = canDo(staffRole, 'highhand.prize');");
    expect(hhSrc).toContain("const canPayOut = canDo(staffRole, 'highhand.pay');");
    expect(read('pages/api/high-hands/[id].js')).toContain("if (!canDo(staff, 'highhand.pay')) {");
    expect(hhSrc).toContain("prize_amount: canSupervise && activePrizePool > 0 ? String(activePrizePool) : ''");
    expect(hhSrc).toContain('prize_amount: canSupervise && Number.isFinite(parsedPrize) ? parsedPrize : null');
    expect(hhSrc).toContain('auto_verify: canSupervise && (publishToAllTvs ? true : Boolean(form.auto_verify))');
    expect(hhSrc).toContain('disabled={isBusy || !canPayOut}');
    expect(hhSrc.match(/disabled=\{periodBusy \|\| !canPayOut\}/g)).toHaveLength(2);
    expect(hhSrc).toContain('{!h.verified_at && canPayOut && (');
  });

  it('high hands: an edited description is saved, and the countdown uses the room zone', () => {
    expect(hhSrc).toContain('${evaluatedHand.rankName} - ${form.hand_description.trim() || evaluatedHand.description}');
    expect(hhSrc).toContain('computeIntervalCountdown(activePromo, now, venueTimeZone)');
    expect(hhSrc).toContain('disabled={filteredHands.length === 0}');
  });

  it('high hands: a failed save is shown inside the modal, not only behind it', () => {
    const modal = hhSrc.slice(hhSrc.indexOf('Record High Hand Modal'));
    expect(modal).toContain("{message?.type === 'error' && (");
    expect(modal.indexOf("{message?.type === 'error' && (")).toBeLessThan(modal.indexOf('onClick={handleSubmit}'));
  });

  it('jackpot ledger: a role that cannot post cannot press the button', () => {
    expect(ledgerSrc).toContain('disabled={!isManagerRole || submitting || !amount || Number(amount) <= 0}');
  });
});
