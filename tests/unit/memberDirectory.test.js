import { describe, expect, it, vi } from 'vitest';
import { collectMemberExport, readMemberPage } from '../../src/lib/commander/memberDirectory';

const page = (ids, total) => ({ members: ids.map(id => ({ id })), total });

describe('member directory reads and exports', () => {
  it.each([null, {}, { success: true, data: [] }, { success: true, data: { members: [], total: -1 } },
    { success: true, data: page([null], 1) }])('rejects malformed successful responses', response => {
    expect(() => readMemberPage(response)).toThrow();
  });

  it('distinguishes a confirmed empty roster from a failed request', async () => {
    const empty = readMemberPage({ success: true, data: page([], 0) });
    expect(await collectMemberExport(async () => empty)).toEqual([]);
  });

  it('exports each matched row in server order across page boundaries', async () => {
    const fetchPage = vi.fn().mockResolvedValueOnce(page(['b','a'], 3)).mockResolvedValueOnce(page(['c'], 3));
    expect(await collectMemberExport(fetchPage, 2)).toEqual(page(['b','a','c'], 3).members);
    expect(fetchPage.mock.calls).toEqual([[1, 2], [2, 2]]);
  });

  it.each([page([], 3), page(['a'], 3), page(['c'], 4)])('rejects partial, repeated or shifted pages', async last => {
    const fetchPage = vi.fn().mockResolvedValueOnce(page(['a','b'], 3)).mockResolvedValueOnce(last);
    await expect(collectMemberExport(fetchPage, 2)).rejects.toThrow('Roster Changed');
  });
});
