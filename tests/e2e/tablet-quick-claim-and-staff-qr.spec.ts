import { test, expect } from '@playwright/test';

// End-to-end Table Tablet 1-Tap Claim, Chromeless PIN-Lock, Manager Badge Unlock,
// Pre-Mount Device Check, Fleet Health Alert + Re-Sync, and Staff Linked Card Badge (2026-12-15)
test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE = 990088;

test('1-Tap Table Claim enters chromeless PIN-locked kiosk, supports Manager Badge Unlock, and shows Fleet Health + Re-Sync', async ({ context, page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error('Synthetic tablet claim E2E requires a local server.');
  }

  let claimCalled = false;
  let badgeUnlockPayload: Record<string, unknown> | null = null;
  let resyncCalled = false;

  await context.addInitScript(({ venueId }) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-mgr-88',
      venue_id: venueId,
      venue_name: 'Club JAQK Test',
      role: 'manager',
      display_name: 'Floor Manager',
    }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: venueId, name: 'Club JAQK Test' }));
  }, { venueId: VENUE });

  await page.route('**/api/commander/**', async (route) => {
    const url = route.request().url();
    const method = route.request().method();

    if (url.includes('/api/commander/tables?') || url.endsWith('/api/commander/tables')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            tables: [
              {
                id: 'tbl-1',
                table_number: 1,
                number: 1,
                max_seats: 9,
                status: 'in_use',
                mode: 'cash',
                game_type: 'nlh',
                stakes: '1/3',
                commander_games: [{ id: 'game-1', status: 'running', game_type: 'nlh', stakes: '1/3', current_players: 1 }],
                seats: [{ seat_number: 1, player_name: 'Alex Player', status: 'active' }],
              },
              {
                id: 'tbl-2',
                table_number: 2,
                number: 2,
                max_seats: 9,
                status: 'available',
                mode: 'cash',
                game_type: 'nlh',
                stakes: '2/5',
                commander_games: [],
                seats: [],
              },
            ],
          },
        }),
      });
    }

    if (url.includes('/api/commander/displays/status')) {
      const oldHb = new Date(Date.now() - 10 * 60_000).toISOString();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            {
              table_number: 2,
              paired: true,
              is_online: false,
              online: false,
              pairing_id: 'pair-offline-2',
              device_id: 'tablet-table-2-offline',
              device_name: 'Old iPad 2',
              last_heartbeat: oldHb,
              telemetry: { battery_pct: 12, battery_charging: false },
            },
          ],
        }),
      });
    }

    if (url.includes('/api/commander/dealer/device-token') && method === 'GET') {
      const oldHb = new Date(Date.now() - 10 * 60_000).toISOString();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            tokens: [
              {
                table_number: 2,
                pairing_id: 'pair-offline-2',
                device_id: 'tablet-table-2-offline',
                online: false,
                last_heartbeat: oldHb,
                telemetry: { battery_pct: 12, battery_charging: false },
              },
            ],
          },
        }),
      });
    }

    if (url.includes('/api/commander/dealer/device-token') && method === 'POST') {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.action === 'claim_table' && Number(body.table_number) === 1) {
        claimCalled = true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              token: 'tok-table-1-e2e',
              pairing_id: 'pair-table-1-e2e',
              device_id: 'dev-table-1-e2e',
              table_number: 1,
              expires_at: new Date(Date.now() + 86400_000).toISOString(),
            },
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: {} }),
      });
    }

    if (url.includes('/api/commander/dealer/device-token') && method === 'PATCH') {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.action === 'resync_fleet') {
        resyncCalled = true;
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { resynced: true } }),
      });
    }

    if (url.includes('/api/commander/dealer/device-token') && method === 'DELETE') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { revoked: true } }),
      });
    }

    if (url.includes('/api/commander/staff/verify-pin') && method === 'POST') {
      badgeUnlockPayload = JSON.parse(route.request().postData() || '{}');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            valid: true,
            staff: {
              id: 'staff-mgr-88',
              venue_id: VENUE,
              role: 'manager',
              display_name: 'Floor Manager',
            },
          },
        }),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: {} }),
    });
  });

  await page.goto('/commander/table-tablets', { waitUntil: 'domcontentloaded' });

  // 1. Fleet health alert strip surfaces Table 2 low-battery + offline and Re-Sync All works
  await expect(page.getByTestId('fleet-health-alert-strip')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('fleet-health-alert-strip')).toContainText('Table 2 (12%)');
  await page.getByTestId('fleet-resync-all-btn').click();
  await expect.poll(() => resyncCalled).toBe(true);

  // 2. Open Assign This Tablet -> Pre-Mount Device Check + Table 1 open + Table 2 Take Over Offline
  await page.getByTestId('open-quick-pair-btn').click();
  await expect(page.getByTestId('pre-mount-device-check')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('quick-claim-table-btn-1')).toBeEnabled();
  await expect(page.getByTestId('quick-claim-table-btn-2')).toBeDisabled();
  await expect(page.getByTestId('quick-takeover-offline-btn-2')).toBeVisible();

  // 3. 1-Tap Claim Table 1 -> Chromeless PIN-locked kiosk with zero PageBar chrome
  await page.getByTestId('quick-claim-table-btn-1').click();
  await expect.poll(() => claimCalled).toBe(true);
  await expect(page.locator('[data-kiosk-locked="true"]')).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('navigation', { name: 'Tablet Management' })).toHaveCount(0);

  // 4. Tap Unlock -> Dispatch Manager Badge hardware wedge scan -> Unlocks back to management view
  await page.getByRole('button', { name: /Unlock/i }).first().click();
  await expect(page.getByText(/Scan Manager Badge To Unlock/i)).toBeVisible({ timeout: 10000 });
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('commander-hardware-scan', {
      detail: { kind: 'staff_badge', code: 'STAFF-990088-MGR88', raw: 'STAFF-990088-MGR88' },
    }));
  });

  await expect.poll(() => badgeUnlockPayload?.qr_code).toBe('STAFF-990088-MGR88');
  expect(badgeUnlockPayload?.purpose).toBe('unlock_tablet');
  await expect(page.getByRole('navigation', { name: 'Tablet Management' })).toBeVisible({ timeout: 10000 });
});

test('Phase 4 Fleet Tools (Roll Call, Recent Activity, iPad Kiosk Profile), Test Chime, Glare Dimmer, and Hands-Free Dealer Push-In', async ({ context, page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error('Synthetic Phase 4 tablet E2E requires a local server.');
  }

  let handsFreeDealerCode = '';
  let clockInCalled = false;

  await context.addInitScript(({ venueId }) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-mgr-88',
      venue_id: venueId,
      venue_name: 'Club JAQK Test',
      role: 'manager',
      display_name: 'Floor Manager',
    }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: venueId, name: 'Club JAQK Test' }));
  }, { venueId: VENUE });

  await page.route('**/api/commander/**', async (route) => {
    const url = route.request().url();
    const method = route.request().method();

    if (url.includes('/api/commander/tables?') || url.endsWith('/api/commander/tables')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            tables: [{
              id: 'tbl-1',
              table_number: 1,
              number: 1,
              max_seats: 9,
              status: 'in_use',
              mode: 'cash',
              game_type: 'nlh',
              stakes: '1/3',
              commander_games: [{ id: 'game-1', status: 'running', game_type: 'nlh', stakes: '1/3', current_players: 1 }],
              seats: [{ seat_number: 1, player_name: 'Alex Player', status: 'active' }],
            }],
          },
        }),
      });
    }

    if (url.includes('action=audit_log') && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            events: [{
              id: 'aud-1',
              action: 'tablet_claimed',
              actor_name: 'Floor Manager',
              actor_role: 'manager',
              details: { table_number: 1 },
              created_at: new Date().toISOString(),
            }],
          },
        }),
      });
    }

    if (url.includes('/api/commander/dealer/device-token') && method === 'POST') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            token: 'tok-p4-t1',
            pairing_id: 'pair-p4-t1',
            device_id: 'dev-p4-t1',
            table_number: 1,
            expires_at: new Date(Date.now() + 86400_000).toISOString(),
          },
        }),
      });
    }

    if (url.includes('/api/commander/dealer/scan-in') && method === 'POST') {
      const body = JSON.parse(route.request().postData() || '{}');
      handsFreeDealerCode = String(body.qr_code || '');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            dealer: { name: 'Sam Dealer', started_at: new Date().toISOString() },
            table_number: 1,
            clocked_in: false,
            staff_id: 'staff-dealer-7',
          },
        }),
      });
    }

    if (url.includes('/api/commander/time-clock') && method === 'POST') {
      clockInCalled = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { id: 'shift-1' } }),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: {} }),
    });
  });

  await page.goto('/commander/table-tablets', { waitUntil: 'domcontentloaded' });

  // 1. Open Fleet Tools -> Morning Roll Call, Recent Activity, and iPad Kiosk Profile
  await page.getByTestId('fleet-tools-nav-btn').click();
  await expect(page.getByTestId('run-morning-roll-call-btn')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('fleet-tools-tab-activity').click();
  await expect(page.getByTestId('tablet-activity-list')).toContainText('Tablet Claimed · Table 1');
  await page.getByTestId('fleet-tools-tab-ipad-kiosk').click();
  await expect(page.getByTestId('download-ipad-mobileconfig-btn')).toBeVisible();
  await page.getByRole('button', { name: 'Close Tablet Fleet Tools' }).click();

  // 2. Open Assign This Tablet -> verify Test Chime button & claim Table 1
  await page.getByTestId('open-quick-pair-btn').click();
  await expect(page.getByTestId('pre-mount-test-chime-btn')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('quick-claim-table-btn-1').click();
  await expect(page.locator('[data-kiosk-locked="true"]')).toBeVisible({ timeout: 10000 });

  // 3. Test local Glare Dimmer toggle
  await page.getByTestId('tablet-glare-dimmer-btn').click();
  await expect(page.getByTestId('tablet-glare-dimmer-mask')).toBeVisible();

  // 4. Hands-free STAFF- badge scan while locked -> unclocked dealer prompt -> 1-tap Clock In Now
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('commander-hardware-scan', {
      detail: { kind: 'staff_badge', code: 'STAFF-990088-DEALER7', raw: 'STAFF-990088-DEALER7' },
    }));
  });
  await expect.poll(() => handsFreeDealerCode).toBe('STAFF-990088-DEALER7');
  await expect(page.getByTestId('unclocked-dealer-banner')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('unclocked-dealer-clock-in-btn').click();
  await expect.poll(() => clockInCalled).toBe(true);
});
