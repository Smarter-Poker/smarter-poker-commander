// Stable venue-wide design keys. Rendering an unset or retired preference uses
// the approved default without writing settings or replacing another choice.
export const DEFAULT_TABLET_THEME = 'cobalt-edge';

export const TABLET_THEMES = Object.freeze([
  Object.freeze({
    id: 'cobalt-edge',
    name: 'Cobalt Edge',
    description: 'Cobalt Felt, Black Leather, And Brushed Silver',
    preview: Object.freeze({ felt: '#075591', rail: '#101820', trim: '#BDD0E2', room: '#111B25' }),
  }),
  Object.freeze({
    id: 'midnight-reserve',
    name: 'Midnight Reserve',
    description: 'Midnight Felt, Tailored Leather, And Warm Metal',
    preview: Object.freeze({ felt: '#0B2541', rail: '#1D1C20', trim: '#B8A286', room: '#171B20' }),
  }),
  Object.freeze({
    id: 'arena-command',
    name: 'Arena Command',
    description: 'Cobalt Panels, Sculpted Graphite, And Royal Blue',
    preview: Object.freeze({ felt: '#0B4EA1', rail: '#394653', trim: '#1054AE', room: '#101B2C' }),
  }),
  Object.freeze({
    id: 'emerald-club',
    name: 'Emerald Club',
    description: 'Emerald Felt, Black Leather, And Silver Trim',
    preview: Object.freeze({ felt: '#0B4391', rail: '#040D18', trim: '#BDD0E2', room: '#0A1829' }),
  }),
  Object.freeze({
    id: 'arctic-steel',
    name: 'Arctic Steel',
    description: 'Slate Blue Felt, Satin Steel, And Cobalt Detail',
    preview: Object.freeze({ felt: '#516F8A', rail: '#778C9D', trim: '#E4F1FC', room: '#253847' }),
  }),
]);

const THEMES_BY_ID = Object.freeze(Object.fromEntries(TABLET_THEMES.map((theme) => [theme.id, theme])));

/** Strict write validation: stored design keys must be one of the five choices. */
export function isTabletTheme(value) {
  return typeof value === 'string' && Object.hasOwn(THEMES_BY_ID, value);
}

/** Safe read fallback for new venues, missing settings, and retired keys. */
export function tabletTheme(value) {
  return isTabletTheme(value) ? value : DEFAULT_TABLET_THEME;
}

export function getTabletTheme(value) {
  return THEMES_BY_ID[tabletTheme(value)];
}
