import { afterEach, describe, expect, it, vi } from 'vitest';
import { DESK_SIGN, deskTextDirection, fitDeskName, normalizeDeskName, renderDeskArtwork } from '../../src/lib/commander/renderDeskArtwork';

const measure = (text, size) => Array.from(text).length * size * 0.6;

describe('venue desk image lettering', () => {
  it.each(['Club JAQK', 'club jaqk', 'McKay Poker', 'aCe HOUSE'])('keeps the saved capitalization on the desk for %s', name => {
    expect(fitDeskName(name, measure).lines).toEqual([name]);
  });

  it('accepts only text and keeps missing names neutral', () => {
    for (const name of [null, undefined, {}, [], 17, '', ' \n\t ']) {
      expect(normalizeDeskName(name)).toBe('');
      expect(fitDeskName(name, measure).lines).toEqual([]);
    }
  });

  it('normalizes spacing and Unicode without interpreting markup or changing casing', () => {
    expect(normalizeDeskName('  Cafe\u0301\n  & Poker  ')).toBe('Caf\u00e9 & Poker');
    expect(normalizeDeskName('A\u202eB\u0000C')).toBe('ABC');
    expect(normalizeDeskName('<svg onload="x"> & "Club"')).toBe('<svg onload="x"> & "Club"');
  });

  it('bounds long input at complete graphemes', () => {
    const name = normalizeDeskName('e\u0301'.repeat(3000));
    expect(name.endsWith('\u2026')).toBe(true);
    expect(Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name))).toHaveLength(160);
    expect(name).not.toMatch(/[\uD800-\uDBFF]$/u);
  });

  it('uses the first strong letter for RTL while preserving the name', () => {
    expect(deskTextDirection('123 \u05de\u05d5\u05e2\u05d3\u05d5\u05df')).toBe('rtl');
    expect(deskTextDirection('Club \u05de\u05d5\u05e2\u05d3\u05d5\u05df')).toBe('ltr');
    const name = '\u0646\u0627\u062f\u064a \u0627\u0644\u0628\u0648\u0643\u0631';
    expect(fitDeskName(name, measure)).toMatchObject({ lines: [name], direction: 'rtl', truncated: false });
  });

  it.each([
    'River Room',
    'The Metropolitan Poker and Social Club',
    'A'.repeat(160),
    '\u6771\u4eac\u30dd\u30fc\u30ab\u30fc\u30af\u30e9\u30d6'.repeat(12),
  ])('fits bounded names within the actual plaque: %s', name => {
    const fit = fitDeskName(name, measure);
    expect(fit.lines.length).toBeGreaterThan(0);
    expect(fit.lines.length).toBeLessThanOrEqual(2);
    expect(fit.fontSize).toBeGreaterThanOrEqual(DESK_SIGN.minFontSize);
    expect(fit.fontSize).toBeLessThanOrEqual(DESK_SIGN.maxFontSize);
    for (const line of fit.lines) expect(measure(line, fit.fontSize)).toBeLessThanOrEqual(DESK_SIGN.width - DESK_SIGN.padding * 2);
    expect(fit.lines.length * fit.fontSize * 1.15).toBeLessThanOrEqual(DESK_SIGN.height - DESK_SIGN.padding * 2);
  });

  it('preserves a fitting full name, uses two lines for longer names, and marks an unavoidable truncation', () => {
    expect(fitDeskName('River Room', measure)).toMatchObject({ lines: ['River Room'], truncated: false });
    const wrapped = fitDeskName('The Metropolitan Poker and Social Club of North America', measure);
    expect(wrapped.lines).toHaveLength(2);
    expect(wrapped.lines.join(' ')).toBe('The Metropolitan Poker and Social Club of North America');
    const long = fitDeskName('W'.repeat(1000), measure);
    expect(long.truncated).toBe(true);
    expect(long.lines.at(-1).endsWith('\u2026')).toBe(true);
  });

  it('does no browser or network work for a neutral name', async () => {
    await expect(renderDeskArtwork({ assetUrl: 'unused', venueName: '' })).resolves.toBeNull();
  });
});

describe('desk image input and network boundaries', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const assetUrl = 'https://commander.smarter.poker/images/commander/cobalt-edge/waitlist-960.webp?v=desk-v1';
  function setup(response) {
    vi.stubGlobal('window', { location: { origin: 'https://smarter.poker' } });
    const fetcher = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetcher);
    return fetcher;
  }

  it.each([
    'https://example.com/images/commander/cobalt-edge/waitlist-960.webp',
    'https://user:secret@commander.smarter.poker/images/commander/cobalt-edge/waitlist-960.webp',
    'https://commander.smarter.poker/api/private',
    'https://commander.smarter.poker/images/commander/cobalt-edge/waitlist-960.webp?token=private',
  ])('rejects unsupported sources before a request', async source => {
    const fetcher = setup();
    await expect(renderDeskArtwork({ assetUrl: source, venueName: 'River Room' })).rejects.toThrow('Unsupported Desk Artwork Source');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses a credential-free CORS request and refuses an HTML fallback', async () => {
    const fetcher = setup(new Response('<html>Error</html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(renderDeskArtwork({ assetUrl, venueName: 'River Room' })).rejects.toThrow('Desk Artwork Could Not Be Loaded');
    expect(fetcher).toHaveBeenCalledWith(assetUrl, expect.objectContaining({ mode: 'cors', credentials: 'omit', redirect: 'error' }));
  });

  it('rejects an oversized streamed response before decoding it', async () => {
    setup(new Response(new Uint8Array(1024 * 1024 + 1), { headers: { 'Content-Type': 'image/webp' } }));
    await expect(renderDeskArtwork({ assetUrl, venueName: 'River Room' })).rejects.toThrow('Desk Artwork Is Too Large');
  });

  it('rejects a 1px placeholder and releases the source Blob URL', async () => {
    setup(new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/webp' } }));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.stubGlobal('Image', class {
      naturalWidth = 1;
      naturalHeight = 1;
      decode() { return Promise.resolve(); }
    });
    await expect(renderDeskArtwork({ assetUrl, venueName: 'River Room' })).rejects.toThrow('Unexpected Desk Artwork Dimensions');
    expect(revoke).toHaveBeenCalledWith('blob:fixture');
  });
});
