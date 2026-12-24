/**
 * The phone waiver, the membership bundle and Quick Renew, as people use them
 * (2026-12-24). The player signs on a phone; the desk applies that very
 * signature, sells seat time or a tournament entry in the same payment, and
 * renews a returning member without leaving Add Member. Local fixtures only.
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 90_000 });

const VENUE_ID = 990041;
const PLAN = '33333333-3333-4333-8333-333333333333';
const EVENT = '44444444-4444-4444-8444-444444444444';
const OLD_MEMBER = '55555555-5555-4555-8555-555555555555';
const NEW_MEMBER = '66666666-6666-4666-8666-666666666666';
const SECURITY = {
  scan_policy: 'optional', require_front_and_back: false, require_waiver_on_enroll: true,
  waiver_version: 'v2', waiver_text: 'Play Fair. The House Decides Disputes.', min_age: 18,
};

type Sent = { path: string; body: Record<string, any> };

function newDesk() {
  return { sent: [] as Sent[], waiver: null as null | Record<string, unknown>, duplicate: false, versionChanged: false, renewals: [] as Array<'lost' | 'ok'> };
}
type Desk = ReturnType<typeof newDesk>;

async function open(context: BrowserContext, baseURL: string | undefined, desk: Desk) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error('These tests require a local application');
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(({ allowed, venueId }) => {
    if (location.origin !== allowed) return;
    const now = Date.now();
    localStorage.setItem('commander_venue', JSON.stringify({ id: venueId, name: 'Fixture Poker Room', timezone: 'America/Chicago' }));
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'desk-fixture', user_id: 'desk-user', venue_id: venueId, venue_name: 'Fixture Poker Room', display_name: 'Desk Host', role: 'manager', auth_type: 'pin', pin_verified: true, sig: 'invalid-local-only', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
  }, { allowed: origin, venueId: VENUE_ID });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    const answer = (data: unknown, status = 200, extra = {}) => route.fulfill({ status, headers, json: { success: status < 400, data, ...extra } });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ headers, json: { user: null, session: null } });
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const body = req.method() === 'GET' ? {} : (req.postDataJSON() || {});
    if (req.method() !== 'GET') desk.sent.push({ path, body });

    if (path === '/public/member-prefill') {
      const waiver = { version: SECURITY.waiver_version, text: SECURITY.waiver_text };
      if (req.method() === 'GET') return answer({ venue_name: 'Fixture Poker Room', waiver });
      if (body.waiver_accepted) {
        desk.waiver = {
          status: 'signed', version: body.waiver_version, current_version: 'v2', current_text: SECURITY.waiver_text,
          signer_name: `${body.first_name} ${body.last_name}`, signed_at: new Date().toISOString(), signature: body.waiver_signature,
        };
      }
      return answer({
        code: 'ABC234', expires_at: new Date(Date.now() + 9e5).toISOString(), venue_name: 'Fixture Poker Room',
        qr_payload: `PREFILL:${VENUE_ID}:ABC234`, waiver_presigned: Boolean(body.waiver_accepted), waiver_version: body.waiver_version || null,
      });
    }
    if (path === '/members/prefill') {
      return answer({ email: 'jordan@example.com', phone: '5125550147', first_name: 'Jordan', last_name: 'River', waiver: desk.waiver });
    }
    if (path === '/members/pre-check') {
      return answer({
        excluded: false, id_security: SECURITY, house_rules: '',
        duplicate_member: desk.duplicate && body.first_name
          ? { id: OLD_MEMBER, first_name: 'Casey', last_name: 'Lane', member_number: 'FPR-00007', membership_status: 'expired', membership_tier: 'monthly', membership_expires: '2026-10-01T00:00:00Z' } : null,
      });
    }
    if (path === '/members/membership-form') {
      return answer({ club: { name: 'Fixture Poker Room', city: 'Louisville', state: 'KY' }, minimum_age: 18, waiver: { version: SECURITY.waiver_version, text: SECURITY.waiver_text }, plans: [{ id: PLAN, name: 'Monthly Club', price_monthly: 40 }] });
    }
    if (path === '/membership-plans') return answer({ plans: [{ id: PLAN, name: 'Monthly Club', tier: 'monthly', price_monthly: 40, is_active: true, sort_order: 1 }] });
    if (path === '/settings') {
      return answer({ venue_profile: { id: VENUE_ID, name: 'Fixture Poker Room' }, desk_customization: { id_security: SECURITY }, time_billing_rate: 10, bulk_time_packages: [{ name: '5 Hour Package', hours: 5, price: 45 }] });
    }
    if (path === '/tournaments/live-today' && req.method() === 'GET') {
      return answer({ tournaments: [{ id: EVENT, venue_id: VENUE_ID, name: 'Friday Freezeout', status: 'registration', buyin_amount: 100, buyin_fee: 20, registration_open: true, scheduled_start: new Date(Date.now() + 36e5).toISOString() }] });
    }
    if (path === '/members/enroll') {
      if (desk.versionChanged) {
        desk.versionChanged = false;
        return route.fulfill({ status: 409, headers, json: { success: false, code: 'WAIVER_VERSION_CHANGED', error: 'The Club Waiver Changed Since The Player Signed It. A Fresh Signature Is Required.', waiver: { current_version: 'v3', current_text: 'New Rules.' } } });
      }
      const addon = body.bundle_addon;
      return answer({
        member: { id: NEW_MEMBER, venue_id: VENUE_ID, first_name: body.first_name, last_name: body.last_name, member_number: 'FPR-00042', membership_status: 'active' },
        transaction: { id: 'tx-1', amount: 40, payment_method: body.payment_method, type: 'membership' },
        plan_name: 'Monthly Club', amount_collected: body.amount_collected, change_due: 0, venue_name: 'Fixture Poker Room', cashier_name: 'Desk Host',
        bundle: addon ? {
          kind: addon.kind, amount: addon.price, membership_amount: 40, transaction: { id: 'tx-2', amount: addon.price },
          ...(addon.kind === 'seat_time' ? { minutes: addon.minutes, balance_minutes: addon.minutes }
            : { entry: { id: 'entry-1', status: 'registered' }, is_alternate: false, tournament: { id: EVENT, name: 'Friday Freezeout' }, seat_assignment: null }),
        } : null,
      });
    }
    if (path === '/memberships/lifecycle') return answer({ quote: { plan_id: PLAN, final_price: 40, upgrade_credit: 0 } });
    if (path === '/members/quick-renew') {
      if (body.action === 'check') return answer({ needs_rescan: false, id_expired: false, waiver_outdated: false });
      if (desk.renewals.shift() === 'lost') return route.abort('connectionreset');
      return answer({ transaction: { id: 'tx-9', amount: 40, payment_method: 'cash' }, plan_name: 'Monthly Club', expires_at: '2027-01-24T18:00:00Z', amount_collected: 40, change_due: 0, venue_name: 'Fixture Poker Room', cashier_name: 'Desk Host', membership: { membership_status: 'active' } });
    }
    if (path === '/members' && req.method() === 'GET') return answer({ members: [], total: 0 });
    return answer(['/social/pages', '/game-types'].includes(path) ? [] : {});
  });
}

const enrollments = (desk: Desk) => desk.sent.filter((s) => s.path === '/members/enroll').map((s) => s.body);
const renewals = (desk: Desk) => desk.sent.filter((s) => s.path === '/members/quick-renew' && s.body.action === 'renew').map((s) => s.body);

/** Nothing on the sheet or page may run past the screen's edge. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}

async function signOnPhone(page: Page) {
  const pad = page.getByTestId('prefill-waiver-signature-canvas');
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 80);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(box.x + 30 + i * 18, box.y + 80 + (i % 2 ? -30 : 30));
  await page.mouse.up();
}

async function fillPhone(page: Page) {
  await page.goto(`/commander/prefill?venue=${VENUE_ID}`);
  await page.getByLabel('Email Address').fill('jordan@example.com');
  await page.getByLabel('Mobile Phone').fill('(512) 555-0147');
}

async function addMember(page: Page, first: string, last: string) {
  await page.goto('/commander/members');
  await page.getByRole('button', { name: /Add Member/i }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New Club Member' });
  await dialog.getByPlaceholder('John').fill(first);
  await dialog.getByPlaceholder('Smith').fill(last);
  await dialog.getByTestId('member-dob-input').fill('1991-05-15');
  return dialog;
}

test('the player reads, agrees and signs on a phone, and half a signature is never sent', async ({ page, context, baseURL }) => {
  const desk = newDesk();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(context, baseURL, desk);
  await fillPhone(page);
  await expect(page.getByTestId('prefill-waiver-text')).toHaveText(SECURITY.waiver_text);
  await expect(page.getByTestId('prefill-waiver-version')).toHaveText('Version v2');
  await fits(page);

  await page.getByTestId('prefill-waiver-agree').check();
  await page.getByTestId('prefill-submit-button').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Sign The Waiver' })).toBeVisible();
  await signOnPhone(page);
  await page.getByTestId('prefill-submit-button').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Enter Your First And Last Name' })).toBeVisible();
  expect(desk.sent.filter((s) => s.path === '/public/member-prefill')).toHaveLength(0);

  await page.getByLabel('First Name').fill('Jordan');
  await page.getByLabel('Last Name').fill('River');
  await page.getByTestId('prefill-submit-button').click();
  await expect(page.getByTestId('prefill-generated-code')).toHaveText('ABC234');
  await expect(page.getByTestId('prefill-waiver-presigned-badge')).toContainText('Waiver Signed');
  const [sent] = desk.sent.filter((s) => s.path === '/public/member-prefill');
  expect(sent.body).toMatchObject({ waiver_accepted: true, waiver_version: 'v2' });
  expect(sent.body.waiver_signature).toMatch(/^data:image\/png;base64,/);
  await fits(page);
});

test('a player who does not sign still gets a code, with no waiver in it', async ({ page, context, baseURL }) => {
  const desk = newDesk();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(context, baseURL, desk);
  await fillPhone(page);
  await page.getByTestId('prefill-submit-button').click();
  await expect(page.getByTestId('prefill-generated-code')).toHaveText('ABC234');
  await expect(page.getByTestId('prefill-waiver-presigned-badge')).toHaveCount(0);
  expect(Object.keys(desk.sent.find((s) => s.path === '/public/member-prefill')!.body).filter((k) => k.startsWith('waiver'))).toEqual([]);
});

for (const width of [390, 1280]) {
  test(`the desk uses the phone's signature and sells membership plus seat time in one payment at ${width} wide`, async ({ page, context, baseURL }) => {
    const desk = newDesk();
    await page.setViewportSize({ width: 390, height: 844 });
    await open(context, baseURL, desk);
    await fillPhone(page);
    await page.getByLabel('First Name').fill('Jordan');
    await page.getByLabel('Last Name').fill('River');
    await page.getByTestId('prefill-waiver-agree').check();
    await signOnPhone(page);
    await page.getByTestId('prefill-submit-button').click();
    await expect(page.getByTestId('prefill-generated-code')).toBeVisible();

    await page.setViewportSize({ width, height: 900 });
    const dialog = await addMember(page, 'Jordan', 'River');
    const next = dialog.getByRole('button', { name: /Next/i });
    await next.click();
    await dialog.getByTestId('lobby-prefill-code-input').fill('ABC234');
    await dialog.getByTestId('lobby-prefill-apply-button').click();
    await expect(dialog.getByText('Pre-Fill Contact Details And Pre-Signed Waiver Applied')).toBeVisible();
    await next.click();
    await dialog.getByTestId('membership-plan-option-monthly').click();
    // Signed already: the desk is not asked for a second signature.
    await expect(dialog.getByTestId('waiver-signature-canvas')).toHaveCount(0);
    await fits(page);
    await next.click();

    await expect(dialog.getByTestId('enrollment-amount-due')).toHaveText('$40.00');
    await dialog.getByTestId('bundle-mode-seat_time').click();
    await dialog.getByRole('button', { name: /5 Hour Package/ }).click();
    await expect(dialog.getByTestId('enrollment-amount-due')).toHaveText('$85.00');
    await dialog.getByLabel('Employee PIN').fill('1234');
    await fits(page);
    await dialog.getByRole('button', { name: /Confirm Payment/ }).click();
    await expect(page.getByTestId('member-bundle-summary')).toContainText('Card Time Balance: 5h 0m');

    const sold = enrollments(desk);
    expect(sold).toHaveLength(1);
    expect(sold[0]).toMatchObject({
      waiver_presigned: true, waiver_accepted: true, waiver_version: 'v2', waiver_signer_name: 'Jordan River',
      amount_collected: 85, bundle_addon: { kind: 'seat_time', minutes: 300, price: 45 },
    });
    // The picture the player drew is the one that is filed.
    const filed = desk.sent.find((s) => s.path === `/members/${NEW_MEMBER}/id-images`);
    expect(JSON.stringify(filed?.body)).toContain(String(desk.waiver?.signature).slice(-60));
  });
}

test('a player signs the printed form: it prints filled in, and the sale says paper', async ({ page, context, baseURL }) => {
  const desk = newDesk();
  await open(context, baseURL, desk);
  await context.addInitScript(() => { window.print = () => { document.title = `printed ${document.title}`; }; });
  const dialog = await addMember(page, 'Jordan', 'River');
  const next = dialog.getByRole('button', { name: /Next/i });
  await next.click();
  await dialog.getByTestId('lobby-prefill-code-input').fill('ABC234');
  await dialog.getByTestId('lobby-prefill-apply-button').click();
  await next.click();
  await dialog.getByTestId('membership-plan-option-monthly').click();
  await dialog.getByRole('button', { name: 'Sign On Paper' }).click();
  await expect(dialog.getByTestId('waiver-signature-canvas')).toHaveCount(0);
  await expect(next).toBeDisabled();

  const popup = context.waitForEvent('page');
  await dialog.getByRole('button', { name: 'Print Form For This Player' }).click();
  const form = await popup;
  await expect(form.getByRole('heading', { name: 'Membership Agreement' })).toBeVisible();
  await expect(form.locator('body')).toContainText('Jordan River');
  await expect(form.locator('body')).toContainText('version v2');
  await form.emulateMedia({ media: 'print' });
  await form.close();

  await dialog.getByTestId('paper-agreement-signed').check();
  await next.click();
  await dialog.getByLabel('Employee PIN').fill('1234');
  await dialog.getByRole('button', { name: /Confirm Payment/ }).click();
  await expect.poll(() => enrollments(desk).length).toBe(1);
  expect(enrollments(desk)[0]).toMatchObject({ waiver_accepted: true, waiver_method: 'paper', waiver_version: 'v2', waiver_signer_name: 'Jordan River' });
  expect(enrollments(desk)[0].waiver_presigned).toBeUndefined();
});

test('membership plus a tournament entry, and a waiver the club just changed is signed again', async ({ page, context, baseURL }) => {
  const desk = newDesk();
  const png = await (async () => {
    await open(context, baseURL, desk);
    await fillPhone(page);
    await page.getByLabel('First Name').fill('Jordan');
    await page.getByLabel('Last Name').fill('River');
    await page.getByTestId('prefill-waiver-agree').check();
    await signOnPhone(page);
    await page.getByTestId('prefill-submit-button').click();
    await expect(page.getByTestId('prefill-generated-code')).toBeVisible();
    return desk.waiver?.signature;
  })();
  expect(png).toBeTruthy();
  desk.versionChanged = true;
  const dialog = await addMember(page, 'Jordan', 'River');
  const next = dialog.getByRole('button', { name: /Next/i });
  await next.click();
  await dialog.getByTestId('lobby-prefill-code-input').fill('ABC234');
  await dialog.getByTestId('lobby-prefill-apply-button').click();
  await expect(dialog.getByText('Pre-Signed Waiver Applied')).toBeVisible();
  await next.click();
  await dialog.getByTestId('membership-plan-option-monthly').click();
  await next.click();
  await dialog.getByTestId('bundle-mode-tournament').click();
  await dialog.getByTestId(`bundle-tournament-${EVENT}`).click();
  await expect(dialog.getByTestId('enrollment-amount-due')).toHaveText('$160.00');
  // A tournament entry is paid in cash or chips, never a card.
  await expect(dialog.getByRole('button', { name: 'Chips', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Card', exact: true })).toHaveCount(0);
  await dialog.getByLabel('Employee PIN').fill('1234');
  await dialog.getByRole('button', { name: /Confirm Payment/ }).click();

  // Refused: the desk goes back to the waiver, shows the new text, and asks for a signature.
  await expect(dialog.getByText('New Rules.')).toBeVisible();
  const pad = dialog.getByTestId('waiver-signature-canvas');
  await expect(pad).toBeVisible();
  await expect(next).toBeDisabled();
  await dialog.getByTestId('waiver-agree-checkbox').check();
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 60);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(box.x + 30 + i * 15, box.y + 60 + (i % 2 ? -25 : 25));
  await page.mouse.up();
  await next.click();
  await expect(dialog.getByTestId('enrollment-amount-due')).toHaveText('$160.00');
  await dialog.getByLabel('Employee PIN').fill('1234');
  await dialog.getByRole('button', { name: /Confirm Payment/ }).click();
  await expect(page.getByTestId('member-bundle-summary')).toContainText('Friday Freezeout: Registered');
  const sold = enrollments(desk);
  expect(sold).toHaveLength(2);
  expect(sold[1]).toMatchObject({ waiver_version: 'v3', amount_collected: 160, bundle_addon: { kind: 'tournament', tournament_id: EVENT, price: 120 } });
  expect(sold[1].waiver_presigned).toBeUndefined();
});

for (const width of [390, 1280]) {
  test(`a returning member renews inside Add Member, and a lost answer is never a second sale at ${width} wide`, async ({ page, context, baseURL }) => {
    const desk = newDesk();
    desk.duplicate = true;
    desk.renewals = ['lost', 'ok'];
    await page.setViewportSize({ width, height: 900 });
    await open(context, baseURL, desk);
    const dialog = await addMember(page, 'Casey', 'Lane');
    await dialog.getByTestId('open-existing-member-button').click();
    const panel = dialog.getByTestId('quick-renew-panel');
    await expect(panel.getByText('ID And Waiver Are Current. No Re-Scan Needed.')).toBeVisible();
    await panel.getByLabel('Employee PIN').fill('1234');
    await expect(panel.getByTestId('quick-renew-submit')).toHaveText(/Take \$40\.00/);
    await fits(page);
    await panel.getByTestId('quick-renew-submit').click();
    await expect(panel.getByTestId('quick-renew-pending')).toBeVisible();
    await panel.getByTestId('quick-renew-submit').click();
    await expect(dialog.getByTestId('quick-renew-done')).toContainText('Membership Renewed: Casey Lane');
    const sent = renewals(desk);
    expect(sent).toHaveLength(2);
    expect(sent[1].operation_id).toBe(sent[0].operation_id);
    expect(sent[1]).toMatchObject({ member_id: OLD_MEMBER, plan_id: PLAN, price: 40, amount_collected: 40 });
  });
}
