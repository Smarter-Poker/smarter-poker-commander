/**
 * Clock Builder Phase 6, Build It For Me: the keyword reader that works with no
 * AI service, the gate every model answer passes through (malicious and
 * malformed output, unknown tiles, overlapping cells, injected markup), and the
 * supervisor-only route (auth, role, rate limit, photo checks, no key, AI
 * failure, nothing saved).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  CLOCK_ASSIST_KEY_ENV, CLOCK_ASSIST_PROMPT_MAX, clockAssistMessages, clockAssistSystemPrompt, clockLayoutFromAssist, clockLayoutFromWords,
} from '../../src/lib/commander/clockLayoutAssist';
import { CLOCK_GRID_COLS, CLOCK_GRID_ROWS, CLOCK_TILES, normalizeClockLayout } from '../../src/lib/commander/clockLayout';
import { gridCellsOverlap } from '../../src/lib/commander/clockGrid';

const rateLimit = vi.fn(() => true);
const ai = { reply: null, error: null, calls: [] };
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: (...args) => rateLimit(...args), LIMITS: { read: {}, write: {}, ai: { max: 5, windowMs: 60000, name: 'ai' } } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
// The platform's Grok client, as the route uses it.
vi.mock('../../src/lib/grokClient', () => ({ getAIClient: () => ({ chat: { completions: { create: async body => {
  ai.calls.push({ body, key: process.env.XAI_API_KEY });
  if (ai.error) throw ai.error;
  return { choices: [{ message: { content: ai.reply } }] };
} } } }) }));

const { default: assist } = await import('../../pages/api/clock-layout-assist');

const sound = layout => {
  const cells = Object.values(layout.grid?.cells || {});
  return cells.every(([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= CLOCK_GRID_COLS && y + h <= CLOCK_GRID_ROWS)
    && cells.every((a, i) => cells.every((b, j) => i === j || !gridCellsOverlap(a, b)));
};
const placed = layout => ['left', 'center', 'right', 'bottom'].flatMap(zone => layout.zones[zone]);
const SAMPLE = 'big timer, blinds under it, payouts on the right, sponsors at the bottom, show bounty only near the bubble';

describe('the keyword reader (no AI service)', () => {
  it('builds the owner\'s example: payouts right, sponsors along the bottom, bounty only near the bubble', () => {
    const { layout, recognized } = clockLayoutFromWords(SAMPLE);
    expect(layout.zones.right).toContain('payouts');
    expect(recognized.sort()).toEqual(['bounty', 'payouts', 'sponsor_logos']);
    expect(layout.options.bounty).toEqual({ when: 'near_bubble' });
    // Sponsors cannot sit in the four-zone bottom strip, so the reader uses the snap grid and puts them on the last row.
    // A sponsor is a picture, so the bottom band takes two rows to give the logo room.
    expect(layout.grid.cells.sponsor_logos).toEqual([0, CLOCK_GRID_ROWS - 2, CLOCK_GRID_COLS - 3, 2]);
    expect(layout.grid.cells.payouts[0]).toBeGreaterThanOrEqual(CLOCK_GRID_COLS / 2);
    // Big timer: with nothing asked for on the left, the timer takes that space.
    expect(layout.grid.cells.timer[2]).toBeGreaterThanOrEqual(8);
    expect(sound(layout)).toBe(true);
    // It is exactly what the one validator keeps.
    expect(normalizeClockLayout(layout)).toEqual(layout);
  });

  it('reads sides, strips, sizes, rules and the look; Try Again moves only what the room did not place', () => {
    const words = 'players left on the left, prize pool and payouts on the right, chip leaders at the bottom, large average stack, guarantee during breaks, high contrast, larger text, logo in the center';
    const first = clockLayoutFromWords(words);
    expect(first.layout.zones).toEqual({ left: ['players_remaining', 'average_stack'], center: [], right: ['prize_pool', 'payouts', 'guarantee'], bottom: ['chip_leaders'] });
    expect(first.layout.options).toEqual({ average_stack: { size: 'large' }, guarantee: { when: 'on_break' } });
    expect(first.layout.look).toEqual({ contrast: 'high', largeText: true, logo: 'center' });
    expect(first.layout.grid).toBeUndefined();
    const again = clockLayoutFromWords(words, 1);
    expect(again.layout.zones.left).toEqual(['players_remaining', 'guarantee']);
    expect(again.layout.zones.right).toEqual(['prize_pool', 'payouts', 'average_stack']);
    // Deterministic: the same words and attempt give the same layout.
    expect(clockLayoutFromWords(words, 1)).toEqual(again);
  });

  it('keeps rail caps, refuses nothing-found descriptions, and never reads markup as anything but words', () => {
    const everything = CLOCK_TILES.map(tile => tile.label).join(', ');
    const { layout } = clockLayoutFromWords(everything);
    expect(layout.zones.left.length).toBeLessThanOrEqual(6);
    expect(layout.zones.right.length).toBeLessThanOrEqual(6);
    expect(clockLayoutFromWords('make it look nice please')).toEqual({ layout: null, recognized: [], error: 'nothing' });
    expect(clockLayoutFromWords('')).toMatchObject({ layout: null });
    const marked = clockLayoutFromWords('<img src=x onerror=alert(1)> payouts on the right <script>bad()</script>');
    expect(marked.layout.zones.right).toEqual(['payouts']);
    expect(JSON.stringify(marked.layout)).not.toMatch(/script|onerror|</);
    expect(clockLayoutFromWords('x'.repeat(5000) + ' payouts').layout).toBeNull();
  });
});

describe('a model answer goes through the one validator', () => {
  it('keeps tile ids, zones, options and look values it may set', () => {
    const result = clockLayoutFromAssist(JSON.stringify({ mode: 'zones', zones: { left: ['total_entries'], center: ['next_level'], right: ['payouts'], bottom: ['chip_leaders'] },
      options: { total_entries: { size: 'large', finish: 'high_contrast', label: 'Entries', when: 'registration_open' } }, look: { contrast: 'high', largeText: true, logo: 'right' } }));
    expect(result.layout.zones).toEqual({ left: ['total_entries'], center: ['next_level'], right: ['payouts'], bottom: ['chip_leaders'] });
    expect(result.layout.options.total_entries).toEqual({ when: 'registration_open', label: 'Entries', size: 'large', finish: 'high_contrast' });
    expect(result.layout.look).toEqual({ logo: 'right', contrast: 'high', largeText: true });
    expect(result.dropped).toBe(0);
  });

  it('drops unknown tiles, wrong zones, duplicates, injected markup, images, backgrounds and unknown keys', () => {
    const result = clockLayoutFromAssist({
      zones: { left: ['total_entries', 'free_money', 'payouts', 'chip_leaders', 'total_entries', { id: 'x' }], center: ['average_stack'], right: ['<script>'], bottom: ['sponsor_logos'] },
      options: {
        total_entries: { label: '<img src=x onerror=alert(1)>', text: 'javascript:alert(1)', when: 'always_on_fire', image: 'clock-image-abc', style: 'color:red' },
        payouts: { label: 'Prizes &#60;b&#62;', finish: 'gold' },
        __proto__: { polluted: true },
        not_a_tile: { label: 'x' },
      },
      look: { background: 'clock-image-abc', dim: 80, contrast: 'max', html: '<b>' },
      extra: 'ignored',
    });
    expect(result.layout.zones).toEqual({ left: ['total_entries', 'payouts'], center: [], right: [], bottom: [] });
    expect(result.layout.options).toBeUndefined();
    expect(result.layout.look).toBeUndefined();
    expect(result.dropped).toBeGreaterThan(5);
    expect({}.polluted).toBeUndefined();
    expect(JSON.stringify(result.layout)).not.toMatch(/script|onerror|javascript|&#|clock-image/);
  });

  it('repairs overlapping and out-of-board grid cells, and drops a grid without a usable timer', () => {
    const result = clockLayoutFromAssist({ mode: 'grid', zones: { left: ['total_entries', 'players_remaining'], center: [], right: ['payouts'], bottom: [] },
      grid: { cells: { timer: [3, 0, 6, 5], blinds: [3, 5, 6, 2], qr: [9, 7, 3, 1], total_entries: [4, 1, 2, 1], players_remaining: [11, 7, 4, 4], payouts: [9, 0, 3, 'x'] } } });
    expect(result.layout.grid).toBeTruthy();
    expect(sound(result.layout)).toBe(true);
    expect(result.layout.grid.cells.timer).toEqual([3, 0, 6, 5]);
    expect(gridCellsOverlap(result.layout.grid.cells.total_entries, result.layout.grid.cells.timer)).toBe(false);
    const noTimer = clockLayoutFromAssist({ mode: 'grid', zones: { left: ['total_entries'], center: [], right: [], bottom: [] }, grid: { cells: { total_entries: [0, 0, 3, 2] } } });
    expect(noTimer.layout.grid).toBeUndefined();
    expect(noTimer.layout.zones.left).toEqual(['total_entries']);
  });

  it('refuses answers that are not a JSON object or are oversized, and keeps nothing from an empty one', () => {
    expect(clockLayoutFromAssist('Sure! Here is your layout: {')).toMatchObject({ layout: null, error: 'not_json' });
    expect(clockLayoutFromAssist('[1,2,3]')).toMatchObject({ layout: null, error: 'not_object' });
    expect(clockLayoutFromAssist('"<b>hi</b>"')).toMatchObject({ layout: null, error: 'not_object' });
    expect(clockLayoutFromAssist(`{"zones":{"left":["${'a'.repeat(20000)}"]}}`)).toMatchObject({ layout: null, error: 'too_large' });
    const empty = clockLayoutFromAssist({});
    expect(empty.kept).toEqual([]);
    expect(placed(empty.layout)).toEqual([]);
  });

  it('tells the model the catalogue and the shape, and sends a photo as an image part only', () => {
    const system = clockAssistSystemPrompt();
    for (const tile of CLOCK_TILES) expect(system).toContain(tile.id);
    expect(system).toMatch(/Reply with one JSON object only/);
    const photo = clockAssistMessages({ mode: 'photo', image: 'data:image/png;base64,AAAA', attempt: 1 });
    expect(photo[1].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'low' } });
    expect(photo[1].content[0].text).toMatch(/Attempt 2/);
    const text = clockAssistMessages({ mode: 'text', prompt: 'y'.repeat(900) });
    expect(text[1].content.length).toBeLessThan(CLOCK_ASSIST_PROMPT_MAX + 40);
  });
});

describe('POST /clock-layout-assist', () => {
  const manager = staffRow('manager', 21, 'manager'), dealer = staffRow('dealer', 21, 'dealer');
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  beforeEach(() => {
    harness.reset({ commander_staff: [manager, dealer], commander_clock_presets: [] });
    delete process.env[CLOCK_ASSIST_KEY_ENV];
    rateLimit.mockClear();
    Object.assign(ai, { reply: null, error: null, calls: [] });
  });
  const post = async (body, row = manager) => call(assist, { method: 'POST', headers: await staffHeader(row), body });

  it('is POST only, needs a staff session and a supervisor role, and uses the AI rate limit', async () => {
    expect((await call(assist, { method: 'GET' })).statusCode).toBe(405);
    expect((await call(assist, { method: 'POST', body: { mode: 'text', prompt: SAMPLE } })).statusCode).toBe(401);
    const refused = await post({ mode: 'text', prompt: SAMPLE }, dealer);
    expect(refused.statusCode).toBe(403);
    expect(refused.body.error.message).toBe('Build It For Me Is Not Available For Your Role');
    expect(rateLimit.mock.calls.at(-1)[2]).toMatchObject({ name: 'ai' });
  });

  it('without a key, text mode answers from the keyword reader and photo mode is not configured', async () => {
    const text = await post({ mode: 'text', prompt: SAMPLE });
    expect(text.statusCode).toBe(200);
    expect(text.body.data.source).toBe('keywords');
    expect(text.body.data.layout).toEqual(clockLayoutFromWords(SAMPLE).layout);
    const photo = await post({ mode: 'photo', image: PNG });
    expect(photo.statusCode).toBe(501);
    expect(photo.body.error).toEqual({ code: 'NOT_CONFIGURED', message: 'Photo Layouts Need The AI Service' });
    expect(ai.calls).toHaveLength(0);
    // Nothing is written: Build It For Me never saves.
    expect(harness.db.writes).toEqual([]);
  });

  it('checks the words and the photo first', async () => {
    expect((await post({ mode: 'text', prompt: '   ' })).statusCode).toBe(400);
    expect((await post({ mode: 'text', prompt: 'p'.repeat(CLOCK_ASSIST_PROMPT_MAX + 1) })).statusCode).toBe(400);
    expect((await post({ mode: 'video' })).statusCode).toBe(400);
    expect((await post({ mode: 'text', prompt: 'make it nice' })).statusCode).toBe(422);
    expect((await post({ mode: 'photo', image: 'https://example.com/clock.png' })).body.error.message).toBe('Upload A PNG, JPG, WEBP, Or GIF Photo');
    expect((await post({ mode: 'photo', image: 'data:image/svg+xml;base64,PHN2Zz4=' })).statusCode).toBe(400);
    const big = `data:image/png;base64,${'A'.repeat(Math.ceil((300 * 1024 + 10) * 4 / 3))}`;
    expect((await post({ mode: 'photo', image: big })).body.error.message).toBe('Photo Must Be 300KB Or Smaller');
  });

  it('with a key, the model answer is cleaned and validated; a failing service falls back to keywords for words', async () => {
    expect(CLOCK_ASSIST_KEY_ENV).toBe('XAI_API_KEY');
    process.env[CLOCK_ASSIST_KEY_ENV] = 'xai-test-not-real';
    ai.reply = JSON.stringify({ zones: { left: ['rebuys', 'hacker_tile'], center: [], right: ['payouts'], bottom: [] },
      options: { rebuys: { label: '<script>steal()</script>', when: 'in_money' } } });
    const text = await post({ mode: 'text', prompt: SAMPLE, attempt: 2 });
    expect(text.body.data.source).toBe('ai');
    expect(text.body.data.layout.zones.left).toEqual(['rebuys']);
    expect(text.body.data.layout.options).toEqual({ rebuys: { when: 'in_money' } });
    expect(ai.calls[0].body).toMatchObject({ model: 'grok-3', response_format: { type: 'json_object' } });
    expect(JSON.stringify(text.body)).not.toContain('xai-test-not-real');

    const photo = await post({ mode: 'photo', image: PNG });
    expect(photo.statusCode).toBe(200);
    expect(ai.calls.at(-1).body.messages[1].content[1].image_url.url).toBe(PNG);

    ai.error = Object.assign(new Error('timeout'), { status: 504 });
    const fallback = await post({ mode: 'text', prompt: SAMPLE });
    expect(fallback.body.data.source).toBe('keywords');
    expect((await post({ mode: 'photo', image: PNG })).statusCode).toBe(502);
    ai.error = null;
    ai.reply = 'not json at all';
    expect((await post({ mode: 'photo', image: PNG })).statusCode).toBe(422);
    expect(harness.db.writes).toEqual([]);
    delete process.env[CLOCK_ASSIST_KEY_ENV];
  });
});
