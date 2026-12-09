import { describe, expect, it } from 'vitest';
import { scopedVenueName, venueKey } from '../../src/lib/commander/venueDisplayName';

describe('active venue display name', () => {
  it('accepts the current venue profile with numeric or serialized IDs', () => {
    expect(scopedVenueName(22, { id: '22', name: '  River Charity Poker  ' })).toBe('River Charity Poker');
    expect(scopedVenueName('22', { id: 22, name: 'River Charity Poker' })).toBe('River Charity Poker');
  });

  it('rejects the previous club cache even when its name is present', () => {
    expect(scopedVenueName(22, { id: 11, name: 'Previous Club' })).toBe('');
    expect(scopedVenueName(22, { name: 'Unscoped Club' })).toBe('');
  });

  it('does not substitute a name for an unassigned venue', () => {
    for (const id of [undefined, null, '', ' ', NaN, Infinity, {}, []]) {
      expect(venueKey(id)).toBe('');
      expect(scopedVenueName(id, { name: 'Unassigned Club' })).toBe('');
    }
  });

  it('preserves the complete actual name, including punctuation and Unicode', () => {
    const name = 'Amélie & 李’s <Home Game> — Community Poker Charity and Casino';
    expect(scopedVenueName(22, { id: 22, name })).toBe(name);
  });

  it('uses only the real profile name, not a legacy top-level alias', () => {
    expect(scopedVenueName(22, { id: 22, venue_name: 'Wrong Field' })).toBe('');
  });

  it('treats missing, blank and malformed names as unresolved', () => {
    for (const name of [undefined, null, '', '  ', 123, {}, ['Some Club']]) {
      expect(scopedVenueName(22, { id: 22, name })).toBe('');
    }
    expect(scopedVenueName(22, null)).toBe('');
  });
});
