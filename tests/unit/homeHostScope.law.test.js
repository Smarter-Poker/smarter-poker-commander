// @vitest-environment jsdom
// LAW (2026-12-17): a personal Home Game host is never offered a commercial
// page, on any surface. The sidebar was limited on 2026-12-16 but the command
// palette filtered by staff role only and Settings by owner only, so cashier,
// time billing, payroll, tax and the TV fleet were one keystroke away.
import { it, expect, vi, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { homeHostCanOpen, homeHostSettingsTabs, recordedHomeHost } from '../../src/lib/home-games/hostScope';
import { homeGroupUpdateError } from '../../src/lib/commander/homeGameInput';
import { NAV_ROUTE_FEATURES, TIERS } from '../../src/lib/commander/tierConfig';

vi.mock('../../src/lib/supabase', () => ({ supabase: { channel: () => ({ on: () => ({ subscribe: () => ({}) }) }), removeChannel: vi.fn(), auth: { getSession: async () => ({ data: { session: { user: { id: 'owner' }, access_token: 'fixture' } } }) } } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const palette = read('src/components/commander/shared/CommanderPowerHost.jsx');
const catalog = [...palette.slice(palette.indexOf('COMMANDER_ROUTE_CATALOG = ['), palette.indexOf('const QUICK_CALL_TYPES'))
  .matchAll(/label: '([^']+)', href: '([^']+)'/g)].map((m) => ({ label: m[1], href: m[2] }));

it('reads the whole palette catalog', () => {
  expect(catalog.length).toBeGreaterThan(50);
});

it('offers a host only pages the Home Game plan includes', () => {
  const offered = catalog.filter((item) => homeHostCanOpen(item.href));
  for (const item of offered) {
    const feature = NAV_ROUTE_FEATURES[item.href.split('?')[0]];
    expect(feature === null || TIERS.home_game.features[feature] === true, item.label).toBe(true);
  }
  const labels = offered.map((item) => item.label).join('|');
  for (const commercial of ['Cashier', 'Time Billing', 'Time Clock', 'Staff Schedule', 'Shift Handoff', 'Dealer', 'Tax',
    'Promotions', 'Print Station', 'TV Display', 'Table Tablets', 'Close Day', 'Comps', 'Arena Ledger', 'Admin Portal',
    'Membership Plans', 'Floor Map', 'Incident', 'Reports', 'Exports', 'Kiosk']) {
    expect(labels, commercial).not.toContain(commercial);
  }
  for (const kept of ['Command Center Dashboard', 'Tournament Manager', 'Tables & Games', 'Waitlist Desk', 'Room Settings', 'Members Directory']) {
    expect(labels, kept).toContain(kept);
  }
});

it('does not offer a page the plan table has never heard of', () => {
  expect(homeHostCanOpen('/commander/a-page-added-next-month')).toBe(false);
  expect(homeHostCanOpen('/commander/tables?open=1')).toBe(true);
});

it('the palette applies the host rule, and only to hosts', async () => {
  const { filterRouteCatalog, COMMANDER_ROUTE_CATALOG } = await import('../../src/components/commander/shared/CommanderPowerHost');
  const host = filterRouteCatalog(COMMANDER_ROUTE_CATALOG, 'cashier', 'owner', true);
  expect(host).toEqual([]);
  expect(filterRouteCatalog(COMMANDER_ROUTE_CATALOG, 'cashier', 'owner', false).length).toBeGreaterThan(0);
  expect(filterRouteCatalog(COMMANDER_ROUTE_CATALOG, 'cashier', 'owner').length).toBeGreaterThan(0);
  expect(filterRouteCatalog(COMMANDER_ROUTE_CATALOG, '', 'owner', true).every((item) => homeHostCanOpen(item.href))).toBe(true);
  expect(palette).toMatch(/filterRouteCatalog\(COMMANDER_ROUTE_CATALOG, query, staffRole, homeHost\)/);
});

it('recognises a host from the plan recorded for the signed-in venue only', () => {
  const staff = { user_id: 'u', role: 'owner', venue_id: 7 };
  expect(recordedHomeHost(staff, JSON.stringify({ tier: 'home_game', venue_id: 7 }))).toBe(true);
  expect(recordedHomeHost(staff, JSON.stringify({ tier: 'home_game', venue_id: 8 }))).toBe(false);
  expect(recordedHomeHost(staff, JSON.stringify({ tier: 'club', venue_id: 7 }))).toBe(false);
  expect(recordedHomeHost(staff, '{}')).toBe(false);
  expect(recordedHomeHost(staff, 'not json')).toBe(false);
  expect(recordedHomeHost({ ...staff, auth_type: 'pin' }, JSON.stringify({ tier: 'home_game', venue_id: 7 }))).toBe(false);
  expect(recordedHomeHost(null, JSON.stringify({ tier: 'home_game' }))).toBe(false);
});

it('Settings hides commercial billing from a host and from nobody else', () => {
  const tabs = [{ id: 'room' }, { id: 'billing' }, { id: 'security' }, { id: 'plan' }];
  expect(homeHostSettingsTabs(tabs).map((t) => t.id)).toEqual(['room', 'security', 'plan']);
  const settings = read('pages/commander/settings.js');
  expect(settings).toMatch(/isPersonalHomeHost\(staff, tierKnown, currentTier\) \? homeHostSettingsTabs\(ownTabs\) : ownTabs/);
});

it('opens the existing dashboard group selector from personal Home Game settings', () => {
  const settings = read('pages/commander/settings.js');
  expect(settings).toMatch(/isPersonalHomeHost\(staff, tierKnown, currentTier\) && \(\s*<section aria-label="Home Game Settings"[^>]*>\s*<a href="\/commander\/dashboard"/);
  expect(read('pages/commander/dashboard.js')).toContain('<HomeHost ');
});

const origin = 'https://project.example';
const mine = origin + '/storage/v1/object/public/social-media/social-pages/editor/1_cover.webp';
it('an edit is bounded like a create and takes only an uploaded cover', () => {
  const stored = { cover_photo_url: 'https://old.example/legacy.jpg' };
  const check = (changed) => homeGroupUpdateError(changed, stored, ['editor', 'owner'], origin);
  expect(check({ updated_at: 'now', description: 'Friday Game' })).toBe(null);
  expect(check({ cover_photo_url: stored.cover_photo_url })).toBe(null);
  expect(check({ cover_photo_url: mine })).toBe(null);
  expect(check({ cover_photo_url: mine.replace('/editor/', '/owner/') })).toBe(null);
  expect(check({ cover_photo_url: null })).toBe(null);
  expect(check({ cover_photo_url: 'https://tracker.example/pixel.gif' })).toBe('Upload Your Own Cover Image');
  expect(check({ cover_photo_url: mine.replace('/editor/', '/stranger/') })).toBe('Upload Your Own Cover Image');
  expect(check({ name: '   ' })).toBe('Group Name Is Required');
  expect(check({ name: 'x'.repeat(101) })).toMatch(/At Most 100/);
  expect(check({ description: 'x'.repeat(2001) })).toMatch(/At Most 2000/);
  expect(check({ settings: { blob: 'x'.repeat(9000) } })).toBeTruthy();
  expect(check({ max_players: 5000 })).toMatch(/At Most 100/);
  expect(check({ profile_photo_url: 'javascript:alert(1)' })).toMatch(/Web Address/);
});

it('the group edit route runs that check before it writes', () => {
  const route = read('pages/api/home-games/groups/[id].js');
  const check = route.indexOf('homeGroupUpdateError(updates, group, [user.id, group.owner_id]');
  const write = route.indexOf('.update(updates)');
  expect(check).toBeGreaterThan(0);
  expect(write).toBeGreaterThan(check);
  expect(route).toContain(".select('owner_id, cover_photo_url, updated_at, typical_buyin_min, typical_buyin_max, auto_generate_games, frequency, typical_day, typical_time')");
});

it('Start Game can be pressed again after a failed attempt', async () => {
  const { default: HomeHost } = await import('../../src/components/commander/dashboard/HomeHost');
  const ok = (data) => ({ ok: true, json: async () => data });
  let puts = 0;
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (init?.method === 'PUT') { puts += 1; return { ok: false, status: 500, json: async () => ({}) }; }
    return String(url).includes('my-commander')
      ? ok({ home_groups: [{ id: 'a', name: 'First' }] })
      : ok({ owner: true, id: 'a', slug: 'group-a', events: [{ id: 'game', title: 'Friday', status: 'scheduled', scheduled_date: '2026-12-18', start_time: '19:00:00' }] });
  }));
  render(createElement(HomeHost, { staff: { user_id: 'owner', role: 'owner' } }));
  const pressStart = async () => {
    const start = (await screen.findAllByRole('button', { name: 'Start Game' }))[0];
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Start Game'));
  };
  await pressStart();
  expect(await screen.findByRole('alert')).toBeTruthy();
  await waitFor(() => expect(puts).toBe(1));
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Start Game' })[0].disabled).toBe(false));
  await pressStart();
  await waitFor(() => expect(puts).toBe(2));
});

it('offers Open Second Table only when a full game has four or more waiting, and lands on the seat controls', async () => {
  const { default: HomeHost, secondTable } = await import('../../src/components/commander/dashboard/HomeHost');
  expect(secondTable({ waiting: 4, open: 0 })).toBe(true);
  expect(secondTable({ waiting: 3, open: 0 })).toBe(false);
  expect(secondTable({ waiting: 9, open: 1 })).toBe(false);
  const ok = (data) => ({ ok: true, json: async () => data });
  vi.stubGlobal('fetch', vi.fn(async (url) => String(url).includes('my-commander')
    ? ok({ home_groups: [{ id: 'a', name: 'First' }] })
    : ok({ owner: true, id: 'a', slug: 'group-a', zone: 'America/Chicago', events: [{ id: 'game', title: 'Friday', status: 'scheduled', scheduled_date: '2026-12-18', start_time: '19:00:00', waiting: 5, open: 0 }] })));
  render(createElement(HomeHost, { staff: { user_id: 'owner', role: 'owner' } }));
  const link = await screen.findByText('Open Second Table');
  expect(link.getAttribute('href')).toMatch(/\/a\/manage\?tab=night&lineupEvent=game#game-desk-seating$/);
  expect(screen.getByText('View As Player').getAttribute('href')).toMatch(/\/hub\/home-games\/group-a$/);
  for (const tab of ['Players', 'Messages', 'Live Room', 'More']) {
    fireEvent.click(screen.getByRole('button', { name: tab }));
    expect(screen.getByText('View As Player'), tab).toBeTruthy();
  }
});

it('the flyer names the game time as the room wrote it, on a daylight saving date too', async () => {
  const { flyerWhen } = await import('../../src/components/commander/dashboard/HomeHost');
  expect(flyerWhen({ scheduled_date: '2026-12-18', start_time: '19:00:00' }, 'America/Chicago')).toBe('Fri, Dec 18, 7:00 PM · Chicago Time');
  expect(flyerWhen({ scheduled_date: '2027-03-14', start_time: '02:30:00' }, 'America/Los_Angeles')).toBe('Sun, Mar 14, 2:30 AM · Los Angeles Time');
  expect(flyerWhen({ scheduled_date: '2026-12-18', start_time: '19:00:00' })).toBe('Fri, Dec 18, 7:00 PM');
  for (const game of [null, {}, { scheduled_date: '2026-12-18' }, { scheduled_date: 'soon', start_time: 'late' }]) expect(flyerWhen(game, 'America/Chicago')).toBe('');
});

it('every tool on the host dashboard and every Settings related page opens for a host, or is not offered', async () => {
  const redirects = read('next.config.js');
  expect(redirects).toMatch(/source: '\/commander\/tournament-clocks',\s*destination: '\/commander\/displays/);
  const host = read('src/components/commander/dashboard/HomeHost.jsx');
  const tools = [...host.slice(host.indexOf('const tools = ['), host.indexOf('];', host.indexOf('const tools = ['))).matchAll(/\['([^']+)','([^']+)'\]/g)];
  expect(tools.length).toBeGreaterThan(4);
  for (const [, label, path] of tools) {
    expect(homeHostCanOpen('/commander/' + path), label).toBe(true);
    // An address that only sends the reader on is judged by where it lands:
    // Blind Clocks pointed at one that ended on the locked TV Displays page.
    const lands = new RegExp("source: '/commander/" + path + "',\\s*destination: '([^'?]+)").exec(redirects)?.[1];
    if (lands) expect(homeHostCanOpen(lands), label + ' lands on ' + lands).toBe(true);
  }
  const { relatedPages, RELATED_PAGES } = await import('../../src/components/commander/settings/SettingsMorePanel');
  expect(relatedPages(true).length).toBeGreaterThan(3);
  expect(relatedPages(true).every((item) => homeHostCanOpen(item.href))).toBe(true);
  expect(relatedPages(true).map((item) => item.label)).not.toContain('Time Billing');
  expect(relatedPages(false)).toBe(RELATED_PAGES);
  expect(read('pages/commander/settings.js')).toMatch(/<SettingsMorePanel homeHost=\{isPersonalHomeHost\(staff, tierKnown, currentTier\)\}/);
});
