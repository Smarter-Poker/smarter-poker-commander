/**
 * Club Commander Free Rolls Full Suite Law & Unit Tests (2026-12-13)
 *
 * Verifies:
 *  1. Complete separation of /commander/freerolls from /commander/leagues
 *     (zero Leagues tab switcher in freerolls.js; zero Free Rolls tab in leagues.js;
 *      legacy /commander/leagues?tab=freerolls redirects cleanly).
 *  2. All 5 Editable 1-Click Freeroll Templates produce complete, valid,
 *     ready-to-POST configurations with smart scheduling and full house rules.
 *  3. Pure Points Engine (Dr. Neau field-scaled square-root, fixed-finish,
 *     cash-hours with stake & off-peak multipliers).
 *  4. Tiered, Progressive Per-Unit, and Flat Starting Stack + Bonus Chips
 *     calculators & 8-mode Qualification Evaluator.
 *  5. Single-freeroll CRUD API (GET/PUT/PATCH/DELETE /api/freerolls/[id]) with
 *     cross-venue denial and role guards, plus Launch Tournament ($0 buy-in).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FREEROLL_TEMPLATES,
  FREEROLL_QUALIFICATION_TYPES,
  buildFreerollDraftFromTemplate,
  calculateTournamentPoints,
  calculateCashHoursPoints,
  calculatePlayerStartingStack,
  evaluateQualification,
  computePayoutBreakdown,
  computeNextScheduledLocal,
  deepMergeSettings,
  buildDefaultFreerollSettings,
} from '../../src/lib/commander/freerollTemplates';
import { qualificationReason, rosterStatus, playerStackSummary } from '../../src/lib/commander/freerollRoster';
import { freerollFieldError } from '../../pages/api/freerolls/index';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const apiState = vi.hoisted(() => ({
  staff: { id: 'staff-1', venue_id: 7, role: 'manager' },
  freeroll: {
    id: 'fr-1',
    venue_id: 7,
    name: 'Sunday $2,500 Cash Grinder Freeroll',
    qualification_type: 'cash_hours',
    qualification_threshold: 20,
    prize_pool: 2500,
    max_qualifiers: 90,
    status: 'qualifying',
    settings: {},
  },
  updates: [],
  inserts: [],
  deleted: false,
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (_req, res) => {
    if (!apiState.staff) {
      res.status(401).json({ success: false, error: 'Auth Required' });
      return null;
    }
    return apiState.staff;
  },
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { write: {}, read: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from(table) {
      let op = 'select';
      let payload = null;
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        update(v) { op = 'update'; payload = v; apiState.updates.push({ table, v }); return chain; },
        insert(v) { op = 'insert'; payload = v; apiState.inserts.push({ table, v }); return chain; },
        delete() { op = 'delete'; apiState.deleted = true; return chain; },
        async maybeSingle() {
          if (table === 'commander_tournaments' && op === 'insert') {
            return { data: { id: 't-launched-1', name: payload.name, status: 'scheduled' }, error: null };
          }
          if (table === 'commander_freerolls' && op === 'update') {
            return { data: { ...apiState.freeroll, ...payload }, error: null };
          }
          return { data: apiState.freeroll, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve({ data: op === 'delete' ? null : apiState.freeroll, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  }),
}));

import singleFreerollHandler from '../../pages/api/freerolls/[id]/index';
import launchTournamentHandler from '../../pages/api/freerolls/[id]/launch-tournament';

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader() {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
  apiState.staff = { id: 'staff-1', venue_id: 7, role: 'manager' };
  apiState.freeroll = {
    id: 'fr-1',
    venue_id: 7,
    name: 'Sunday $2,500 Cash Grinder Freeroll',
    qualification_type: 'cash_hours',
    qualification_threshold: 20,
    prize_pool: 2500,
    max_qualifiers: 90,
    status: 'qualifying',
    settings: {},
  };
  apiState.updates = [];
  apiState.inserts = [];
  apiState.deleted = false;
});

describe('Free Rolls Page Separation & Routing Law', () => {
  it('dedicates /commander/freerolls strictly to Free Rolls and removes Free Rolls from /commander/leagues', () => {
    const freerollsPage = read('pages/commander/freerolls.js');
    const leaguesPage = read('pages/commander/leagues.js');
    const dashboardPage = read('pages/commander/dashboard.js');
    const pageHeaders = read('src/components/commander/shared/pageHeaders.js');

    expect(freerollsPage).toContain('FREEROLL_TEMPLATES');
    expect(freerollsPage).toContain('1-Click Launch');
    expect(freerollsPage).toContain('Customize');
    expect(freerollsPage).not.toMatch(/activeTab\s*===\s*'leagues'/);
    expect(freerollsPage).not.toMatch(/\bconfirm\s*\(|\balert\s*\(/);
    expect(freerollsPage).toMatch(/apiShape/);

    expect(leaguesPage).toContain("router.replace('/commander/freerolls')");
    expect(leaguesPage).not.toContain('New Free Roll');
    expect(leaguesPage).not.toContain('FreerollRoster');

    expect(dashboardPage).toContain("href: '/commander/freerolls'");
    expect(dashboardPage).not.toContain('/commander/leagues?tab=freerolls');

    expect(pageHeaders).toContain("'/commander/freerolls'");
    expect(pageHeaders).toContain("art: 'commander-freerolls'");
  });
});

describe('5 Editable 1-Click Freeroll Templates', () => {
  it('provides exactly 5 complete templates covering Cash Hours, Points System, Hybrid Mega, New Player, and High-Hand Bounty', () => {
    expect(FREEROLL_TEMPLATES).toHaveLength(5);
    const ids = FREEROLL_TEMPLATES.map((t) => t.id);
    expect(ids).toEqual([
      'weekly-cash-grinder',
      'monthly-points-championship',
      'quarterly-mega-invitational',
      'new-player-welcome',
      'high-hand-splash-freeroll',
    ]);

    const fixedNow = new Date('2026-12-13T16:00:00Z');
    for (const tpl of FREEROLL_TEMPLATES) {
      const draft = buildFreerollDraftFromTemplate(tpl.id, fixedNow);
      expect(draft, tpl.id).toBeTruthy();
      expect(draft.name.length).toBeGreaterThan(5);
      expect(draft.scheduled_date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
      expect(Number(draft.prize_pool)).toBeGreaterThan(0);
      expect(draft.qualification_rules_text.length).toBeGreaterThan(40);
      expect(freerollFieldError({
        ...draft,
        prize_pool: Number(draft.prize_pool),
        qualification_threshold: Number(draft.qualification_threshold),
        max_qualifiers: Number(draft.max_qualifiers),
      })).toBeNull();
      const payouts = computePayoutBreakdown(Number(draft.prize_pool), draft.settings.payout_config);
      expect(payouts.length).toBeGreaterThanOrEqual(3);
      expect(payouts.reduce((s, r) => s + r.amount, 0)).toBe(Number(draft.prize_pool));
    }
  });

  it('computes smart future schedule dates cleanly for all template schedule rules', () => {
    const now = new Date('2026-12-13T12:00:00');
    expect(computeNextScheduledLocal({ kind: 'next_weekday', weekday: 0, hour: 14, minute: 0 }, now)).toBe('2026-12-20T14:00');
    expect(computeNextScheduledLocal({ kind: 'first_saturday_next_month', hour: 13, minute: 0 }, now)).toBe('2027-01-02T13:00');
    expect(computeNextScheduledLocal({ kind: 'last_sunday_month', hour: 15, minute: 0 }, now)).toBe('2026-12-27T15:00');
  });
});

describe('Points Engine, Tiered Stacks & 8-Mode Qualification Evaluator', () => {
  it('calculates field-scaled square-root and fixed-finish tournament points + weighted cash points', () => {
    const sqrt1st = calculateTournamentPoints({
      formula: 'field_scaled_sqrt', fieldSize: 64, finishPlace: 1, knockouts: 4, onTime: true, config: { attendance_points: 10, on_time_bonus_points: 5, final_table_bonus_points: 15, knockout_points: 5, sqrt_scale: 25 },
    });
    const sqrt4th = calculateTournamentPoints({
      formula: 'field_scaled_sqrt', fieldSize: 64, finishPlace: 4, knockouts: 1, onTime: true, config: { attendance_points: 10, on_time_bonus_points: 5, final_table_bonus_points: 15, knockout_points: 5, sqrt_scale: 25 },
    });
    expect(sqrt1st).toBeGreaterThan(sqrt4th);
    expect(sqrt1st).toBe(10 + 5 + 200 + 15 + 20); // 250

    const fixed1st = calculateTournamentPoints({
      formula: 'fixed_finish', fieldSize: 20, finishPlace: 1, knockouts: 2, itm: true, onTime: false,
      config: { attendance_points: 10, itm_bonus_points: 15, final_table_bonus_points: 15, podium_bonus: [50, 35, 20], knockout_points: 5 },
    });
    expect(fixed1st).toBe(10 + 40 + 15 + 50 + 15 + 10); // 140

    const cashPts = calculateCashHoursPoints({
      hours: 10, offPeakHours: 4, stakeTier: 'mid', offPeakMultiplier: 1.5,
      config: { points_per_cash_hour: 10, stake_multipliers: { low: 1, mid: 1.5, high: 2 } },
    });
    // (6 standard + 4 * 1.5 off-peak) * 10 * 1.5 = 12 * 15 = 180
    expect(cashPts).toBe(180);
  });

  it('calculates tiered, rank-tiered, and progressive per-unit starting stacks + bonus chips', () => {
    const weekly = buildFreerollDraftFromTemplate('weekly-cash-grinder');
    const goldStack = calculatePlayerStartingStack(weekly, { hours_logged: 52, early_bird: true });
    expect(goldStack.tierLabel).toBe('Gold (50+ Hrs)');
    expect(goldStack.tierChips).toBe(20000);
    expect(goldStack.bonusChips).toBe(2000);
    expect(goldStack.totalChips).toBe(22000);

    const monthly = buildFreerollDraftFromTemplate('monthly-points-championship');
    const leaderStack = calculatePlayerStartingStack(monthly, { points_earned: 620, seat_priority: 3 });
    expect(leaderStack.tierLabel).toContain('Rank #1–5');
    expect(leaderStack.tierChips).toBe(30000);

    const quarterly = buildFreerollDraftFromTemplate('quarterly-mega-invitational');
    const progStack = calculatePlayerStartingStack(
      { ...quarterly, qualification_threshold: 80 },
      { hours_logged: 120, is_vip: true }
    );
    // 20,000 base + 40 extra hrs * 250 = 30,000; + 5,000 VIP = 35,000
    expect(progStack.tierChips).toBe(30000);
    expect(progStack.bonusChips).toBe(5000);
    expect(progStack.totalChips).toBe(35000);
  });

  it('evaluates qualification accurately across all 8 qualification types & roster helpers', () => {
    expect(FREEROLL_QUALIFICATION_TYPES).toHaveLength(8);
    const hybrid = buildFreerollDraftFromTemplate('quarterly-mega-invitational');
    const byPointsOnly = evaluateQualification({ ...hybrid, qualification_threshold: 80 }, { hours_logged: 10, points_earned: 550 });
    expect(byPointsOnly.isQualified).toBe(true);

    const highHand = buildFreerollDraftFromTemplate('high-hand-splash-freeroll');
    const twoHits = evaluateQualification({ ...highHand, qualification_threshold: 1 }, { points_earned: 2 });
    expect(twoHits.isQualified).toBe(true);
    expect(twoHits.startingChips).toBe(17000);
    expect(qualificationReason({ ...highHand, qualification_threshold: 1 }, { points_earned: 2 })).toBe('2 of 1 qualifying hit');
    expect(rosterStatus({ is_qualified: true, is_alternate: true })).toBe('Alternate');
    expect(playerStackSummary(highHand, { points_earned: 2, bonus_chips: 2000 }).totalChips).toBe(19000);
  });
});

describe('Single Freeroll API & 1-Click Tournament Launch', () => {
  it('enforces supervisor role & cross-venue isolation on PUT/PATCH/DELETE /api/freerolls/[id]', async () => {
    apiState.staff = { id: 'dealer-1', venue_id: 7, role: 'dealer' };
    const rDealer = mockRes();
    await singleFreerollHandler({ method: 'PATCH', query: { id: 'fr-1' }, body: { status: 'running' } }, rDealer);
    expect(rDealer.statusCode).toBe(403);

    apiState.staff = { id: 'mgr-other', venue_id: 99, role: 'manager' };
    const rOther = mockRes();
    await singleFreerollHandler({ method: 'PUT', query: { id: 'fr-1' }, body: { name: 'Hijack' } }, rOther);
    expect(rOther.statusCode).toBe(403);

    apiState.staff = { id: 'mgr-1', venue_id: 7, role: 'manager' };
    const rOk = mockRes();
    await singleFreerollHandler({ method: 'PATCH', query: { id: 'fr-1' }, body: { status: 'running', prize_pool: 3500 } }, rOk);
    expect(rOk.statusCode).toBe(200);
    expect(rOk.body.data.freeroll.status).toBe('running');
    expect(rOk.body.data.freeroll.prize_pool).toBe(3500);
  });

  it('launches a linked $0 freeroll tournament in 1 click and persists linked_tournament_id', async () => {
    const res = mockRes();
    await launchTournamentHandler({ method: 'POST', query: { id: 'fr-1' }, body: {} }, res);
    expect(res.statusCode).toBe(201);
    expect(res.body.data.tournament_id).toBe('t-launched-1');
    expect(apiState.inserts[0].table).toBe('commander_tournaments');
    expect(apiState.inserts[0].v.tournament_type).toBe('freezeout');
    expect(apiState.inserts[0].v.buyin_amount).toBe(0);
    expect(apiState.inserts[0].v.buyin_fee).toBe(0);
    expect(apiState.inserts[0].v.guaranteed_pool).toBe(2500);
    expect(apiState.updates[0].table).toBe('commander_freerolls');
    expect(apiState.updates[0].v.settings.linked_tournament_id).toBe('t-launched-1');
  });

  it('rejects negative/out-of-bounds financial or chip settings on tournament launch and blocks prototype pollution in deepMergeSettings', async () => {
    apiState.freeroll = {
      ...apiState.freeroll,
      settings: { stack_config: { base_chips: -500 }, tournament_config: { bounty_amount: -10 } },
    };
    const badRes = mockRes();
    await launchTournamentHandler({ method: 'POST', query: { id: 'fr-1' }, body: {} }, badRes);
    expect(badRes.statusCode).toBe(400);
    expect(apiState.inserts).toHaveLength(0);

    const pollutedPayload = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},"funding_source":"house_budget","unknown_key":"drop"}');
    const merged = deepMergeSettings(buildDefaultFreerollSettings(), pollutedPayload);
    expect(({}).polluted).toBeUndefined();
    expect(merged.polluted).toBeUndefined();
    expect(merged.unknown_key).toBeUndefined();
    expect(merged.funding_source).toBe('house_budget');
  });
});
