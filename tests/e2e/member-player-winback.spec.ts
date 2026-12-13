import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE_ID = 990004;
const USER_ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_NEW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER_LINKED = '11111111-1111-4111-8111-111111111111';
const MEMBER_UNLINKED = '22222222-2222-4222-8222-222222222222';

function localOrigin(baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3214').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error('Lane 4 browser tests require a local application server');
  }
  return origin;
}

async function seedStaffSession(context: BrowserContext) {
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript((venueId) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'local-lane4-manager',
      venue_id: venueId,
      user_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      role: 'manager',
      display_name: 'Pat Manager',
      venue_name: 'Austin Card House',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'invalid-local-only',
      session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({
      venue_id: venueId,
      tier: 'enterprise',
      status: 'active',
      created_at: new Date(now).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: venueId,
      name: 'Austin Card House',
      timezone: 'America/Chicago',
    }));
    sessionStorage.setItem('pin_unlock_/commander/churn-prediction', 'true');
  }, VENUE_ID);
}

test('Members directory Linked/Unlinked filter, badges, and Add Member profile picker', async ({ page, context, baseURL }) => {
  const origin = localOrigin(baseURL);
  await seedStaffSession(context);

  const memberQueries: string[] = [];
  const createBodies: Array<Record<string, unknown>> = [];
  const allMembers = [
    {
      id: MEMBER_LINKED, venue_id: VENUE_ID, user_id: USER_ALICE,
      first_name: 'Alice', last_name: 'Aces', member_number: 'ACH-00001',
      membership_status: 'active', membership_tier: 'monthly',
      time_balance_minutes: 120, comp_balance: 45.5,
    },
    {
      id: MEMBER_UNLINKED, venue_id: VENUE_ID, user_id: null,
      first_name: 'Walkin', last_name: 'Guest', member_number: 'ACH-00002',
      membership_status: 'active', membership_tier: 'standard',
      time_balance_minutes: 0, comp_balance: 0,
    },
  ];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/members' && route.request().method() === 'GET') {
        memberQueries.push(url.search);
        const linked = url.searchParams.get('linked');
        const filtered = linked === 'linked'
          ? allMembers.filter((m) => Boolean(m.user_id))
          : linked === 'unlinked'
            ? allMembers.filter((m) => !m.user_id)
            : allMembers;
        return route.fulfill({ headers, json: { success: true, data: { members: filtered, total: filtered.length } } });
      }
      if (path === '/membership-plans') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              plans: [
                { id: '22222222-2222-4222-8222-222222222222', venue_id: VENUE_ID, tier: 'monthly', name: 'Monthly Membership', description: '30-Day Access Pass', price_monthly: 25, is_active: true, sort_order: 0 },
              ],
            },
          },
        });
      }
      if (path === '/members/enroll' && route.request().method() === 'POST') {
        const body = route.request().postDataJSON() || {};
        createBodies.push(body);
        const created = {
          id: '33333333-3333-4333-8333-333333333333',
          venue_id: VENUE_ID,
          member_number: 'ACH-00003',
          qr_code: 'CMD-990001-3',
          membership_status: 'active',
          membership_tier: 'monthly',
          time_balance_minutes: 0,
          comp_balance: 0,
          ...body,
        };
        return route.fulfill({
          status: 201,
          headers,
          json: {
            success: true,
            data: {
              member: created,
              transaction: { id: 'tx-wb-1', venue_id: VENUE_ID, type: 'membership', amount: 25, payment_method: 'cash', created_at: new Date().toISOString() },
              plan_name: 'Monthly Membership',
              expires_at: new Date(Date.now() + 30 * 864e5).toISOString(),
              amount_due: 25,
              amount_collected: 25,
              change_due: 0,
              cashier_name: 'Desk Staff',
              venue_name: 'Austin Card House',
              account_link: { status: 'linked_existing', email_sent: true },
            },
          },
        });
      }
      if (path === '/members' && route.request().method() === 'POST') {
        const body = route.request().postDataJSON() || {};
        createBodies.push(body);
        const created = {
          id: '33333333-3333-4333-8333-333333333333',
          venue_id: VENUE_ID,
          member_number: 'ACH-00003',
          membership_status: 'active',
          membership_tier: 'standard',
          time_balance_minutes: 0,
          comp_balance: 0,
          ...body,
        };
        return route.fulfill({ status: 201, headers, json: { success: true, data: { member: created } } });
      }
      if (path === '/members/profiles-search') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              profiles: [
                { id: USER_NEW, username: 'river_queen', display_name: 'River Queen', full_name: 'Renee Player', display_full_name: 'Renee Player', birth_month_year: 'May 1991', avatar_url: null, linked_member: null },
              ],
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/members');

  await expect(page.getByText('Alice Aces').first()).toBeVisible();
  await expect(page.getByText('Walkin Guest').first()).toBeVisible();

  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const account = page.getByLabel('Player Account', { exact: true });
  await account.selectOption('linked');
  await expect.poll(() => new URLSearchParams(memberQueries.at(-1) || '').get('linked')).toBe('linked');
  await expect(page.getByText('Alice Aces').first()).toBeVisible();
  await expect(page.getByText('Walkin Guest')).toHaveCount(0);

  await account.selectOption('unlinked');
  await expect.poll(() => new URLSearchParams(memberQueries.at(-1) || '').get('linked')).toBe('unlinked');
  await expect(page.getByText('Walkin Guest').first()).toBeVisible();

  // Open Add Member -> Step 1 -> Step 2 profile picker -> Step 3 -> Step 4 -> Create Member
  await page.getByRole('button', { name: /Add Member/i }).click();
  const dialog = page.getByRole('dialog', { name: 'New Club Member' });
  await expect(dialog).toBeVisible();
  await dialog.getByPlaceholder('John').fill('Renee');
  await dialog.getByPlaceholder('Smith').fill('River');
  await dialog.getByRole('button', { name: /Next/i }).click();

  await dialog.locator('input[type="email"]').fill('renee.river@example.com');
  await dialog.locator('input[type="tel"]').fill('(512) 555-0144');

  const picker = dialog.getByTestId('add-member-profile-picker');
  await expect(picker).toBeVisible();
  await picker.getByLabel('Search Smarter.Poker Player Accounts').fill('river');
  await expect(picker.getByText('Renee Player')).toBeVisible();
  await expect(picker.getByText('Born May 1991')).toBeVisible();
  await picker.getByRole('button', { name: 'Link Account' }).click();
  await expect(picker.getByText('Linked', { exact: true })).toBeVisible();

  await dialog.getByRole('button', { name: /Next/i }).click();
  await dialog.getByTestId('membership-plan-option-monthly').click();
  await dialog.getByRole('button', { name: /Next/i }).click();
  await expect(dialog.getByText(/Renee Player/)).toBeVisible();
  await dialog.getByLabel('Employee PIN').fill('4321');
  await dialog.getByRole('button', { name: /Confirm Payment & Create Account/i }).click();

  await expect.poll(() => createBodies.length).toBe(1);
  expect(createBodies[0].user_id).toBe(USER_NEW);
});

test('Player /commander/my-promos renders sign-in gate and full rewards cleanly at 390px with zero horizontal overflow', async ({ page, context, baseURL }) => {
  const origin = localOrigin(baseURL);
  await context.routeWebSocket('**/*', (socket) => socket.close());

  let mode: 'logged_out' | 'ready' = 'logged_out';

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/player/my-promos-comps') {
        if (mode === 'logged_out') {
          return route.fulfill({ status: 401, headers, json: { success: false, error: { code: 'AUTH_REQUIRED', message: 'Sign In Required' } } });
        }
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              user_id: USER_ALICE,
              linked_venue_count: 1,
              total_comp_balance: 72.5,
              venues: [
                {
                  venue: { id: VENUE_ID, name: 'Austin Card House', city: 'Austin', state: 'TX' },
                  membership: {
                    id: MEMBER_LINKED, member_number: 'ACH-00001',
                    membership_tier: 'monthly', membership_status: 'active',
                    time_balance_minutes: 150, total_visits: 18, total_hours_played: 54.5,
                  },
                  comps: { live_balance: 72.5, lifetime_earned: 220, lifetime_redeemed: 147.5 },
                  active_promotions: [
                    { id: 'p-1', name: 'Friday Splash Pots', prize_value: 500, prize_description: '$500 Added Every Hour' },
                  ],
                  current_high_hands: [
                    { id: 'hh-1', hand_rank: 'Quad Kings', player_name: 'Alice Aces', table_number: 4, prize_amount: 500 },
                  ],
                  leaderboards: [
                    { entry_id: 'lbe-1', leaderboard_id: 'lb-1', leaderboard_name: 'Monthly Cash Leaderboard', rank: 2, points_earned: 420, hours_played: 54.5, sessions_count: 18 },
                  ],
                  recent_awards: [
                    { id: 'aw-1', prize_description: 'Hourly High Hand Winner', prize_value: 500, status: 'paid', created_at: '2026-12-11T22:00:00.000Z' },
                  ],
                  recent_notifications: [
                    { id: 'nt-1', title: 'High Hand Paid', message: 'Your $500 High Hand Has Been Paid.', created_at: '2026-12-11T22:05:00.000Z' },
                  ],
                },
              ],
              recent_notifications: [],
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/commander/my-promos');
  await expect(page.getByTestId('my-promos-signin-gate')).toBeVisible();

  // Switch to authenticated state and refresh
  mode = 'ready';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('my-promos-summary')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Austin Card House' })).toBeVisible();
  await expect(page.getByTestId('my-promos-prefs-target-label')).toBeVisible();
  await expect(page.getByText('$72.50').first()).toBeVisible();
  await expect(page.getByText('Friday Splash Pots')).toBeVisible();
  await expect(page.getByText('Quad Kings')).toBeVisible();
  await expect(page.getByText('Rank #2')).toBeVisible();
  await expect(page.getByText('Hourly High Hand Winner')).toBeVisible();

  const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  expect(noHorizontalOverflow).toBe(true);
});

for (const scenario of [
  { name: 'no verified phone stays unchecked and disabled', phone: null, consent: false, width: 390, next: null },
  { name: 'verified player explicitly opts in on phone', phone: '+15025550101', consent: false, width: 390, next: true },
  { name: 'verified player explicitly opts in on desktop', phone: '+15025550101', consent: false, width: 1440, next: true },
  { name: 'existing consent remains revocable without a current verified phone', phone: null, consent: true, width: 390, next: false },
]) {
  test('Player marketing SMS consent: ' + scenario.name, async ({ page, context, baseURL }) => {
    const origin = localOrigin(baseURL);
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.addInitScript(() => localStorage.setItem('commander_token', 'local-player-consent-fixture-only'));
    const writes: unknown[] = [];
    let consent = scenario.consent;
    let preferenceReads = 0;
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort('blockedbyclient');
      if (url.pathname.startsWith('/api/')) {
        const apiPath = url.pathname.replace(/^\/api(?:\/commander)?/, '');
        if (apiPath === '/player/my-promos-comps') return route.fulfill({ json: { success: true, data: {
          user_id: USER_ALICE, linked_venue_count: 1, total_comp_balance: 0,
          venues: [{ venue: { id: VENUE_ID, name: 'Austin Card House' }, membership: { id: MEMBER_LINKED },
            comps: {}, active_promotions: [], current_high_hands: [], leaderboards: [], recent_awards: [], recent_notifications: [] }],
          recent_notifications: [],
        } } });
        if (apiPath === '/player/my-preferences') {
          if (request.method() === 'GET') {
            preferenceReads++;
            expect(url.searchParams.get('venue_id')).toBe(String(VENUE_ID));
          } else {
            expect(request.method()).toBe('PUT');
            const body = request.postDataJSON();
            writes.push(body);
            expect(body).toEqual({ venue_id: VENUE_ID, notification_preferences: { marketing_sms: scenario.next } });
            consent = body.notification_preferences.marketing_sms;
          }
          return route.fulfill({ json: { success: true, data: {
            notification_preferences: { marketing_sms: consent }, marketing_sms_phone: scenario.phone,
            webpush_configured: false, active_push_subscriptions: 0,
          } } });
        }
        return route.fulfill({ json: { success: true, data: {} } });
      }
      return route.continue();
    });
    await page.setViewportSize({ width: scenario.width, height: 900 });
    await page.goto('/commander/my-promos');
    const checkbox = page.getByTestId('pref-toggle-marketing_sms');
    await expect.poll(() => preferenceReads).toBeGreaterThan(0);
    await expect(checkbox).toBeVisible();
    await expect(checkbox).toHaveAttribute('type', 'checkbox');
    if (scenario.consent) await expect(checkbox).toBeChecked();
    else await expect(checkbox).not.toBeChecked();
    const consentCopy = checkbox.locator('..');
    await expect(consentCopy.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', 'https://smarter.poker/privacy');
    await expect(consentCopy.getByRole('link', { name: 'Terms Of Service' })).toHaveAttribute('href', 'https://smarter.poker/terms');
    await expect(consentCopy).toContainText('Consent Is Optional And Is Not A Condition Of Purchase');
    if (scenario.phone) await expect(consentCopy).toContainText(scenario.phone);
    else await expect(consentCopy).toContainText('Verify Your Account Phone Before Enabling Marketing SMS');
    expect(writes).toEqual([]);
    if (scenario.next === null) {
      await expect(checkbox).toBeDisabled();
    } else {
      await expect(checkbox).toBeEnabled();
      await checkbox.setChecked(scenario.next);
      await expect.poll(() => writes.length).toBe(1);
      await expect(page.getByTestId('my-promos-prefs-feedback')).toContainText('Alert Preferences Saved');
      if (scenario.next) await expect(checkbox).toBeChecked();
      else await expect(checkbox).not.toBeChecked();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

test('Notifications Test Push Delivery panel runs self-test with honest feedback', async ({ page, context, baseURL }) => {
  const origin = localOrigin(baseURL);
  await seedStaffSession(context);

  const testPushBodies: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/notifications/test-push' && route.request().method() === 'GET') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            webpush_configured: true,
            active_subscriptions: 3,
            staff_user_id_linked: true,
            data: { webpush_configured: true, active_subscriptions: 3, staff_user_id_linked: true },
          },
        });
      }
      if (path === '/notifications/test-push' && route.request().method() === 'POST') {
        const body = route.request().postDataJSON() || {};
        testPushBodies.push(body);
        return route.fulfill({
          headers,
          json: {
            success: true,
            ok: true,
            sent: 1,
            failed: 0,
            webpush_configured: true,
            active_subscriptions: 3,
            error: null,
            data: { ok: true, sent: 1, failed: 0, webpush_configured: true, active_subscriptions: 3, error: null },
          },
        });
      }
      if (path === '/notifications/my') {
        return route.fulfill({ headers, json: { success: true, data: { notifications: [], unread_count: 0, scope: 'venue' } } });
      }
      if (path === '/announcements') {
        return route.fulfill({ headers, json: { success: true, data: [] } });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/notifications');

  const panel = page.getByTestId('test-push-delivery-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('webpush-config-badge')).toHaveText('Web Push Configured');
  await expect(panel.getByTestId('webpush-active-subs')).toHaveText('3 Active Subscriptions');

  await panel.getByRole('button', { name: 'Send Test Push' }).click();
  await expect.poll(() => testPushBodies.length).toBe(1);
  expect(testPushBodies[0].action).toBe('send_test');
  await expect(panel.getByTestId('test-push-feedback')).toContainText('Test Push Delivered To 1 Active Subscription');
});

test('Churn Prediction Win-Back Offer SatinDialog approves and dispatches /api/commander/ai/churn-winback', async ({ page, context, baseURL }) => {
  const origin = localOrigin(baseURL);
  await seedStaffSession(context);

  const winbackBodies: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/ai/churn-prediction') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              predictions: [
                {
                  player_id: USER_ALICE,
                  profile_id: USER_ALICE,
                  member_id: MEMBER_LINKED,
                  player_name: 'Alice Aces',
                  phone: '5125550101',
                  email: 'alice@example.com',
                  membership_tier: 'monthly',
                  risk: 'high',
                  risk_score: 85,
                  days_since_visit: 42,
                  avg_gap_days: 7,
                  visits_last_30: 0,
                  visits_prev_30: 4,
                  total_sessions: 14,
                  avg_session_minutes: 180,
                  factors: ['Overdue By 3x Normal Gap', 'No Visits In 30 Days'],
                },
              ],
              summary: { total_players_analyzed: 1, high_risk: 1, medium_risk: 0, low_risk: 0, avg_risk_score: 85 },
              history_days: 365,
            },
          },
        });
      }
      if (path === '/analytics/churn-outreach') {
        return route.fulfill({ headers, json: { success: true, data: { sent_count: 0, returned_count: 0, conversion_rate_pct: 0, per_player: [] } } });
      }
      if (path === '/ai/churn-winback' && route.request().method() === 'POST') {
        const body = route.request().postDataJSON() || {};
        winbackBodies.push(body);
        return route.fulfill({
          status: 201,
          headers,
          json: {
            success: true,
            data: {
              member_id: MEMBER_LINKED,
              player_id: USER_ALICE,
              comp_amount: body.comp_amount ?? 25,
              sent_count: 2,
              failed_count: 0,
            },
            message: 'Sent $25.00 Win-Back Offer To Alice Aces',
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/churn-prediction');

  await expect(page.getByText('Alice Aces')).toBeVisible();
  await page.getByRole('button', { name: 'Send Win-Back Offer' }).first().click();

  const dialog = page.locator('[data-satin-dialog="churn-winback-offer"]');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Review & Approve Offer' }).click();
  await expect(dialog.getByTestId('winback-confirm-banner')).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm & Send Win-Back Offer' }).click();

  await expect.poll(() => winbackBodies.length).toBe(1);
  expect(winbackBodies[0].member_id).toBe(MEMBER_LINKED);
  expect(winbackBodies[0].comp_amount).toBe(25);
  await expect(page.getByText('Sent $25.00 Win-Back Offer To Alice Aces')).toBeVisible();
});
