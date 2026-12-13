/**
 * End-to-end browser checks for Member Card Time Adjustments and Staff PIN Lockouts.
 *
 * Uses isolated local session fixtures and route interception (no real accounts,
 * venues, or production calls). Covers:
 *   1. Add Time with blank Reason (Optional) sends manual delta + UUID operation ID.
 *   2. Add Time with custom reason sends card_reason verbatim.
 *   3. Deduct Time (Manager PIN) and Reverse Adjustment with blank reason (Manager PIN).
 *   4. PIN verification HTTP 500 shows error in modal and preserves state for retry.
 *   5. /commander/staff PinLockoutBanner displays active lockouts and Clear Lockout
 *      calls DELETE /api/commander/staff/pin-lockouts.
 */
import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

const MEMBER_ID = '91fcef16-fb23-4b12-a771-4f1e9b769e03';
const EXISTING_RECEIPT_ID = '42525916-e87a-4bd1-a437-844c1fcf4b28';
const VENUE_ID = 990001;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type CardReceipt = {
  id: string;
  member_number: string;
  before_minutes: number;
  after_minutes: number;
  actor_name: string;
  reason: string;
  kind: 'manual' | 'adjustment' | 'reversal';
  reverses_id: string | null;
  created_at: string;
};

type VerifyPinReply =
  | { status: number; body: Record<string, unknown> }
  | ((body: Record<string, unknown>, callIndex: number) => { status: number; body: Record<string, unknown> });

function assertLocalOrigin(baseURL: string | undefined): string {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error('Member card time tests require a local application');
  }
  return origin;
}

function signedStaffPayload(role: string, displayName: string) {
  return {
    id: `staff-${role}-1`,
    venue_id: VENUE_ID,
    role,
    display_name: displayName,
    venue_name: 'Fixture Club',
    auth_type: 'pin',
    pin_verified: true,
    session_ts: Date.now(),
    sig: `local-fixture-${role}-sig`,
  };
}

async function seedStaffStorage(context: BrowserContext, role = 'manager') {
  await context.addInitScript(({ staffRole, venueId }) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: `local-fixture-${staffRole}`,
      venue_id: venueId,
      role: staffRole,
      display_name: staffRole === 'owner' ? 'Fixture Owner' : 'Fixture Manager',
      venue_name: 'Fixture Club',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'invalid-local-only',
      session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
      permissions: { manage_staff: true, manage_games: true, manage_waitlist: true },
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({
      venue_id: venueId,
      tier: 'enterprise',
      status: 'active',
      created_at: new Date(now).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: venueId,
      name: 'Fixture Club',
      timezone: 'America/Chicago',
    }));
    localStorage.setItem('commander_security_gate', 'off');
  }, { staffRole: role, venueId: VENUE_ID });
}

async function setupMemberCardTimeFixture(
  page: Page,
  context: BrowserContext,
  baseURL: string | undefined,
  opts: {
    role?: string;
    initialMinutes?: number;
    initialReceipts?: CardReceipt[];
    verifyPinReply?: VerifyPinReply;
  } = {},
) {
  const origin = assertLocalOrigin(baseURL);
  const {
    role = 'manager',
    initialMinutes = 60,
    initialReceipts = [],
    verifyPinReply,
  } = opts;

  let timeBalanceMinutes = initialMinutes;
  let receipts: CardReceipt[] = [...initialReceipts];
  let receiptSeq = 1;
  let verifyPinCalls = 0;
  const verifyPinPayloads: Array<Record<string, unknown>> = [];
  const memberPutPayloads: Array<Record<string, unknown>> = [];
  const uncaughtErrors: string[] = [];

  page.on('pageerror', (err) => {
    uncaughtErrors.push(err.message || String(err));
  });

  await context.routeWebSocket('**/*', (socket) => socket.close());
  await seedStaffStorage(context, role);

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    if (url.pathname.startsWith('/api/')) {
      const apiPath = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (apiPath === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: VENUE_ID,
              room_open: true,
              security_gate_enabled: false,
              venue_profile: { id: VENUE_ID, name: 'Fixture Club', timezone: 'America/Chicago' },
            },
          },
        });
      }

      if (apiPath === '/staff/verify-pin' && req.method() === 'POST') {
        const body = (req.postDataJSON() || {}) as Record<string, unknown>;
        verifyPinPayloads.push(body);
        const callIndex = verifyPinCalls;
        verifyPinCalls += 1;

        if (verifyPinReply) {
          const reply = typeof verifyPinReply === 'function' ? verifyPinReply(body, callIndex) : verifyPinReply;
          return route.fulfill({ status: reply.status, headers, json: reply.body });
        }

        const pin = String(body.pin_code || '');
        const staffRole = pin === '1111' ? 'manager' : 'owner';
        const staffName = staffRole === 'manager' ? 'Maya Manager' : 'Dan Owner';
        return route.fulfill({
          status: 200,
          headers,
          json: {
            success: true,
            data: {
              valid: true,
              staff: signedStaffPayload(staffRole, staffName),
              permissions: { manage_staff: true },
              venue: { id: VENUE_ID, name: 'Fixture Club' },
              tier: 'enterprise',
            },
          },
        });
      }

      if (apiPath === `/members/${MEMBER_ID}`) {
        if (req.method() === 'PUT') {
          const body = (req.postDataJSON() || {}) as Record<string, unknown>;
          memberPutPayloads.push(body);

          const before = timeBalanceMinutes;
          let receipt: CardReceipt | null = null;

          if (typeof body.reverse_receipt_id === 'string') {
            const target = receipts.find((r) => r.id === body.reverse_receipt_id);
            const deltaToUndo = target ? target.after_minutes - target.before_minutes : 180;
            timeBalanceMinutes = Math.max(0, before - deltaToUndo);
            const rawReason = typeof body.card_reason === 'string' ? body.card_reason.trim() : '';
            receipt = {
              id: `00000000-0000-4000-8000-${String(receiptSeq++).padStart(12, '0')}`,
              member_number: 'M-101',
              before_minutes: before,
              after_minutes: timeBalanceMinutes,
              actor_name: 'Maya Manager',
              reason: rawReason || 'Card adjustment reversal',
              kind: 'reversal',
              reverses_id: body.reverse_receipt_id,
              created_at: new Date().toISOString(),
            };
            receipts = [receipt, ...receipts];
          } else if (typeof body.time_balance_delta === 'number') {
            timeBalanceMinutes = Math.max(0, before + body.time_balance_delta);
            const rawReason = typeof body.card_reason === 'string' ? body.card_reason.trim() : '';
            const isManual = body.card_action === 'manual';
            const defaultReason = body.time_balance_delta < 0
              ? 'Manual time deduction'
              : isManual
                ? 'Manual time addition'
                : 'Card time adjustment';
            receipt = {
              id: `00000000-0000-4000-8000-${String(receiptSeq++).padStart(12, '0')}`,
              member_number: 'M-101',
              before_minutes: before,
              after_minutes: timeBalanceMinutes,
              actor_name: body.time_balance_delta < 0 ? 'Maya Manager' : 'Dan Owner',
              reason: rawReason || defaultReason,
              kind: isManual ? 'manual' : 'adjustment',
              reverses_id: null,
              created_at: new Date().toISOString(),
            };
            receipts = [receipt, ...receipts];
          }

          return route.fulfill({
            status: 200,
            headers,
            json: {
              success: true,
              data: {
                member: {
                  id: MEMBER_ID,
                  venue_id: VENUE_ID,
                  first_name: 'Pat',
                  last_name: 'Player',
                  member_number: 'M-101',
                  membership_status: 'active',
                  membership_tier: 'monthly',
                  time_balance_minutes: timeBalanceMinutes,
                  comp_balance: 25,
                  total_visits: 4,
                  qr_code: 'QR-M101',
                },
                linked_profile: null,
                receipt,
              },
            },
          });
        }

        return route.fulfill({
          status: 200,
          headers,
          json: {
            success: true,
            data: {
              member: {
                id: MEMBER_ID,
                venue_id: VENUE_ID,
                first_name: 'Pat',
                last_name: 'Player',
                member_number: 'M-101',
                membership_status: 'active',
                membership_tier: 'monthly',
                time_balance_minutes: timeBalanceMinutes,
                comp_balance: 25,
                total_visits: 4,
                qr_code: 'QR-M101',
              },
              linked_profile: null,
              receipts,
            },
          },
        });
      }

      if (apiPath === '/time-billing/sessions') {
        return route.fulfill({ headers, json: { success: true, data: { sessions: [] } } });
      }
      if (apiPath === '/tournaments/player-results') {
        return route.fulfill({ headers, json: { success: true, data: { results: [], summary: null } } });
      }
      if (apiPath === '/comps/balances') {
        return route.fulfill({ headers, json: { success: true, data: { transactions: [] } } });
      }
      if (apiPath === '/cashier') {
        return route.fulfill({ headers, json: { success: true, data: { transactions: [] } } });
      }
      if (apiPath.startsWith('/responsible-gaming/check/')) {
        return route.fulfill({ headers, json: { success: true, data: { is_excluded: false, limit_reached: false } } });
      }

      return route.fulfill({ headers, json: { success: true, data: {} } });
    }

    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ headers, json: { user: null, session: null } });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  return { verifyPinPayloads, memberPutPayloads, uncaughtErrors };
}

/**
 * Defensively locates the active PIN modal (supports both StaffPinModal with
 * keypad buttons 0..9 + role="dialog" / data-testid="staff-pin-modal" and
 * direct password/numeric PIN input modals).
 */
async function locatePinModal(page: Page): Promise<Locator> {
  const modal = page.locator('[data-testid="staff-pin-modal"], [role="dialog"]').last();
  const hasDialog = await modal.isVisible({ timeout: 3000 }).catch(() => false);
  if (hasDialog) return modal;
  const pinInput = page.locator('input[placeholder*="PIN" i], input[inputmode="numeric"][type="password"]').last();
  await expect(pinInput).toBeVisible({ timeout: 10_000 });
  return pinInput.locator('xpath=ancestor::div[contains(@class,"rounded")][1]');
}

async function enterPinInModal(page: Page, pin: string, { preferKeypad = true } = {}) {
  const modal = await locatePinModal(page);
  const keypadOne = modal.getByRole('button', { name: '1', exact: true });
  const hasKeypad = await keypadOne.isVisible().catch(() => false);

  if (preferKeypad && hasKeypad) {
    for (const digit of pin.split('')) {
      await modal.getByRole('button', { name: digit, exact: true }).click();
    }
  } else {
    const input = modal.locator('input[placeholder*="PIN" i], input[type="password"], input[inputmode="numeric"]').first();
    if (await input.isVisible().catch(() => false)) {
      await input.fill(pin);
    } else if (hasKeypad) {
      for (const digit of pin.split('')) {
        await modal.getByRole('button', { name: digit, exact: true }).click();
      }
    } else {
      await page.keyboard.type(pin);
    }
  }

  const confirmButton = modal.getByRole('button', { name: /^(Confirm|Confirm PIN|Verify|Verify PIN|Submit|Unlock)$/i }).first();
  if (await confirmButton.isVisible().catch(() => false)) {
    if (await confirmButton.isEnabled().catch(() => false)) {
      await confirmButton.click();
    }
  }
}

async function ensureCardTimeHistoryVisible(page: Page) {
  const toggleBtn = page.getByRole('button', { name: /Card Time History/i }).first();
  await expect(toggleBtn).toBeVisible({ timeout: 10_000 });
  const expanded = await toggleBtn.getAttribute('aria-expanded');
  if (expanded === 'false') {
    await toggleBtn.click();
  }
  return toggleBtn.locator('..');
}

test.describe('Member Card Time Adjustments And Staff PIN Lockouts', () => {
  test('adds 3h (180m) with blank Reason (Optional), updates balance and Card Time History', async ({ page, context, baseURL }) => {
    const { verifyPinPayloads, memberPutPayloads, uncaughtErrors } = await setupMemberCardTimeFixture(
      page,
      context,
      baseURL,
      { initialMinutes: 60 },
    );

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/commander/members/${MEMBER_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('1h 0m', { exact: true })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: /Add Time/i }).first().click();
    await page.getByRole('button', { name: /^3h$/i }).click();

    const reasonInput = page.getByLabel(/Reason \(Optional\)/i).or(page.getByPlaceholder(/Optional/i)).first();
    await expect(reasonInput).toBeVisible();
    await expect(reasonInput).toHaveValue('');

    await page.getByRole('button', { name: /Add With PIN|Add Time With PIN/i }).first().click();
    await enterPinInModal(page, '4821', { preferKeypad: true });

    await expect.poll(() => verifyPinPayloads.length).toBe(1);
    expect(String(verifyPinPayloads[0].venue_id)).toBe(String(VENUE_ID));
    expect(verifyPinPayloads[0].pin_code).toBe('4821');
    expect(verifyPinPayloads[0].purpose).toBe('override');

    await expect.poll(() => memberPutPayloads.length).toBe(1);
    expect(memberPutPayloads[0]).toMatchObject({
      card_action: 'manual',
      time_balance_delta: 180,
    });
    expect(String(memberPutPayloads[0].card_operation_id || '')).toMatch(UUID_RE);
    expect(memberPutPayloads[0].card_reason ?? '').toBe('');

    await expect(page.getByText('Enter A Reason For The Card Adjustment')).toHaveCount(0);
    await expect(page.getByText('4h 0m', { exact: true })).toBeVisible({ timeout: 10_000 });

    const history = await ensureCardTimeHistoryVisible(page);
    await expect(history).toContainText(/240|4h 0m/);
    await expect(history).toContainText(/Manual [Tt]ime [Aa]ddition/);
    expect(uncaughtErrors).toEqual([]);
  });

  test('adds time with a custom reason (VIP Promo) and sends card_reason', async ({ page, context, baseURL }) => {
    const { memberPutPayloads, uncaughtErrors } = await setupMemberCardTimeFixture(
      page,
      context,
      baseURL,
      { initialMinutes: 60 },
    );

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/commander/members/${MEMBER_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('1h 0m', { exact: true })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: /Add Time/i }).first().click();
    await page.getByRole('button', { name: /^1h$/i }).click();

    const reasonInput = page.getByLabel(/Reason \(Optional\)/i).or(page.getByPlaceholder(/Optional/i)).first();
    await reasonInput.fill('VIP Promo');

    await page.getByRole('button', { name: /Add With PIN|Add Time With PIN/i }).first().click();
    await enterPinInModal(page, '4821', { preferKeypad: false });

    await expect.poll(() => memberPutPayloads.length).toBe(1);
    expect(memberPutPayloads[0]).toMatchObject({
      card_action: 'manual',
      time_balance_delta: 60,
      card_reason: 'VIP Promo',
    });
    expect(String(memberPutPayloads[0].card_operation_id || '')).toMatch(UUID_RE);

    await expect(page.getByText('2h 0m', { exact: true })).toBeVisible({ timeout: 10_000 });
    const history = await ensureCardTimeHistoryVisible(page);
    await expect(history).toContainText('VIP Promo');
    expect(uncaughtErrors).toEqual([]);
  });

  test('deducts time (Manager PIN) and reverses an adjustment with blank reason (Manager PIN)', async ({ page, context, baseURL }) => {
    const existingReceipt: CardReceipt = {
      id: EXISTING_RECEIPT_ID,
      member_number: 'M-101',
      before_minutes: 60,
      after_minutes: 240,
      actor_name: 'Dan Owner',
      reason: 'Manual time addition',
      kind: 'manual',
      reverses_id: null,
      created_at: '2026-12-13T01:00:00.000Z',
    };

    const { verifyPinPayloads, memberPutPayloads, uncaughtErrors } = await setupMemberCardTimeFixture(
      page,
      context,
      baseURL,
      {
        initialMinutes: 240,
        initialReceipts: [existingReceipt],
      },
    );

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/commander/members/${MEMBER_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('4h 0m', { exact: true })).toBeVisible({ timeout: 15_000 });

    // Part 1: Deduct Time (Manager PIN)
    const deductTrigger = page.getByRole('button', { name: /Deduct Time/i }).first();
    if (!(await deductTrigger.isVisible().catch(() => false))) {
      await page.getByRole('button', { name: /Add Time|Adjust Time/i }).first().click();
    }
    const deductBtn = page.getByRole('button', { name: /Deduct Time/i }).first();
    await expect(deductBtn).toBeVisible({ timeout: 5_000 });
    await deductBtn.click();

    const preset30m = page.getByRole('button', { name: /^30m$/i }).first();
    if (await preset30m.isVisible().catch(() => false)) {
      await preset30m.click();
    } else {
      await page.locator('input[type="number"]').first().fill('30');
    }

    await page.getByRole('button', { name: /Deduct.*PIN|Confirm Deduct/i }).first().click();
    await enterPinInModal(page, '1111', { preferKeypad: true });

    await expect.poll(() => verifyPinPayloads.length).toBe(1);
    await expect.poll(() => memberPutPayloads.length).toBe(1);
    expect(Number(memberPutPayloads[0].time_balance_delta)).toBe(-30);
    expect(String(memberPutPayloads[0].card_operation_id || '')).toMatch(UUID_RE);
    await expect(page.getByText('3h 30m', { exact: true })).toBeVisible({ timeout: 10_000 });

    // Part 2: Reverse Adjustment on the existing +180m receipt with BLANK reason
    // (reuses 5-minute Manager PIN cache so no second PIN prompt is needed)
    const history = await ensureCardTimeHistoryVisible(page);
    const targetRow = history.locator('li', { hasText: 'Manual time addition' }).first();
    await expect(targetRow).toBeVisible();
    await targetRow.getByRole('button', { name: /^Reverse$/i }).click();

    const reverseReasonInput = targetRow.getByLabel(/Reason For Reversal/i);
    await expect(reverseReasonInput).toBeVisible();
    await expect(reverseReasonInput).toHaveValue('');

    await targetRow.getByRole('button', { name: /Reverse With Manager PIN/i }).click();

    await expect.poll(() => memberPutPayloads.length).toBe(2);
    expect(verifyPinPayloads).toHaveLength(1);
    expect(memberPutPayloads[1]).toMatchObject({
      reverse_receipt_id: EXISTING_RECEIPT_ID,
    });
    expect(String(memberPutPayloads[1].card_operation_id || '')).toMatch(UUID_RE);
    expect(memberPutPayloads[1].card_reason ?? '').toBe('');
    await expect(page.getByText('Enter A Reason For The Card Adjustment')).toHaveCount(0);
    await expect(page.getByText('0h 30m', { exact: true })).toBeVisible({ timeout: 10_000 });
    expect(uncaughtErrors).toEqual([]);
  });

  test('shows HTTP 500 error inside PIN modal and keeps modal open for retry without losing state', async ({ page, context, baseURL }) => {
    const { verifyPinPayloads, memberPutPayloads, uncaughtErrors } = await setupMemberCardTimeFixture(
      page,
      context,
      baseURL,
      {
        initialMinutes: 60,
        verifyPinReply: (_body, callIndex) => {
          if (callIndex === 0) {
            return {
              status: 500,
              body: {
                success: false,
                error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
              },
            };
          }
          return {
            status: 200,
            body: {
              success: true,
              data: {
                valid: true,
                staff: signedStaffPayload('owner', 'Dan Owner'),
                permissions: { manage_staff: true },
                venue: { id: VENUE_ID, name: 'Fixture Club' },
                tier: 'enterprise',
              },
            },
          };
        },
      },
    );

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/commander/members/${MEMBER_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('1h 0m', { exact: true })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: /Add Time/i }).first().click();
    await page.getByRole('button', { name: /^3h$/i }).click();
    await page.getByRole('button', { name: /Add With PIN|Add Time With PIN/i }).first().click();

    await enterPinInModal(page, '4821', { preferKeypad: true });
    await expect.poll(() => verifyPinPayloads.length).toBe(1);

    const modal = await locatePinModal(page);
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('alert').or(modal.getByText(/Internal Server Error/i)).first()).toBeVisible({
      timeout: 5_000,
    });
    expect(memberPutPayloads).toHaveLength(0);

    // Retry inside the same open modal via Try Again button (digits preserved on 500) without re-selecting 3h
    const tryAgainBtn = modal.getByRole('button', { name: /^Try Again$/i }).first();
    if (await tryAgainBtn.isVisible().catch(() => false)) {
      await tryAgainBtn.click();
    } else {
      await enterPinInModal(page, '4821', { preferKeypad: true });
    }

    await expect.poll(() => verifyPinPayloads.length).toBe(2);
    await expect.poll(() => memberPutPayloads.length).toBe(1);
    expect(memberPutPayloads[0]).toMatchObject({
      card_action: 'manual',
      time_balance_delta: 180,
    });
    await expect(page.getByText('4h 0m', { exact: true })).toBeVisible({ timeout: 10_000 });
    expect(uncaughtErrors).toEqual([]);
  });

  test('/commander/staff PinLockoutBanner renders active lockouts and Clear Lockout calls DELETE', async ({ page, context, baseURL }) => {
    const origin = assertLocalOrigin(baseURL);
    const uncaughtErrors: string[] = [];
    page.on('pageerror', (err) => uncaughtErrors.push(err.message || String(err)));

    let activeLockouts = [
      {
        id: 'lockout-venue-1',
        identifier: `venue:${VENUE_ID}`,
        endpoint: 'staff/verify-pin:fail',
        scope: 'venue',
        kind: 'venue',
        label: 'Venue Quick-PIN Lockout',
        staff_name: 'Venue Terminal',
        attempts: 6,
        request_count: 6,
        remaining_seconds: 840,
        retry_after: 840,
        locked_until: new Date(Date.now() + 840_000).toISOString(),
        blocked_until: new Date(Date.now() + 840_000).toISOString(),
      },
    ];
    let lockoutGetCalls = 0;
    const lockoutDeleteCalls: Array<{ search: string; body: unknown }> = [];

    await context.routeWebSocket('**/*', (socket) => socket.close());
    await seedStaffStorage(context, 'owner');

    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const headers = {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

      if (url.pathname.startsWith('/api/')) {
        const apiPath = url.pathname.replace(/^\/api(?:\/commander)?/, '');

        if (apiPath === '/settings') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                venue_id: VENUE_ID,
                room_open: true,
                security_gate_enabled: false,
                venue_profile: { id: VENUE_ID, name: 'Fixture Club', timezone: 'America/Chicago' },
              },
            },
          });
        }

        if (apiPath === `/staff/venue/${VENUE_ID}`) {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                staff: [
                  {
                    id: 'staff-owner-1',
                    venue_id: VENUE_ID,
                    role: 'owner',
                    display_name: 'Dan Owner',
                    is_active: true,
                    has_pin: true,
                  },
                ],
              },
            },
          });
        }

        if (apiPath === '/time-clock') {
          return route.fulfill({ headers, json: { success: true, data: { entries: [] } } });
        }

        if (apiPath === '/staff/pin-lockouts') {
          if (req.method() === 'DELETE') {
            let parsedBody: unknown = null;
            try {
              parsedBody = req.postDataJSON();
            } catch {
              parsedBody = null;
            }
            lockoutDeleteCalls.push({ search: url.search, body: parsedBody });
            activeLockouts = [];
            return route.fulfill({
              status: 200,
              headers,
              json: { success: true, data: { cleared: 1, lockouts: [] } },
            });
          }
          lockoutGetCalls += 1;
          return route.fulfill({
            status: 200,
            headers,
            json: {
              success: true,
              data: {
                lockouts: activeLockouts,
                active_count: activeLockouts.length,
              },
            },
          });
        }

        return route.fulfill({ headers, json: { success: true, data: {} } });
      }

      if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
      if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ headers, json: { user: null, session: null } });
      if (url.origin !== origin) return route.abort('blockedbyclient');
      return route.continue();
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/commander/staff', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Dan Owner')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => lockoutGetCalls).toBeGreaterThan(0);

    const banner = page
      .getByTestId('pin-lockout-banner')
      .or(page.locator('[role="alert"], [role="region"]').filter({ hasText: /PIN Lockout|Locked Out/i }))
      .first();
    await expect(banner).toBeVisible({ timeout: 10_000 });

    const clearButton = banner
      .getByRole('button', { name: /Clear Lockout|Clear All Lockouts|Unlock/i })
      .or(page.getByRole('button', { name: /Clear Lockout|Clear All Lockouts/i }))
      .first();
    await expect(clearButton).toBeVisible();
    await clearButton.click();

    // If a confirmation dialog appears before DELETE, confirm it cleanly.
    const confirmDialogBtn = page
      .getByRole('dialog')
      .getByRole('button', { name: /Clear|Confirm|Unlock/i })
      .first();
    if (await confirmDialogBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
      await confirmDialogBtn.click();
    }

    await expect.poll(() => lockoutDeleteCalls.length).toBe(1);
    await expect(banner).toHaveCount(0, { timeout: 10_000 });
    expect(uncaughtErrors).toEqual([]);
  });
});
