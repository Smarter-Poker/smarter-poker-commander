/**
 * STARTER THEMES AND TEMPLATES (Clock Builder Phase 4, 2026-12-13)
 *
 * The Starter Themes gallery on Tournament Clocks. The six colour themes are
 * unchanged. The templates are full multi-screen presets built from the same
 * layout and screens model a room edits (clockLayout.js, clockScreens.js), so
 * Customize Preset opens them in the builder like any saved preset.
 */
import { applyClockLayout, normalizeClockLayout, normalizeClockDisplayOptions } from './clockLayout';
import { clockScreenKindLayout } from './clockScreens';

const THEMES = Object.freeze({
  midnight: { background: '#0D192E', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' },
  navy: { background: '#122B46', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' },
  royal: { background: '#07377E', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' },
  crimson: { background: '#2A0A0A', text: '#FFFFFF', accent: '#EF4444', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' },
  ice: { background: '#0A1829', text: '#FFFFFF', accent: '#1054AE', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' },
  stealth: { background: '#000000', text: '#FFFFFF', accent: '#BDD0E2', blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)' },
});

export const STARTER_THEMES = Object.freeze([
  { name: 'Midnight Blue', theme: THEMES.midnight },
  { name: 'Classic Navy', theme: THEMES.navy },
  { name: 'Royal Blue', theme: THEMES.royal },
  { name: 'Crimson Red', theme: THEMES.crimson },
  { name: 'Ice Elite', theme: THEMES.ice },
  { name: 'Stealth Black', theme: THEMES.stealth },
]);

const layout = ({ left = [], center = ['next_level'], right = [], bottom = ['chip_leaders'] }, options = null) =>
  normalizeClockLayout({ version: 1, zones: { left, center, right, bottom }, ...(options ? { options } : null) });
const finish = (ids, value) => Object.fromEntries(ids.map(id => [id, { finish: value }]));

// One screen of a template. `layout` undefined uses the kind's starting layout.
const screen = (id, kind, name, trigger, extra = {}) => {
  const { seconds, layout: own } = extra;
  const chosen = own === undefined ? clockScreenKindLayout(kind) : own;
  return { id, kind, name, trigger, ...(trigger === 'rotation' ? { seconds: seconds || 20 } : null), ...(chosen ? { layout: chosen } : null) };
};
const main = (seconds = 45) => ({ id: 'main', kind: 'main', name: 'Main Clock', trigger: 'rotation', seconds });

function template(name, theme, mainLayout, screens, extra = {}) {
  const base = applyClockLayout({ ...extra }, mainLayout);
  return Object.freeze({ name, template: true, theme, display_options: normalizeClockDisplayOptions({ ...base, screens: { version: 1, list: screens } }) });
}

const CHIPS = [
  { value: 25, color: '#F2F7FF', label: '25' }, { value: 100, color: '#000000', label: '100' }, { value: 500, color: '#F2F7FF', label: '500' },
  { value: 1000, color: '#FFFFFF', label: '1,000' }, { value: 5000, color: '#EF4444', label: '5,000' }, { value: 25000, color: '#F2F7FF', label: '25,000' },
];

export const CLOCK_STARTER_TEMPLATES = Object.freeze([
  template('Home Game', THEMES.navy,
    layout({ left: ['total_entries', 'players_remaining', 'average_stack', 'buy_in'], right: ['prize_pool', 'payouts', 'next_break'] }),
    [main(), screen('break-1', 'break', 'Break', 'on_break'), screen('final_table-1', 'final_table', 'Final Table', 'final_table')]),

  template('Charity Event', THEMES.royal,
    layout({ left: ['prize_pool', 'total_entries', 'players_remaining', 'custom_text'], right: ['payouts', 'next_break', 'sponsor_logos'], bottom: ['announcements_ticker'] },
      { prize_pool: { size: 'large', finish: 'cobalt' }, custom_text: { text: 'Playing For A Great Cause', finish: 'teal_edge' } }),
    [screen('pre_start-1', 'pre_start', 'Doors Open', 'before_start'), main(40),
      screen('payouts-1', 'payouts', 'Payouts', 'rotation', { seconds: 15 }),
      screen('break-1', 'break', 'Break', 'on_break', { layout: layout({ left: ['color_up_notice', 'players_remaining', 'custom_text'], right: ['sponsor_logos', 'prize_pool'], bottom: ['announcements_ticker'] },
        { color_up_notice: { size: 'large', finish: 'teal_edge' }, custom_text: { text: 'Thank You To Our Sponsors', finish: 'cobalt' } }) }),
      screen('final_table-1', 'final_table', 'Final Table', 'final_table')]),

  template('Club Standard', THEMES.midnight,
    layout({ left: ['total_entries', 'players_remaining', 'average_stack', 'chips_in_play'], right: ['prize_pool', 'payouts', 'next_break'] }),
    [main(45), screen('schedule-1', 'schedule', 'Upcoming Schedule', 'rotation', { seconds: 15 }),
      screen('payouts-1', 'payouts', 'Payouts', 'rotation', { seconds: 15 }),
      screen('break-1', 'break', 'Break', 'on_break'), screen('final_table-1', 'final_table', 'Final Table', 'final_table')]),

  template('Casino Main Event', THEMES.stealth,
    layout({ left: ['total_entries', 'players_remaining', 'average_stack', 'average_big_blinds', 'late_registration'], center: ['next_level', 'chip_denominations'],
      right: ['prize_pool', 'payouts', 'next_break'] },
    finish(['total_entries', 'players_remaining', 'average_stack', 'average_big_blinds', 'late_registration', 'chip_leaders'], 'black_chrome')),
    [screen('pre_start-1', 'pre_start', 'Pre-Start Countdown', 'before_start', { layout: layout({ left: ['starts_in', 'start_time', 'buy_in'],
      right: ['guarantee', 'total_entries', 'starting_stack', 'late_registration'], bottom: ['custom_text'] },
    { starts_in: { size: 'large', finish: 'cobalt' }, custom_text: { text: 'Main Event · {total_entries} Players Registered · Good Luck', finish: 'black_chrome' },
      ...finish(['start_time', 'buy_in', 'guarantee', 'total_entries', 'starting_stack', 'late_registration'], 'black_chrome') }) }),
    main(60), screen('seating-1', 'seating', 'Seating', 'rotation', { seconds: 15 }),
    screen('money-1', 'custom', 'In The Money', 'in_money', { layout: layout({ left: ['players_remaining', 'next_payout', 'places_paid', 'average_stack'], right: ['payouts', 'prize_pool'] },
      { next_payout: { size: 'large', finish: 'cobalt' }, payouts: { size: 'large' }, ...finish(['players_remaining', 'places_paid', 'average_stack', 'chip_leaders'], 'black_chrome') }) }),
    screen('break-1', 'break', 'Break', 'on_break'), screen('final_table-1', 'final_table', 'Final Table', 'final_table')],
    { show_chip_colors: true, chip_denominations: CHIPS }),

  template('Bounty Event', THEMES.crimson,
    layout({ left: ['players_remaining', 'average_stack', 'bounty', 'bounty_pool'], right: ['prize_pool', 'payouts', 'last_eliminated', 'next_break'] },
      { bounty: { size: 'large', finish: 'teal_edge' }, bounty_pool: { finish: 'teal_edge' } }),
    [main(45), screen('payouts-1', 'payouts', 'Payouts', 'rotation', { seconds: 15 }),
      screen('break-1', 'break', 'Break', 'on_break'), screen('final_table-1', 'final_table', 'Final Table', 'final_table')]),

  template('Rebuy Event', THEMES.ice,
    layout({ left: ['total_entries', 'players_remaining', 'rebuys', 'add_ons', 'late_registration'], right: ['prize_pool', 'payouts', 'next_break'] },
      { late_registration: { finish: 'cobalt' }, rebuys: { finish: 'teal_edge' }, add_ons: { finish: 'teal_edge' } }),
    [screen('pre_start-1', 'pre_start', 'Pre-Start Countdown', 'before_start'), main(45),
      screen('break-1', 'break', 'Add-On Break', 'on_break', { layout: layout({ left: ['color_up_notice', 'add_ons', 'rebuys'], right: ['prize_pool', 'chip_counts'] },
        { color_up_notice: { size: 'large', finish: 'teal_edge' }, add_ons: { size: 'large', finish: 'cobalt' } }) }),
      screen('final_table-1', 'final_table', 'Final Table', 'final_table')]),

  template('Turbo', THEMES.midnight,
    layout({ left: ['players_remaining', 'average_big_blinds', 'average_stack', 'next_blinds'], right: ['prize_pool', 'payouts', 'next_break'] },
      { average_big_blinds: { size: 'large', finish: 'cobalt' }, next_blinds: { finish: 'cobalt' } }),
    [main(40), screen('schedule-1', 'schedule', 'Upcoming Schedule', 'rotation', { seconds: 12 }),
      screen('break-1', 'break', 'Break', 'on_break'), screen('final_table-1', 'final_table', 'Final Table', 'final_table')]),

  template('Deepstack', THEMES.navy,
    layout({ left: ['starting_stack', 'total_entries', 'players_remaining', 'average_stack', 'average_big_blinds'], right: ['prize_pool', 'payouts', 'next_break'] },
      { starting_stack: { finish: 'teal_edge' }, average_big_blinds: { finish: 'teal_edge' } }),
    [screen('pre_start-1', 'pre_start', 'Pre-Start Countdown', 'before_start'), main(50),
      screen('schedule-1', 'schedule', 'Upcoming Schedule', 'rotation', { seconds: 20 }),
      screen('break-1', 'break', 'Break', 'on_break'), screen('final_table-1', 'final_table', 'Final Table', 'final_table')]),
]);

/** Everything the Starter Themes gallery shows: the colour themes, then the templates. */
export const CLOCK_STARTERS = Object.freeze([...STARTER_THEMES, ...CLOCK_STARTER_TEMPLATES]);
