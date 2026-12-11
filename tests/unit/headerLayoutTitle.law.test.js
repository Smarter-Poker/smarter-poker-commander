import { describe, it, expect } from 'vitest';
import { cleanLayoutTitle } from '../../src/components/commander/shared/pageHeaders';

// The masthead shows the page name, never the browser-tab suffix. On
// 2026-12-11 the Tournament Templates masthead read "Tournament Templates |
// Club JAQK" because only a "| Commander" suffix was removed.
describe('cleanLayoutTitle', () => {
  it('drops a venue suffix', () => {
    expect(cleanLayoutTitle('Tournament Templates | Club JAQK')).toBe('Tournament Templates');
  });
  it('drops the Commander suffix and prefix', () => {
    expect(cleanLayoutTitle('Free Rolls | Commander')).toBe('Free Rolls');
    expect(cleanLayoutTitle('Leagues | Club Commander')).toBe('Leagues');
    expect(cleanLayoutTitle('Commander - Leagues')).toBe('Leagues');
  });
  it('keeps a plain title and ignores non-strings', () => {
    expect(cleanLayoutTitle('Jane Doe')).toBe('Jane Doe');
    expect(cleanLayoutTitle(undefined)).toBe('');
  });
});
