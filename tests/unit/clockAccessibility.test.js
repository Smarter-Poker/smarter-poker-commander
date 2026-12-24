// @vitest-environment jsdom
/**
 * Clock Builder Phase 6, accessibility: the contrast and colour vision maths,
 * High Contrast measured against WCAG (AA for words, AAA for the timer and
 * blinds), the default board and every finish under protanopia, deuteranopia
 * and tritanopia, shape cues for every state shown by colour, Larger Text
 * through the board's fitter and the readability check, and the room's own
 * Spanish labels and text on bilingual TVs.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOCK_HIGH_CONTRAST, CLOCK_LARGE_TEXT, CLOCK_STATE_CUES, COLOR_VISION_TYPES, WCAG, clockRegistrationCue, clockStatusCue, colorDifference,
  contrastRatio, formatRoomBilingualText, mixColor, parseColor, relativeLuminance, showWhenCue, simulateColorVision,
} from '../../src/lib/commander/clockAccessibility';
import {
  CLOCK_SHOW_WHEN, CLOCK_TILE_FINISHES, clockReadabilityWarnings, clockTextReadability, normalizeClockLayout, setClockLook, setClockTileOptions,
  cloneClockLayout, recordClockLayoutHistory,
} from '../../src/lib/commander/clockLayout';
import TournamentClockBoard, { clockAccessibleTheme, clockThemeStyle, DEFAULT_CLOCK_THEME } from '../../src/components/commander/displays/TournamentClockBoard';
import { formatRoomBilingualText as fromTvModule } from '../../src/lib/commander/tvBilingual';

const ROOT = join(__dirname, '..', '..');
const css = readFileSync(join(ROOT, 'styles/TournamentClockBoard.module.css'), 'utf8');
const zones = (over = {}) => ({ left: [], center: [], right: [], bottom: [], ...over });
const WHITE = '#ffffff';
const VISIONS = ['normal', ...COLOR_VISION_TYPES];
const seen = (color, vision) => (vision === 'normal' ? color : simulateColorVision(color, vision));

describe('contrast and colour vision maths', () => {
  it('matches the WCAG reference values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    // The classic borderline grey: #767676 on white is just AA, #777777 just fails.
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(4.5);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5);
    expect(parseColor('#abc')).toEqual({ r: 170, g: 187, b: 204 });
    expect(parseColor('rgb(1, 2, 3)')).toEqual({ r: 1, g: 2, b: 3 });
    expect(parseColor('#0e8fa080')).toEqual({ r: 14, g: 143, b: 160 });
    expect(mixColor('#000000', '#ffffff', 0.5)).toBe('#808080');
  });

  it('keeps black and white and folds red into green the way each deficiency does', () => {
    for (const vision of COLOR_VISION_TYPES) {
      expect(simulateColorVision('#000000', vision)).toBe('#000000');
      expect(colorDifference(simulateColorVision('#ffffff', vision), '#ffffff')).toBeLessThan(2);
    }
    const red = '#d62728', green = '#2ca02c';
    expect(colorDifference(red, green)).toBeGreaterThan(60);
    // Red and green collapse together for protanopia and deuteranopia, but not for tritanopia.
    expect(colorDifference(seen(red, 'deuteranopia'), seen(green, 'deuteranopia'))).toBeLessThan(colorDifference(red, green) / 2.5);
    expect(colorDifference(seen(red, 'protanopia'), seen(green, 'protanopia'))).toBeLessThan(colorDifference(red, green) / 2.5);
    expect(colorDifference(seen(red, 'tritanopia'), seen(green, 'tritanopia'))).toBeGreaterThan(colorDifference(red, green) / 2.5);
  });
});

describe('High Contrast passes WCAG, measured', () => {
  const hc = CLOCK_HIGH_CONTRAST;
  it('draws white numerals on pure black: AAA for the timer and blinds, under every colour vision', () => {
    expect(hc.field).toBe('#000000');
    expect(hc.text).toBe(WHITE);
    for (const vision of VISIONS) expect(contrastRatio(seen(hc.text, vision), seen(hc.field, vision))).toBeGreaterThanOrEqual(WCAG.AAA);
  });

  it('keeps every heading band at AA or better for white words, and the silver frame stands off the black field', () => {
    for (const stop of hc.band) for (const vision of VISIONS) expect(contrastRatio(seen(WHITE, vision), seen(stop, vision))).toBeGreaterThanOrEqual(WCAG.AAA);
    // Strong edges: the lightest frame stops are well past the non-text 3:1 against black; the darkest still reads as metal.
    const frame = [...hc.frame].map(stop => contrastRatio(stop, hc.field)).sort((a, b) => a - b);
    expect(frame[0]).toBeGreaterThanOrEqual(WCAG.NON_TEXT);
    expect(frame.at(-1)).toBeGreaterThan(19);
  });

  it('the stylesheet and the board theme carry exactly these values', () => {
    for (const value of [...hc.band, ...hc.frame]) expect(css.toLowerCase()).toContain(value);
    expect(css).toMatch(/\.finish\[data-clock-finish="high_contrast"\]/);
    expect(css).toMatch(/\.main\[data-clock-contrast="high"\]/);
    expect(css).toMatch(/border-width: 3px/);
    const style = clockThemeStyle(clockAccessibleTheme(DEFAULT_CLOCK_THEME, { version: 3, zones: zones(), look: { contrast: 'high' } }));
    expect(style['--clock-bg']).toBe('#000000');
    expect(style['--clock-text']).toBe(WHITE);
    expect(style['--clock-blinds']).toBe(WHITE);
    // The accent glow is black, so no field is lifted off black.
    expect(style['--clock-accent']).toBe('#000000');
    for (const key of ['--clock-band-face', '--clock-level-face', '--clock-registration-face']) for (const stop of hc.band) expect(style[key]).toContain(stop);
    // Without the look, the room's own colours are untouched.
    expect(clockAccessibleTheme(DEFAULT_CLOCK_THEME, null)).toBe(DEFAULT_CLOCK_THEME);
  });
});

// The face behind the words of each finish at its lightest point: the field with its accent glow.
const FIELDS = {
  steel: (bg, accent) => mixColor(bg, accent, 0.29),
  black_chrome: (_bg, accent) => mixColor('#05080c', accent, 0.18),
  teal_edge: bg => mixColor(bg, '#0e8fa0', 0x66 / 255),
  cobalt: bg => mixColor(bg, '#1054ae', 0x80 / 255),
  high_contrast: () => CLOCK_HIGH_CONTRAST.field,
};

describe('the default board and every finish under colour vision simulation', () => {
  const { background, accent, text } = DEFAULT_CLOCK_THEME;
  it('has a field for every finish the builder offers', () => {
    expect(Object.keys(FIELDS).sort()).toEqual(CLOCK_TILE_FINISHES.map(item => item.id).sort());
  });

  for (const vision of VISIONS) it(`keeps words AA and the timer and blinds AAA for ${vision}`, () => {
    for (const [finish, field] of Object.entries(FIELDS)) {
      const face = seen(field(background, accent), vision);
      const words = contrastRatio(seen(text, vision), face);
      expect(words, `${finish} words`).toBeGreaterThanOrEqual(WCAG.AA);
      expect(words, `${finish} timer and blinds`).toBeGreaterThanOrEqual(WCAG.AAA);
    }
  });

  it('every state shown by colour also has words and a shape of its own', () => {
    const shapes = Object.values(CLOCK_STATE_CUES).map(cue => cue.shape);
    expect(new Set(shapes).size).toBe(shapes.length);
    for (const cue of Object.values(CLOCK_STATE_CUES)) expect(cue.label).toMatch(/^[A-Z]/);
    for (const rule of CLOCK_SHOW_WHEN.filter(item => item.id !== 'always')) expect(CLOCK_STATE_CUES[showWhenCue(rule.id)]).toBeTruthy();
    expect(showWhenCue('always')).toBeNull();
    // Status and registration words map to their cue in English and Spanish.
    expect(clockStatusCue('BREAK')).toBe('on_break');
    expect(clockStatusCue('BREAK - PLAY RESUMES IN')).toBe('on_break');
    expect(clockStatusCue('Descanso')).toBe('on_break');
    expect(clockStatusCue('PAUSED')).toBe('paused');
    expect(clockStatusCue('Pausado · Mano Por Mano')).toBe('paused');
    expect(clockStatusCue('HAND FOR HAND')).toBe('hand_for_hand');
    expect(clockRegistrationCue('Registration Open')).toBe('registration_open');
    expect(clockRegistrationCue('Late Reg Closed')).toBe('registration_closed');
    expect(clockRegistrationCue('Registro Tardio Cerrado')).toBe('registration_closed');
  });

  // The state faces as drawn: registration (standard cobalt face and an accent face), the status band,
  // the board field, High Contrast, and the editor's warning and Show When badges.
  const STATE_FACES = {
    registration_open: ['#0351f0', '#0126a8', mixColor(accent, '#000000', 0.42)],
    on_break: ['#040d18'], paused: ['#040d18'], hand_for_hand: ['#040d18'],
    board: [background], high_contrast: [CLOCK_HIGH_CONTRAST.field, ...CLOCK_HIGH_CONTRAST.band],
    hard_to_read: ['#06203a'], rule_badge: ['#06101d'],
  };
  for (const vision of COLOR_VISION_TYPES) it(`state words stay AA on their faces and same-looking states differ by shape for ${vision}`, () => {
    for (const [state, faces] of Object.entries(STATE_FACES)) for (const face of faces) {
      expect(contrastRatio(seen(WHITE, vision), seen(face, vision)), `${state} ${face}`).toBeGreaterThanOrEqual(WCAG.AA);
    }
    // Break, Paused and Hand For Hand share one face: after simulation (and before) only the shape and words tell them apart.
    const pairs = [['on_break', 'paused'], ['paused', 'hand_for_hand'], ['registration_open', 'registration_closed']];
    for (const [a, b] of pairs) {
      const faceA = seen((STATE_FACES[a] || STATE_FACES.registration_open)[0], vision), faceB = seen((STATE_FACES[b] || STATE_FACES.registration_open)[0], vision);
      if (colorDifference(faceA, faceB) < 10) expect(CLOCK_STATE_CUES[a].shape).not.toBe(CLOCK_STATE_CUES[b].shape);
    }
    // Registration open against the board field: the colour difference shrinks for some viewers, so it carries a shape too.
    const lift = contrastRatio(seen(STATE_FACES.registration_open[0], vision), seen(background, vision));
    expect(lift).toBeGreaterThan(1);
    expect(CLOCK_STATE_CUES.registration_open.shape).toBe('circle_check');
  });
});

describe('the board draws the cues, High Contrast and Larger Text', () => {
  let root, host;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const props = { countdown: '15:00', level: 1, totalEntries: 128, playersRemaining: 64, averageStack: 30000, totalChips: 1920000,
    blinds: '100 / 200', prizePool: 5000, payouts: [{ place: 1, amount: 2500 }, { place: 2, amount: 1500 }], nextBreak: '60:00', leaders: [] };
  const render = extra => act(() => root.render(React.createElement(TournamentClockBoard, { ...props, ...extra })));
  const base = { version: 1, zones: zones({ left: ['total_entries', 'players_remaining'], right: ['payouts', 'prize_pool'], bottom: ['custom_text'] }) };
  const sizeOf = (id, part) => host.querySelector(`[data-clock-tile="${id}"] > ${part}`).style.fontSize;
  const em = text => Number(/min\(([\d.]+)em/.exec(text)[1]);

  it('puts a shape beside the break, paused and registration words on the default board', () => {
    render({ status: 'BREAK', registration: 'Registration Open' });
    expect(host.querySelector('[data-clock-cue="on_break"]')?.getAttribute('data-cue-shape')).toBe('cup');
    expect(host.querySelector('[data-clock-cue="registration_open"]')?.getAttribute('aria-hidden')).toBe('true');
    render({ status: 'PAUSED', registration: 'Late Reg Closed' });
    expect(host.querySelector('[data-clock-cue="paused"]')).toBeTruthy();
    expect(host.querySelector('[data-clock-cue="registration_closed"]')).toBeTruthy();
    // The words are unchanged; the shape adds no text.
    expect(host.textContent).toContain('PAUSED');
  });

  it('marks the board High Contrast only when the look asks for it', () => {
    render({ layout: base });
    expect(host.querySelector('[data-clock-contrast]')).toBeNull();
    render({ layout: setClockLook(base, { contrast: 'high' }), facts: { sampleMode: true } });
    expect(host.querySelector('[data-clock-board]').getAttribute('data-clock-contrast')).toBe('high');
    expect(host.querySelector('[data-clock-board] ~ div, [data-clock-contrast="high"]')).toBeTruthy();
  });

  it('Larger Text raises sizes through the same fitter: labels, numbers, and Compact is never drawn smaller', () => {
    const compact = setClockTileOptions(base, 'total_entries', { size: 'compact' });
    render({ layout: compact, facts: { sampleMode: true } });
    const before = { label: em(sizeOf('players_remaining', 'span')), value: em(sizeOf('players_remaining', 'strong')), compact: em(sizeOf('total_entries', 'strong')) };
    render({ layout: setClockLook(compact, { largeText: true }), facts: { sampleMode: true } });
    expect(host.querySelector('[data-clock-board]').getAttribute('data-clock-large-text')).toBe('on');
    const after = { label: em(sizeOf('players_remaining', 'span')), value: em(sizeOf('players_remaining', 'strong')), compact: em(sizeOf('total_entries', 'strong')) };
    expect(after.label).toBeGreaterThan(before.label);
    expect(after.value).toBeGreaterThan(before.value);
    expect(after.compact).toBeGreaterThanOrEqual(before.value);
    // The fitter still bounds a long value by the rail's width.
    expect(after.value).toBeLessThanOrEqual(5.65 * CLOCK_LARGE_TEXT.scale);
    // Lists show fewer, larger rows.
    const rows = el => Number(el.style.getPropertyValue('--clock-list-rows'));
    render({ layout: { ...base, zones: zones({ left: ['upcoming_levels'] }) }, facts: { upcomingLevels: [1, 2, 3, 4].map(n => ({ label: `Level ${n}`, value: '1 / 2' })) } });
    const plainRows = rows(host.querySelector('[data-clock-tile="upcoming_levels"]'));
    render({ layout: setClockLook({ ...base, zones: zones({ left: ['upcoming_levels'] }) }, { largeText: true }), facts: { upcomingLevels: [1, 2, 3, 4].map(n => ({ label: `Level ${n}`, value: '1 / 2' })) } });
    expect(rows(host.querySelector('[data-clock-tile="upcoming_levels"]'))).toBeLessThanOrEqual(plainRows);
    expect(css).toMatch(/\.main\[data-clock-large-text\] \.payoutRow/);
  });

  it('Larger Text is respected by the readability check: the same words must be larger to pass', () => {
    const plain = clockTextReadability(30, 1920, {});
    const large = clockTextReadability(30, 1920, { largeText: true });
    expect(large.needPx).toBe(Math.ceil(plain.needPx * CLOCK_LARGE_TEXT.need));
    // A size that just passes the usual rule is flagged for older eyes.
    const justReadable = plain.needPx + 1;
    expect(clockTextReadability(justReadable, 1920, {}).readable).toBe(true);
    expect(clockTextReadability(justReadable, 1920, { largeText: true }).readable).toBe(false);
    const measures = [{ id: 'total_entries', textPx: justReadable }];
    expect(clockReadabilityWarnings(measures, 1920, {})).toEqual({});
    expect(clockReadabilityWarnings(measures, 1920, { largeText: true }).total_entries).toBeTruthy();
  });

  it('draws the room\'s Spanish label and text as the bilingual TV mode says', () => {
    let layout = setClockTileOptions(base, 'total_entries', { label: 'Entries', labelEs: 'Entradas' });
    layout = setClockTileOptions(layout, 'custom_text', { text: 'Good Luck {players_remaining}', textEs: 'Buena Suerte {players_remaining}' });
    const label = () => host.querySelector('[data-clock-tile="total_entries"] > span').textContent;
    const strip = () => host.querySelector('[data-clock-tile="custom_text"]').textContent;
    render({ layout, facts: {} });
    expect(label()).toBe('Entries');
    expect(strip()).toContain('Good Luck 64');
    render({ layout, facts: {}, bilingual: { mode: 'es', locale: 'es' } });
    expect(label()).toBe('Entradas');
    expect(strip()).toContain('Buena Suerte 64');
    expect(strip()).not.toContain('Good Luck');
    render({ layout, facts: {}, bilingual: { mode: 'rotate', locale: 'en' } });
    expect(label()).toBe('Entries');
    render({ layout, facts: {}, bilingual: { mode: 'dual', locale: 'en' } });
    expect(label()).toBe('Entries / Entradas');
    // A Spanish version of the standard wording, with no English label typed, keeps the standard English.
    render({ layout: setClockTileOptions(base, 'players_remaining', { labelEs: 'Jugadores' }), facts: {}, bilingual: { mode: 'dual', locale: 'en' } });
    expect(host.querySelector('[data-clock-tile="players_remaining"] > span').textContent).toBe('Players Remaining / Jugadores');
  });
});

describe('the one validator keeps the new settings and refuses anything else', () => {
  const base = { version: 1, zones: zones({ left: ['total_entries'], bottom: ['custom_text'] }) };
  it('keeps High Contrast, Larger Text, the High Contrast finish and Spanish words', () => {
    const layout = normalizeClockLayout({ ...base,
      options: { total_entries: { labelEs: 'Entradas <b>', finish: 'high_contrast' }, custom_text: { text: 'Hello', textEs: 'Hola <script>' } },
      look: { contrast: 'high', largeText: true } });
    expect(layout.version).toBe(3);
    expect(layout.look).toEqual({ contrast: 'high', largeText: true });
    expect(layout.options.total_entries).toEqual({ labelEs: 'Entradas b', finish: 'high_contrast' });
    expect(layout.options.custom_text.textEs).toBe('Hola script');
  });

  it('drops unknown values, Spanish text without its English, and Spanish labels on a hidden label', () => {
    const layout = normalizeClockLayout({ ...base,
      options: { total_entries: { hideLabel: true, labelEs: 'Entradas' }, custom_text: { textEs: 'Solo Espanol' } },
      look: { contrast: 'max', largeText: 'yes' } });
    expect(layout.options.total_entries).toEqual({ hideLabel: true });
    expect(layout.options.custom_text).toBeUndefined();
    expect(layout.look).toBeUndefined();
    expect(normalizeClockLayout({ ...base, options: { total_entries: { labelEs: 'x'.repeat(80) } } }).options.total_entries.labelEs).toHaveLength(40);
  });

  it('a Spanish text alone is a version 2 option; earlier layouts are read unchanged', () => {
    const v2 = normalizeClockLayout({ ...base, options: { custom_text: { text: 'Hi', textEs: 'Hola' } } });
    expect(v2.version).toBe(2);
    const v1 = cloneClockLayout({ version: 1, zones: zones({ left: ['rebuys'] }) });
    expect(normalizeClockLayout(v1)).toEqual(v1);
    expect(recordClockLayoutHistory({ layout: v1 }, { layout: v2 }, '2026-12-14T00:00:00.000Z')[0].layout).toEqual(v2);
  });

  it('the TV module and the board share one bilingual rule', () => {
    expect(fromTvModule).toBe(formatRoomBilingualText);
    expect(formatRoomBilingualText('Entries', 'Entradas', 'off', 'es')).toBe('Entries');
    expect(formatRoomBilingualText('Entries', 'Entradas', 'es', 'en')).toBe('Entradas');
    expect(formatRoomBilingualText('Entries', 'Entradas', 'rotate', 'es')).toBe('Entradas');
    expect(formatRoomBilingualText('Entries', 'Entradas', 'rotate', 'en')).toBe('Entries');
    expect(formatRoomBilingualText('Entries', 'Entradas', 'dual', 'en')).toBe('Entries / Entradas');
    expect(formatRoomBilingualText('Bounty', 'bounty', 'dual', 'en')).toBe('Bounty');
    expect(formatRoomBilingualText('Entries', '', 'es', 'es')).toBe('Entries');
    expect(formatRoomBilingualText('Entries', 'Entradas', 'bilingual', 'es')).toBe('Entradas');
  });
});
