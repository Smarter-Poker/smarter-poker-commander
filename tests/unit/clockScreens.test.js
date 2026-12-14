// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOCK_SCREEN_KINDS, CLOCK_SCREEN_MAX, CLOCK_SCREEN_TRIGGERS, CLOCK_TILES, CLOCK_TOURNAMENT_TYPES, buildClockFacts, cleanClockScreens,
  cleanClockTournamentTypes, clockSampleFacts, normalizeClockDisplayOptions, normalizeClockLayout, recordClockLayoutHistory, restoreClockLayoutVersion,
} from '../../src/lib/commander/clockLayout';
import {
  CLOCK_SCREEN_PRECEDENCE, addClockScreen, applyClockScreenView, clockScreenForMoment, clockScreenKindLayout, clockScreenList, clockScreenView,
  deleteClockScreen, duplicateClockScreen, hasClockScreens, moveClockScreen, resolveClockScreen, updateClockScreen,
} from '../../src/lib/commander/clockScreens';
import { clockTournamentTypeIds, pickClockPresetForType } from '../../src/lib/commander/clockPresetTypes';
import { REHEARSAL_MOMENTS, rehearsalBoardProps, simulateRehearsal } from '../../src/lib/commander/clockRehearsalSim';
import { CLOCK_STARTERS, CLOCK_STARTER_TEMPLATES, STARTER_THEMES } from '../../src/lib/commander/clockStarterTemplates';
import { sanitizeForeignClockPreset } from '../../src/lib/commander/clockPresetSharing';
import TournamentClockBoard, { ClockThemePreview } from '../../src/components/commander/displays/TournamentClockBoard';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
});
const zones = (z = {}) => ({ left: [], center: [], right: [], bottom: [], ...z });
const v1 = { version: 1, zones: zones({ left: ['players_remaining', 'buy_in'], center: ['next_level'], right: ['prize_pool', 'payouts'], bottom: ['chip_leaders'] }) };
const v2 = { version: 2, zones: zones({ left: ['custom_text'], right: ['prize_pool'] }), options: { custom_text: { text: 'Hello Room', when: 'on_break' } } };
const v3 = normalizeClockLayout({ version: 3, zones: zones({ left: ['players_remaining'], right: ['prize_pool'] }), options: { prize_pool: { finish: 'cobalt', size: 'large' } }, look: { logo: 'right' } });
const twoScreens = () => addClockScreen({ layout: v1 }, 'break').displayOptions;

describe('Screens model and stored shape', () => {
  it('lists the eight built-in kinds and six triggers in Title Case', () => {
    expect(CLOCK_SCREEN_KINDS.map(kind => kind.label)).toEqual(['Main Clock', 'Pre-Start Countdown', 'Break', 'Final Table', 'Payouts', 'Seating', 'Upcoming Schedule', 'Custom']);
    expect(CLOCK_SCREEN_TRIGGERS.map(trigger => trigger.label)).toEqual(['Always In Rotation', 'Before Start', 'On Break', 'Final Table', 'In The Money', 'Manual']);
    expect(CLOCK_SCREEN_PRECEDENCE).toEqual(['before_start', 'on_break', 'final_table', 'in_money', 'rotation']);
  });

  it('stores a validated list: Main Clock kept once, defaults filled, unknown values and screens dropped', () => {
    const clean = cleanClockScreens({ version: 1, list: [
      { id: 'x', kind: 'break', name: ' <b>Coffee</b> ', trigger: 'nope', layout: { version: 1, zones: zones({ left: ['bogus', 'players_remaining'] }) }, extra: 1 },
      { id: 'x', kind: 'payouts' }, { id: 'MAIN', kind: 'nope' }, { id: 'p', kind: 'payouts', trigger: 'rotation', seconds: 9999 },
      { id: 'q', kind: 'custom', trigger: 'rotation', seconds: 1 }, 'junk', null,
    ] });
    expect(clean.list.map(s => s.id)).toEqual(['main', 'x', 'p', 'q']);
    expect(clean.list[0]).toEqual({ id: 'main', kind: 'main', name: 'Main Clock', trigger: 'rotation', seconds: 20 });
    expect(clean.list[1]).toEqual({ id: 'x', kind: 'break', name: 'b Coffee /b', trigger: 'on_break',
      layout: { version: 1, zones: zones({ left: ['players_remaining'] }) } });
    expect(clean.list[2].seconds).toBe(600);
    expect(clean.list[3].seconds).toBe(5);
  });

  it('keeps at most eight screens and never stores a plain Main Clock alone', () => {
    const list = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, kind: 'custom' }));
    expect(cleanClockScreens({ version: 1, list }).list).toHaveLength(CLOCK_SCREEN_MAX);
    expect(cleanClockScreens({ version: 1, list }).list[0].id).toBe('main');
    expect(cleanClockScreens({ version: 1, list: [{ kind: 'main' }] })).toBeNull();
    expect(cleanClockScreens({ version: 1, list: [] })).toBeNull();
    expect(cleanClockScreens(null)).toBeNull();
    expect(cleanClockScreens([{ kind: 'break', id: 'b' }])).toBeNull();
    expect(normalizeClockDisplayOptions({ screens: { version: 1, list: [{ kind: 'main' }] }, show_payouts: true })).toEqual({ show_payouts: true });
  });

  it('reads every older version unchanged and adds no screens key', () => {
    for (const layout of [v1, v2, v3]) {
      const options = { layout, show_prize_pool: true, layout_history: [{ at: '2026-12-13T10:00:00.000Z', layout }] };
      const clean = normalizeClockDisplayOptions(options);
      expect(clean.layout).toEqual(normalizeClockLayout(layout));
      expect(clean).not.toHaveProperty('screens');
      expect(clean.layout_history).toEqual([{ at: '2026-12-13T10:00:00.000Z', layout: normalizeClockLayout(layout) }]);
      expect(hasClockScreens(clean)).toBe(false);
      expect(clockScreenList(clean)).toEqual([{ id: 'main', kind: 'main', name: 'Main Clock', trigger: 'rotation', seconds: 20 }]);
      // The Main Clock view of a preset without screens is the preset itself.
      expect(clockScreenView(clean, 'main')).toBe(clean);
    }
    expect(normalizeClockDisplayOptions({ show_payouts: false })).toEqual({ show_payouts: false });
  });

  it('draws a preset without screens byte for byte as its own layout', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const html = props => { act(() => root.render(React.createElement(ClockThemePreview, props))); return host.innerHTML; };
    for (const layout of [undefined, v1, v2, v3]) {
      const options = layout ? { layout } : {};
      const before = html({ theme: {}, displayOptions: options });
      expect(html({ theme: {}, displayOptions: clockScreenView(normalizeClockDisplayOptions(options), 'main') })).toBe(before);
      expect(before).not.toContain('data-clock-screen');
    }
    act(() => root.unmount());
  });

  it('cleans the tournament types a preset is used for', () => {
    expect(CLOCK_TOURNAMENT_TYPES.map(type => type.id)).toEqual(['bounty', 'rebuy', 'turbo', 'deepstack', 'freezeout', 'satellite']);
    expect(cleanClockTournamentTypes(['turbo', 'bogus', 'bounty', 'turbo'])).toEqual(['bounty', 'turbo']);
    expect(cleanClockTournamentTypes([])).toBeNull();
    expect(cleanClockTournamentTypes('bounty')).toBeNull();
    expect(normalizeClockDisplayOptions({ tournament_types: ['x'] })).toEqual({});
  });
});

describe('Editing screens', () => {
  it('adds each built-in kind with its own validated starting layout and trigger', () => {
    for (const kind of CLOCK_SCREEN_KINDS.filter(item => item.id !== 'main')) {
      const result = addClockScreen({}, kind.id);
      const screen = clockScreenList(result.displayOptions).find(item => item.id === result.id);
      expect(screen, kind.id).toMatchObject({ kind: kind.id, name: kind.label, trigger: kind.trigger });
      const layout = clockScreenKindLayout(kind.id);
      if (kind.id === 'custom') expect(layout).toBeNull();
      else expect(normalizeClockLayout(layout), kind.id).toEqual(layout);
      expect(screen.layout || null).toEqual(layout);
    }
    expect(addClockScreen({}, 'main')).toBeNull();
    expect(addClockScreen({}, 'nope')).toBeNull();
  });

  it('renames, sets triggers and seconds, reorders, duplicates and deletes', () => {
    let options = twoScreens();
    const breakId = clockScreenList(options)[1].id;
    options = updateClockScreen(options, breakId, { name: 'Coffee Break', trigger: 'rotation' });
    expect(clockScreenList(options)[1]).toMatchObject({ name: 'Coffee Break', trigger: 'rotation', seconds: 20 });
    options = updateClockScreen(options, breakId, { seconds: 45 });
    expect(clockScreenList(options)[1].seconds).toBe(45);
    options = updateClockScreen(options, breakId, { name: '   ' });
    expect(clockScreenList(options)[1].name).toBe('Break');
    options = moveClockScreen(options, breakId, -1);
    expect(clockScreenList(options).map(s => s.id)).toEqual([breakId, 'main']);
    expect(moveClockScreen(options, breakId, -1)).toBe(options);
    const copy = duplicateClockScreen(options, 'main');
    const copied = clockScreenList(copy.displayOptions).find(s => s.id === copy.id);
    expect(copied).toMatchObject({ kind: 'custom', name: 'Main Clock (Copy)', layout: normalizeClockLayout(v1) });
    expect(clockScreenList(copy.displayOptions).map(s => s.id)).toEqual([breakId, 'main', copy.id]);
    expect(deleteClockScreen(copy.displayOptions, 'main')).toBe(copy.displayOptions);
    const fewer = deleteClockScreen(deleteClockScreen(copy.displayOptions, copy.id), breakId);
    expect(fewer).not.toHaveProperty('screens');
    expect(fewer.layout).toEqual(v1);
  });

  it('edits another screen without touching the Main Clock or its switches', () => {
    const options = { ...twoScreens(), show_prize_pool: false, show_payouts: false };
    const breakId = clockScreenList(options)[1].id;
    const view = clockScreenView(options, breakId);
    expect(view.layout).toEqual(clockScreenKindLayout('break'));
    // Its own placement decides its switches.
    expect(view.show_prize_pool).toBe(false);
    const edited = applyClockScreenView(options, breakId, { ...view, layout: { version: 1, zones: zones({ left: ['prize_pool'], right: ['payouts'] }) } });
    expect(edited.layout).toEqual(v1);
    expect(edited.show_prize_pool).toBe(false);
    expect(edited.show_payouts).toBe(false);
    expect(clockScreenList(edited)[1].layout).toEqual({ version: 1, zones: zones({ left: ['prize_pool'], right: ['payouts'] }) });
    expect(clockScreenView(edited, breakId)).toMatchObject({ show_prize_pool: true, show_payouts: true });
    // A screen edit stored as "switches only" still keeps that screen's own board.
    const switchesOnly = applyClockScreenView(options, breakId, { show_prize_pool: false, show_payouts: true, show_next_round: true, show_chip_colors: false });
    expect(clockScreenList(switchesOnly)[1].layout.zones).toEqual(zones({ left: ['total_entries', 'players_remaining', 'average_stack', 'chips_in_play'], center: ['next_level'], right: ['payouts', 'next_break'], bottom: ['chip_leaders'] }));
    // Editing the Main Clock keeps the other screens.
    const mainEdit = applyClockScreenView(options, 'main', { ...clockScreenView(options, 'main'), layout: v2 });
    expect(mainEdit.screens).toEqual(options.screens);
  });

  it('keeps the whole preset in saved versions and restores it', () => {
    const one = { layout: v1 };
    const multi = twoScreens();
    const history = recordClockLayoutHistory(one, multi, '2026-12-13T12:00:00.000Z');
    expect(history[0]).toEqual({ at: '2026-12-13T12:00:00.000Z', layout: normalizeClockLayout(v1), screens: cleanClockScreens(multi.screens) });
    expect(history[1]).toEqual({ at: null, layout: normalizeClockLayout(v1) });
    // A screens-only change is a new version too.
    const renamed = updateClockScreen(multi, clockScreenList(multi)[1].id, { name: 'Dinner' });
    expect(recordClockLayoutHistory({ ...multi, layout_history: history }, renamed, '2026-12-13T13:00:00.000Z')).toHaveLength(3);
    expect(recordClockLayoutHistory({ ...multi, layout_history: history }, multi)).toEqual(history);
    expect(restoreClockLayoutVersion(multi, history[1])).not.toHaveProperty('screens');
    expect(restoreClockLayoutVersion(one, history[0]).screens).toEqual(cleanClockScreens(multi.screens));
  });
});

describe('Switching between screens', () => {
  const preset = () => {
    let options = {};
    for (const kind of ['pre_start', 'break', 'final_table', 'payouts']) options = addClockScreen(options, kind).displayOptions;
    options = addClockScreen(options, 'custom').displayOptions;
    const ids = Object.fromEntries(clockScreenList(options).map(s => [s.kind, s.id]));
    options = updateClockScreen(options, ids.custom, { trigger: 'in_money' });
    options = updateClockScreen(options, ids.payouts, { seconds: 10 });
    options = updateClockScreen(options, 'main', { seconds: 30 });
    return { options, ids };
  };

  it('picks by explicit precedence: before start, break, final table, in the money, rotation, then the Main Clock', () => {
    const { options, ids } = preset();
    const pick = facts => resolveClockScreen(options, facts).screen.id;
    expect(pick({ beforeStart: true, onBreak: true })).toBe(ids.pre_start);
    expect(pick({ onBreak: true, atFinalTable: true, placesPaid: 9, playersRemaining: 5 })).toBe(ids.break);
    expect(pick({ atFinalTable: true, placesPaid: 9, playersRemaining: 5 })).toBe(ids.final_table);
    expect(pick({ finalTable: true })).toBe(ids.final_table);
    expect(pick({ placesPaid: 9, playersRemaining: 9 })).toBe(ids.custom);
    expect(pick({ placesPaid: 9, playersRemaining: 10 })).toBe('main');
    expect(resolveClockScreen(options, {}).source).toBe('trigger');
    // Without any matching screen the Main Clock shows.
    const bare = deleteClockScreen(options, ids.break);
    expect(resolveClockScreen(bare, { onBreak: true }, { nowMs: 0 }).screen.id).toBe('main');
  });

  it('takes turns in the rotation by each screen\'s seconds, on the wall clock', () => {
    const { options, ids } = preset();
    const at = seconds => resolveClockScreen(options, {}, { nowMs: seconds * 1000 }).screen.id;
    expect([0, 29, 30, 39, 40, 69].map(at)).toEqual(['main', 'main', ids.payouts, ids.payouts, 'main', 'main']);
    // Every TV on the same second shows the same screen.
    expect(at(1_765_600_000)).toBe(at(1_765_600_000));
  });

  it('shows a manual screen only when forced, and returns to automatic', () => {
    let { options, ids } = preset();
    options = updateClockScreen(options, ids.payouts, { trigger: 'manual' });
    expect(resolveClockScreen(options, {}, { nowMs: 35_000 }).screen.id).toBe('main');
    expect(resolveClockScreen(options, { onBreak: true }, { forcedId: ids.payouts })).toMatchObject({ source: 'forced', screen: { id: ids.payouts } });
    expect(resolveClockScreen(options, { onBreak: true }, { forcedId: null }).screen.id).toBe(ids.break);
    // A forced screen the preset no longer has is ignored.
    expect(resolveClockScreen(options, { onBreak: true }, { forcedId: 'gone' }).screen.id).toBe(ids.break);
  });

  it('previews the screen each sample moment would show', () => {
    const { options, ids } = preset();
    expect(clockScreenForMoment(options, clockSampleFacts('before_start')).id).toBe(ids.pre_start);
    expect(clockScreenForMoment(options, clockSampleFacts('break')).id).toBe(ids.break);
    expect(clockScreenForMoment(options, clockSampleFacts('final_table')).id).toBe(ids.final_table);
    expect(clockScreenForMoment(options, clockSampleFacts('level')).id).toBe('main');
  });

  it('switches screens through a rehearsal of the sample event by the same rules', () => {
    const { options, ids } = preset();
    const at = id => {
      const state = simulateRehearsal(REHEARSAL_MOMENTS.find(m => m.id === id).at);
      return resolveClockScreen(options, rehearsalBoardProps(state, options, 0).facts, { nowMs: 0 }).screen.id;
    };
    expect(at('start')).toBe('main');
    expect(at('break')).toBe(ids.break);
    expect(at('in_money')).toBe(ids.custom);
    expect(at('final_table')).toBe(ids.final_table);
  });

  it('reads the moments from the live feed facts', () => {
    const base = { tournament: { scheduled_start: '2026-12-13T19:00:00.000Z', status: 'scheduled' }, nowMs: Date.parse('2026-12-13T18:35:00.000Z') };
    const before = buildClockFacts({ ...base, started: false });
    expect(before).toMatchObject({ beforeStart: true, startsInSeconds: 1500, atFinalTable: false });
    expect(typeof before.startTime).toBe('string');
    expect(buildClockFacts({ ...base, started: true }).startsInSeconds).toBeNull();
    expect(buildClockFacts({ started: true, playersRemaining: 9 })).toMatchObject({ atFinalTable: true, finalTableSize: 9 });
    expect(buildClockFacts({ started: true, playersRemaining: 9, finalTableSize: 8 }).atFinalTable).toBe(false);
    expect(buildClockFacts({ started: true, playersRemaining: 0 }).atFinalTable).toBe(false);
    expect(buildClockFacts({ started: true, playersRemaining: 30, alerts: { final_table: true } }).atFinalTable).toBe(true);
    const rows = [{ small_blind: 100, big_blind: 200, duration: 20 }, { is_break: true, duration: 15, color_up: 25 }, { small_blind: 200, big_blind: 400, duration: 20 }];
    expect(buildClockFacts({ blindStructure: rows, levelIndex: 1, started: true })).toMatchObject({ colorUpNow: true, colorUpChip: 25, onBreak: true });
    expect(buildClockFacts({ blindStructure: rows, levelIndex: 0, started: true })).toMatchObject({ colorUpNow: false });
    expect(buildClockFacts({ blindStructure: rows, levelIndex: 0 }).scheduleRows).toEqual([
      { label: 'Now', value: '100 / 200' }, { label: 'Break', value: '15 Min' }, { label: 'Level 2', value: '200 / 400' }]);
  });

  it('builds the seat map only from real seating records', () => {
    const one = [{ table_number: 3, players: [{ seat_number: 2, player_name: 'Ann B.', current_chips: 40000 }, { seat_number: 1, player_name: 'Cal D.' }] }];
    expect(buildClockFacts({ tables: one }).seatRows).toEqual([{ label: '1. Cal D.', value: '' }, { label: '2. Ann B.', value: '40,000' }]);
    const two = [{ table_number: 5, players: [{ seat_number: 1 }] }, { table_number: 2, players: [{ seat_number: 1 }, { seat_number: 2 }] }, { table_number: 9, players: [] }];
    expect(buildClockFacts({ tables: two }).seatRows).toEqual([{ label: 'Table 2', value: '2 Players' }, { label: 'Table 5', value: '1 Players' }]);
    expect(buildClockFacts({ tables: [] }).seatRows).toBeUndefined();
    expect(buildClockFacts({}).seatRows).toBeUndefined();
  });

  it('gives the new tiles live values and hides them without data', () => {
    const empty = buildClockFacts({});
    for (const id of ['start_time', 'starts_in', 'color_up_notice', 'seat_map', 'chip_counts', 'blind_schedule']) {
      expect(CLOCK_TILES.find(t => t.id === id).select(empty), id).toBeNull();
    }
    const tile = id => CLOCK_TILES.find(t => t.id === id);
    expect(tile('starts_in').select({ startsInSeconds: 0 })).toBe('Starting Soon');
    expect(tile('starts_in').select({ startsInSeconds: 3725 })).toBe('1:02:05');
    expect(tile('color_up_notice').select({ colorUpNow: true, colorUpChip: 100 })).toBe('100 Chips');
    expect(tile('color_up_notice').select({ colorUpNow: true })).toBe('This Break');
    expect(tile('chip_counts').select({ leaders: [{ name: 'Ann B.', chips: 5000 }] })).toEqual([{ label: '1. Ann B.', value: '5,000' }]);
  });
});

describe('Layouts by tournament type', () => {
  it('reads the types from the fields the tournament record has', () => {
    expect(clockTournamentTypeIds({ tournament_type: 'pko', allows_rebuys: true })).toEqual(['bounty', 'rebuy']);
    expect(clockTournamentTypeIds({ tournament_type: 'hyper' })).toEqual(['turbo', 'freezeout']);
    expect(clockTournamentTypeIds({ tournament_type: 'reentry' })).toEqual(['rebuy']);
    expect(clockTournamentTypeIds({ tournament_type: 'freezeout', bounty_amount: 50 })).toEqual(['freezeout', 'bounty']);
    expect(clockTournamentTypeIds({ tournament_type: 'satellite', allows_rebuys: false })).toEqual(['satellite', 'freezeout']);
    expect(clockTournamentTypeIds({ tournament_type: 'deepstack', allows_rebuys: true })).toEqual(['deepstack', 'rebuy']);
    expect(clockTournamentTypeIds(null)).toEqual(['freezeout']);
  });

  it('uses the event\'s own type first, and the first preset by name when two claim one', () => {
    const presets = [
      { id: 'b', name: 'Zed Bounty', display_options: { tournament_types: ['bounty'] } },
      { id: 'a', name: 'Alpha Bounty', display_options: { tournament_types: ['bounty', 'rebuy'] } },
      { id: 't', name: 'Turbo', display_options: { tournament_types: ['turbo'] } },
      { id: 'n', name: 'None', display_options: {} },
    ];
    expect(pickClockPresetForType(presets, { tournament_type: 'bounty' })).toMatchObject({ preset: { id: 'a' }, type: 'bounty' });
    expect(pickClockPresetForType(presets, { tournament_type: 'turbo', bounty_amount: 20 })).toMatchObject({ preset: { id: 't' }, type: 'turbo' });
    expect(pickClockPresetForType(presets, { tournament_type: 'freezeout' })).toBeNull();
    expect(pickClockPresetForType([], { tournament_type: 'turbo' })).toBeNull();
  });
});

describe('Import, copy and starter templates', () => {
  it('carries the screens through import and copy, but not the room\'s type choices', () => {
    const multi = { ...twoScreens(), tournament_types: ['turbo'] };
    const clean = sanitizeForeignClockPreset({ name: 'Copy', theme: {}, display_options: multi }, 12);
    expect(clean.display_options.screens).toEqual(cleanClockScreens(multi.screens));
    expect(clean.display_options).not.toHaveProperty('tournament_types');
  });

  it('builds eight multi-screen templates from the same model', () => {
    expect(CLOCK_STARTER_TEMPLATES.map(t => t.name)).toEqual(['Home Game', 'Charity Event', 'Club Standard', 'Casino Main Event', 'Bounty Event', 'Rebuy Event', 'Turbo', 'Deepstack']);
    expect(CLOCK_STARTERS.slice(0, STARTER_THEMES.length)).toEqual(STARTER_THEMES);
    for (const template of CLOCK_STARTER_TEMPLATES) {
      const list = clockScreenList(template.display_options);
      expect(list.length, template.name).toBeGreaterThanOrEqual(3);
      expect(list.filter(s => s.kind === 'main'), template.name).toHaveLength(1);
      expect(normalizeClockDisplayOptions(template.display_options), template.name).toEqual(template.display_options);
      for (const screen of list) if (screen.layout) expect(normalizeClockLayout(screen.layout), `${template.name} ${screen.name}`).toEqual(screen.layout);
      expect(list.some(s => s.trigger === 'on_break'), template.name).toBe(true);
      expect(list.some(s => s.trigger === 'final_table'), template.name).toBe(true);
    }
  });

  it('renders every template screen without failing over to the default board', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const template of CLOCK_STARTER_TEMPLATES) for (const screen of clockScreenList(template.display_options)) {
        act(() => root.render(React.createElement(ClockThemePreview, { theme: template.theme, displayOptions: clockScreenView(template.display_options, screen.id), screen: screen.id })));
        expect(host.querySelector(`[data-clock-screen="${screen.id}"]`), `${template.name} ${screen.name}`).not.toBeNull();
        if (screen.layout || screen.kind === 'main' && template.display_options.layout) {
          expect(host.querySelector('[data-clock-layout]'), `${template.name} ${screen.name}`).not.toBeNull();
        }
      }
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('Custom Layout Failed'), expect.anything());
    } finally {
      warn.mockRestore(); error.mockRestore();
      act(() => root.unmount());
    }
  });
});

describe('Board', () => {
  let host, root;
  beforeEach(() => { host = document.createElement('div'); root = createRoot(host); });
  afterEach(() => act(() => root.unmount()));
  it('marks the screen it draws only when one is named', () => {
    act(() => root.render(React.createElement(TournamentClockBoard, { countdown: '10:00', level: 1, blinds: '1 / 2', layout: v1, screen: 'break-1' })));
    expect(host.querySelector('[data-clock-board]').getAttribute('data-clock-screen')).toBe('break-1');
    act(() => root.render(React.createElement(TournamentClockBoard, { countdown: '10:00', level: 1, blinds: '1 / 2', layout: v1 })));
    expect(host.querySelector('[data-clock-board]').hasAttribute('data-clock-screen')).toBe(false);
  });
});
