/**
 * CLOSE DAY AND SHIFT HANDOFF, END TO END (2026-12-18).
 *
 * The room below is kept here, the way the routes keep it: one close per day,
 * one handoff per key, an answer that can be lost after it was recorded. What
 * the routes themselves do with a key is tests/unit/closeDayAndHandoffLostAnswer.test.js.
 */
import { test, expect, type BrowserContext, type Page, type Route } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, VENUE_ID } from './staffDeviceFixtures';

// Safari's engine draws in software here; see cashier-every-window.spec.ts.
test.use({ video: 'off', serviceWorkers: 'block', deviceScaleFactor: 1 });
test.setTimeout(300_000);

const DAY = '2026-12-18';
const HANDOFF = 'c0000000-0000-4000-8000-000000000001';
const WIDTHS = [390, 1280];
const UUID = /^[0-9a-f-]{36}$/;
// An open drawer's expected cash never leaves the route. If it ever does, the page still must not print it.
const LEAK = 7777.77;

type Sent = { key: string; method: string; body: Record<string, any> };
type Answer = { status: number; body: object } | 'lost' | 'recorded-then-lost' | 'bad-gateway';

function newRoom() {
  return {
    openDrawer: false, cashIn: 1000, closes: [] as any[], roomOpen: true, handoffs: [] as any[], adjustments: 0,
    sent: [] as Sent[], next: [] as Answer[], lookupsDown: false, lookups: 0, role: 'manager',
  };
}
type Room = ReturnType<typeof newRoom>;

const drawers = () => [
  { staff_name: 'Dana Cole', status: 'closed', opening_cash: 300, expected_cash: 812, counted_cash: 810, variance: -2 },
  { staff_name: 'Riley Stone', status: 'open', opening_cash: 250, expected_cash: LEAK, counted_cash: null, variance: null },
];
const cage = (room: Room) => ({
  opening_bank: 500, opening_bank_recorded: true, cash_in: room.cashIn, cash_out_cash: 200, promo_payout_cash: 0,
  total_buy_ins: room.cashIn, total_cash_outs: 200, net_drop: room.cashIn - 200, expected_cash_drawer: 300 + room.cashIn,
  outstanding_card_minutes: 60,
});
const handoffRow = (id: string, over = {}) => ({
  id, venue_id: VENUE_ID, status: 'pending', outgoing_staff_name: 'Morgan Day', incoming_staff_name: null, created_at: new Date().toISOString(),
  open_tables_count: 1, active_players_count: 6, waitlist_count: 0, open_incidents_count: 0, notes: 'Table 4 Short A Dealer', table_snapshot: [],
  cage_snapshot: { ...cage(newRoom()), cash_drawer_count: null, cash_variance: null, drawers: drawers() }, ...over,
});

async function start(page: Page, context: BrowserContext, baseURL: string | undefined, path: string, room: Room) {
  await context.addInitScript(() => {
    const w = window as any;
    w.__printed = [];
    w.open = () => ({ document: { write: (html: string) => w.__printed.push(html), close() {}, querySelector: () => null }, focus() {}, print() {}, closed: false });
    window.print = () => {};
  });
  await fakeRoom(context, baseURL, (p) => {
    if (p === '/tables') return { tables: [] };
    if (p === '/waitlist') return { entries: [] };
    if (p === '/reports/daily') return { report: { summary: {} } };
    if (p === '/floor/closeout-checklist') return { items: [], blocking_count: 0 };
    if (p === '/cashier/drawers') return { drawers: room.openDrawer ? [{ id: 'd1', staff_name: 'Riley Stone', status: 'open', opening_cash: 250, expected_cash: LEAK }] : [] };
    return undefined;
  });
  const is = (name: string) => (url: URL) => new RegExp(`/api/(commander/)?${name}$`).test(url.pathname);
  await context.route(is('staff/verify-pin'), async (route) => {
    const pin = route.request().postDataJSON()?.pin_code;
    room.sent.push({ key: '', method: 'PIN', body: { pin } });
    return route.fulfill({ json: { success: true, data: { valid: true, staff: { id: 's-1', display_name: 'Morgan Day', role: room.role, sig: 'x' } } } });
  });
  const answer = async (route: Route, record: () => { status: number; body: object }) => {
    const planned = room.next.shift();
    if (planned === 'lost') return route.abort('connectionreset');
    if (planned && typeof planned === 'object') return route.fulfill({ status: planned.status, json: planned.body });
    const done = record();
    if (planned === 'recorded-then-lost') return route.abort('connectionreset');
    if (planned === 'bad-gateway') return route.fulfill({ status: 502, body: 'Bad Gateway' });
    return route.fulfill({ status: done.status, json: done.body });
  };
  const lookup = async (route: Route, find: (key: string) => object | null) => {
    room.lookups += 1;
    if (room.lookupsDown) return route.abort('internetdisconnected');
    return route.fulfill({ json: { success: true, data: find(new URL(route.request().url()).searchParams.get('attempt_key')!) } });
  };
  const note = (route: Route): Sent => {
    const sent = { key: route.request().headers()['x-idempotency-key'] || '', method: route.request().method(), body: route.request().postDataJSON() };
    room.sent.push(sent);
    return sent;
  };
  await context.route(is('close-day'), async (route) => {
    if (route.request().method() === 'GET') {
      if (route.request().url().includes('attempt_key=')) {
        return lookup(route, (key) => {
          const close = room.closes.find((c) => c.key === key);
          return { recorded: Boolean(close) || (room.closes[0]?.totals.adjustments || []).some((a: any) => a.id === key), close: close || null, room_open: room.roomOpen };
        });
      }
      return route.fulfill({ json: { success: true, data: {
        closes: room.closes, today_key: DAY, variance_threshold: 25, period_lock: room.closes.length ? { locked: true, close_date: DAY, closed_by_name: 'Morgan Day' } : { locked: false },
        summary: { room_open: room.roomOpen, cage: cage(room), revenue: {}, readiness: { clocked_in_staff: [{ id: 'c1', staff_name: 'Riley Stone' }] } },
      } } });
    }
    const { key, body } = note(route);
    if (body.action === 'reopen_day') return answer(route, () => { room.roomOpen = true; return { status: 200, body: { success: true, data: { room_open: true, restore_available: null } } }; });
    if (body.action === 'record_adjustment') {
      return answer(route, () => {
        const list = room.closes[0].totals.adjustments;
        if (!list.some((a: any) => a.id === key)) list.push({ id: key, category: body.category, amount_delta: body.amount_delta, reason: body.reason });
        return { status: 201, body: { success: true, data: { adjustments: list } } };
      });
    }
    return answer(route, () => {
      const mine = room.closes.find((c) => c.key === key);
      if (!mine && room.closes.length) return { status: 409, body: { success: false, error: { code: 'PERIOD_LOCKED', message: 'Business Day Already Closed And Period Locked. Submit A Manager Adjusting Entry Instead.' } } };
      if (!mine) {
        room.closes.push({ key, id: 'close-1', close_date: DAY, closed_by_name: 'Morgan Day', totals: { adjustments: [] } });
        room.roomOpen = false;
      }
      return { status: 200, body: { success: true, ...(mine ? { replayed: true } : {}), data: { close: room.closes[0], room_open: false } } };
    });
  });
  await context.route(is('shift-handoff'), async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      if (route.request().url().includes('attempt_key=')) {
        return lookup(route, (key) => { const handoff = room.handoffs.find((h) => h.id === key) || null; return { recorded: Boolean(handoff), handoff }; });
      }
      return route.fulfill({ json: { success: true, data: {
        handoffs: room.handoffs, staff_roster: [{ id: 's-2', display_name: 'Avery Night', role: 'floor' }],
        live_preview: { tables_count: 1, total_players: 6, waitlist_count: 0, incidents_count: 0, cage_summary: { ...cage(room), drawers: drawers() } },
      } } });
    }
    const { key, body } = note(route);
    if (method === 'POST') {
      return answer(route, () => {
        let row = room.handoffs.find((h) => h.id === key);
        const status = row ? 200 : 201;
        if (!row) { row = handoffRow(key, { notes: body.notes }); room.handoffs.unshift(row); }
        return { status, body: { success: true, data: { handoff: row } } };
      });
    }
    return answer(route, () => {
      const row = room.handoffs.find((h) => h.id === body.handoff_id);
      Object.assign(row, { status: 'acknowledged', incoming_staff_name: 'Avery Night', acknowledged_at: new Date().toISOString() });
      return { status: 200, body: { success: true, data: { handoff: row } } };
    });
  });
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
  // The section gate takes a PIN of its own; only the page's own requests count.
  room.sent.length = 0;
}

const closesSent = (room: Room) => room.sent.filter((s) => s.method === 'POST' && !s.body.action);
const dialogs = (page: Page) => page.locator('[role="dialog"]:visible');
const onPage = (page: Page) => new URL(page.url()).pathname;
async function fastPin(page: Page, pin: string) {
  for (const digit of pin) { await page.keyboard.press(digit); await page.waitForTimeout(90); }
}
async function shownDigits(page: Page, n: number) {
  await expect.poll(() => page.locator('[data-pin-pad]').evaluate((pad) => [...pad.previousElementSibling!.children].filter((d) => d.textContent === '*').length)).toBe(n);
}
async function fits(page: Page, what: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} does not scroll sideways`).toBeLessThanOrEqual(1);
}
/** Every key in the page body (not the shared header, dock or page bar), at phone width. */
async function thumbSized(page: Page, what: string) {
  const small = await page.locator('.cmd-page-bar ~ * button:visible, .cmd-page-bar ~ * a[href]:visible, .cmd-page-bar button:visible, [role="dialog"] button:visible').evaluateAll((nodes) => nodes
    .map((node) => { const r = node.getBoundingClientRect(); return { name: (node.getAttribute('aria-label') || node.textContent || '').trim().slice(0, 50), w: Math.round(r.width), h: Math.round(r.height) }; })
    .filter((k) => k.h < 44 || k.w < 24).map((k) => `${k.name} ${k.w}x${k.h}`));
  expect(small, `${what}: keys smaller than a thumb`).toEqual([]);
}
async function holdsKeyboard(page: Page, name: string | RegExp) {
  const dialog = page.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  const holds = () => dialog.evaluate((node) => node.contains(document.activeElement));
  await expect.poll(holds, { message: `${name} takes the keyboard` }).toBe(true);
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press(i % 4 === 3 ? 'Shift+Tab' : 'Tab');
    expect(await holds(), `${name} keeps the keyboard after ${i + 1} Tabs`).toBe(true);
  }
  return dialog;
}

/** Step 1 to sign-off, with a drawer that counts `count`. */
async function toSignOff(page: Page, count = '1300') {
  await page.getByRole('button', { name: /^Next: Z-Report/ }).click();
  await page.getByLabel('Actual Cash Drawer Count ($)').fill(count);
  await page.getByRole('button', { name: /^Next: Manager Sign-Off/ }).click();
  // A day that is already closed asks for the owner instead.
  await expect(page.getByRole('heading', { name: /^(Manager|Owner Override) Sign-Off$/ })).toBeVisible();
}

test.describe('Close Day', () => {
  for (const width of WIDTHS) {
    test(`an open drawer holds the close by name, then a blind count closes the day once (${width}px)`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height: 900 });
      const room = newRoom();
      room.openDrawer = true;
      await start(page, context, baseURL, '/commander/close-day', room);
      await expect(page.getByText('1 Drawer(s) To Count And Close (Riley Stone)')).toBeVisible();
      await expect(page.getByText('7,777')).toHaveCount(0);
      const next = page.getByRole('button', { name: /^Next: Z-Report/ });
      await expect(next).toBeDisabled();
      await expect(page.locator('[data-pin-pad]')).toHaveCount(0);
      await fits(page, 'the checklist');
      if (width === 390) await thumbSized(page, 'the checklist');

      room.openDrawer = false;
      await page.getByRole('button', { name: 'Refresh Room Status' }).click();
      await expect(page.getByText('No Cashier Drawer Is Open')).toBeVisible();
      await next.click();

      await page.getByRole('button', { name: 'Blind Count Mode' }).click();
      await expect(page.getByText('System Expected Cage Balance Is Hidden')).toBeVisible();
      const banner = page.getByTestId('close-day-cage-reconciliation-banner');
      await expect(banner).toContainText('Expected Cash Drawer: Hidden');
      await expect(banner).toContainText('Net Drop: Hidden');
      await expect(page.getByText('$1,300.00'), 'the expected cash is hidden until the count is in').toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Submit Blind Count To Continue' })).toBeDisabled();
      await page.getByLabel('$100 Bill Count').fill('12');
      await page.getByRole('button', { name: 'Increase $50 Bill' }).click();
      if (width === 390) await thumbSized(page, 'the blind count');
      await fits(page, 'the blind count');
      await page.getByRole('button', { name: 'Submit Blind Count', exact: true }).click();
      await expect(page.getByText('-$50.00').first()).toBeVisible();

      await expect(page.getByRole('button', { name: 'Manager PIN Co-Sign Required To Continue' })).toBeDisabled();
      await page.getByLabel('Manager Co-Sign PIN').click();
      await fastPin(page, '4321');
      await page.keyboard.press('Enter');
      await expect(page.getByText('Manager PIN Co-Sign Verified: Morgan Day')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Enter Variance Reason To Continue' })).toBeDisabled();
      await page.getByLabel(/^Variance Reason Required/).fill('One Bundle Was Short A Bill');
      await page.getByRole('button', { name: /^Next: Manager Sign-Off/ }).click();

      await expect(page.locator('[data-pin-pad]')).toBeVisible();
      if (width === 390) await thumbSized(page, 'sign-off');
      await fits(page, 'sign-off');
      room.sent.length = 0;
      await page.locator('[data-pin-pad]').getByRole('button', { name: '1', exact: true }).click();
      await shownDigits(page, 1);
      await page.waitForTimeout(400);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(200);
      await shownDigits(page, 1);
      await fastPin(page, '234');
      await shownDigits(page, 4);
      expect(room.sent, 'nothing is sent before Enter').toEqual([]);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: 'Business Day Closed' })).toBeVisible();
      await page.waitForTimeout(600);
      expect(room.sent.map((s) => s.method)).toEqual(['PIN', 'POST']);
      expect(room.sent[0].body.pin).toBe('1234');
      expect(closesSent(room)[0].key).toMatch(UUID);
      expect(closesSent(room)[0].body).toMatchObject({
        venue_id: VENUE_ID, counted_cash: 1250, variance_reason: 'One Bundle Was Short A Bill', cash_variance: -50,
        report_snapshot: { blind_count_mode: true, blind_cosign_by: 'Morgan Day' },
      });
      if (width === 390) await thumbSized(page, 'the closed day');
      await fits(page, 'the closed day');
      expect(onPage(page)).toBe('/commander/close-day');
    });
  }

  test('a close whose answer is lost is looked up and shown as closed, without a second close', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/close-day', room);
    await toSignOff(page);
    room.next = ['recorded-then-lost'];
    await fastPin(page, '1234');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('lost-answer')).toContainText('Checking Whether It Was Recorded');
    await expect(page.getByRole('heading', { name: 'Business Day Closed' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('lost-answer')).toHaveCount(0);
    expect(closesSent(room)).toHaveLength(1);
    expect(room.closes).toHaveLength(1);
  });

  test('with no connection staff are told, and confirming again repeats the same close, even after the screen saw it locked', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/close-day', room);
    await toSignOff(page);
    room.next = ['bad-gateway'];
    room.lookupsDown = true;
    await fastPin(page, '1234');
    await page.keyboard.press('Enter');
    const notice = page.getByTestId('lost-answer');
    await expect(notice).toHaveAttribute('data-state', 'unknown', { timeout: 30_000 });
    await expect(notice).toContainText('It Will Not Be Recorded Twice');
    // The screen learns the day is locked. A manager confirming their own close is not amending it.
    await page.getByRole('button', { name: 'Refresh Room Status' }).click();
    await expect(page.getByRole('heading', { name: 'Owner Override Sign-Off' })).toBeVisible();
    await shownDigits(page, 4);
    await page.getByRole('button', { name: 'Confirm Close & Lock Room' }).click();
    await expect(page.getByRole('heading', { name: 'Business Day Closed' })).toBeVisible();
    const sent = closesSent(room);
    expect(sent).toHaveLength(2);
    expect(sent[1].key, 'the retry is the same close').toBe(sent[0].key);
    expect(sent[1].body.override_owner_pin).toBeUndefined();
    expect(room.closes).toHaveLength(1);
  });

  test('an amendment whose answer was lost goes out again as the same amendment, with the owner PIN', async ({ page, context, baseURL }) => {
    const room = newRoom();
    room.role = 'owner';
    room.closes = [{ key: 'x', id: 'close-1', close_date: DAY, closed_by_name: 'Morgan Day', totals: { adjustments: [] } }];
    await start(page, context, baseURL, '/commander/close-day', room);
    await toSignOff(page);
    room.next = ['lost', { status: 200, body: { success: true, data: { close: room.closes[0], room_open: false } } }];
    await fastPin(page, '1234');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('lost-answer')).toHaveAttribute('data-state', 'not_recorded', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Confirm Close & Lock Room' }).click();
    await expect(page.getByRole('heading', { name: 'Business Day Closed' })).toBeVisible();
    const sent = closesSent(room);
    expect(sent.map((s) => s.body.override_owner_pin)).toEqual(['1234', '1234']);
    expect(sent[1].key).toBe(sent[0].key);
  });

  test('a lost close is never turned into an amendment of the close another device filed', async ({ page, context, baseURL }) => {
    const room = newRoom();
    room.role = 'owner';
    await start(page, context, baseURL, '/commander/close-day', room);
    await toSignOff(page);
    room.next = ['lost'];
    await fastPin(page, '1234');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('lost-answer')).toHaveAttribute('data-state', 'not_recorded', { timeout: 30_000 });
    room.closes = [{ key: 'theirs', id: 'close-1', close_date: DAY, closed_by_name: 'Sam Second', totals: { adjustments: [] } }];
    await page.getByRole('button', { name: 'Refresh Room Status' }).click();
    await expect(page.getByRole('heading', { name: 'Owner Override Sign-Off' })).toBeVisible();
    await page.getByRole('button', { name: 'Confirm Close & Lock Room' }).click();
    await expect(page.locator('main').getByText('Business Day Already Closed And Period Locked. Submit A Manager Adjusting Entry Instead.')).toBeVisible();
    expect(closesSent(room)[1].body.override_owner_pin).toBeUndefined();
    // Told it is locked, the owner may amend it knowingly: a new press.
    room.next = [{ status: 200, body: { success: true, data: { close: room.closes[0], room_open: false } } }];
    await fastPin(page, '1234');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Business Day Closed' })).toBeVisible();
    const sent = closesSent(room);
    expect(sent[2].body.override_owner_pin).toBe('1234');
    expect(sent[2].key).not.toBe(sent[1].key);
  });

  test('a close that never arrived says so, and the next press files it', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/close-day', room);
    await toSignOff(page);
    room.next = ['lost'];
    await fastPin(page, '1234');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('lost-answer')).toHaveAttribute('data-state', 'not_recorded', { timeout: 30_000 });
    expect(room.closes).toHaveLength(0);
    await page.getByRole('button', { name: 'Confirm Close & Lock Room' }).click();
    await expect(page.getByRole('heading', { name: 'Business Day Closed' })).toBeVisible();
    expect(room.closes).toHaveLength(1);
  });

  test('a refusal is said in plain words, goes where it can be answered, and the typed count stays', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/close-day', room);
    const refuse = async (status: number, code: string, message: string) => {
      room.next = [{ status, body: { success: false, error: { code, message } } }];
      await fastPin(page, '1234');
      await page.keyboard.press('Enter');
    };
    const count = page.getByLabel('Actual Cash Drawer Count ($)');

    await toSignOff(page, '1300');
    const reason = 'Cash Variance Exceeds Threshold. Enter A Variance Reason Before Closing The Day.';
    await refuse(400, 'VARIANCE_REASON_REQUIRED', reason);
    await expect(page.getByTestId('close-refusal')).toHaveText(reason);
    await expect(count).toHaveValue('1300');
    await page.getByLabel(/^Variance Reason Required/).fill('A Late Buy-In Was Rung After The Count');
    await page.getByRole('button', { name: /^Next: Manager Sign-Off/ }).click();

    const busy = 'Room Is Not Clear: 1 Cashier Drawer(s) Not Closed. Return To The Checklist And Clear The Room First.';
    await refuse(409, 'ROOM_NOT_CLEAR', busy);
    await expect(page.getByTestId('close-refusal')).toHaveText(busy);
    await expect(page.getByRole('heading', { name: 'Room Readiness Check' })).toBeVisible();
    await page.getByRole('button', { name: /^Next: Z-Report/ }).click();
    await expect(count).toHaveValue('1300');
    await page.getByRole('button', { name: /^Next: Manager Sign-Off/ }).click();

    const locked = 'Business Day Already Closed And Period Locked. Submit A Manager Adjusting Entry Instead.';
    await refuse(409, 'PERIOD_LOCKED', locked);
    await expect(page.locator('main').getByText(locked)).toBeVisible();
    await page.getByRole('button', { name: 'Back To Z-Report' }).click();
    await expect(count).toHaveValue('1300');
    const keys = closesSent(room).map((s) => s.key);
    expect(new Set(keys).size, 'a refused close is over; the next press is a new one').toBe(3);
    expect(onPage(page)).toBe('/commander/close-day');
  });

  test('the opening bank recorded at Open Day is the one used, as the server does', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/close-day', room);
    await page.getByRole('button', { name: /^Next: Z-Report/ }).click();
    const bank = page.getByLabel('Starting Cage Bank ($)');
    await expect(bank).toHaveValue('500');
    await expect(bank, 'a typed bank would be ignored by the server and refuse the close').not.toBeEditable();
  });

  test('a draft tape of an uncounted drawer does not say it was counted', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await context.addInitScript(() => {
      new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
        if ((n as Element).tagName === 'IFRAME') setTimeout(() => { try { (window as any).__printed.push((n as HTMLIFrameElement).contentDocument?.documentElement.outerHTML || (n as HTMLIFrameElement).srcdoc); } catch { /* not a print frame */ } }, 50);
      }))).observe(document, { childList: true, subtree: true });
    });
    await start(page, context, baseURL, '/commander/close-day', room);
    await page.getByRole('button', { name: /^Next: Z-Report/ }).click();
    await page.getByTestId('close-day-print-ztape-btn').click();
    await expect.poll(() => page.evaluate(() => (window as any).__printed.join(''))).toContain('OVER / SHORT');
    const tape = await page.evaluate(() => (window as any).__printed.join(''));
    expect(tape).toMatch(/Actual Counted:<\/span><span class="b">Not Counted/);
    expect(tape).toMatch(/OVER \/ SHORT:<\/span><span>Not Counted/);
  });

  for (const width of WIDTHS) {
    test(`a closed day: adjusting entry, reopen, and every window holds the keyboard (${width}px)`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height: 900 });
      const room = newRoom();
      room.closes = [{ key: 'x', id: 'close-1', close_date: DAY, closed_by_name: 'Morgan Day', totals: { adjustments: [] } }];
      room.roomOpen = false;
      await start(page, context, baseURL, '/commander/close-day', room);
      await expect(page.getByText('Business Day Locked')).toBeVisible();

      await page.getByRole('button', { name: 'Record Adjusting Entry' }).click();
      await page.getByLabel('Dollar Delta (+/-)').fill('-25');
      await page.getByLabel('Audit Reason (Minimum 10 Characters)').fill('One Bundle Was Short A Bill');
      if (width === 390) await thumbSized(page, 'the adjusting entry');
      await fits(page, 'the adjusting entry');
      room.lookupsDown = true;
      room.next = ['recorded-then-lost'];
      await page.getByRole('button', { name: 'Post Adjusting Entry' }).click();
      await expect(page.getByTestId('lost-answer')).toContainText(`Adjusting Entry For ${DAY}`);
      // Pressed again before the answer is known: the same entry, not a second $25.
      await page.getByRole('button', { name: 'Post Adjusting Entry' }).click();
      await expect(page.getByText('Recorded Adjusting Entries (1)')).toBeVisible();
      room.lookupsDown = false;
      const posted = room.sent.filter((s) => s.body.action === 'record_adjustment');
      expect(posted).toHaveLength(2);
      expect(posted[1].key).toBe(posted[0].key);
      expect(room.closes[0].totals.adjustments).toHaveLength(1);

      const windows: Array<[key: string | RegExp, dialog: string]> = [
        [/Vault & Markers/, 'Cage Vault And Player Markers'],
        ['Clock Out All', 'Clock Out Remaining Staff?'],
        ['Reopen Room', 'Reopen Locked Business Day'],
      ];
      for (const [key, name] of windows) {
        const opener = page.getByRole('button', { name: key }).first();
        await opener.click();
        await holdsKeyboard(page, name);
        await fits(page, name);
        if (width === 390 && name !== 'Cage Vault And Player Markers') await thumbSized(page, name);
        await page.keyboard.press('Escape');
        await expect(dialogs(page)).toHaveCount(0);
        expect(onPage(page)).toBe('/commander/close-day');
      }

      await page.getByRole('button', { name: 'Reopen Room' }).click();
      const reopen = page.getByRole('dialog', { name: 'Reopen Locked Business Day' });
      room.next = [{ status: 403, body: { success: false, error: { code: 'OWNER_PIN_REQUIRED', message: 'Valid Owner PIN Required To Reopen Closed Day' } } }];
      await reopen.getByLabel('4-Digit Owner PIN').click();
      await fastPin(page, '1111');
      await page.keyboard.press('Enter');
      await expect(reopen).toContainText('Valid Owner PIN Required To Reopen Closed Day');
      await reopen.getByLabel('4-Digit Owner PIN').click();
      await fastPin(page, '4321');
      await page.keyboard.press('Enter');
      await expect(dialogs(page)).toHaveCount(0);
      await expect(page.getByText('Business Day Locked')).toHaveCount(0);
      expect(room.sent.filter((s) => s.body.action === 'reopen_day').map((s) => s.body.owner_pin)).toEqual(['1111', '4321']);
      expect(onPage(page)).toBe('/commander/close-day');
    });
  }

  test('a window open over sign-off keeps the PIN pad out of reach', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/close-day', room);
    await toSignOff(page);
    room.sent.length = 0;
    const openers = page.locator('[data-page-help]');
    await openers.first().click();
    await expect(dialogs(page)).toHaveCount(1);
    await fastPin(page, '1234');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    expect(room.sent, 'keys pressed in the help window never sign the close').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialogs(page)).toHaveCount(0);
    await shownDigits(page, 0);
  });

  test('the only ways off Close Day are its labelled exits', async ({ page, context, baseURL }) => {
    const room = newRoom();
    room.openDrawer = true;
    await start(page, context, baseURL, '/commander/close-day', room);
    await page.getByRole('button', { name: 'Open Cashier', exact: true }).click();
    await expect.poll(() => onPage(page)).toBe('/commander/cashier');
    room.openDrawer = false;
    await page.goto('/commander/close-day', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    await page.getByRole('button', { name: /^Next: Z-Report/ }).click();
    await page.getByTestId('close-day-open-cashier-btn').click();
    await expect.poll(() => onPage(page)).toBe('/commander/cashier');
    await page.goto('/commander/close-day', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    await page.getByRole('button', { name: /^Next: Z-Report/ }).click();
    const labels = await page.locator('main button:visible').evaluateAll((nodes) => nodes.map((n) => (n.getAttribute('aria-label') || n.textContent || '').trim()));
    for (const label of [...new Set(labels)].filter((l) => l && !/^Back To|^Next|^Open Cashier Station$/.test(l))) {
      const key = page.getByRole('button', { name: label, exact: true }).first();
      if (!(await key.isVisible().catch(() => false)) || !(await key.isEnabled())) continue;
      await key.click();
      await page.waitForTimeout(200);
      expect(onPage(page), `${label} stays on Close Day`).toBe('/commander/close-day');
      if (await dialogs(page).count()) await page.keyboard.press('Escape');
    }
  });
});

test.describe('Shift Handoff', () => {
  const openCreate = async (page: Page) => { await page.getByRole('button', { name: /^Create Handoff/ }).click(); };
  const posts = (room: Room) => room.sent.filter((s) => s.method === 'POST');
  const signs = (room: Room) => room.sent.filter((s) => s.method === 'PATCH');

  for (const width of WIDTHS) {
    test(`drawers are listed without an open one's expected cash, and a handoff is filed once and signed (${width}px)`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height: 900 });
      const room = newRoom();
      await start(page, context, baseURL, '/commander/shift-handoff', room);
      if (width === 390) await thumbSized(page, 'the menu');
      await openCreate(page);
      const listed = page.getByTestId('handoff-drawer');
      await expect(listed).toHaveText(['Dana Cole: Drawer Closed, $810.00 Counted, -$2.00 Difference', 'Riley Stone: Drawer Open, $250.00 Opening Cash']);
      const noLeak = async () => expect(await page.locator('body').innerText()).not.toContain('7,777');
      await noLeak();
      await fits(page, 'the new handoff');
      if (width === 390) await thumbSized(page, 'the new handoff');

      await page.getByLabel('Floor Notes *').fill('Table 4 Short A Dealer');
      await page.getByLabel(/^Cash Drawer Count/).fill('1290');
      await page.getByLabel('Incoming Manager / Floor (Optional)').selectOption('s-2');
      await page.getByRole('button', { name: 'Submit Handoff' }).dblclick();
      await expect(page.getByText('Shift Handoff Submitted')).toBeVisible();
      expect(posts(room)).toHaveLength(1);
      expect(posts(room)[0].key).toMatch(UUID);
      expect(posts(room)[0].body).toMatchObject({ venue_id: VENUE_ID, notes: 'Table 4 Short A Dealer', cash_drawer_count: 1290, incoming_staff_id: 's-2' });

      // The incoming shift reads the same drawers, on screen and on paper.
      await page.getByRole('button', { name: /^Morgan Day/ }).click();
      await expect(page.getByTestId('saved-handoff-drawer')).toHaveText(['Dana Cole: Drawer Closed, $810.00 Counted, -$2.00 Difference', 'Riley Stone: Drawer Open, $250.00 Opening Cash']);
      await noLeak();
      await page.getByRole('button', { name: 'Print Handoff' }).click();
      const paper = await page.evaluate(() => (window as any).__printed.join(''));
      expect(paper).toContain('Riley Stone');
      expect(paper).toContain('Drawer Open, $250.00 Opening Cash');
      expect(paper).toContain('Drawer Closed, $810.00 Counted, -$2.00 Difference');
      expect(paper).not.toContain('7,777');
      await fits(page, 'the saved handoff');
      if (width === 390) await thumbSized(page, 'the saved handoff');

      await page.getByRole('button', { name: /^Acknowledge Handoff/ }).click();
      await holdsKeyboard(page, 'Incoming Shift PIN Sign-Off');
      if (width === 390) await thumbSized(page, 'the PIN window');
      await fits(page, 'the PIN window');
      await page.keyboard.press('Escape');
      await expect(dialogs(page)).toHaveCount(0);

      await page.getByRole('button', { name: /^Acknowledge Handoff/ }).click();
      const pad = page.getByRole('dialog', { name: 'Incoming Shift PIN Sign-Off' });
      await pad.getByRole('button', { name: '7', exact: true }).click();
      await page.waitForTimeout(400);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(200);
      await shownDigits(page, 1);
      expect(signs(room)).toEqual([]);
      await fastPin(page, '314');
      await shownDigits(page, 4);
      await page.keyboard.press('Enter');
      await expect(page.getByText('Handoff Acknowledged By Avery Night')).toBeVisible();
      await expect(dialogs(page)).toHaveCount(0);
      expect(signs(room).map((s) => s.body.pin_code)).toEqual(['7314']);
      expect(onPage(page)).toBe('/commander/shift-handoff');
    });
  }

  test('a handoff whose answer is lost is found, and not filed again', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/shift-handoff', room);
    await openCreate(page);
    await page.getByLabel('Floor Notes *').fill('Short A Dealer');
    room.next = ['recorded-then-lost'];
    await page.getByRole('button', { name: 'Submit Handoff' }).click();
    await expect(page.getByTestId('lost-answer')).toContainText('Checking Whether It Was Recorded');
    await expect(page.getByText('Shift Handoff Submitted')).toBeVisible({ timeout: 20_000 });
    expect(posts(room)).toHaveLength(1);
    expect(room.handoffs).toHaveLength(1);
  });

  test('submitting again after a lost answer repeats the same handoff and keeps the notes until it is known', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/shift-handoff', room);
    await openCreate(page);
    const notes = page.getByLabel('Floor Notes *');
    await notes.fill('Short A Dealer');
    room.next = ['bad-gateway'];
    room.lookupsDown = true;
    await page.getByRole('button', { name: 'Submit Handoff' }).click();
    await expect(page.getByTestId('lost-answer')).toHaveAttribute('data-state', 'unknown', { timeout: 30_000 });
    await expect(notes).toHaveValue('Short A Dealer');
    await page.getByRole('button', { name: 'Submit Handoff' }).click();
    await expect(page.getByText('Shift Handoff Submitted')).toBeVisible();
    expect(posts(room)).toHaveLength(2);
    expect(posts(room)[1].key).toBe(posts(room)[0].key);
    expect(room.handoffs).toHaveLength(1);
    // The same words again are a new handoff.
    await page.getByRole('button', { name: 'Back To Menu' }).click();
    await openCreate(page);
    await notes.fill('Short A Dealer');
    await page.getByRole('button', { name: 'Submit Handoff' }).click();
    await expect.poll(() => room.handoffs.length).toBe(2);
  });

  test('a refused retry does not end a handoff whose first answer was lost', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/shift-handoff', room);
    await openCreate(page);
    await page.getByLabel('Floor Notes *').fill('Short A Dealer');
    room.lookupsDown = true;
    room.next = ['recorded-then-lost', { status: 403, body: { success: false, error: { code: 'FORBIDDEN', message: 'Supervisor Access Required' } } }];
    const submit = page.getByRole('button', { name: 'Submit Handoff' });
    await submit.click();
    await expect(page.getByTestId('lost-answer')).toBeVisible();
    await submit.click();
    await expect(page.getByText('Supervisor Access Required')).toBeVisible();
    await submit.click();
    await expect(page.getByText('Shift Handoff Submitted')).toBeVisible();
    expect(new Set(posts(room).map((s) => s.key)).size).toBe(1);
    expect(room.handoffs).toHaveLength(1);
  });

  test('a sign-off whose answer is lost is found, and the page says who signed', async ({ page, context, baseURL }) => {
    const room = newRoom();
    room.handoffs = [handoffRow(HANDOFF)];
    await start(page, context, baseURL, '/commander/shift-handoff', room);
    await page.getByRole('button', { name: 'Review & Acknowledge With PIN' }).click();
    await page.getByRole('button', { name: /^Acknowledge Handoff/ }).click();
    const pad = page.getByRole('dialog', { name: 'Incoming Shift PIN Sign-Off' });
    room.next = ['lost'];
    await fastPin(page, '7314');
    await page.keyboard.press('Enter');
    await expect(pad.getByTestId('lost-answer')).toHaveAttribute('data-state', 'not_recorded', { timeout: 30_000 });
    room.next = ['recorded-then-lost'];
    await pad.getByRole('button', { name: 'Confirm PIN' }).click();
    await expect(page.getByText('Handoff Acknowledged By Avery Night')).toBeVisible({ timeout: 20_000 });
    await expect(dialogs(page)).toHaveCount(0);
    expect(signs(room)).toHaveLength(2);
    expect(onPage(page)).toBe('/commander/shift-handoff');
  });

  test('the only ways off the handoff are its labelled links, and each goes where it says', async ({ page, context, baseURL }) => {
    const room = newRoom();
    await start(page, context, baseURL, '/commander/shift-handoff', room);
    await openCreate(page);
    const links = await page.getByRole('navigation', { name: 'Review Handoff Details' }).getByRole('link').evaluateAll((nodes) => nodes.map((n) => [n.textContent, n.getAttribute('href')]));
    expect(links).toEqual([
      ['Cash Transactions', '/commander/cashier'], ['Member Cards', '/commander/members'], ['Tables', '/commander/tables'],
      ['This Device’s Offline Actions', '/commander/system-info#offline-actions'],
    ]);
    await page.getByLabel('Floor Notes *').fill('Notes');
    for (const name of ['Print Cage Z-Tape', 'Refresh Handoffs', 'Back To Menu']) {
      await page.getByRole('button', { name }).first().click();
      await page.waitForTimeout(250);
      expect(onPage(page), `${name} stays on the handoff`).toBe('/commander/shift-handoff');
    }
    // Looking at the menu does not throw the typed handoff away.
    await openCreate(page);
    await expect(page.getByLabel('Floor Notes *')).toHaveValue('Notes');
  });
});
