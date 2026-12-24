/** Local-only regression coverage for the eight staff operations destinations.
 * The shared fixture replaces every API request and all external traffic.
 * These tests open real controls and retain drafts; no production mutations occur.
 */
import { test, expect, type Page } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated } from './staffDeviceFixtures';

test.use({ serviceWorkers: 'block', video: 'off' });
const staff = [
  { id: 'staff-alex', display_name: 'Alex Rivera', role: 'dealer', is_active: true, email: 'alex@example.invalid' },
  { id: 'staff-morgan', display_name: 'Morgan Lee', role: 'floor', is_active: true, email: 'morgan@example.invalid' },
];
const routes = [
  ['staff', 'Employee Maintenance'], ['time-clock', 'Clock-In / Out'],
  ['poker-room', 'Poker Room Functions'], ['schedule', 'Staff Schedule'],
  ['shift-handoff', 'Shift Handoff'], ['time-billing', 'Time Billing'],
  ['incidents', 'Incidents'], ['room-presets', 'Daily Presets'],
] as const;

function roomData(path: string) {
  if (path.startsWith('/staff/venue/')) return { staff };
  if (path === '/schedule/shifts') return { shifts: [], staff };
  if (path === '/time-clock') return { entries: [], summary: { on_shift_count: 0, on_break_count: 0, total_hours: 0, overtime_hours: 0 } };
  if (path === '/shift-handoff') return { handoffs: [], staff_roster: staff, live_preview: {} };
  if (path === '/room-presets') return { presets: [] };
  if (path === '/settings') return { room_open: true, security_gate_enabled: true, time_billing_rate: 12, venue_profile: { id: 990001, name: 'Cobalt Test Room', venue_type: 'club', timezone: 'America/Chicago' } };
  if (path === '/tables') return { tables: [] };
  if (path === '/incidents') return { incidents: [] };
  if (path === '/floor/attention') return { calls: { rows: [] }, dealers: { rows: [] }, moves: { rows: [] }, tablets: { rows: [] }, clocks: { rows: [] } };
  return undefined;
}

async function openAndCloseTools(page: Page) {
  const nav = page.locator('[data-cobalt-navigation]');
  await nav.getByRole('button', { name: 'Tools', exact: true }).click();
  const palette = page.locator('[data-cobalt-tool-palette]');
  await expect(palette).toBeVisible();
  await expect(palette.getByRole('link')).toHaveCount(9);
  await palette.getByRole('searchbox').fill('cashier');
  await expect(palette.getByRole('link')).toHaveCount(1);
  await expect(palette.getByRole('link', { name: 'Cashier', exact: true })).toHaveAttribute('href', '/commander/cashier');
  await palette.getByRole('searchbox').press('Escape');
  await expect(palette).toBeHidden();
}

async function checkWorkflow(page: Page, route: string) {
  if (route === 'staff') {
    const search = page.getByRole('textbox', { name: 'Search Staff', exact: true });
    await search.fill('Alex');
    await expect(page.locator('[data-cobalt-staff-directory]')).toContainText('Alex Rivera');
    await expect(page.locator('[data-cobalt-staff-directory]')).not.toContainText('Morgan Lee');
    await openAndCloseTools(page);
    await expect(search).toHaveValue('Alex');
  } else if (route === 'time-clock') {
    const terminal = page.locator('[data-cobalt-punch-terminal]');
    await expect(terminal).toBeVisible();
    await terminal.getByRole('tab', { name: 'QR Badge', exact: true }).click();
    await page.getByRole('textbox', { name: 'Manual Staff QR Code' }).fill('STAFF-DRAFT');
    await openAndCloseTools(page);
    await expect(page.getByRole('textbox', { name: 'Manual Staff QR Code' })).toHaveValue('STAFF-DRAFT');
  } else if (route === 'poker-room') {
    await expect(page.locator('[data-cobalt-content]').getByRole('link', { name: /Floor Map/ })).toHaveAttribute('href', '/commander/floor');
    await openAndCloseTools(page);
  } else if (route === 'schedule') {
    const search = page.getByRole('textbox', { name: 'Filter Staff', exact: true });
    await search.fill('Alex');
    await openAndCloseTools(page);
    await expect(search).toHaveValue('Alex');
    await expect(page.getByRole('button', { name: 'Next Week', exact: true })).toBeEnabled();
  } else if (route === 'shift-handoff') {
    await page.getByRole('button', { name: /Create Handoff/ }).click();
    const note = page.getByPlaceholder('General Floor State - How The Room Is Running, Player Mood, Game Quality, Upcoming Events...');
    await note.fill('Preserve This Handoff Note');
    await openAndCloseTools(page);
    await expect(note).toHaveValue('Preserve This Handoff Note');
  } else if (route === 'time-billing') {
    const search = page.getByPlaceholder('Search Member Or Walk-In Name');
    await search.fill('Test Walk In');
    await openAndCloseTools(page);
    await expect(search).toHaveValue('Test Walk In');
    const rates = page.getByRole('button', { name: 'Rates, Packages & Membership Plans', exact: true });
    await rates.click();
    await expect(rates).toHaveAttribute('aria-expanded', 'false');
    await rates.click();
    await expect(rates).toHaveAttribute('aria-expanded', 'true');
  } else if (route === 'incidents') {
    await openAndCloseTools(page);
    await page.locator('[data-tour="inc-report"]').click();
    await expect(page.locator('[data-satin-dialog="incident-form"]')).toBeVisible();
    await page.getByPlaceholder('Describe What Happened...').fill('Draft Incident Details');
    await expect(page.getByPlaceholder('Describe What Happened...')).toHaveValue('Draft Incident Details');
    await page.getByRole('button', { name: 'Close Modal', exact: true }).click();
  } else if (route === 'room-presets') {
    await page.getByRole('button', { name: 'New Preset', exact: true }).click();
    const name = page.getByPlaceholder('Friday Night');
    await name.fill('Preserved Room Preset');
    await openAndCloseTools(page);
    await expect(name).toHaveValue('Preserved Room Preset');
    const settings = page.getByRole('button', { name: 'Room Operating Settings', exact: true });
    await settings.click();
    await expect(settings).toHaveAttribute('aria-expanded', 'false');
    await settings.click();
    await expect(settings).toHaveAttribute('aria-expanded', 'true');
  }
}

for (const width of [390, 1440]) {
  for (const [route, name] of routes) {
    test(`${name}: Cobalt workflow and retained draft at ${width}px`, async ({ page, context, baseURL }, info) => {
      test.setTimeout(120_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await fakeRoom(context, baseURL, roomData);
      await context.route('**/api/health', (route) => route.fulfill({ json: { ok: true, status: 'ok', version: 'local-cobalt-fixture' } }));
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`/commander/${route}`, { waitUntil: 'domcontentloaded' });
      await settle(page);
      await unlockIfGated(page);
      await expect(page.locator('[data-cobalt-workspace="staff"]')).toHaveCount(1);
      await expect(page.locator('.cmd-sd-header')).toHaveCount(1);
      await checkWorkflow(page, route);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${name} fits ${width}px`).toBeLessThanOrEqual(1);
      expect(errors, `${name} has no uncaught page errors`).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${route}-${width}.png`), fullPage: true });
    });
  }
}

test('narrow Staff and Reports pages keep actions, tabs and filter choices in bounds', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  await fakeRoom(context, baseURL, roomData);
  await page.setViewportSize({ width: 320, height: 740 });
  for (const [path, selector] of [
    ['staff', '[data-testid="staff-settings-btn"], [data-cobalt-staff-directory] button'],
    ['cashier', '[data-cashier-action], [aria-label="Refresh Cage Totals"]'],
    ['cashier/practice', '[data-cashier-action], [aria-label="Refresh Cage Totals"]'],
    ['system-info', '[aria-label="Scanner Health Window"]'],
    ['close-day', '[data-close-day-progress]'],
    ['settings', '[aria-label="Settings Sections"] [role="tab"]'],
    ['reports/revenue', '[data-report-filters] .overflow-x-auto > button'],
  ]) {
    await page.goto('/commander/' + path, { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    const actions = page.locator(selector);
    await expect(actions.first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const clipped = await actions.evaluateAll(nodes => nodes.filter(node => {
      const box = node.getBoundingClientRect();
      return box.left < -1 || box.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1;
    }).map(node => node.getAttribute('aria-label') || node.textContent));
    expect(clipped, path).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(1);
  }
});

for (const width of [390, 1440]) {
  test(`Staff page tools, scans and saves work from Settings and Edit at ${width}px`, async ({ page, context, baseURL }, info) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const people = [
      { id: 'device-fixture', display_name: 'Device Test Owner', role: 'owner', is_active: true, has_pin: true, qr_code: 'STAFF-990001-OWNER1' },
      { id: 'staff-alexandria', display_name: 'Alexandria Montgomery-Rivera', role: 'dealer', is_active: true, has_pin: false, qr_code: 'STAFF-990001-ALEX01', phone: '111', linked_member_number: 'P-100', user_id: 'u1' },
      { id: 'staff-morgan', display_name: 'Morgan Lee', role: 'floor', is_active: true, has_pin: true, qr_code: null, phone: '222' },
    ];
    await fakeRoom(context, baseURL, (path) => {
      if (path.startsWith('/staff/venue/')) return { staff: people };
      if (path === '/dealers/sync-from-staff') return { synced_count: 2, failed_count: 0 };
      return roomData(path);
    });
    const patches: Array<{ id: string; body: unknown }> = [];
    const tested: string[] = [];
    await page.route('**/api/commander/staff/staff-*', (route) => {
      patches.push({ id: route.request().url().split('/').pop()!, body: route.request().postDataJSON() });
      return route.fulfill({ json: { success: true, data: { staff: {} } } });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/commander/staff', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    await page.route('**/api/commander/staff/verify-pin', (route) => {
      tested.push(route.request().postDataJSON().qr_code);
      return route.fulfill({ json: { success: true, data: { valid: true, staff: { display_name: 'Tested Person', role: 'dealer' } } } });
    });
    // The scanner itself: a fast burst of keys and Enter, as the S740 sends it.
    const scan = async (code: string) => {
      await page.waitForTimeout(1700); // the same badge inside 1.5 s is a duplicate
      await page.keyboard.type(code, { delay: 8 });
      await page.keyboard.press('Enter');
    };

    // A long name is shown whole, beside Set PIN and Edit.
    const name = page.getByRole('heading', { name: 'Alexandria Montgomery-Rivera' });
    await expect(name).toBeVisible();
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await name.evaluate((el) => {
      const range = document.createRange();
      const text = el.firstChild as Text;
      return text.data.split(/[ -]/).every((word) => {
        const at = text.data.indexOf(word);
        range.setStart(text, at);
        range.setEnd(text, at + word.length);
        return range.getClientRects().length === 1;
      });
    }), 'no word is broken in two').toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath(`staff-${width}.png`), fullPage: true });

    // Settings: sync says what happened, above the window; a scan goes to the tester.
    await page.getByTestId('staff-settings-btn').click();
    const settings = page.getByRole('dialog', { name: 'Staff Settings' });
    await settings.getByTestId('staff-sync-dealers-btn').click();
    const message = page.getByText('Synced 2 Staff Accounts To Dealer Roster');
    await expect(message).toBeVisible();
    expect(await message.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }), 'the message is on top of the open window').toBe(true);
    await scan('STAFF-990001-ALEX01');
    await expect(settings.getByTestId('staff-desk-badge-result')).toContainText('Tested Person');
    expect(tested).toEqual(['STAFF-990001-ALEX01']);
    await expect(page.getByRole('dialog', { name: 'Edit Staff' })).toHaveCount(0);
    await settings.getByRole('button', { name: 'Close Staff Settings' }).click();

    // A scan opens that person; a second scan cannot swap them under the form.
    await scan('STAFF-990001-ALEX01');
    const edit = page.getByRole('dialog', { name: 'Edit Staff' });
    const nameField = edit.getByPlaceholder('e.g., John Smith');
    await expect(nameField).toHaveValue('Alexandria Montgomery-Rivera');
    await scan('STAFF-990001-OWNER1');
    await expect(page.getByText('Finish Or Close This Window Before Scanning Another Badge')).toBeVisible();
    await expect(nameField).toHaveValue('Alexandria Montgomery-Rivera');
    await page.screenshot({ path: info.outputPath(`edit-${width}.png`) });
    await edit.getByTestId('staff-more-details').click();
    await expect(edit.getByTestId('staff-linked-card-staff-alexandria')).toContainText('P-100');
    await expect(edit.getByRole('button', { name: 'Get Link Code' })).toHaveCount(0);

    // Save sends only the field that changed.
    await edit.getByPlaceholder('(555) 123-4567').fill('333');
    await edit.getByRole('button', { name: 'Save Changes' }).click();
    await expect(edit).toHaveCount(0);
    expect(patches).toEqual([{ id: 'staff-alexandria', body: { phone: '333' } }]);

    // Nothing changed, nothing sent. No badge yet: Create Badge. Deactivate through the switch.
    await page.getByRole('button', { name: 'Edit Morgan Lee' }).click();
    await expect(edit.getByRole('button', { name: 'Create Badge' })).toBeVisible();
    await edit.getByRole('button', { name: 'Save Changes' }).click();
    await expect(edit).toHaveCount(0);
    expect(patches).toHaveLength(1);
    await page.getByRole('button', { name: 'Edit Morgan Lee' }).click();
    await edit.getByRole('switch', { name: 'Toggle Active Status' }).click();
    await edit.getByRole('button', { name: 'Save Changes' }).click();
    await expect(edit).toHaveCount(0);
    expect(patches[1]).toEqual({ id: 'staff-morgan', body: { is_active: false } });

    // Never your own account; an unknown badge says so and leaves the list alone.
    await page.getByRole('button', { name: 'Edit Device Test Owner' }).click();
    await expect(edit.getByRole('switch', { name: 'Toggle Active Status' })).toBeDisabled();
    await edit.getByRole('button', { name: 'Close Dialog' }).click();
    await scan('STAFF-990001-NOBODY');
    await expect(page.getByText('This Badge Does Not Belong To Anyone On Your Staff')).toBeVisible();
    await expect(name).toBeVisible();
    expect(errors).toEqual([]);
  });
}
