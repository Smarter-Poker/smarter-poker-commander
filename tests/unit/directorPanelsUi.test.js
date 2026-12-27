// @vitest-environment jsdom
/**
 * Director panels do what they say (2026-12-23): the screen half. The real
 * panels are rendered, their buttons pressed, and the request and the message
 * the director sees are checked.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ role: 'manager' }));
vi.mock('../../src/lib/commander/clientAuth', () => ({ getStaffData: () => session }));
const net = vi.hoisted(() => ({ calls: [], answer: null }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    net.calls.push({ url, method: options.method || 'GET', body });
    const { status = 200, json = { success: true, data: {} } } = net.answer(url, body) || {};
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => json, text: async () => JSON.stringify(json) };
  },
}));
// next/dynamic: the confirmation sheet and nested panels load at once.
vi.mock('next/dynamic', async () => {
  const { default: ConfirmSheet } = await import('../../src/components/commander/shared/ConfirmSheet');
  return { default: (loader) => (String(loader).includes('ConfirmSheet') ? ConfirmSheet : () => null) };
});

const { commanderFetch: request } = await import('../../src/lib/commander/commanderFetch');
const { default: Wave5 } = await import('../../src/components/commander/td/Wave5TdOperationsPanels');
const { default: Wave6 } = await import('../../src/components/commander/td/Wave6TdOperationsPanels');
const { default: Wave8 } = await import('../../src/components/commander/td/Wave8TdOperationsPanels');
const { default: Wave2Drawer } = await import('../../src/components/commander/td/TdWave2OperationsDrawer');

const refused = (message, status = 409) => ({ status, json: { success: false, error: { code: 'X', message } } });
let host;
let root;
let toasts;
const onToast = (t) => toasts.push(t);
const render = (element) => act(async () => { root.render(element); });
const buttons = () => [...document.querySelectorAll('button')];
const button = (text) => buttons().find((b) => b.textContent.trim().includes(text));
const press = (target) => act(async () => {
  const el = typeof target === 'string' ? button(target) : target;
  if (!el) throw new Error(`No button ${target}: ${buttons().map((b) => b.textContent.trim()).join(' | ')}`);
  el.click();
});
const type = (label, value) => act(async () => {
  const el = document.querySelector(`[aria-label="${label}"]`) || [...document.querySelectorAll('label')].find((l) => l.textContent.includes(label))?.querySelector('input');
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});
const posts = () => net.calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.role = 'manager';
  net.calls = [];
  net.answer = () => null;
  toasts = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const FLOOR = {
  stats: { players_alternate: 2 },
  alerts: { seat_conflicts: [{ table_number: 4, seat_number: 2, players: ['Ann', 'Bo'] }] },
  tables: [
    { table_number: 4, player_count: 8, max_seats: 8 },
    { table_number: 7, player_count: 6, max_seats: 9 },
  ],
  entries: [
    { entry_id: 'e1', user_id: 'p1', player_name: 'Cy', status: 'active', table_number: 4, seat_number: 1 },
    { entry_id: 'e2', user_id: 'p1', player_name: 'Cy', status: 'active', table_number: 7, seat_number: 3 },
    { entry_id: 'e3', player_name: 'Dee', status: 'active', table_number: 7, seat_number: 4 },
    { entry_id: 'e4', player_name: 'Dee', status: 'active', table_number: 7, seat_number: 5 },
  ],
};
const READINESS = {
  checks: [
    { id: 'primary_pa_tv', label: 'Primary PA TV Ready', passed: false, detail: 'No Online PA TV' },
    { id: 'blind_structure', label: 'Blind Structure Valid', passed: true, detail: '20 Blind Levels Validated' },
  ],
  devices: { tablets_paired: 3, tablets_online: 2, room_tvs: 1, room_tvs_online: 1 },
};
const clockPanel = (Panel, extra = {}) => React.createElement(Panel, { mode: 'clock', tournamentId: 't1', tournament: { name: 'Main' }, floor: FLOOR, isOnline: true, onToast, onRefresh: () => {}, ...extra });

describe('Wave 8 clock suite', () => {
  it('reserves hand reporting and feature moments for the director desk', async () => {
    session.role = 'dealer';
    await render(clockPanel(Wave8));
    await press('Open Wave 8');
    expect(document.querySelector('[data-testid="wave8-media-console"]')).toBeNull();
    session.role = 'floor';
    await render(clockPanel(Wave8));
    await type('Media Category', 'double_up');
    await type('Media Update Headline', 'Table 5');
    await type('Media Update Body', 'Two pair');
    await press('Publish Live Media Update');
    expect(posts()).toMatchObject([{ body: { action: 'tag_feature_moment', moment_type: 'double_up', summary: 'Table 5 · Two pair' } }]);
  });

  it('1. redraws through seat-draw, only after the director confirms', async () => {
    net.answer = () => ({ json: { success: true, data: { message: 'Full Redraw Complete.', assignments: [{ entry_id: 'e1', player_name: 'Cy', table_number: 7, seat_number: 9 }] } } });
    await render(clockPanel(Wave8));
    await press('Open Wave 8');
    await press(document.querySelector('[data-testid="wave8-redraw-btn"]'));
    expect(posts()).toEqual([]);
    await press(buttons().find((b) => b.textContent.trim() === 'Redraw Seats'));
    expect(posts()).toEqual([{ url: '/api/commander/tournaments/t1/seat-draw', method: 'POST', body: { redraw_all: true } }]);
    expect(host.textContent).toContain('Table 7, Seat 9');
    expect(toasts).toEqual([{ type: 'success', text: 'Full Redraw Complete.' }]);
  });

  it('2. after an outage the button reads the clock again and writes nothing', async () => {
    const onRefresh = vi.fn(async () => {});
    await render(clockPanel(Wave8, { isOnline: false, onRefresh }));
    expect(host.textContent).toContain('The Tournament Clock Keeps Running On The Server.');
    await render(clockPanel(Wave8, { isOnline: true, onRefresh }));
    await press('Refresh Clock');
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(posts()).toEqual([]);
    expect(button('Refresh Clock')).toBeUndefined();
  });

  it('8. draws the floor plan from the tables on the floor', async () => {
    await render(clockPanel(Wave8, { wave7Telemetry: { floor_walk_queue: { items: [{ kind: 'floor_dispatch', table_number: 7 }] } } }));
    await press('Open Wave 8');
    const plan = document.querySelector('[data-testid="wave8-room-floorplan"]').textContent;
    expect(plan).toContain('2 Tables');
    expect(plan).toContain('T48/8');
    expect(plan).toContain('T76/9Floor Call');
  });

  it('9. the gate shows the room readiness check, and says so when it has not been read', async () => {
    await render(clockPanel(Wave8));
    expect(host.textContent).toContain('Pre-Flight Not Read');
    await render(clockPanel(Wave8, { readiness: READINESS }));
    expect(host.textContent).toContain('Pre-Flight 1/2');
    await press('Open Wave 8');
    const gate = document.querySelector('[data-testid="wave8-preflight-gate"]').textContent;
    expect(gate).toContain('No Online PA TV');
    expect(gate).not.toMatch(/print/i);
  });

  it('11. offers no webhook button', async () => {
    await render(clockPanel(Wave8));
    await press('Open Wave 8');
    expect(host.textContent).not.toMatch(/webhook/i);
  });
});

describe('Wave 6 clock bar', () => {
  it('8. seat meter and seating check come from the floor', async () => {
    await render(clockPanel(Wave6, { wave6Telemetry: { seat_availability_meter: { label: '0 Open Seats Now', total_seats_configured: 0, seated_players: 0 } } }));
    expect(document.querySelector('[data-testid="wave6-seat-availability-meter"]').textContent).toContain('3 Open Seats Now');
    const check = document.querySelector('[data-testid="wave6-seating-check"]').textContent;
    expect(check).toContain('2 To Fix');
    expect(check).toContain('Table 4, Seat 2: Ann, Bo');
    expect(check).toContain('Cy: Table 4, Seat 1 And Table 7, Seat 3');
    expect(check).not.toContain('Dee'); // same name, not proven the same person
  });

  it('7. says what the send really did', async () => {
    net.answer = () => refused('No Player In This Event Can Be Reached In The App');
    await render(clockPanel(Wave6));
    await press('Open Suite');
    await press('Send Message');
    expect(posts()[0].body).toEqual({ action: 'dispatch_lifecycle_cadence', stage_id: 'pre_event_24h' });
    expect(toasts.at(-1)).toEqual({ type: 'error', text: 'No Player In This Event Can Be Reached In The App' });
    net.answer = () => ({ json: { success: true, data: { cadence: { delivered_count: 4 } } } });
    await press('Send Message');
    expect(toasts.at(-1)).toEqual({ type: 'success', text: 'Message Sent To 4 Players.' });
  });

  it('11. offers no comp button', async () => {
    await render(clockPanel(Wave6));
    await press('Open Suite');
    expect(host.textContent).not.toMatch(/comp accrual/i);
  });

  it('13. the reports panel shows the pulse and P&L the reconciliation sends', async () => {
    await render(React.createElement(Wave6, { mode: 'reports', tournamentId: 't1', onToast, reportData: {
      derivation: { overlay: 100 },
      wave6_satisfaction_pulse: { response_count: 12, avg_overall: 4.2, avg_structure: 4, avg_dealers: 4.5, avg_room: 4.1, nps_score: 50 },
      wave5_owner_pnl: { gross_revenue: 900, total_costs: 250, net_margin: 650 },
    } }));
    const card = document.querySelector('[data-testid="wave6-pulse-vs-pnl-scorecard"]').textContent;
    for (const text of ['NPS 50', '4.2 / 5.0', '$650', '$900', '$100', '$150']) expect(card).toContain(text);
  });
});

describe('Wave 5 panels', () => {
  it('9. the device badge counts paired devices', async () => {
    await render(clockPanel(Wave5, { readiness: READINESS }));
    expect(host.textContent).toContain('Devices 3/4 Online');
  });

  it('5. saves the overflow table and has no second separation-pair editor', async () => {
    await render(React.createElement(Wave5, { mode: 'tables', tournamentId: 't1', tables: [], tournament: { settings: { wave5_overflow_cutoff: 14 } }, onToast }));
    await press('Expand Logistics');
    expect(button('Add Separation Pair')).toBeUndefined();
    await press('Save Overflow Table');
    expect(posts()[0].body).toEqual({ action: 'wave5_settings_patch', patch: { wave5_overflow_cutoff: 14 } });
  });

  it('4. sends the cage handoff under the names the report reads, and only over figures it has read', async () => {
    const panel = (reportData) => React.createElement(Wave5, { mode: 'reports', tournamentId: 't1', reportData, onToast });
    await render(panel(null));
    await press('Open Scorecards');
    expect(button('Save Shift Handoff').disabled).toBe(true);
    await render(panel({ actual_in: { total: 1000 }, actual_out: { total: 400 }, wave5_saved_inputs: { cage_shift: { opening_cash: 500, outgoing_cashier: 'Ann' }, owner_pnl: {} } }));
    await type('Cash Crossover Rake', '75');
    await press('Save Shift Handoff');
    expect(posts()[0].body.patch).toEqual({
      wave5_cage_shift: { opening_cash: 500, physical_counted_cash: 1100, outgoing_cashier: 'Ann', incoming_cashier: '' },
      wave5_owner_pnl: { dealer_down_cost: 0, floor_cage_labor_cost: 0, estimated_cash_crossover_rake: 75 },
    });
  });

  it('12. files a share only for the player the director chose', async () => {
    const entries = [
      { id: 'e1', player_id: 'p1', player_name: 'Ann', status: 'active', current_chips: 50 },
      { id: 'e2', player_id: 'p2', player_name: 'Bea', status: 'active', current_chips: 40 },
    ];
    await render(React.createElement(Wave5, { mode: 'payouts', tournamentId: 't1', entries, onToast,
      wave5DealData: { action_swaps: [{ entry_id: 'e2', form_5754_recipients: [{ recipient_name: 'Old Backer', share_pct: 10 }] }] } }));
    await press('Open Negotiation Suite');
    await type('Action Swap Recipient Name', 'New Backer');
    expect(button('Add Form 5754 Share').disabled).toBe(true);
    await type('Player Whose Winnings Are Shared', 'e2');
    expect(host.textContent).toContain('Old Backer (10%)');
    await press('Add Form 5754 Share');
    expect(posts()[0].body).toMatchObject({ action: 'action_swaps', entry_id: 'e2', swaps: [{ recipient_name: 'Old Backer' }, { recipient_name: 'New Backer' }] });
    expect(posts()[0].body.player_id).toBeUndefined();
  });
});

describe('6. room controls drawer', () => {
  it.each([[3, '3 Tournaments Updated'], [0, 'No Tournament Needed This Change.']])('says how many events changed (%i)', async (updatedCount, text) => {
    net.answer = (url) => (url.endsWith('pause-all') ? { json: { success: true, data: { updatedCount } } } : null);
    await render(React.createElement(Wave2Drawer, { open: true, tournamentId: 't1', onClose: () => {} }));
    await press('Room');
    await press('Pause All Running Clocks');
    await press('Confirm Pause All Running Clocks');
    expect(document.body.textContent).toContain(text);
  });
});

describe('the clock page: its own actions report the truth', () => {
  const load = () => import('../../src/lib/commander/tdClockActions');

  it('3, 10. a refused vault or game change is an error, never a success', async () => {
    const { setMysteryVault, advanceMixedGame } = await load();
    net.answer = () => refused('The Vault Opened By Its Own Activation Rule');
    expect(await setMysteryVault(request, 't1', false)).toEqual({ ok: false, text: 'The Vault Opened By Its Own Activation Rule' });
    expect(net.calls[0].body).toEqual({ action: 'lock_vault' });
    expect((await advanceMixedGame(request, 't1', { action: 'advance_mixed_game' })).ok).toBe(false);
    const down = async () => { throw new TypeError('Failed to fetch'); };
    expect((await setMysteryVault(down, 't1', true)).ok).toBe(false);
    expect((await advanceMixedGame(down, 't1', {})).ok).toBe(false);
  });

  it('14. the soundcheck rings each online TV and names the ones that failed', async () => {
    const { runPaSoundcheck } = await load();
    const tvList = [
      { device_id: 'tv-1', device_name: 'Main', is_online: true },
      { device_id: 'tv-2', device_name: 'Bar', is_online: true },
      { device_id: 'tv-3', device_name: 'Off', is_online: false },
    ];
    let refuse = 'tv-2';
    net.answer = (url) => {
      if (url.endsWith('/readiness')) return { json: { success: true, data: { paHealth: { tvList } } } };
      return url.includes(refuse) ? refused('Unsupported', 400) : null;
    };
    expect(await runPaSoundcheck(request, 't1')).toMatchObject({ ok: false, text: 'Test Chime Not Sent To: Bar.', reached: [{ device_id: 'tv-1' }] });
    expect(posts()).toEqual(['tv-1', 'tv-2'].map((id) => ({ url: `/api/commander/displays/${id}/config`, method: 'PATCH', body: { action: 'test_audio' } })));
    refuse = 'none';
    expect(await runPaSoundcheck(request, 't1')).toMatchObject({ ok: true, text: 'Test Chime Sent To 2 Room TVs.' });
    tvList.length = 0;
    expect((await runPaSoundcheck(request, 't1')).ok).toBe(false);
  });

  // The page itself is too large to mount here, so its use of these is read from source.
  it('3, 10, 14. the page has no private copy that claims success', async () => {
    const { readFileSync } = await import('node:fs');
    const page = readFileSync('pages/commander/td/[tournamentId]/clock.js', 'utf8');
    expect(page).not.toMatch(/Locally\.|Local Mixed-Game|action: 'test_audio'/);
    expect(page.match(/type: result\.ok \? 'success' : 'error'/g)).toHaveLength(3);
    const preset = page.slice(page.indexOf('const handleBroadcastPresetAnnouncement'), page.indexOf('Broadcasted PA Preset'));
    expect(preset).toMatch(/const sent = await clockAction\([\s\S]*if \(!sent\) return;/);
  });
});
