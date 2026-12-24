import { afterEach, expect, it, vi } from 'vitest';
import { copyText } from '../../src/lib/commander/copyText';

afterEach(() => vi.unstubAllGlobals());

it('only reports success after the browser has accepted the text', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error('Permission denied')).mockResolvedValueOnce(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  expect(await copyText(' ')).toBe(false);
  expect(await copyText('First')).toBe(false);
  expect(await copyText('Second')).toBe(true);
  expect(writeText.mock.calls).toEqual([['First'], ['Second']]);
});

it('handles a missing clipboard or an unavailable permission without a throw', async () => {
  vi.stubGlobal('navigator', {});
  expect(await copyText('Invitation')).toBe(false);
  vi.stubGlobal('navigator', { get clipboard() { throw new Error('Blocked'); } });
  expect(await copyText('Invitation')).toBe(false);
});
