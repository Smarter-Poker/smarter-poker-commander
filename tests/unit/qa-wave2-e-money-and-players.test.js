/**
 * QA wave 2, agent E (2026-12-07): money and players open items.
 * Each case pins one fix; the item id from the wave-1 tester is in the title.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { exclusionAppliesToVenue } from '../../src/lib/commander/selfExclusionGuard.js';
import { startingMembershipTier } from '../../src/lib/commander/memberDefaults.js';
import { stripInternalTags, isPromoPayout, PROMO_PAYOUT_PREFIX } from '../../src/lib/commander/cageTags.js';
import { displayTxNotes, resolveTxType, computeDrawerReconciliation } from '../../src/components/commander/cashier/cashierUtils.js';
import { isPaidHighHand, intervalStartFrom, periodWinner } from '../../src/lib/commander/highHandInterval.js';
import { isDayClosedForWrites } from '../../src/lib/commander/closedDayGuard.js';
import { pickWinner, eligibleEntries, emptyDrawing, entryKey, qualifyingTicketsFromMinutes, newSeed } from '../../src/lib/commander/drawing.js';

const ROOT = process.cwd();
const src = (p) => readFileSync(join(ROOT, p), 'utf8');
const MIG = 'supabase/migrations/';

describe('O-1 responsible gaming rows for room members', () => {
  it('the migration drops the profiles FKs and adds member_id on both tables', () => {
    const sql = src(`${MIG}20261207210000_commander_rg_rows_for_room_members.sql`);
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS fk_commander_self_exclusions_player_id_profiles');
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS fk_commander_spending_limits_player_id_profiles');
    expect(sql).toMatch(/commander_self_exclusions\s+ADD COLUMN IF NOT EXISTS member_id uuid/);
    expect(sql).toMatch(/commander_spending_limits\s+ADD COLUMN IF NOT EXISTS member_id uuid/);
  });
  it('the staff exclusion and the limits upsert write the member id', () => {
    expect(src('pages/api/responsible-gaming/exclusion.js')).toContain('member_id: memberRecord?.id || null,');
    expect(src('pages/api/responsible-gaming/limits.js')).toContain('member_id: targetMemberId,');
  });
});

describe('Low: a venue-scoped exclusion with no room applies in no room', () => {
  it('network rows apply everywhere, room rows only in their room, room-less venue rows nowhere', () => {
    expect(exclusionAppliesToVenue({ scope: 'network', venue_id: null }, 3708)).toBe(true);
    expect(exclusionAppliesToVenue({ scope: 'venue', venue_id: 3708 }, 3708)).toBe(true);
    expect(exclusionAppliesToVenue({ scope: 'venue', venue_id: 3705 }, 3708)).toBe(false);
    expect(exclusionAppliesToVenue({ scope: 'venue', venue_id: null }, 3708)).toBe(false);
    // No room to compare with: stay fail-closed.
    expect(exclusionAppliesToVenue({ scope: 'venue', venue_id: null }, null)).toBe(true);
  });
  it('no reader still treats venue_id IS NULL as "every room"', () => {
    for (const f of ['pages/api/members/search.js', 'pages/api/members/scan.js', 'pages/api/responsible-gaming/exclusion.js']) {
      expect(src(f)).not.toContain('venue_id.is.null');
    }
    for (const f of ['pages/api/members/checkin.js', 'pages/api/time-billing/sessions/index.js', 'pages/api/responsible-gaming/check/[playerId].js']) {
      expect(src(f)).toContain('exclusionAppliesToVenue(');
    }
  });
  it('one exclusion reads "1 Active Exclusion"', () => {
    expect(src('pages/commander/responsible-gaming.js')).toContain("=== 1 ? 'Exclusion' : 'Exclusions'");
  });
});

describe('O-2 time clock breaks', () => {
  it('the migration adds break_start, break_minutes and notes', () => {
    const sql = src(`${MIG}20261207210100_commander_time_clock_breaks_and_notes.sql`);
    for (const c of ['break_start timestamptz', 'break_minutes integer', 'notes text']) expect(sql).toContain(c);
  });
});

describe('O-3 every export type can be queued', async () => {
  const { VALID_EXPORT_TYPES } = await import('../../pages/api/exports/index.js');
  const snapshot = JSON.parse(src('scripts/ci/commander-check-constraints.json')).tables.commander_export_jobs.export_type;
  it('each type the Exports API offers is allowed by the CHECK', () => {
    for (const t of VALID_EXPORT_TYPES) expect(snapshot).toContain(t);
    const sql = src(`${MIG}20261207210200_commander_export_jobs_all_export_types.sql`);
    for (const t of VALID_EXPORT_TYPES) expect(sql).toContain(`'${t}'`);
  });
  it('the sessions export carries time-billing sessions too', async () => {
    const { mergeSessionExportRows } = await import('../../pages/api/exports/index.js');
    const rows = mergeSessionExportRows(
      [{ id: 'a', check_in_at: '2026-12-07T10:00:00Z' }],
      [{ id: 'b', started_at: '2026-12-07T11:00:00Z' }],
    );
    expect(rows.map((r) => [r.id, r.session_source])).toEqual([['b', 'time_billing'], ['a', 'check_in']]);
  });
});

describe('O-4 daily analytics keeps time revenue', () => {
  it('the migration adds every extended money column the rollup writes', () => {
    const sql = src(`${MIG}20261207210300_commander_analytics_daily_money_columns.sql`);
    for (const c of ['time_revenue', 'membership_revenue', 'tournament_fees', 'cash_in', 'cash_out', 'net_drop', 'waitlist_entries', 'waitlist_seated', 'waitlist_no_shows', 'incidents_count']) {
      expect(sql).toContain(`ADD COLUMN IF NOT EXISTS ${c}`);
    }
  });
  it('walk-ins count as unique players; promo payouts are not cash-outs', () => {
    const api = src('pages/api/analytics/daily.js');
    expect(api).toContain("uniquePlayerSet.add(`w:${String(ts.player_name).trim().toLowerCase()}`)");
    expect(api).toContain('CHIP FILL|TABLE CREDIT|PROMO PAYOUT');
  });
});

describe('O-5 promotion counters come only from award rows', () => {
  it('the migration drops the trigger and recounts from non-void awards', () => {
    const sql = src(`${MIG}20261207210400_commander_promotion_totals_from_award_rows.sql`);
    expect(sql).toContain('DROP TRIGGER IF EXISTS promotion_totals_trigger');
    expect(sql).toContain("FILTER (WHERE a.status IS DISTINCT FROM 'void')");
  });
  it('the high hand and bad beat award writers recount too', () => {
    expect(src('pages/api/high-hands/[id].js')).toContain('recomputePromotionTotals(');
    expect(src('pages/api/promotions/index.js')).toContain("recomputePromotionTotals(getSupabase(), body.promotion_id, 'promotions:bbj'");
  });
});

describe('O-6 a closed business day refuses cage and time-billing writes', () => {
  it('closed means a close row for today and the room not reopened', () => {
    expect(isDayClosedForWrites({ closeRow: { id: 1 }, roomOpen: false })).toBe(true);
    expect(isDayClosedForWrites({ closeRow: { id: 1 }, roomOpen: true })).toBe(false);
    expect(isDayClosedForWrites({ closeRow: null, roomOpen: false })).toBe(false);
  });
  it('every write route asks the guard', () => {
    expect(src('pages/api/cashier.js')).toContain('refuseIfDayClosed(getSupabase(), res, venue_id)');
    expect(src('pages/api/cashier.js')).toContain('transactionDayIsClosed(');
    for (const f of ['pages/api/time-billing/sessions/index.js', 'pages/api/time-billing/sessions/[id]/index.js', 'pages/api/time-billing/sessions/[id]/payment.js', 'pages/api/time-billing/sessions/[id]/stop.js']) {
      expect(src(f)).toContain('refuseIfDayClosed(');
    }
  });
});

describe('O-7 / O-10 opening bank and promotion payouts reconcile the drawer', async () => {
  const { buildCageZReport, openingBankForDay, OPEN_GAME_STATUSES } = await import('../../pages/api/close-day.js');
  const rows = [
    { type: 'buy_in', amount: 500, payment_method: 'cash' },
    { type: 'cash_out', amount: 200, payment_method: 'cash' },
    { type: 'cash_out', amount: 100, payment_method: 'cash', notes: `${PROMO_PAYOUT_PREFIX} High Hand` },
  ];
  it('expected cash = bank + cash in - cash out - promo payouts', () => {
    const z = buildCageZReport(rows, 1000);
    expect(z.opening_bank).toBe(1000);
    expect(z.total_cash_outs).toBe(200);
    expect(z.total_promo_payouts).toBe(100);
    expect(z.expected_cash_drawer).toBe(1200);
  });
  it('uses the bank only when Open Day recorded it for the same business day', () => {
    const settings = { desk_customization: { tc_config: { last_open_day: { business_date: '2026-12-07', opening_bank: 750 } } } };
    expect(openingBankForDay(settings, '2026-12-07')).toBe(750);
    expect(openingBankForDay(settings, '2026-12-08')).toBe(null);
  });
  it('the cashier drawer bar subtracts promo payouts too', () => {
    const rec = computeDrawerReconciliation(rows, null, 1000);
    expect(rec.expectedCashDrawer).toBe(1200);
    expect(rec.promoPayouts).toBe(100);
    expect(resolveTxType(rows[2])).toBe('promo_payout');
  });
  it('high hand, bad beat and award payouts record a cage row', () => {
    expect(src('pages/api/high-hands/[id].js')).toContain('fn_commander_promo_payout_atomic');
    expect(src('pages/api/high-hands/[id].js')).toContain('promo-payout:high-hand:${existing.id}');
    expect(src('pages/api/promotions/index.js')).toContain('recordPromoPayout(getSupabase()');
    expect(src('pages/api/promotions/[id]/awards/[awardId].js')).toContain('fn_commander_promo_payout_atomic');
    expect(src('pages/api/promotions/[id]/awards/[awardId].js')).toContain('promo-payout:award:${award.id}');
    expect(src('pages/api/promotions/[id]/awards.js')).toContain('fn_commander_promo_payout_atomic');
    expect(src('pages/api/promotions/[id]/awards.js')).toContain('promo-payout:award:${insertedAward.id}');
  });
  it('Force Close closes waiting games too', () => {
    expect(OPEN_GAME_STATUSES).toEqual(['running', 'breaking', 'waiting']);
  });
});

describe('O-8 new members start with no plan', () => {
  it('a time plan needs its expiry; status tiers are kept', () => {
    expect(startingMembershipTier('daily', null)).toBe('standard');
    expect(startingMembershipTier(undefined, undefined)).toBe('standard');
    expect(startingMembershipTier('weekly', '2026-12-14')).toBe('weekly');
    expect(startingMembershipTier('vip', null)).toBe('vip');
    expect(startingMembershipTier('bogus', '2026-12-14')).toBe('standard');
  });
  it('create locks down legacy unpaid tiers while import uses startingMembershipTier; dealers cannot create members', () => {
    const membersCreateSrc = src('pages/api/members/index.js');
    expect(membersCreateSrc).toContain("membership_tier: 'standard'");
    expect(membersCreateSrc).toContain('membership_active: false');
    expect(membersCreateSrc).toContain('membership_expires: null');
    expect(membersCreateSrc).toContain("denyUnlessRole(res, _authResult, CASHIER_VIEW_ROLES, 'Creating Members')");
    // Wave 2 (2026-12-28): the tier word is resolved through its aliases first, then
    // the same O-8 rule decides the starting tier.
    expect(src('pages/api/members/import.js')).toContain('startingMembershipTier(tierRes.value, memExpiry.value)');
  });
});

describe('O-9 Close Period after a row payout pays nobody else', () => {
  it('a paid hand makes the interval awarded', () => {
    const hands = [{ id: 1, notes: 'x' }, { id: 2, notes: 'y [PAID $100]' }];
    expect(isPaidHighHand(hands[1])).toBe(true);
    expect(isPaidHighHand({ status: 'paid' })).toBe(true);
    expect(periodWinner(hands).id).toBe(2);
    expect(periodWinner([{ id: 1 }])).toBe(null);
  });
  it('the interval starts at the later of the business day and the last close', () => {
    expect(intervalStartFrom({ period_started_at: '2026-12-07T18:00:00.000Z' }, '2026-12-07T06:00:00.000Z')).toBe('2026-12-07T18:00:00.000Z');
    expect(intervalStartFrom({ period_started_at: '2026-12-06T18:00:00.000Z' }, '2026-12-07T06:00:00.000Z')).toBe('2026-12-07T06:00:00.000Z');
  });
  it('the API refuses a Close Period payout when the interval is already paid, and the screen closes without paying', () => {
    expect(src('pages/api/high-hands/[id].js')).toContain("code: 'PERIOD_ALREADY_PAID'");
    const page = [
      'pages/commander/high-hands.js',
      'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
    ].map(src).join('\n');
    expect(page).toContain('close_period: true');
    expect(page).toContain("'Close Period (Winner Already Paid)'");
  });
});

describe('O-11 virtual drawings', () => {
  const drawing = emptyDrawing({ drawing: { entries: [
    { key: entryKey({ member_id: 'b' }), member_id: 'b', player_name: 'B', manual_tickets: 2 },
    { key: entryKey({ member_id: 'a' }), member_id: 'a', player_name: 'A', manual_tickets: 1, qualifying_tickets: 1 },
    { key: entryKey({ player_name: 'Zed' }), player_name: 'Zed', manual_tickets: 0 },
  ] } });
  it('the pick is seed mod total over entries in key order, and reproducible', () => {
    const pool = eligibleEntries(drawing);
    expect(pool.map((e) => e.player_name)).toEqual(['A', 'B']);
    expect(pickWinner(pool, '0'.repeat(63) + '0').entry.player_name).toBe('A');
    expect(pickWinner(pool, '0'.repeat(63) + '1').entry.player_name).toBe('A');
    expect(pickWinner(pool, '0'.repeat(63) + '2').entry.player_name).toBe('B');
    expect(pickWinner(pool, '0'.repeat(63) + '4')).toMatchObject({ index: 0, total: 4 });
    const seed = newSeed();
    expect(seed).toMatch(/^[0-9a-f]{64}$/);
    expect(pickWinner(pool, seed)).toEqual(pickWinner(pool, seed));
  });
  it('previous winners are left out by default', () => {
    const d = { ...drawing, draws: [{ winner: { key: 'm:a' } }] };
    expect(eligibleEntries(d).map((e) => e.player_name)).toEqual(['B']);
  });
  it('one ticket per hours_per_ticket hours of seat time', () => {
    expect(qualifyingTicketsFromMinutes(179, 1)).toBe(2);
    expect(qualifyingTicketsFromMinutes(240, 2)).toBe(2);
  });
  it('the route and the Drawings tab exist', () => {
    expect(existsSync(join(ROOT, 'pages/api/promotions/[id]/drawing.js'))).toBe(true);
    expect(src('pages/commander/promotions.js')).toContain('<DrawingPanel');
  });
});

describe('Low: internal tags are not shown to staff', () => {
  it('strips [MEMBER:..], [IDEM:..] and kind tags', () => {
    const n = '[CHIP FILL] Time Purchase: 60 minutes [MEMBER:1234-abcd] [IDEM:xyz]';
    expect(stripInternalTags(n)).toBe('Time Purchase: 60 minutes');
    expect(displayTxNotes(n)).toBe('Time Purchase: 60 minutes');
    expect(isPromoPayout({ notes: '[PROMO PAYOUT] High Hand' })).toBe(true);
  });
});

describe('Low: no console 404 for /favicon.ico', () => {
  it('the document declares an icon that this origin serves', () => {
    const doc = src('pages/_document.js');
    expect(doc).toContain('rel="icon"');
    expect(existsSync(join(ROOT, 'public/images/commander/icons/mg-floor-map.png'))).toBe(true);
  });
  it('report exports and prints use the stripped note', () => {
    const ds = src('pages/commander/reports/daily-summary.js');
    expect(ds).not.toMatch(/tx\.void_reason \|\| tx\.notes/);
    expect(ds).not.toContain("(tx.notes || '')");
  });
});

describe('Untested in wave 1: reputation reviews and chip pre-orders', () => {
  it('a review of a room member is tied to the member, and the FK to profiles is dropped', () => {
    const sql = src(`${MIG}20261207210500_commander_reputation_rows_for_room_members.sql`);
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS fk_commander_player_reputation_player_id_profiles');
    expect(src('pages/api/reputation.js')).toContain('member_id: matched.id,');
  });
  it('a chip pre-order stage change writes a uuid (or null) into responded_by, never a name', () => {
    const api = src('pages/api/cashier/chip-preorder.js');
    expect(api).toContain("responded_by: UUID_RE.test(String(staff?.id || '')) ? staff.id : null,");
    expect(api).not.toContain("responded_by: staff.display_name");
  });
});

describe('Low: a new member page has no console 404', () => {
  it('AI insights answers 200 with no_activity for a member with no play yet', () => {
    const api = src('pages/api/ai/recommendations/[playerId].js');
    expect(api).toContain('no_activity: true');
    expect(api).not.toMatch(/status\(404\)[\s\S]{0,120}No Player Activity At This Venue/);
    expect(src('src/components/commander/members/PlayerAiInsightsCard.jsx')).toContain('payload.no_activity');
  });
});
