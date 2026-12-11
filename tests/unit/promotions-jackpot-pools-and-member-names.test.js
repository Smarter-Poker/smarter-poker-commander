import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isLiveJackpot } from '../../pages/api/promotions/index.js';
import { memberNamesFor, withMemberName } from '../../pages/api/high-hands/index.js';

const read = (p) => readFileSync(resolve(__dirname, '../..', p), 'utf8');

describe('jackpot pools', () => {
  it('treats a null or active status as live and a closed one as not', () => {
    expect(isLiveJackpot({ status: null })).toBe(true);
    expect(isLiveJackpot({ status: 'Active' })).toBe(true);
    expect(isLiveJackpot({ status: 'closed' })).toBe(false);
    expect(isLiveJackpot(null)).toBe(false);
  });

  it('refuses a second live pool with the same name and filters closed pools from the list', () => {
    const api = read('pages/api/promotions/index.js');
    expect(api).toContain("code: 'JACKPOT_NAME_IN_USE'");
    expect(api).toMatch(/filter\(\(j\) => includeClosed \|\| isLiveJackpot\(j\)\)/);
    expect(api).toContain("'Jackpot Status Must Be Active Or Closed'");
  });

  it('gives staff a way to close a pool from the Promotions page', () => {
    const page = read('pages/commander/promotions.js');
    expect(page).toContain('handleCloseJackpot(jp)');
    expect(page).toContain("status: 'closed'");
  });
});

describe('high hand member names', () => {
  const supabaseWith = (rows, error = null) => {
    const q = { select: vi.fn(() => q), in: vi.fn(() => q), limit: vi.fn(async () => ({ data: rows, error })) };
    return { from: vi.fn(() => q), q };
  };

  it('looks up only rows that have a member id and no typed name', async () => {
    const sb = supabaseWith([{ id: 'p1', display_name: 'Riley North', username: 'riley' }]);
    const names = await memberNamesFor(sb, [
      { player_id: 'p1', player_name: null },
      { player_id: 'p2', player_name: 'Typed Name' },
      { player_id: null, player_name: null },
      null,
    ]);
    expect(sb.q.in).toHaveBeenCalledWith('id', ['p1']);
    expect(withMemberName({ player_id: 'p1', player_name: '' }, names).player_name).toBe('Riley North');
  });

  it('keeps a typed name, and does not query when nothing needs a name', async () => {
    const sb = supabaseWith([]);
    const names = await memberNamesFor(sb, [{ player_id: 'p2', player_name: 'Typed Name' }]);
    expect(sb.from).not.toHaveBeenCalled();
    const row = { player_id: 'p2', player_name: 'Typed Name' };
    expect(withMemberName(row, names)).toBe(row);
  });

  it('still returns the board when the lookup fails', async () => {
    const sb = supabaseWith(null, { message: 'boom' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const names = await memberNamesFor(sb, [{ player_id: 'p1', player_name: null }]);
    warn.mockRestore();
    expect(names.size).toBe(0);
    expect(withMemberName({ player_id: 'p1' }, names)).toEqual({ player_id: 'p1' });
  });
});
