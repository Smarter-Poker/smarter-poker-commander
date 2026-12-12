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
      if (path === '/membership-plans' || path === '/members') {
        if (req.method() === 'GET') data = path === '/members' ? { members: [], total: 0 } : { plans: [plan] };
        else {
          writes.push({ method: req.method(), key: req.headers()['idempotency-key'], body: req.postDataJSON() });
          await new Promise<void>(resolve => pending.push(resolve));
          data = path === '/members' ? { member: { id: 'local-created', first_name: 'Sample', last_name: 'Person' } } : { plan };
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
  const discard = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await modal.getByLabel('Close Add Member').click();
  await discard;
  await expect(modal.getByPlaceholder('John', { exact: true })).toHaveValue('Sample');
  await modal.getByRole('button', { name: 'Next' }).click();
  const notes = modal.getByPlaceholder('Optional Notes About This Member...');
  await notes.fill('Sample note');
  await expect(notes).toBeFocused();
  await expect(modal.getByRole('button', { name: 'Next' })).toBeInViewport();
  await modal.getByRole('button', { name: 'Next' }).click();
  await modal.getByRole('button', { name: 'Next' }).click();
  const save = modal.getByRole('button', { name: 'Create Member' });
  await save.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
  await expect(modal.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await expect(modal.getByLabel('Close Add Member')).toBeDisabled();
  await expect.poll(() => desk.writes.length).toBe(1);
  expect(desk.writes[0].key).toMatch(/^[\da-f-]{36}$/);
  desk.release();
  await expect(modal).toHaveCount(0);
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
  await page.getByPlaceholder('This Will Be Your Login Email').fill('fixture@example.invalid');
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
  await page.getByRole('button', { name: 'Create Account', exact: true }).click();
  const title = page.getByRole('heading', { name: 'Welcome To Club Commander!' });
  await expect(title).toBeFocused();
  await expect.poll(() => title.evaluate(el => {
    const r = el.getBoundingClientRect();
    const header = document.querySelector('[data-artwork="approved-global-header"], [data-cobalt-global-header]')!.getBoundingClientRect();
    return r.top >= header.bottom && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
});
