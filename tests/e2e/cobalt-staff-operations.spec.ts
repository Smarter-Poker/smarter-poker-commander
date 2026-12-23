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
