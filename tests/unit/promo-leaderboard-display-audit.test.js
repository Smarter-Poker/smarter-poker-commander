/**
 * Staff page audit 2026-12-11: Promotions, Leaderboard Builder, Display
 * Management and the announcements manager. One block per defect; see
 * docs/changelog/2026-12-11-promotions-leaderboards-displays-audit.md.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { jackpotPayoutPlan } from '../../src/lib/commander/jackpotPayout';
import { prizeTextOf, prizesToFormRows, serializePrizes } from '../../src/lib/commander/leaderboardPrizes';
import { aggregateHighHands } from '../../src/lib/commander/leaderboardHighHands';
import { takeoverMsLeft, isTakeoverLive } from '../../src/lib/commander/takeoverExpiry';
import { announcementScheduleError, blankAnnouncementForm } from '../../src/lib/commander/announcementForm';
import { DISPLAY_MODE_OPTIONS, ROTATION_SCREEN_OPTIONS, displayModeOptions } from '../../src/lib/commander/displayHubOptions';
import { DISPLAY_MODES, DISPLAY_SCREENS } from '../../src/lib/commander/displayRegistration';

const read = (p) => readFileSync(resolve(__dirname, '../..', p), 'utf8');

describe('Bad Beat Jackpot payout split', () => {
  it('keeps a typed zero share instead of replacing it with the default', () => {
    const plan = jackpotPayoutPlan({ loser_pct: '75', winner_pct: '0', table_pct: '25', table_seats: '5' }, 10000);
    expect(plan.error).toBeNull();
    expect([plan.loserPct, plan.winnerPct, plan.tablePct]).toEqual([75, 0, 25]);
    expect(plan.loser).toBe(7500);
    expect(plan.winner).toBe(0);
    expect(plan.tableTotal).toBe(2500);
    expect(plan.perSeat).toBe(500);
  });

  it('matches the server arithmetic for the default split', () => {
    const plan = jackpotPayoutPlan({ loser_pct: '50', winner_pct: '25', table_pct: '25', table_seats: '6' }, 12345);
    expect(plan.loser).toBe(Math.round(12345 * 0.5));
    expect(plan.winner).toBe(Math.round(12345 * 0.25));
    expect(plan.loser + plan.winner + plan.tableTotal).toBe(12345);
    expect(plan.perSeat).toBe(Math.floor(plan.tableTotal / 6));
  });

  it('names the reason a payout cannot be sent', () => {
    expect(jackpotPayoutPlan({ loser_pct: '60', winner_pct: '25', table_pct: '25' }, 1000).error).toMatch(/Total 100%/);
    expect(jackpotPayoutPlan({ loser_pct: '', winner_pct: '25', table_pct: '25' }, 1000).error).toMatch(/Percentage/);
    expect(jackpotPayoutPlan({ loser_pct: '-10', winner_pct: '85', table_pct: '25' }, 1000).error).toMatch(/Percentage/);
    expect(jackpotPayoutPlan({ loser_pct: '50', winner_pct: '25', table_pct: '25' }, 0).error).toMatch(/Empty/);
  });

  it('the page sends the plan it previewed and blocks an invalid one', () => {
    const page = ['pages/commander/promotions.js', 'src/components/commander/promotions/JackpotPayoutModal.jsx'].map(read).join('\n');
    expect(page).not.toMatch(/Number\(payoutForm\.(loser|winner|table)_pct\) \|\| (50|25)/);
    expect(page).toContain('loser_pct: plan.loserPct');
    expect(page).toContain('disabled={jackpotBusy || Boolean(payoutPreview.error)}');
  });
});

describe('Promotions page load failures and bulk actions', () => {
  // The page, its tab components, and extracted modals (split 2026-12-11/12).
  const page = ['pages/commander/promotions.js', 'src/components/commander/promotions/tabs/PromotionsTab.jsx', 'src/components/commander/promotions/tabs/HighHandsTab.jsx', 'src/components/commander/promotions/tabs/PromoCodesTab.jsx', 'src/components/commander/promotions/tabs/AnalyticsTab.jsx', 'src/components/commander/promotions/PromotionAwardsModal.jsx'].map(read).join('\n');

  it('an awards list that failed to load is an error, not "No Awards Recorded Yet"', () => {
    expect(page).toContain("setAwardsError(error?.message || 'Could Not Load Awards')");
    expect(page.indexOf(') : awardsError ? (')).toBeGreaterThan(-1);
    expect(page.indexOf(') : awardsError ? (')).toBeLessThan(page.lastIndexOf('No Awards Recorded Yet'));
  });

  it('high hand and jackpot load failures are shown with a retry', () => {
    expect(page).toContain('High Hands Did Not Load');
    expect(page).toContain('Jackpot Pools Did Not Load');
  });

  it('bulk actions reach only the selected promotions that are on screen', () => {
    expect(page).toContain('filteredPromos.filter(p => selectedIds.has(p.id)).map(p => p.id)');
    expect(page).not.toContain('[...selectedIds].map(id =>');
  });

  it('asks before recording a cage payout and lets a paid award be voided', () => {
    expect(page).toContain("title: 'Mark Award Paid'");
    expect(page).toContain('Void Paid Award');
  });

  it('loads more than the first fifty promotions', () => {
    expect(page).toMatch(/promotions\?venue_id=\$\{encodeURIComponent\(venueId\)\}&limit=500/);
  });
});

describe('Drawings panel', () => {
  const panel = read('src/components/commander/promotions/DrawingPanel.jsx');
  it('can change the drawing rules the server already supports', () => {
    expect(read('pages/api/promotions/[id]/drawing.js')).toContain("action === 'set_rules'");
    expect(panel).toContain("act('set_rules', { hours_per_ticket: hours, exclude_previous_winners: rulesDraft.excludeWinners }, 'rules')");
  });
  it('confirms a draw and a payout', () => {
    expect(panel).toContain("title: 'Draw A Winner'");
    expect(panel).toContain("title: 'Pay Winner'");
  });
});

describe('Leaderboard prize rows', () => {
  it('survive an edit unchanged: cash, formatted cash and non-cash prizes', () => {
    const first = serializePrizes([
      { place: '1st Place', amount: '$500' },
      { place: '2nd Place', amount: 'Seat Entry' },
      { place: '3rd Place', amount: '1,250' },
    ]);
    expect(first.map((p) => p.description)).toEqual(['1st Place: $500', '2nd Place: Seat Entry', '3rd Place: 1,250']);
    expect(first.map((p) => p.amount)).toEqual([500, null, 1250]);
    const second = serializePrizes(prizesToFormRows(first));
    expect(second).toEqual(first);
  });

  it('reads rows stored before the typed text was kept', () => {
    expect(prizeTextOf({ place: '1st Place', amount: 500, description: '1st Place: $500' })).toBe('$500');
    expect(prizeTextOf({ place: '2nd Place', amount: null, description: '2nd Place: Seat Entry' })).toBe('Seat Entry');
    expect(prizeTextOf({ place: '1st Place', amount: 750 })).toBe('$750');
    expect(prizesToFormRows([{ position: 2, amount: null, description: 'Trophy' }])).toEqual([{ place: 'Place 2', amount: 'Trophy' }]);
    expect(prizesToFormRows([])).toEqual([{ place: '1st Place', amount: '' }]);
  });

  it('does not read a number inside a non-cash prize as dollars', () => {
    const [row] = serializePrizes([{ place: '1st Place', amount: '2 Tournament Seats' }]);
    expect(row.amount).toBeNull();
    expect(row.description).toBe('1st Place: 2 Tournament Seats');
  });

  it('drops blank rows and numbers the rest', () => {
    const rows = serializePrizes([{ place: '', amount: '' }, { place: '', amount: '$100' }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ position: 1, place: 'Place 1', amount: 100 });
  });

  it('the builder uses the shared rows and shows a failed entries load as a failure', () => {
    const page = read('pages/commander/leaderboard-builder.js');
    expect(page).toContain("from '../../src/lib/commander/leaderboardPrizes'");
    expect(page).not.toContain('function serializePrizes(');
    expect(page).toContain('Entries Did Not Load');
    expect(page).toContain('Loading Entries');
  });
});

describe('High Hand leaderboard scoring', () => {
  const score = (r) => Number(r) || 0;
  it('counts a hand recorded by typed name', () => {
    const out = aggregateHighHands([
      { player_id: null, player_name: 'Pat Player', hand_rank: '8', prize_amount: 500 },
      { player_id: null, player_name: '  pat   player ', hand_rank: '9', prize_amount: 0 },
    ], score);
    expect(Object.keys(out)).toEqual(['n:pat player']);
    expect(out['n:pat player']).toMatchObject({ qualifying_events: 2, points_earned: 600, best_rank: 9 });
    expect(out['n:pat player'].who.player_name).toBe('Pat Player');
  });

  it('keeps account hands on the account and skips a hand that names nobody', () => {
    const out = aggregateHighHands([
      { player_id: 'u-1', player_name: null, hand_rank: '7', prize_amount: 100 },
      { player_id: null, player_name: '   ', hand_rank: '7' },
    ], score);
    expect(Object.keys(out)).toEqual(['p:u-1']);
    expect(out['p:u-1'].who).toMatchObject({ player_id: 'u-1', member_id: null });
  });

  it('the calculate route reads the typed name and uses the aggregator', () => {
    const route = read('pages/api/leaderboards/[id]/entries.js');
    expect(route).toContain("select('id, player_id, player_name, hand_rank, prize_amount, verified_at, created_at')");
    expect(route).toContain('aggregateHighHands(hands, comparableHandScore)');
    expect(route).not.toContain('if (!h.player_id) return;');
  });
});

describe('Display Management hub', () => {
  it('a takeover is live only until it expires', () => {
    const now = Date.parse('2026-12-11T18:00:00Z');
    const t = { id: 'x', expires_at: '2026-12-11T18:00:15Z' };
    expect(takeoverMsLeft(t, now)).toBe(15000);
    expect(isTakeoverLive(t, now + 15000)).toBe(false);
    expect(takeoverMsLeft({ id: null, expires_at: t.expires_at }, now)).toBe(0);
    expect(takeoverMsLeft({ id: 'x', expires_at: 'not a date' }, now)).toBe(0);
    expect(takeoverMsLeft(null, now)).toBe(0);
  });

  it('offers every mode and screen the server accepts, and only those', () => {
    for (const m of DISPLAY_MODE_OPTIONS) expect(DISPLAY_MODES).toContain(m.value);
    for (const s of ROTATION_SCREEN_OPTIONS) expect(DISPLAY_SCREENS).toContain(s.value);
    for (const v of ['tables', 'announcements', 'dealers']) {
      expect(DISPLAY_MODE_OPTIONS.map((m) => m.value)).toContain(v);
      expect(ROTATION_SCREEN_OPTIONS.map((m) => m.value)).toContain(v);
    }
  });

  it('shows a stored mode the list does not name instead of the first option', () => {
    expect(displayModeOptions('rotation')).toBe(DISPLAY_MODE_OPTIONS);
    const withCombined = displayModeOptions('combined');
    expect(withCombined.at(-1)).toEqual({ value: 'combined', label: 'Combined' });
    expect(withCombined).toHaveLength(DISPLAY_MODE_OPTIONS.length + 1);
  });

  it('confirms before removing a paired device and clears the takeover label at expiry', () => {
    const hub = `${read('pages/commander/displays/index.js')}\n${read('src/components/commander/displays/TvDeviceCard.jsx')}`;
    expect(hub).toContain("title: 'Remove TV Device'");
    expect(hub).toContain('takeoverMsLeft(activeTakeover)');
    expect(hub).toContain('displayModeOptions(dev.display_mode)');
  });
});

describe('Announcements manager form', () => {
  const now = Date.parse('2026-12-11T18:00:00Z');
  it('refuses an expiry that has passed or that is not after the start', () => {
    expect(announcementScheduleError({ expires_at: '2026-12-11T17:00:00Z' }, now)).toBe('Expiration Time Has Already Passed');
    expect(announcementScheduleError({ starts_at: '2026-12-12T10:00:00Z', expires_at: '2026-12-12T09:00:00Z' }, now)).toBe('Expiration Time Must Be After Start Time');
    expect(announcementScheduleError({ expires_at: 'garbage' }, now)).toBe('Enter A Valid Date And Time');
  });
  it('accepts a blank schedule and a future one', () => {
    expect(announcementScheduleError({}, now)).toBeNull();
    expect(announcementScheduleError({ starts_at: '', expires_at: '' }, now)).toBeNull();
    expect(announcementScheduleError({ starts_at: '2026-12-11T19:00:00Z', expires_at: '2026-12-11T20:00:00Z' }, now)).toBeNull();
  });
  it('a quick template starts a new announcement with no schedule', () => {
    const form = blankAnnouncementForm({ title: 'Happy Hour', message: 'Now', priority: 'high', type: 'promotion' });
    expect(form).toEqual({ title: 'Happy Hour', message: 'Now', priority: 'high', type: 'promotion', expires_at: '', starts_at: '' });
    const page = read('pages/commander/displays/announcements.js');
    expect(page).toContain('setFormData(blankAnnouncementForm(tpl))');
    expect(page).not.toContain('applyTemplate(tpl); setShowForm(true)');
    expect(page).toContain('announcementScheduleError(formData)');
  });
});
