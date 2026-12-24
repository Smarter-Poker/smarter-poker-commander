/**
 * Promotions operations (2026-12-11, lane 3): Promotions Now, the Ledger
 * tab, View Drawing Record and Promotion Results, with every API mocked.
 * Local only: PLAYWRIGHT_BASE_URL=http://127.0.0.1:3113 npx playwright test
 *   tests/e2e/promotions-operations.spec.ts --project=chromium --workers=1
 * LANE3_SHOTS=/tmp/swarm/lane3 saves screenshots at 1440 and 390 px.
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 180000 });

const SHOTS = process.env.LANE3_SHOTS || '';
const VENUE = 990001;
const iso = (minFromNow: number) => new Date(Date.now() + minFromNow * 60000).toISOString();

type State = { role: string; empty: boolean; sent: any[] };

function nowPayload(state: State) {
  const owner = ['owner', 'manager'].includes(state.role);
  const permissions: Record<string, boolean> = {
    'highhand.close_period': owner, 'highhand.rollover': owner, 'highhand.pay': owner, 'highhand.verify': true,
    'award.approve': owner, 'award.pay': owner, 'drawing.draw': owner, 'promotion.settings': owner,
  };
  if (state.empty) {
    return { running: [], later_today: [], jackpots: [], high_hand: null, attention: [], tv_big_wins: true, permissions, time_zone: 'America/Chicago' };
  }
  return {
    running: [
      { id: 'hh-promo', name: 'High Hand Every Hour', promotion_type: 'high_hand', ends_at: null },
      { id: 'happy', name: 'Happy Hour Double Comps', promotion_type: 'happy_hour', ends_at: iso(85), has_hours: true },
    ],
    later_today: [{ id: 'late', name: 'Late Night Splash', promotion_type: 'splash_pot', starts_at: iso(300) }],
    jackpots: [{ id: 'j1', name: 'Bad Beat Jackpot', current_amount: 48250 }],
    high_hand: { state: 'ready_to_award', leader: null, ends_at: iso(55), ended_at: iso(-5), minutes_left: 55, prize_pool: 500, interval_minutes: 60, promotion_id: 'hh-promo' },
    attention: [
      { kind: 'ready_to_award', action: 'highhand.close_period', id: 'period:x', hand_id: 'hand-1', player_name: 'Riley North', promotion_id: 'hh-promo', ended_at: iso(-5), amount: 500, title: 'High Hand Period Ended: Ready To Award', detail: 'Riley North Leads. Award $500 And Start The Next Period.', button: 'Award Winner' },
      { kind: 'verify_hand', action: 'highhand.verify', id: 'verify:hand-2', hand_id: 'hand-2', title: 'Verify High Hand: Ava Stone', detail: 'Aces Full - Table 2', button: 'Verify' },
      { kind: 'pay_award', action: 'award.pay', id: 'award:a1', award_id: 'a1', player_name: 'Marcus Lee', promotion_id: 'happy', amount: 150, title: 'Pay Award: Marcus Lee', detail: '$150 - Happy Hour Double Comps', button: 'Mark Paid' },
      { kind: 'drawing_due', action: 'drawing.draw', id: 'drawing:d1', promotion_id: 'd1', title: 'Drawing Due: Monthly Drawing', detail: 'Its Draw Time Has Come And No Winner Has Been Drawn.', button: 'Open Drawing' },
    ],
    tv_big_wins: true,
    permissions,
    time_zone: 'America/Chicago',
  };
}

const promotions = [
  { id: 'hh-promo', name: 'High Hand Every Hour', promotion_type: 'high_hand', status: 'active', prize_value: 500, settings: { interval_minutes: 60 } },
  { id: 'happy', name: 'Happy Hour Double Comps', promotion_type: 'happy_hour', status: 'active', start_time: '16:00', end_time: '18:00', settings: {} },
  { id: 'd1', name: 'Monthly Drawing', promotion_type: 'drawing', status: 'active', prize_value: 1000, settings: {} },
];

const drawRecord = {
  version: 1,
  method: 'Seed Mod Total Tickets: A 32-Byte Seed From The Server\'s Cryptographic Random Generator, Read As An Unsigned Integer, Modulo The Total Ticket Count, Gives The Winning Ticket. Tickets Are Laid Out By Entry Key In Order.',
  seed: 'ab'.repeat(32), total_tickets: 5, winning_ticket: 3, receipt: 'cd'.repeat(32),
  entrants: [
    { key: 'm:1', player_name: 'Ava Stone', tickets: 2, first_ticket: 0, last_ticket: 1 },
    { key: 'm:2', player_name: 'Riley North', tickets: 3, first_ticket: 2, last_ticket: 4 },
  ],
};

async function fixture(page: Page, baseURL: string | undefined, state: State) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3113').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  await page.context().routeWebSocket('**/*', (s) => s.close());
  await page.addInitScript((role) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role, venue_id: 990001, venue_name: 'Club QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now, expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club QA', timezone: 'America/Chicago' }));
  }, state.role);
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    if (req.method() !== 'GET') {
      if (/^\/(high-hands|promotions)/.test(path)) state.sent.push({ method: req.method(), path, body: req.postDataJSON() });
      return route.fulfill({ json: { success: true, message: 'Done', data: {} } });
    }
    if (path === '/promotions/now') return route.fulfill({ json: { success: true, data: nowPayload(state) } });
    if (path === '/promotions/ledger') {
      return route.fulfill({ json: { success: true, data: {
        from: url.searchParams.get('from'), to: url.searchParams.get('to'), time_zone: 'America/Chicago',
        rows: [
          { at: iso(-30), event: 'Cage Payout', source: 'Bad Beat Jackpot Table 4', player: 'Ana Loser', amount: 24125, by: 'Manager One', ref: 'c1' },
          { at: iso(-90), event: 'Award Paid', source: 'Award: Happy Hour Double Comps', player: 'Marcus Lee', amount: 150, by: 'Manager One', ref: 'a1' },
          { at: iso(-120), event: 'Award Voided', source: 'Award: Monthly Drawing', player: 'Sam Ortiz', amount: 40, by: 'Manager One', ref: 'a2' },
          { at: iso(-200), event: 'Jackpot Drop', source: 'Pool: Primary Bad Beat', player: '', amount: 250, by: 'Manager', ref: 'e1' },
        ],
        totals: { rows: 4, cage_paid_out: 24275, cage_voided: 0 },
        report: { jackpot_held: 48250, jackpot_held_progressive: 48250, jackpot_held_pools: 0, jackpot_paid_out: 24125, jackpot_drops: 250, high_hand_paid: 500, awards_paid_count: 1, awards_paid_amount: 150, awards_voided_count: 1, awards_voided_amount: 40, cage_paid_out: 24775, cage_voided: 0 },
      } } });
    }
    if (path === '/promotions/results') {
      return route.fulfill({ json: { success: true, data: { weeks: 4, results: [
        { id: 'happy', name: 'Happy Hour', baseline: 'same_weekday', with: { windows: 3, hours_played: 22.4, avg_waitlist: 6.1 }, without: { windows: 2, hours_played: 20, avg_waitlist: 4.5 }, hours_change_pct: 12, waitlist_change_pct: 36 },
      ], sources: { seat_sessions: { rows: 812 }, waitlist_history: { rows: 233 }, waitlist_live: { rows: 4 } } } } });
    }
    if (path === '/promotions' && url.searchParams.get('resource') === 'jackpots') return route.fulfill({ json: { success: true, data: { jackpots: [{ id: 'j1', name: 'Bad Beat Jackpot', current_amount: 48250, seed_amount: 10000, status: 'active' }] } } });
    if (path === '/promotions') return route.fulfill({ json: { success: true, data: { promotions } } });
    if (path === '/high-hands') return route.fulfill({ json: { success: true, high_hands: [], current_high: null, data: { high_hands: [] } } });
    if (path === '/promotions/d1/drawing') {
      return route.fulfill({ json: { success: true, data: {
        promotion: { id: 'd1', name: 'Monthly Drawing', prize_value: 1000 }, entries: [], total_tickets: 0, hours_per_ticket: 1, exclude_previous_winners: true,
        draws: [
          { id: 'draw-new', drawn_at: iso(-60), drawn_by_name: 'Manager One', seed: drawRecord.seed, total_tickets: 5, ticket_index: 3, winner: { key: 'm:2', player_name: 'Riley North' }, prize_value: 1000, award_id: null, record: drawRecord, record_check: { present: true, ok: true, receipt_ok: true, winner_matches: true } },
          { id: 'draw-old', drawn_at: iso(-90000), drawn_by_name: 'Manager One', seed: 'ef', total_tickets: 3, ticket_index: 1, winner: { key: 'm:1', player_name: 'Ava Stone' }, prize_value: 500, award_id: null, record_check: { present: false } },
        ],
      } } });
    }
    if (path.startsWith('/promotions/d1/awards')) return route.fulfill({ json: { success: true, data: { awards: [] }, awards: [] } });
    return route.fulfill({ json: { success: true, data: {} } });
  });
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: false, timeout: 60000 });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
}

test.describe('Promotions Now', () => {
  test('lists running promotions and items, and Award Winner asks first then pays once and closes the period', async ({ page, baseURL }) => {
    const state: State = { role: 'manager', empty: false, sent: [] };
    await fixture(page, baseURL, state);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/commander/promotions');
    const panel = page.getByTestId('promotions-now');
    await expect(panel.getByText('Happy Hour Double Comps').first()).toBeVisible({ timeout: 60000 });
    await expect(panel.getByText('$48,250')).toBeVisible();
    await expect(panel.getByText('High Hand Period Ended: Ready To Award')).toBeVisible();
    await shot(page, 'promotions-now');

    await panel.getByRole('button', { name: 'Award Winner' }).click();
    await expect(page.getByText('Award $500 To Riley North And Start The Next Period?', { exact: false })).toBeVisible();
    expect(state.sent).toHaveLength(0);
    await page.getByRole('button', { name: 'Award Winner' }).last().click();
    await expect.poll(() => state.sent.length).toBe(2);
    expect(state.sent[0]).toMatchObject({ method: 'PUT', path: '/high-hands/hand-1', body: { action: 'pay', close_period: true, promotion_id: 'hh-promo', prize_amount: 500 } });
    expect(state.sent[1]).toMatchObject({ method: 'PATCH', path: '/promotions/hh-promo' });
    expect(state.sent[1].body.settings.period_started_at).toBeTruthy();
    expect(state.sent[1].body.settings.interval_minutes).toBe(60);
  });

  test('floor sees money buttons disabled with the reason; Verify works', async ({ page, baseURL }) => {
    const state: State = { role: 'floor', empty: false, sent: [] };
    await fixture(page, baseURL, state);
    await page.goto('/commander/promotions');
    const panel = page.getByTestId('promotions-now');
    await expect(panel.getByRole('button', { name: 'Award Winner' })).toBeDisabled({ timeout: 60000 });
    await expect(panel.getByRole('button', { name: 'Mark Paid' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: /Big Wins On TVs/ })).toBeDisabled();
    await panel.getByRole('button', { name: 'Verify' }).click();
    await expect.poll(() => state.sent.length).toBe(1);
    expect(state.sent[0]).toMatchObject({ method: 'PUT', path: '/high-hands/hand-2', body: { action: 'verify' } });
  });

  test('says Nothing Needs Attention when nothing is waiting', async ({ page, baseURL }) => {
    const state: State = { role: 'owner', empty: true, sent: [] };
    await fixture(page, baseURL, state);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/commander/promotions');
    await expect(page.getByTestId('now-empty')).toHaveText(/Nothing Needs Attention/, { timeout: 60000 });
    await shot(page, 'promotions-now-empty');
  });
});

test('Ledger tab shows the report and the rows, filters and exports', async ({ page, baseURL }) => {
  const state: State = { role: 'owner', empty: true, sent: [] };
  await fixture(page, baseURL, state);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/promotions');
  await page.getByRole('button', { name: 'Ledger', exact: true }).click();
  const report = page.getByTestId('promotions-daily-report');
  await expect(report.getByText('$48,250.00')).toBeVisible({ timeout: 60000 });
  await expect(page.getByText('Ana Loser')).toBeVisible();
  await page.getByTestId('promotions-ledger').scrollIntoViewIfNeeded();
  await shot(page, 'promotions-ledger');
  await page.getByLabel('Event').selectOption('Award Voided');
  await expect(page.getByText('Ana Loser')).toHaveCount(0);
  await expect(page.getByText('1 Entry | $40.00')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^promotions-ledger-.*\.csv$/);
});

test('View Drawing Record shows the entrants, and an old drawing says it has none', async ({ page, baseURL }) => {
  const state: State = { role: 'owner', empty: true, sent: [] };
  await fixture(page, baseURL, state);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/promotions');
  await page.getByRole('button', { name: 'Drawings', exact: true }).click();
  await page.getByRole('button', { name: 'View Drawing Record' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Drawing Record' });
  await expect(dialog.getByTestId('drawing-record-check')).toHaveText(/Record Checked/, { timeout: 30000 });
  await expect(dialog.getByText('3 To 5')).toBeVisible();
  await shot(page, 'drawing-record');
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'View Drawing Record' }).last().click();
  await expect(page.getByTestId('no-drawing-record')).toBeVisible();
});

test('Analytics tab shows promotion results as plain numbers', async ({ page, baseURL }) => {
  const state: State = { role: 'owner', empty: true, sent: [] };
  await fixture(page, baseURL, state);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/promotions');
  await page.getByRole('button', { name: 'Analytics', exact: true }).click();
  await expect(page.getByTestId('result-hours')).toHaveText('Hours Played +12% During Happy Hour', { timeout: 60000 });
  await expect(page.getByTestId('result-waitlist')).toHaveText('Average Waitlist +36% During Happy Hour');
  await page.getByTestId('promotion-results').scrollIntoViewIfNeeded();
  await shot(page, 'promotion-results');
});

// 2026-12-11 (lane wt-jackpot): progressive jackpot money rows.
test('Ledger tab lists a progressive jackpot drop by name and says earlier drops are not itemized', async ({ page, baseURL }) => {
  const state: State = { role: 'owner', empty: true, sent: [] };
  await fixture(page, baseURL, state);
  await page.route('**/api/commander/promotions/ledger?*', (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: { success: true, data: {
      from: url.searchParams.get('from'), to: url.searchParams.get('to'), time_zone: 'America/Chicago',
      rows: [
        { at: iso(-20), event: 'Jackpot Drop', source: 'Jackpot: Bad Beat Jackpot', player: '', amount: 250, balance_after: 48250, by: 'QA Staff', ref: 'l1', kind: 'progressive', note: '' },
        { at: iso(-60), event: 'Jackpot Closed', source: 'Jackpot: Holiday Pool', player: '', amount: 0, balance_after: 1200, by: 'QA Staff', ref: 'l2', kind: 'progressive', note: 'Pool Closed With $1,200 Left In It' },
      ],
      totals: { rows: 2, cage_paid_out: 0, cage_voided: 0 },
      report: { jackpot_held: 48250, jackpot_held_progressive: 48250, jackpot_held_pools: 0, jackpot_paid_out: 0, jackpot_drops: 250, jackpot_drops_progressive: 250, jackpot_drops_pools: 0, jackpot_adjustments: 0, jackpot_paid_without_cage_row: 0, progressive_itemized_since: '2026-12-11', high_hand_paid: 0, awards_paid_count: 0, awards_paid_amount: 0, awards_voided_count: 0, awards_voided_amount: 0, cage_paid_out: 0, cage_voided: 0 },
    } } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/promotions');
  await page.getByRole('button', { name: 'Ledger', exact: true }).click();
  await page.getByLabel('From Business Day').fill('2026-12-01');
  const ledger = page.getByTestId('promotions-ledger');
  const dropRow = ledger.getByRole('row').filter({ hasText: 'Jackpot Drop' });
  await expect(dropRow).toContainText('Jackpot: Bad Beat Jackpot', { timeout: 60000 });
  await expect(dropRow).toContainText('$250.00');
  await expect(ledger.getByText('Pool Closed With $1,200 Left In It')).toBeVisible();
  await expect(page.getByTestId('drops-not-itemized')).toContainText('Drops Before Dec 11 Are Not Itemized');
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(400);
      await ledger.getByText('Pool Closed With $1,200 Left In It').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/promotions-ledger-progressive-${width}.png`, timeout: 60000 });
    }
  }
});

test('a bad beat payout links the loser and winner from their scanned cards; a typed name unlinks', async ({ page, baseURL }) => {
  const state: State = { role: 'owner', empty: true, sent: [] };
  await fixture(page, baseURL, state);
  const cards: Record<string, { id: string; first_name: string; last_name: string }> = {
    'MBR-1001': { id: '11111111-1111-4111-8111-111111111111', first_name: 'Ana', last_name: 'Loser' },
    'MBR-1002': { id: '22222222-2222-4222-8222-222222222222', first_name: 'Wes', last_name: 'Winner' },
  };
  await page.route('**/api/commander/members/scan', (route) => {
    const code = route.request().postDataJSON()?.qr_code;
    const member = cards[code];
    return route.fulfill({ status: member ? 200 : 404, json: member ? { success: true, data: { member } } : { success: false } });
  });
  await page.route('**/api/commander/promotions', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    state.sent.push({ method: 'POST', path: '/promotions', body: req.postDataJSON() });
    return route.fulfill({ json: { success: true, data: { cage_recorded: true }, message: 'Bad Beat Jackpot Paid' } });
  });
  const scan = (code: string) => page.evaluate((c) => {
    window.dispatchEvent(new CustomEvent('commander-hardware-scan', { cancelable: true, detail: { kind: 'member_card', code: c, raw: c } }));
  }, code);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/promotions');
  await page.getByRole('button', { name: 'Pay Out BBJ', exact: true }).first().click({ timeout: 60000 });
  const modal = page.getByRole('dialog', { name: 'Pay Out Bad Beat Jackpot' });
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('bbj-loser-link')).toHaveAttribute('data-linked', 'false');

  await scan('MBR-1001');
  await expect(modal.getByTestId('bbj-loser-link')).toHaveAttribute('data-linked', 'true');
  await scan('MBR-1002');
  await expect(modal.getByTestId('bbj-winner-link')).toHaveAttribute('data-linked', 'true');
  await expect(modal.getByText('Linked To Their Member Card')).toHaveCount(2);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/bbj-linked.png` });

  // A name typed over the scanned winner is no longer that member.
  const winnerInput = modal.locator('input[type="text"]').nth(1);
  await winnerInput.fill('Someone Else');
  await expect(modal.getByTestId('bbj-winner-link')).toHaveAttribute('data-linked', 'false');

  await modal.getByTestId('confirm-jackpot-payout-btn').click();
  await expect.poll(() => state.sent.filter((x) => x.body?.action === 'payout_jackpot').length).toBe(1);
  const sent = state.sent.find((x) => x.body?.action === 'payout_jackpot').body;
  expect(sent).toMatchObject({ loser_name: 'Ana Loser', loser_member_id: cards['MBR-1001'].id, winner_name: 'Someone Else' });
  expect(sent.winner_member_id).toBeUndefined();
});

test('a quick drop sends the amount on screen, once, and shows a ledger warning', async ({ page, baseURL }) => {
  const state: State = { role: 'owner', empty: true, sent: [] };
  await fixture(page, baseURL, state);
  await page.route('**/api/commander/promotions', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    state.sent.push({ method: 'POST', path: '/promotions', body: req.postDataJSON() });
    await new Promise((r) => setTimeout(r, 300));
    return route.fulfill({ json: { success: true, jackpot: { id: 'j1', name: 'Bad Beat Jackpot', current_amount: 48350, status: 'active' }, ledger_recorded: false, ledger_warning: 'Drop Saved; Ledger Entry Not Recorded', message: 'Added $100 Drop To Jackpot' } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/promotions');
  const quick = page.getByRole('button', { name: '+$100', exact: true });
  await expect(quick).toBeVisible({ timeout: 60000 });
  await quick.dblclick();
  await expect(page.getByText('Drop Saved; Ledger Entry Not Recorded')).toBeVisible();
  const drops = state.sent.filter((s) => s.body?.action === 'add_drop');
  expect(drops).toHaveLength(1);
  expect(drops[0].body).toMatchObject({ drop_amount: 100, expected_amount: 48250, jackpot_id: 'j1' });
});

test('every tab loads its own content the first time it is opened, with no page error', async ({ page, baseURL }) => {
  const state: State = { role: 'owner', empty: true, sent: [] };
  await fixture(page, baseURL, state);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/promotions');
  await expect(page.getByText('Progressive Bad Beat Jackpot (BBJ)')).toBeVisible({ timeout: 60000 });
  await expect(page.getByText('High Hand Every Hour').first()).toBeVisible();
  await page.getByRole('button', { name: 'High Hands', exact: true }).click();
  await expect(page.getByText('No High Hands Recorded Yet')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Promo Codes', exact: true }).click();
  await expect(page.getByText('No Promo Codes Yet')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Analytics', exact: true }).click();
  await expect(page.getByText('Promotions Analytics')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Promotions', exact: true }).click();
  await expect(page.getByText('Progressive Bad Beat Jackpot (BBJ)')).toBeVisible();
  expect(errors).toEqual([]);
});
