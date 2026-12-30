import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

async function startDesk(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Form fixtures require a local app');
  const writes: { method: string; key?: string; body: Record<string, unknown> }[] = [];
  const pending: (() => void)[] = [];
  await page.context().routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'local-form-fixture', venue_id: 990001, role: 'owner', display_name: 'Fixture',
      venue_name: 'Fixture Room', auth_type: 'pin', pin_verified: true, sig: 'invalid-local-only',
      session_ts: now, expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Fixture Room', timezone: 'America/Chicago' }));
  });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      const plan = { id: 'local-plan', name: 'Weekly Membership', tier: 'weekly', price_weekly: 20, updated_at: '2026-12-01T00:00:00Z' };
      let data: unknown = {};
      if (path === '/membership-plans' || path === '/members' || path === '/members/enroll') {
        if (req.method() === 'GET') data = path === '/members' ? { members: [], total: 0 } : { plans: [plan] };
        else {
          writes.push({ method: req.method(), key: req.headers()['idempotency-key'], body: req.postDataJSON() });
          await new Promise<void>(resolve => pending.push(resolve));
          if (path === '/members/enroll') {
            data = {
              member: { id: 'local-created', first_name: 'Sample', last_name: 'Person', member_number: 'FIX-00001', qr_code: 'CMD-990001-1', membership_tier: 'weekly' },
              transaction: { id: 'tx-local-1', venue_id: 990001, type: 'membership', amount: 20, payment_method: 'cash', created_at: new Date().toISOString() },
              plan_name: 'Weekly Membership',
              expires_at: new Date(Date.now() + 7 * 864e5).toISOString(),
              amount_due: 20,
              amount_collected: 20,
              change_due: 0,
              cashier_name: 'Fixture',
              venue_name: 'Fixture Room',
              account_link: { status: 'invite_sent', email_sent: true },
            };
          } else {
            data = path === '/members' ? { member: { id: 'local-created', first_name: 'Sample', last_name: 'Person' } } : { plan };
          }
        }
      }
      return route.fulfill({ headers, json: { success: true, data } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return { writes, release: () => pending.splice(0).forEach(resolve => resolve()) };
}

test('Add Member protects drafts and sends one request from a short phone viewport', async ({ page, baseURL }) => {
  const desk = await startDesk(page, baseURL);
  await page.setViewportSize({ width: 390, height: 480 });
  await page.goto('/commander/members');
  const open = page.getByRole('button', { name: 'Add Member', exact: true }).first();
  await open.click();
  const modal = page.getByRole('dialog', { name: 'New Club Member' });
  for (const surface of [
    modal.getByRole('button', { name: /Scan ID.*Camera/i }),
    modal.getByPlaceholder('John', { exact: true }),
  ]) {
    const layers = await surface.evaluate(el => getComputedStyle(el).boxShadow.split(/,(?![^()]*\))/));
    expect(layers.some(layer => layer.includes('inset') && layer.includes('0px 1px 0px'))).toBe(true);
    expect(layers.some(layer => !layer.includes('inset') && /0px [2-9]px /.test(layer))).toBe(true);
  }
  await modal.getByLabel('Close Add Member').click();
  await expect(modal).toHaveCount(0);
  await open.click();
  await modal.getByPlaceholder('John', { exact: true }).fill('Sample');
  await modal.getByPlaceholder('Smith', { exact: true }).fill('Person');
  await modal.getByTestId('member-dob-input').fill('1990-05-15');
  const discard = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await modal.getByLabel('Close Add Member').click();
  await discard;
  await expect(modal.getByPlaceholder('John', { exact: true })).toHaveValue('Sample');
  await modal.getByTestId('supervisor-id-exception-toggle').click();
  await modal.getByTestId('id-exception-reason-input').fill('Temporary Paper Renewal ID');
  await modal.getByTestId('id-exception-pin-input').fill('4321');
  await modal.getByRole('button', { name: 'Next' }).click();
  await modal.locator('input[type="email"]').fill('sample.person@example.com');
  await modal.locator('input[type="tel"]').fill('(555) 123-4567');
  const notes = modal.getByPlaceholder('Optional Notes About This Member...');
  await notes.fill('Sample note');
  await expect(notes).toBeFocused();
  await expect(modal.getByRole('button', { name: 'Next' })).toBeInViewport();
  await modal.getByRole('button', { name: 'Next' }).click();
  await modal.getByTestId('membership-plan-option-weekly').click();
  await modal.getByTestId('waiver-agree-checkbox').check();
  const waiverCanvas = modal.getByTestId('waiver-signature-canvas');
  await waiverCanvas.scrollIntoViewIfNeeded();
  const wBox = await waiverCanvas.boundingBox();
  if (!wBox) throw new Error('Waiver signature canvas missing bounding box');
  await page.mouse.move(wBox.x + 24, wBox.y + 40);
  await page.mouse.down();
  await page.mouse.move(wBox.x + 150, wBox.y + 64, { steps: 6 });
  await page.mouse.up();
  await modal.getByRole('button', { name: 'Next' }).click();
  await modal.getByLabel('Employee PIN').fill('4321');
  const save = modal.getByRole('button', { name: /Confirm Payment & Create Account/i });
  await save.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
  await expect(modal.getByRole('button', { name: 'Processing Payment...' })).toBeDisabled();
  await expect(modal.getByLabel('Close Add Member')).toBeDisabled();
  await expect.poll(() => desk.writes.length).toBe(1);
  expect(desk.writes[0].key).toMatch(/^membership_[\da-f-]{36}$/);
  desk.release();
  await expect(modal.getByTestId('enrollment-complete-panel')).toBeVisible();
  await modal.getByRole('button', { name: 'Done' }).click();
  await expect(modal).toHaveCount(0);
});

test('staff search fields retain their depth and one visible focus edge', async ({ page, baseURL }) => {
  await startDesk(page, baseURL);
  await page.goto('/commander/members');
  const search = page.getByPlaceholder(/Search By Name/i).first();
  await search.focus();
  await expect(search).toHaveAttribute('data-sp-field-focus-owner', '');
  await expect(search).toHaveCSS('outline-style', 'solid');
  await expect(search).toHaveCSS('box-shadow', /inset.*0px [2-9]px/);

  const dock = page.locator('[data-quick-jump-dock]');
  await dock.hover();
  await expect(dock).toHaveAttribute('data-quick-jump-dock', 'open');
  await dock.getByRole('button', { name: 'Open TDA Rulebook Lookup' }).click();
  const rules = page.getByRole('textbox', { name: 'Search TDA Rules' });
  await rules.focus();
  const shell = rules.locator('..');
  await expect(shell).toHaveAttribute('data-sp-field-focus-owner', '');
  await expect(shell).toHaveCSS('outline-style', 'solid');
  await expect(shell).toHaveCSS('box-shadow', /inset.*0px [2-9]px/);
  await expect(rules).toHaveCSS('outline-style', 'none');
  await expect(rules).toHaveCSS('box-shadow', 'none');
  await expect(page.getByRole('button', { name: /Floor And Ethics/i })).toHaveCSS('box-shadow', /inset.*0px [2-9]px/);
  await expect(page.getByRole('article').first()).toHaveCSS('box-shadow', /inset.*0px [2-9]px/);
});

test('Create and Edit Plan guard dirty dismissals and repeated saves on a phone', async ({ page, baseURL }) => {
  const desk = await startDesk(page, baseURL);
  await page.setViewportSize({ width: 390, height: 480 });
  await page.goto('/commander/membership-plans');
  await page.getByRole('button', { name: 'Add Custom Plan' }).click();
  const modal = page.getByRole('dialog', { name: 'Add Custom Membership Plan' });
  await modal.getByLabel(/^Tier Key/).fill('qa');
  await modal.getByLabel('Plan Name', { exact: true }).fill('Sample');
  await modal.getByPlaceholder('99.00').fill('25');
  await modal.getByPlaceholder('Leave Blank For Unlimited').fill('25');
  await expect(modal.getByRole('button', { name: 'Cancel' })).toBeInViewport();
  const discard = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await discard;
  await expect(modal.getByLabel('Plan Name', { exact: true })).toHaveValue('Sample');
  await modal.getByRole('button', { name: 'Create Plan' }).evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
  await expect(modal.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await expect(modal.getByLabel('Plan Name', { exact: true })).toBeDisabled();
  await expect.poll(() => desk.writes.length).toBe(1);
  expect(desk.writes[0].key).toMatch(/^[\da-f-]{36}$/);
  desk.release();
  await expect(modal).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit Weekly Membership Plan' }).click();
  await page.getByLabel('Plan Name', { exact: true }).fill('Changed name');
  const cancelEdit = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await cancelEdit;
  const save = page.getByRole('button', { name: 'Save Plan' });
  await save.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
  await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await expect(page.getByLabel('Plan Name', { exact: true })).toBeDisabled();
  await expect.poll(() => desk.writes.length).toBe(2);
  expect(desk.writes[1]).toMatchObject({ method: 'PUT', body: { expected_updated_at: '2026-12-01T00:00:00Z' } });
  desk.release();
  await expect(save).toHaveCount(0);
});

test('a dirty edit survives browser Back and menu navigation until discarded', async ({ page, baseURL }) => {
  await startDesk(page, baseURL);
  await page.goto('/commander/members');
  const openMenu = page.getByRole('button', { name: 'Open Menu', exact: true });
  await openMenu.click();
  const menu = page.locator('.cmd-menu-panel');
  await menu.getByRole('button', { name: 'Membership Plans', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Weekly Membership Plan' }).click();
  const name = page.getByLabel('Plan Name', { exact: true });
  await name.fill('Unsaved plan');
  const stay = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await page.evaluate(() => history.back());
  await stay;
  await expect(page).toHaveURL(/\/membership-plans$/);
  await expect(name).toHaveValue('Unsaved plan');
  await openMenu.click();
  const reject = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await menu.getByRole('button', { name: 'Members', exact: true }).click();
  await reject;
  await expect(name).toHaveValue('Unsaved plan');
  await openMenu.click();
  const accept = page.waitForEvent('dialog').then(dialog => dialog.accept());
  await menu.getByRole('button', { name: 'Members', exact: true }).click();
  await accept;
  await expect(page).toHaveURL(/\/members$/);
});

test('registration restores the next heading below the header and keeps the verified phone on Back', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  expect(origin).toMatch(/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().routeWebSocket('**/*', socket => socket.close());
  const phoneSteps: string[] = [];
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.endsWith('/verify-sms')) {
      const { action } = req.postDataJSON();
      phoneSteps.push(action);
      return route.fulfill({ json: action === 'send' ? { hash: 'local-challenge' } : { valid: true, phone_proof: 'local-proof' } });
    }
    if (url.pathname.endsWith('/create-subscription')) {
      expect(req.postDataJSON().ownerInfo.phone_proof).toBe('local-proof');
      return route.fulfill({ json: { success: true, venueId: 'fixture' } });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { success: true, data: {} } });
    return route.continue();
  });
  await page.goto('/commander/register?tier=charity');
  await page.getByPlaceholder('Owner Or Manager Name').fill('Fixture Operator');
  await page.getByLabel('Email Address *', { exact: true }).fill('fixture@example.invalid');
  await page.getByPlaceholder('(555) 555-5555', { exact: true }).fill('2025550136');
  await page.getByPlaceholder('Min 8 Characters').fill('fixture-only-pass');
  await page.getByPlaceholder('Re-Enter Password').fill('fixture-only-pass');
  const next = page.getByRole('button', { name: 'Continue To Venue Details' });
  await next.click();
  const modal = page.getByRole('dialog', { name: 'Verify Phone Number' });
  await expect(modal).toBeInViewport({ ratio: 0.99 });
  await expect(modal.getByRole('button', { name: 'Verify', exact: true })).toBeInViewport({ ratio: 0.99 });
  await modal.getByPlaceholder('000000').fill('123456');
  await modal.getByRole('button', { name: 'Verify', exact: true }).click();
  const venue = page.getByPlaceholder('Enter Your Venue Name');
  await venue.fill('Fixture Venue');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create Your Account' })).toBeFocused();
  await expect(page.getByPlaceholder('Owner Or Manager Name')).toHaveValue('Fixture Operator');
  await next.click();
  await expect(venue).toHaveValue('Fixture Venue');
  await expect(modal).toHaveCount(0);
  expect(phoneSteps).toEqual(['send', 'verify']);
  await page.locator('#terms-inline').check();
  await page.locator('#dpa-inline').check();
  await page.getByRole('button', { name: 'Create Account', exact: true }).click();
  const title = page.getByRole('heading', { name: 'Welcome To Club Commander!' });
  await expect(title).toBeFocused();
  await expect.poll(() => title.evaluate(el => {
    const r = el.getBoundingClientRect();
    const header = document.querySelector('[data-artwork="approved-global-header"], [data-cobalt-global-header]')!.getBoundingClientRect();
    return r.top >= header.bottom && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
});

test('registration asks about Earned Venue Rewards, offers 5 templates, and submits custom modifications', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  expect(origin).toMatch(/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.context().routeWebSocket('**/*', socket => socket.close());
  let submittedBody: Record<string, unknown> | null = null;
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.endsWith('/verify-sms')) {
      const { action } = req.postDataJSON();
      return route.fulfill({ json: action === 'send' ? { hash: 'local-challenge' } : { valid: true, phone_proof: 'local-proof' } });
    }
    if (url.pathname.endsWith('/create-subscription')) {
      submittedBody = req.postDataJSON();
      return route.fulfill({ json: { success: true, venueId: 'fixture-rewards', rewardsConfigured: true } });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { success: true, data: {} } });
    return route.continue();
  });
  await page.goto('/commander/register?tier=charity');
  await page.getByPlaceholder('Owner Or Manager Name').fill('Rewards Owner');
  await page.getByLabel('Email Address *', { exact: true }).fill('rewards@example.invalid');
  await page.getByPlaceholder('(555) 555-5555', { exact: true }).fill('2025550136');
  await page.getByPlaceholder('Min 8 Characters').fill('fixture-only-pass');
  await page.getByPlaceholder('Re-Enter Password').fill('fixture-only-pass');
  await page.getByRole('button', { name: 'Continue To Venue Details' }).click();
  const modal = page.getByRole('dialog', { name: 'Verify Phone Number' });
  await modal.getByPlaceholder('000000').fill('123456');
  await modal.getByRole('button', { name: 'Verify', exact: true }).click();
  await page.getByPlaceholder('Enter Your Venue Name').fill('Custom Rewards Club');
  // Opt-in defaults to No (hidden)
  await expect(page.locator('[data-register-rewards-choice="no"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-reward-template]')).toHaveCount(0);
  // Opt into Earned Venue Rewards and inspect all 5 templates
  await page.locator('[data-register-rewards-choice="yes"]').click();
  await expect(page.locator('[data-reward-template]')).toHaveCount(5);
  await page.locator('[data-reward-template="fast_track"]').click();
  await page.getByLabel('Program Name', { exact: true }).fill('Weekend Club Rewards');
  await page.getByLabel('VIP Tier Name', { exact: true }).fill('Diamond');
  await page.getByRole('spinbutton', { name: 'Points Per Hour' }).fill('20');
  await page.locator('#terms-inline').check();
  await page.locator('#dpa-inline').check();
  await page.getByRole('button', { name: 'Create Account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome To Club Commander!' })).toBeVisible();
  expect(submittedBody?.rewardsSetup).toMatchObject({
    wantRewards: true,
    rules: {
      enabled: true,
      template_key: 'fast_track',
      program_name: 'Weekend Club Rewards',
      vip_label: 'Diamond',
      points_per_hour: 20,
    },
  });
});

for (const width of [390, 1440]) {
  test(`table session headings, jackpot save and PIN hints fit with satin relief at ${width}px`, async ({ page, baseURL }) => {
    await startDesk(page, baseURL);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.addInitScript(() => localStorage.setItem('commander_security_gate', 'off'));
    const cash = { id: 'cash-1', table_number: 1, status: 'in_use', mode: 'cash', max_seats: 9,
      commander_games: [{ id: 'game-1', status: 'running', game_type: 'NLH', stakes: '1/2' }] };
    const tournament = { ...cash, id: 'table-2', table_number: 2, mode: 'tournament', commander_games: [] };
    await page.route('**/api/commander/tables?*', route => route.fulfill({ json: { success: true, data: [cash, tournament] } }));
    for (const [route, expected] of [['tables', 1], ['table-tablets', 2]] as const) {
      await page.goto('/commander/' + route);
      const headings = page.locator('[class*="TableSessionHeading_heading"]');
      await expect(headings).toHaveCount(expected);
      for (const heading of await headings.all()) {
        await expect(heading).toHaveCSS('background-image', /satin-weave.*linear-gradient/);
        await expect(heading).toHaveCSS('box-shadow', /inset/);
        await expect(heading).toHaveCSS('box-shadow', /rgba?\([^)]+\) 0px [2-9]px/);
        expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
    }
    await page.goto('/commander/promotions');
    await page.getByRole('button', { name: 'New Jackpot Pool' }).click();
    const save = page.getByRole('button', { name: 'Save Pool' });
    await expect(save).toHaveCSS('background-image', /linear-gradient/);
    await expect(save).toHaveCSS('box-shadow', /inset/);
    await page.route('**/api/commander/staff/venue/*', route => route.fulfill({ json: { success: true, data: {
      staff: [{ id: 'staff-1', display_name: 'Fixture Staff', role: 'dealer', is_active: true }],
    } } }));
    await page.goto('/commander/staff');
    await page.getByRole('button', { name: 'Set PIN', exact: true }).click();
    for (const label of ['New 4-Digit PIN', 'Confirm New PIN']) {
      const input = page.getByLabel(label, { exact: true });
      await expect(input).toHaveAttribute('type', 'password');
      const fits = await input.evaluate(el => {
        const field = el as HTMLInputElement;
        const hint = getComputedStyle(field, '::placeholder');
        const canvas = document.createElement('canvas').getContext('2d')!;
        canvas.font = hint.fontSize + ' ' + hint.fontFamily;
        const inkWidth = canvas.measureText(field.placeholder).width + (parseFloat(hint.letterSpacing) || 0) * field.placeholder.length;
        return inkWidth < field.clientWidth - 2 * parseFloat(getComputedStyle(field).paddingLeft);
      });
      expect(fits).toBe(true);
    }
    await page.route('**/api/commander/room-presets?*', route => route.fulfill({ json: { success: true,
      data: [{ id: 'fixture-preset', name: 'Fixture Daily Room', promotions: [], tables: [], tournaments: [] }],
    } }));
    await page.goto('/commander/room-presets');
    for (const [trigger, title] of [['New Preset', 'Create Daily Preset'], ['Edit Preset', 'Edit Daily Preset']]) {
      await page.getByRole('button', { name: trigger, exact: true }).first().click();
      const heading = page.getByRole('heading', { name: title });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport({ ratio: 1 });
      await page.getByRole('button', { name: 'Close Preset Form' }).click();
    }
  });
}

test('populated dealer cards fit the phone viewport and keep all actions accessible', async ({ page, baseURL }) => {
  await startDesk(page, baseURL);
  await page.route('**/api/commander/dealers?*', route => route.fulfill({
    json: { success: true, data: { dealers: [
      { id: 'sample-dealer', name: 'Sample Long Dealer Name', is_active: true, certified_games: ['nlh', 'plo'] },
    ] } },
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/commander/dealers');
  const card = page.locator('.cmd-panel').filter({ has: page.getByRole('button', { name: 'Edit Sample Long Dealer Name' }) }).last();
  await expect(card).toBeVisible();
  for (const width of [390, 320, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => card.evaluate(el => {
      const grid = el.parentElement!.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return document.documentElement.scrollWidth <= window.innerWidth
        && rect.left >= grid.left - 1 && rect.right <= grid.right + 1
        && [...el.querySelectorAll('button')].every(button => {
          const action = button.getBoundingClientRect();
          return action.left >= rect.left && action.right <= rect.right;
        });
    }), { message: 'Dealer actions fit at ' + width + 'px' }).toBe(true);
    const badge = page.getByRole('heading', { name: /30-Minute Push Schedule/ });
    await expect(badge).toBeVisible();
    expect(await badge.evaluate(el => {
      const { width, height } = el.parentElement!.previousElementSibling!.getBoundingClientRect();
      return width === height && width > 0;
    })).toBe(true);
  }
  await page.getByRole('button', { name: 'Fairness Optimizer', exact: true }).click();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const label of ['Room Fairness Score', 'Overdue Breaks', 'Average Downs', 'Active Roster']) {
      const metric = page.locator('.cmd-metric-card').filter({ has: page.getByText(label, { exact: true }) });
      await expect(metric).toBeVisible();
      await expect(metric).toHaveCSS('text-align', 'center');
      await expect(metric).toHaveCSS('justify-content', 'center');
      const size = await metric.locator('.cmd-metric-value').evaluate(el => getComputedStyle(el).fontSize);
      await expect(metric.locator('.cmd-metric-label')).toHaveCSS('font-size', size);
    }
  }
});

test('organizer SSO opens the accepted listing before staff access and preserves consent', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  expect(origin).toMatch(/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().routeWebSocket('**/*', socket => socket.close());
  const id = 'ee941ab2-81f4-4228-9b4b-090cd7efa732';
  const user = { id: 'fixture-owner', email: 'owner@example.test', email_confirmed_at: '2026-12-30' };
  const fixture = {
    id, name: 'Test Owner', email: user.email, phone: '5125550100', tier: 'home_game',
    listing: { name: 'Weekly Game', city: 'Austin', state: 'TX', game: 'NLH', stakes: '1/2' },
    venueId: null, started: false, completedVenueId: null as number | null,
  };
  const writes: unknown[] = [];
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/auth/v1/verify') {
      const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
      if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      return route.fulfill({ headers, json: { user, token_type: 'bearer', expires_in: 3600, access_token: 'local-access', refresh_token: 'local-refresh' } });
    }
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (url.pathname === '/api/auth/sso-exchange') return route.fulfill({ json: { token: 'fixture' } });
    if (url.pathname.endsWith('/check-access') && url.searchParams.get('organizer') === id) {
      expect(req.headers().authorization).toBe('Bearer local-access');
      return route.fulfill({ json: { organizer: fixture } });
    }
    if (url.pathname.endsWith('/check-subscription')) {
      expect(req.postDataJSON()).toMatchObject({ preferred_venue_id: 7, userId: user.id });
      return route.fulfill({ json: { subscription: { venue_id: 8 }, staff_session: { venue_id: 8 } } });
    }
    if (url.pathname.endsWith('/create-subscription')) {
      expect(req.headers().authorization).toBe('Bearer local-access');
      writes.push(req.postDataJSON());
      return route.fulfill({ json: { success: true, venueId: 7 } });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
    return route.continue();
  });
  await page.goto('/auth/sso?uid=' + user.id + '&token=fixture&organizer=' + id);
  await expect(page).toHaveURL(origin + '/commander/register?organizer=' + id);
  await expect(page.locator('#reg-club-name')).toHaveValue('Weekly Game');
  await expect(page.locator('#reg-city')).toHaveValue('Austin');
  await expect(page.getByText('Search Address Or City', { exact: false })).toHaveCount(0);
  const link = page.getByRole('button', { name: 'Link My Account' });
  await expect(link).toBeDisabled();
  await page.locator('#terms-inline').check();
  await expect(link).toBeDisabled();
  await page.locator('#dpa-inline').check();
  await link.click();
  await expect(page.getByText('This Listing Is Linked To Your Smarter.Poker Account.')).toBeVisible();
  expect(writes).toMatchObject([{
    organizer: id, existingAccount: true, termsAccepted: true, dpaAccepted: true,
    venue_id: null, selectedTier: 'home_game', ownerInfo: { email: user.email, password: null },
    clubInfo: { name: 'Weekly Game', gamesOffered: ['NLH'], email: null, phone: '' },
  }]);
  fixture.started = true;
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Already Started' })).toBeVisible();
  fixture.completedVenueId = 7;
  await page.reload();
  await expect(page.getByText('Your Commander Account Is Already Linked.')).toBeVisible();
  await expect(link).toHaveCount(0);
  await page.getByRole('button', { name: 'Open Club Commander' }).click();
  await expect(page.getByText('This Club Is No Longer Available To Your Account.')).toBeVisible();
  await page.goto('/commander/register?organizer=invalid&venue_id=7');
  await expect(page.getByText('Unable To Verify This Invitation.', { exact: false })).toBeVisible();
  await expect(page.locator('#reg-club-name')).toHaveCount(0);
});
