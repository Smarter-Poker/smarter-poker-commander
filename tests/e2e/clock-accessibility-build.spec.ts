import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
// The fixture stores presets through the same validator the clock-presets API uses,
// and measures with the same contrast maths the unit tests pin.
import { normalizeClockDisplayOptions, setClockLook, setClockTileOptions } from '../../src/lib/commander/clockLayout';
import { clockLayoutFromWords } from '../../src/lib/commander/clockLayoutAssist';
import { WCAG, contrastRatio } from '../../src/lib/commander/clockAccessibility';

// Clock Builder Phase 6: High Contrast on a 1920x1080 TV, keyboard-only building,
// and Build It For Me (text mode with a mocked server answer, Use This Layout, Try Again).
// Rules and maths: tests/unit/clockAccessibility.test.js, tests/unit/clockLayoutAssist.test.js.
test.use({ serviceWorkers: 'block', video: 'off' });

const EVENT = 'c0000000-0000-4000-8000-000000000006';
const VENUE = 990061;
const blinds = [{ small_blind: 75, big_blind: 150, ante: 150, duration: 12 }, { small_blind: 100, big_blind: 200, ante: 200, duration: 14 }];
const event = { id: EVENT, venue_id: VENUE, name: 'Accessible Open', status: 'running', blind_structure: blinds, settings: { clock_preset_id: 'hc' } };
const highContrast = () => {
  let layout: any = { version: 1, zones: { left: ['total_entries', 'players_remaining', 'average_stack'], center: ['next_level'],
    right: ['prize_pool', 'payouts', 'next_break'], bottom: ['chip_leaders'] } };
  layout = setClockTileOptions(layout, 'average_stack', { label: 'Average', labelEs: 'Promedio' });
  return setClockLook(layout, { contrast: 'high' });
};

async function room(context: BrowserContext, baseURL: string | undefined, display: Record<string, any> = {}, extra: { tournament?: Record<string, any>; clockState?: Record<string, any> } = {}) {
  const tournament = { ...event, ...extra.tournament, settings: { ...event.settings, ...extra.tournament?.settings } };
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic fixtures require a local server.');
  const state = { display: normalizeClockDisplayOptions(display), writes: [] as { path: string; method: string; body: any }[] };
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ origin, venueId }) => {
    if (location.origin !== origin) return;
    const venue = { id: venueId, name: 'Access Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'access-fixture', role: 'manager', venue_id: venue.id, venue_name: venue.name, auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, { origin, venueId: VENUE });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,POST,PATCH,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (!url.pathname.startsWith('/api/')) return url.origin === origin ? route.continue() : route.fulfill({ headers, json: [] });
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    if (req.method() !== 'GET') state.writes.push({ path, method: req.method(), body: req.postDataJSON() });
    const preset = { id: 'hc', venue_id: VENUE, name: 'Access Theme', is_default: true, theme: {}, display_options: state.display };
    let data: unknown = {};
    if (path === '/clock-presets') data = req.method() === 'GET' ? [preset] : preset;
    if (path === '/tournaments') data = { tournaments: [tournament] };
    if (path === '/settings') data = { venue_profile: { id: VENUE, name: 'Access Test Room' } };
    if (path === '/displays/slides') data = { slides: [] };
    if (path === `/tournaments/${EVENT}/floor-view`) data = {
      server_now_ms: Date.now(), tournament: { ...tournament, starting_chips: 15000, late_registration_levels: 2, payout_structure: Array.from({ length: 12 }, (_, i) => ({ place: i + 1, amount: 5000 - i * 300 })) },
      ...(url.searchParams.get('include')?.split(',').includes('preset') ? { preset } : {}),
      clock: { current_level: 0, current_blinds: blinds[0], next_blinds: blinds[1], clock_state: { status: 'paused', remaining_seconds: 754, ...extra.clockState } },
      stats: { total_entries: 128, players_remaining: 64, total_chips: 1920000, prize_pool: 25600, late_reg_open: true,
        player_stacks: Array.from({ length: 10 }, (_, i) => ({ name: 'Stack ' + (i + 1), chips: 90000 - i * 2000 })) },
      alerts: {}, tables: [] };
    if (path === `/tournaments/${EVENT}`) data = { tournament };
    return route.fulfill({ headers, json: { success: true, data } });
  });
  return state;
}

// The field and the words of a frame, measured from the rendered pixels inside its silver edge:
// the most common colour is the field; the brightest is the words.
async function measured(locator: Locator) {
  const png = PNG.sync.read(await locator.screenshot());
  const counts = new Map<string, number>();
  let brightest = { lum: -1, hex: '#000000' };
  const edge = 8;
  for (let y = edge; y < png.height - edge; y++) for (let x = edge; x < png.width - edge; x++) {
    const i = (y * png.width + x) * 4;
    const [r, g, b] = [png.data[i], png.data[i + 1], png.data[i + 2]];
    const hex = '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
    counts.set(hex, (counts.get(hex) || 0) + 1);
    const lum = r + g + b;
    if (lum > brightest.lum) brightest = { lum, hex };
  }
  const field = [...counts.entries()].sort((x, y) => y[1] - x[1])[0][0];
  return { field, words: brightest.hex, ratio: contrastRatio(field, brightest.hex) };
}

// A strip is measured from a page screenshot clipped to its box, inset 2px so its edge lines are not counted.
async function stripPixels(page: Page, box: { x: number; y: number; width: number; height: number }) {
  const png = PNG.sync.read(await page.screenshot({ clip: { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: Math.max(1, box.height - 4) } }));
  const counts = new Map<string, number>();
  let brightest = { lum: -1, hex: '#000000' };
  for (let i = 0; i < png.data.length; i += 4) {
    const [r, g, b] = [png.data[i], png.data[i + 1], png.data[i + 2]];
    const hex = '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
    counts.set(hex, (counts.get(hex) || 0) + 1);
    if (r + g + b > brightest.lum) brightest = { lum: r + g + b, hex };
  }
  const field = [...counts.entries()].sort((x, y) => y[1] - x[1])[0][0];
  return { field, words: brightest.hex, ratio: contrastRatio(field, brightest.hex) };
}

test('High Contrast draws black fields, white numerals and silver frames on a 1920x1080 TV, measured', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  // A Pot Limit Omaha mystery bounty event with a floor announcement, so every strip the page draws around the board is on screen.
  await room(context, baseURL, { layout: highContrast() }, {
    tournament: { tournament_type: 'mystery_bounty', settings: { game_variant: 'plo', mystery_bounty: { activation_mode: 'level', activation_level: 1, tiers: [{ amount: 1000, count: 2, drawn: 0 }, { amount: 250, count: 8, drawn: 1 }] } } },
    clockState: { current_message: { text: 'Table 4 Is Breaking', type: 'alert' } },
  });
  await page.goto(`/commander/tournaments/${EVENT}/clock-display`);
  const board = page.locator('[data-clock-board="premium"]');
  await expect(board).toHaveAttribute('data-clock-contrast', 'high');
  await expect(page.locator('[data-clock-tile="total_entries"]')).toContainText('128');
  // The paused state carries a shape beside its words, not colour alone.
  await expect(page.locator('[data-clock-section="timer"] [data-clock-cue="paused"]')).toHaveAttribute('data-cue-shape', 'pause_bars');

  // Computed styles: every frame has a pure black face, white words and a 3px silver bevel with a cast shadow.
  // Next Level sits inside the blinds frame and has no frame of its own.
  const frames = await board.evaluate(node => [...node.querySelectorAll('[data-clock-tile]:not([data-clock-tile="next_level"]), [data-clock-section]')].map(el => {
    const s = getComputedStyle(el);
    return { id: el.getAttribute('data-clock-tile') || el.getAttribute('data-clock-section'), color: s.color, image: s.backgroundImage, border: s.borderTopWidth, shadow: s.boxShadow };
  }));
  expect(frames.length).toBeGreaterThanOrEqual(8);
  for (const frame of frames) {
    expect(frame.color, frame.id!).toBe('rgb(255, 255, 255)');
    expect(frame.image, frame.id!).toMatch(/^linear-gradient\(rgb\(0, 0, 0\), rgb\(0, 0, 0\)\)/);
    expect(frame.image, frame.id!).toContain('rgb(244, 248, 252)');
    expect(frame.border, frame.id!).toBe('3px');
    expect(frame.shadow, frame.id!).toMatch(/inset/);
    expect(frame.shadow, frame.id!).toMatch(/rgb\(0, 0, 0\) 0px 3px 6px/);
  }
  // Pixels: the timer and blinds reach AAA, every other tile at least AA.
  for (const section of ['timer', 'blinds']) {
    const m = await measured(page.locator(`[data-clock-section="${section}"]`));
    expect(m.field, section).toBe('#000000');
    expect(m.ratio, section).toBeGreaterThanOrEqual(WCAG.AAA);
  }
  for (const id of ['total_entries', 'players_remaining', 'average_stack', 'payouts', 'chip_leaders']) {
    const m = await measured(page.locator(`[data-clock-tile="${id}"]`).first());
    expect(m.ratio, id).toBeGreaterThanOrEqual(WCAG.AA);
  }
  // The header goes black too.
  const frameBg = await page.locator('[data-clock-section="timer"]').evaluate(el => getComputedStyle(el.closest('[style*="--clock-bg"]')!).getPropertyValue('--clock-bg').trim());
  expect(frameBg).toBe('#000000');
  // The event info strip under the header (game type, estimated finish) was left navy once. It, the mystery
  // vault strip, the announcement ticker and the TV bottom bar are measured from pixels: black field, AAA words.
  const metaStrip = page.locator('[data-clock-meta-strip]');
  await expect(metaStrip).toContainText('PLO');
  await expect(page.getByTestId('clock-estimated-finish-chip')).toContainText('Est. Finish');
  const pageStrips = { meta: metaStrip, vault: page.getByTestId('clock-mystery-bounty-vault-strip'),
    ticker: page.getByRole('status').filter({ hasText: 'Table 4 Is Breaking' }), bottom: page.locator('[data-tv-bottom-bar]') };
  for (const [name, strip] of Object.entries(pageStrips)) {
    await expect(strip, name).toBeVisible();
    const box = (await strip.boundingBox())!;
    expect(box.width, name).toBeGreaterThan(1800);
    const m = await stripPixels(page, box);
    expect(m.field, name).toBe('#000000');
    expect(m.ratio, name).toBeGreaterThanOrEqual(WCAG.AAA);
    // Computed: no navy left anywhere inside the strip (its pills and words included).
    const navy = await strip.evaluate(node => [node, ...node.querySelectorAll('*')].map(el => getComputedStyle(el))
      .flatMap(s => [s.backgroundColor, s.color]).filter(c => c !== 'rgba(0, 0, 0, 0)' && c !== 'rgb(0, 0, 0)' && c !== 'rgb(255, 255, 255)'));
    expect(navy, name).toEqual([]);
  }
  // The header band: a black field with white words.
  const header = await stripPixels(page, (await page.locator('header:has([role="heading"])').first().boundingBox())!);
  expect(header.ratio, 'header').toBeGreaterThanOrEqual(WCAG.AAA);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
  await page.screenshot({ path: 'test-results/clock-high-contrast-1920.png' });
});

async function openBuilder(page: Page) {
  await page.setViewportSize({ width: 1100, height: 1500 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const gallery = page.getByRole('region', { name: 'Preset Gallery' });
  // Keyboard only: focus and press, never click.
  await gallery.getByRole('button', { name: /My Presets/ }).focus();
  await page.keyboard.press('Enter');
  await gallery.getByRole('button', { name: 'Access Theme', exact: true }).focus();
  await page.keyboard.press('Enter');
  await gallery.getByRole('button', { name: 'Customize Preset' }).focus();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('region', { name: 'Preset Editor' });
  await editor.getByRole('button', { name: 'Elements', exact: true }).focus();
  await page.keyboard.press('Enter');
  const builder = editor.getByRole('region', { name: 'Clock Elements' });
  await expect(builder).toBeVisible();
  return { editor, builder };
}

test('every builder control is reachable by Tab and a layout can be built with the keyboard alone', async ({ page, context, baseURL }) => {
  // The Tab walk visits every builder control one key at a time.
  test.setTimeout(60_000);
  const state = await room(context, baseURL, {});
  const { editor, builder } = await openBuilder(page);
  // Build with the keyboard: add a tile and set its rule in the four zones.
  await builder.getByRole('button', { name: 'Add Element To Right Rail' }).focus();
  await page.keyboard.press('Enter');
  await builder.getByRole('group', { name: 'Elements For Right Rail' }).getByRole('button', { name: 'Bounty', exact: true }).focus();
  await page.keyboard.press('Enter');
  const rule = builder.getByLabel('Show Bounty When');
  await rule.focus();
  // macOS opens a native popup on ArrowDown. Use keyboard typeahead on
  // that platform and keep the closed-picker walk on Linux and Windows.
  if (process.platform === 'darwin') await page.keyboard.press('n');
  else {
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
  }
  await expect(rule).toHaveValue('near_bubble');
  await expect(builder.locator('[data-rule-cue="near_bubble"]')).toContainText('Near The Bubble');
  await expect(builder.locator('[data-rule-cue="near_bubble"] [data-cue-shape="target"]')).toHaveCount(1);
  await builder.getByRole('group', { name: 'Layout Mode' }).getByRole('button', { name: 'Snap Grid' }).focus();
  await page.keyboard.press('Enter');
  await expect(builder.getByRole('group', { name: 'Grid Placement' })).toBeVisible();

  // Audit: walk the builder with Tab and reach every enabled, visible control in it.
  const controls = await builder.evaluate(root => [...root.querySelectorAll('button, select, textarea, input, [tabindex]')]
    .filter(el => !(el as HTMLButtonElement).disabled && (el as HTMLElement).tabIndex >= 0 && el.getClientRects().length > 0 && !(el as HTMLElement).hidden)
    .map(el => { el.setAttribute('data-audit', ''); return (el.getAttribute('aria-label') || el.textContent || el.tagName).trim(); }));
  expect(controls.length).toBeGreaterThan(40);
  await builder.locator('[data-audit]').first().focus();
  for (let i = 0; i < controls.length * 2 + 10; i++) {
    await page.evaluate(() => document.activeElement?.removeAttribute('data-audit'));
    if (await builder.locator('[data-audit]').count() === 0) break;
    await page.keyboard.press('Tab');
  }
  const missed = await builder.evaluate(root => [...root.querySelectorAll('[data-audit]')].map(el => el.getAttribute('aria-label') || el.textContent?.trim() || el.tagName));
  expect(missed).toEqual([]);
  // Every control has a name a screen reader can read.
  const unnamed = await builder.evaluate(root => [...root.querySelectorAll('button, select, textarea, input:not([type="hidden"])')].filter(el => {
    const named = el.getAttribute('aria-label') || el.closest('label')?.textContent?.trim() || el.textContent?.trim() || el.getAttribute('aria-labelledby');
    return !named;
  }).map(el => el.outerHTML.slice(0, 80)));
  expect(unnamed).toEqual([]);

  const bountyCell = builder.locator('[data-grid-item="bounty"]');
  const [x, y, w, h] = (await bountyCell.getAttribute('data-grid-cell'))!.split(',').map(Number);
  await bountyCell.focus();
  // Up runs into the payouts frame: refused with its reason, nothing moves.
  await page.keyboard.press('ArrowUp');
  await expect(builder.getByRole('region', { name: 'Snap Grid' }).getByRole('status')).toHaveText('That Space Is Taken');
  // Shift with Left makes it narrower; Right then moves it into the freed column.
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect(bountyCell).toHaveAttribute('data-grid-cell', [x + 1, y, w - 1, h].join(','));
  await builder.getByTestId('clock-high-contrast').focus();
  await page.keyboard.press('Space');
  await expect(builder.getByTestId('clock-high-contrast')).toHaveAttribute('aria-pressed', 'true');
  await builder.getByTestId('clock-larger-text').focus();
  await page.keyboard.press('Enter');
  await expect(builder.getByTestId('clock-larger-text')).toHaveAttribute('aria-pressed', 'true');
  const preview = editor.getByRole('group', { name: 'Clock Theme Preview' });
  await expect(preview.locator('[data-clock-board]')).toHaveAttribute('data-clock-contrast', 'high');
  await expect(preview.locator('[data-clock-board]')).toHaveAttribute('data-clock-large-text', 'on');
  // Spanish label by keyboard, previewed as a bilingual TV shows it.
  const settings = builder.getByRole('group', { name: 'Bounty Settings' });
  await settings.getByLabel('Label', { exact: true }).focus();
  await page.keyboard.type('Bounty Prize');
  await settings.getByLabel('Spanish Label').focus();
  await page.keyboard.type('Premio Por Eliminar');
  await editor.getByRole('group', { name: 'Preview Language' }).getByRole('button', { name: 'Both' }).focus();
  await page.keyboard.press('Enter');
  await expect(preview.locator('[data-clock-tile="bounty"]')).toHaveCount(0);
  await editor.getByRole('group', { name: 'Sample Scene' }).getByRole('button', { name: 'Bubble' }).focus();
  await page.keyboard.press('Enter');
  await expect(preview.locator('[data-clock-tile="bounty"] > span')).toHaveText('Bounty Prize / Premio Por Eliminar');
  await page.screenshot({ path: 'test-results/clock-builder-keyboard.png', fullPage: true });

  // Save by keyboard; the stored layout carries what was built.
  await editor.getByRole('button', { name: 'Save Preset' }).focus();
  await page.keyboard.press('Enter');
  // Larger Text checks readability for older eyes; a flagged tile asks first, and Save Anyway is a key too.
  const anyway = editor.getByRole('button', { name: 'Save Anyway' });
  await expect.poll(async () => Boolean(state.writes.find(w => w.method === 'PUT')) || await anyway.isVisible()).toBe(true);
  if (await anyway.isVisible()) { await anyway.focus(); await page.keyboard.press('Enter'); }
  await expect.poll(() => Boolean(state.writes.find(w => w.path === '/clock-presets' && w.method === 'PUT'))).toBe(true);
  const saved = normalizeClockDisplayOptions(state.writes.find(w => w.path === '/clock-presets' && w.method === 'PUT')!.body.display_options);
  expect(saved.layout.look).toEqual({ contrast: 'high', largeText: true });
  expect(saved.layout.options.bounty).toEqual({ when: 'near_bubble', label: 'Bounty Prize', labelEs: 'Premio Por Eliminar' });
});

test('Build It For Me shows the suggestion as a preview, Try Again asks again, Use This Layout fills the editor and nothing is saved', async ({ page, context, baseURL }) => {
  const state = await room(context, baseURL, {});
  const asked: any[] = [];
  const words = 'big timer, blinds under it, payouts on the right, sponsors at the bottom, show bounty only near the bubble';
  await page.route('**/clock-layout-assist', async route => {
    const body = route.request().postDataJSON();
    asked.push(body);
    if (body.mode === 'photo') return route.fulfill({ status: 501, json: { success: false, error: { code: 'NOT_CONFIGURED', message: 'Photo Layouts Need The AI Service' } } });
    const { layout, recognized } = clockLayoutFromWords(body.prompt, body.attempt);
    return route.fulfill({ json: { success: true, data: { layout, source: 'keywords', recognized, dropped: 0 } } });
  });
  const { editor, builder } = await openBuilder(page);
  const panel = builder.getByRole('region', { name: 'Build It For Me' });
  await expect(panel.getByRole('button', { name: 'Build From Words' })).toBeDisabled();
  await panel.getByLabel('Describe Your Clock').fill(words);
  await panel.getByRole('button', { name: 'Build From Words' }).click();
  const suggestion = panel.getByRole('region', { name: 'Suggested Layout' });
  await expect(suggestion).toBeVisible();
  expect(asked[0]).toEqual({ mode: 'text', prompt: words, attempt: 0 });
  await expect(suggestion.getByText('Built From Your Words')).toBeVisible();
  const board = suggestion.getByRole('group', { name: 'Suggested Clock Preview' }).locator('[data-clock-board]');
  await expect(board).toHaveAttribute('data-clock-layout', 'grid');
  await expect(board.locator('[data-clock-tile="payouts"]')).toBeVisible();
  await expect(board.locator('[data-clock-tile="sponsor_logos"]')).toBeVisible();
  // The room's own preview is untouched until it chooses.
  await expect(editor.getByRole('group', { name: 'Clock Theme Preview' }).locator('[data-clock-layout="grid"]')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/clock-build-for-me-preview.png', fullPage: true });

  await suggestion.getByRole('button', { name: 'Try Again' }).click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toEqual({ mode: 'text', prompt: words, attempt: 1 });
  await expect(suggestion).toBeVisible();

  await suggestion.getByRole('button', { name: 'Use This Layout' }).click();
  await expect(suggestion).toHaveCount(0);
  await expect(panel.getByRole('status')).toHaveText('Layout Applied');
  await expect(builder.getByRole('group', { name: 'Layout Mode' }).getByRole('button', { name: 'Snap Grid' })).toHaveAttribute('aria-pressed', 'true');
  await expect(builder.getByLabel('Show Bounty When')).toHaveValue('near_bubble');
  await expect(editor.getByRole('group', { name: 'Clock Theme Preview' }).locator('[data-clock-layout="grid"]')).toHaveCount(1);
  // One undo step takes it back.
  await expect(builder.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await builder.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(builder.getByRole('group', { name: 'Layout Mode' }).getByRole('button', { name: 'Four Zones' })).toHaveAttribute('aria-pressed', 'true');

  // Photo mode without the AI service says so; a wrong file never leaves the browser.
  await panel.getByTestId('clock-build-photo').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(panel.getByTestId('clock-build-error')).toHaveText('Photo Must Be PNG, JPG, WEBP, Or GIF');
  await panel.getByTestId('clock-build-photo').setInputFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(300 * 1024 + 1) });
  await expect(panel.getByTestId('clock-build-error')).toHaveText('Photo Must Be 300KB Or Smaller');
  expect(asked).toHaveLength(2);
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await panel.getByTestId('clock-build-photo').setInputFiles({ name: 'clock.png', mimeType: 'image/png', buffer: pixel });
  await expect(panel.getByTestId('clock-build-error')).toHaveText('Photo Layouts Need The AI Service');
  expect(asked[2].mode).toBe('photo');
  expect(asked[2].image).toMatch(/^data:image\/png;base64,/);
  // Nothing was saved: no preset write, no image library write.
  expect(state.writes.filter(w => w.path === '/clock-presets' || w.path.startsWith('/displays'))).toEqual([]);
});
