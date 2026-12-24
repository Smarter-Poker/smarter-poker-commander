/**
 * Settings, System Info and Close Day (Reports & Systems, 2026-12-11).
 * Source laws for defects found in that pass; the browser behaviour is in
 * tests/e2e/reports-systems-lane-d.spec.ts.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const settings = read('pages/commander/settings.js');
const settingsSections = read('src/components/commander/settings/SettingsSecondarySections.jsx');
const settingsBilling = read('src/components/commander/settings/SettingsBillingPanel.jsx');
const settingsTabletOps = read('src/components/commander/settings/SettingsTabletOpsPanel.jsx');
const settingsIdSecurity = read('src/components/commander/settings/IdSecuritySettingsPanel.jsx');
const css = read('src/components/commander/settings/SettingsPage.module.css');
const closeDay = [
  'pages/commander/close-day.js',
  'src/components/commander/close-day/closeDayShared.js',
  'src/components/commander/close-day/CloseDayStep1Tables.jsx',
  'src/components/commander/close-day/CloseDayStep2ZReport.jsx',
  'src/components/commander/close-day/CloseDayStep3BlindCount.jsx',
  'src/components/commander/close-day/CloseDayHistoryModal.jsx',
].map(read).join('\n');
const systemInfo = read('pages/commander/system-info.js');
const systemInfoDetails = read('src/components/commander/system/SystemInfoDetails.jsx');
const batch = read('src/components/commander/system/TestBatchReview.jsx');

describe('Settings is tabbed and every old section link still lands', () => {
  const tabIds = [...settings.matchAll(/\{ id: '([a-z]+)', label: '/g)].map((m) => m[1]);
  it('has one tab per job, in a fixed order', () => {
    expect(tabIds).toEqual(['room', 'schedule', 'alerts', 'floor', 'billing', 'security', 'plan', 'more']);
  });
  it('maps each pre-tab anchor to a tab that exists, and keeps the anchor on its section', () => {
    const map = settings.match(/SETTINGS_HASH_TO_TAB = \{([\s\S]*?)\};/)[1];
    const pairs = [...map.matchAll(/'?([a-z-]+)'?: '([a-z]+)'/g)].map((m) => [m[1], m[2]]);
    expect(pairs.length).toBe(13);
    for (const [anchor, tab] of pairs) {
      expect(tabIds).toContain(tab);
      expect(`${settings}\n${settingsSections}\n${settingsBilling}\n${settingsTabletOps}\n${settingsIdSecurity}`).toContain(`id="${anchor}"`);
    }
  });
  it('renders one panel per tab and leaves the plan panel to owners', () => {
    for (const id of tabIds) expect(settings).toContain(`id="settings-panel-${id}"`);
    expect(settings).toMatch(/\{staff\?\.role === 'owner' && <PlanBillingPanel \/>\}/);
    expect(settings).toMatch(/SETTINGS_TABS\.filter\(\(t\) => !t\.ownerOnly \|\| staff\.role === 'owner'\)/);
  });
  it('is called Settings, never Configuration', () => {
    expect(settings).not.toMatch(/>\s*Configuration\s*</);
    expect(settings).toContain('title="Commander - Settings"');
    expect(read('pages/commander/dashboard.js')).toContain("{ label: 'Settings', href: '/commander/settings'");
  });
});

describe('The Settings switch is the Club Arena hamburger menu switch', () => {
  it('uses the same track, thumb, colours and travel', () => {
    const block = (name) => css.match(new RegExp(`\\.${name} \\{([\\s\\S]*?)\\}`))[1];
    expect(block('switchTrack')).toMatch(/width: 51px;[\s\S]*height: 31px;[\s\S]*padding: 2px;[\s\S]*background: #39393d;/);
    expect(block('switchThumb')).toMatch(/width: 27px;[\s\S]*height: 27px;[\s\S]*background: #fff;/);
    // Club Arena's on-blue, written as the Add Player blue (#1054AE) Commander's palette law maps it to.
    expect(css).toContain(".switch[aria-checked='true'] .switchTrack { background: #1054ae; }");
    expect(css).toContain(".switch[aria-checked='true'] .switchThumb { transform: translateX(20px); }");
  });
  it('is a real switch with its state exposed, and no page keeps the old pill', () => {
    const toggle = settings.slice(settings.indexOf('function SettingToggle('), settings.indexOf('function SettingNumber('));
    expect(toggle).toMatch(/role="switch"[\s\S]*aria-checked=\{Boolean\(enabled\)\}[\s\S]*className=\{s\.switch\}/);
    expect(settings).not.toMatch(/w-12 h-7 rounded-full/);
  });
});

describe('Settings values an owner could not see or undo', () => {
  it('shows whether a kiosk PIN is stored and can remove it without typing it', () => {
    expect(settings).toMatch(/setHasKioskPin\(d\.has_kiosk_exit_pin === true\)/);
    expect(settings).toMatch(/body: JSON\.stringify\(\{ clear_kiosk_exit_pin: true \}\)/);
    expect(read('pages/api/settings.js')).toMatch(/updates\.clear_kiosk_exit_pin === true/);
  });
  it('lets the room edit the city, state and ZIP it was already saving', () => {
    for (const field of ['city', 'state', 'zip']) expect(settings).toContain(`handleProfileChange('${field}'`);
  });
  it('offers game and stakes choices and blocks a save the server would refuse', () => {
    expect(settings).toMatch(/<select\s+id="default-game-type"/);
    expect(settings).toMatch(/<select\s+id="default-stakes"/);
    expect(settings).toMatch(/const blocking = Object\.values\(settingsValidation\(settings, venueProfile, savedSnapshot\.profile\)\)\[0\];/);
    expect(settings).toContain('busy={saving || toggleSaving}');
    expect(read('src/components/commander/settings/SettingsSaveBar.jsx')).toContain('onClick={onSave} disabled={busy || problems.length > 0}');
  });
  it('reads the game catalog as the bare list the route answers with', () => {
    expect(settings).toMatch(/Array\.isArray\(json\.data\) \? json\.data/);
  });
});

describe('Close Day keeps its place', () => {
  it('blanks the page for the first read only', () => {
    expect(closeDay).toMatch(/if \(hasLoadedOnce\.current\) setRefreshing\(true\);\s*else setLoading\(true\);/);
    expect(closeDay.match(/setLoading\(true\)/g)).toHaveLength(1);
  });
  it('names the step instead of showing bare dots', () => {
    expect(closeDay).toContain('data-close-day-progress');
    expect(closeDay).toMatch(/Step \{step\} Of 4/);
    expect(closeDay).not.toMatch(/w-2\.5 h-2\.5 rounded-full \$\{s <= step/);
  });
  it('returns to the checklist when the room stops being clear, and says what state a tournament is in', () => {
    expect(closeDay).toMatch(/\(step === 2 \|\| step === 3\) && !loading && !loadError && !allClear/);
    expect(closeDay).not.toMatch(/\} Running: \$\{activeTournaments/);
    expect(closeDay).toMatch(/TOURNAMENT_STATE\[t\.status\]/);
  });
});

describe('System Info tools', () => {
  it('shows device and owner tools after the health sections, outside the load branch', () => {
    const tools = systemInfo.indexOf('<DeviceActions key={staff.venue_id}');
    const details = systemInfo.indexOf('<SystemInfoDetails');
    expect(details).toBeGreaterThan(-1);
    expect(systemInfo).toContain("import('../../src/components/commander/system/SystemInfoDetails')");
    expect(tools).toBeGreaterThan(details);
    expect(systemInfo.slice(details, tools)).toMatch(/\)\}/);
    expect(systemInfoDetails).toContain('Support & Troubleshooting');
    expect(systemInfo.indexOf("staff?.role === 'owner' && <TestBatchReview")).toBeGreaterThan(tools);
    expect(`${systemInfo}\n${systemInfoDetails}`.match(/mailto:support@smarter\.poker/g)).toHaveLength(1);
  });
  it('retires a batch only with the fingerprint of the preview on screen', () => {
    expect(batch).toMatch(/if \(confirm && !preview\?\.fingerprint\) return;/);
    expect(batch).toMatch(/confirm: preview\.fingerprint/);
    expect(batch).toMatch(/const BATCH_NAME = \/\^\[a-zA-Z0-9_-\]\{1,100\}\$\/;/);
    const route = read('pages/api/test-batches.js');
    expect(route).toMatch(/staff\.role !== 'owner'/);
    expect(route).toMatch(/denyCrossVenue\(res, staff, input/);
  });
});
