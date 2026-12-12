/**
 * The Tables page's table writes load on the first tap (2026-12-11).
 *
 * /commander/tables sat at 208.4 kB of a 208.4 kB first-load limit. The four
 * table writes (status, delete, add, purpose) moved to
 * src/lib/commander/tableActions.js, imported when a button is tapped. These
 * cases pin that the page no longer carries them statically and that each
 * write still sends the same request and gives the same toast and refresh.
 * The size itself is proven by scripts/check-first-load-budget.mjs in CI.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const PAGE = readFileSync(join(__dirname, '../../pages/commander/tables.js'), 'utf8');

function ctx(over = {}) {
  const calls = { toasts: [], fetches: [], broadcasts: [], loading: [] };
  const response = over.response || { ok: true, json: async () => ({ success: true, data: { created: 3 } }) };
  return {
    calls,
    ctx: {
      selectedTable: { id: 't1', table_number: 7 },
      venueId: 'v1',
      commanderFetch: vi.fn(async (url, init) => { calls.fetches.push([url, init]); return response; }),
      requestConfirm: vi.fn(async (_msg, onConfirm) => { await onConfirm(); }),
      fetchTables: vi.fn(async () => {}),
      broadcastChange: (k) => calls.broadcasts.push(k),
      setToast: (t) => calls.toasts.push(t),
      setActionLoading: (v) => calls.loading.push(v),
      setSelectedTableId: vi.fn(),
      setShowAddModal: vi.fn(),
      ...over.ctx,
    },
  };
}

describe('Tables page table writes load on tap', () => {
  it('the page imports the writes lazily, not statically', () => {
    expect(PAGE).toContain("import('../../src/lib/commander/tableActions')");
    expect(PAGE).not.toMatch(/^import .*tableActions/m);
    expect(PAGE).not.toContain("method: 'DELETE'");
    expect(PAGE).not.toContain('function extractApiError');
  });

  it('set status sends the same PATCH and clears the game for available', async () => {
    const { setTableStatus } = await import('../../src/lib/commander/tableActions');
    const { ctx: c, calls } = ctx();
    await setTableStatus(c, 'available');
    expect(calls.fetches[0][0]).toBe('/api/commander/tables/t1');
    expect(JSON.parse(calls.fetches[0][1].body)).toEqual({ status: 'available', game_type: null, stakes: null });
    expect(calls.toasts.at(-1)).toEqual({ type: 'success', text: 'Table 7 Updated' });
    expect(calls.broadcasts).toEqual(['tables']);
    expect(calls.loading).toEqual([true, false]);
  });

  it('delete asks first, then deletes and clears the selection', async () => {
    const { deleteTable } = await import('../../src/lib/commander/tableActions');
    const { ctx: c, calls } = ctx();
    await deleteTable(c);
    await c.requestConfirm.mock.results[0].value;
    expect(c.requestConfirm.mock.calls[0][0]).toBe('Delete Table 7? This Cannot Be Undone.');
    expect(c.requestConfirm.mock.calls[0][2]).toEqual({ confirmLabel: 'Delete Table', variant: 'danger' });
    expect(calls.fetches[0]).toEqual(['/api/commander/tables/t1', { method: 'DELETE' }]);
    expect(c.setSelectedTableId).toHaveBeenCalledWith(null);
  });

  it('add tables posts the batch with the venue and reports the count', async () => {
    const { addTables } = await import('../../src/lib/commander/tableActions');
    const { ctx: c, calls } = ctx();
    const ok = await addTables(c, [{ table_number: 1 }, { table_number: 2 }, { table_number: 3 }]);
    expect(ok).toBe(true);
    expect(JSON.parse(calls.fetches[0][1].body)).toEqual({ venue_id: 'v1', tables: [{ table_number: 1 }, { table_number: 2 }, { table_number: 3 }] });
    expect(calls.toasts.at(-1)).toEqual({ type: 'success', text: 'Added 3 Tables' });
    expect(c.setShowAddModal).toHaveBeenCalledWith(false);
  });

  it('a refused write shows the server reason and does not refresh', async () => {
    const { setTablePurpose } = await import('../../src/lib/commander/tableActions');
    const { ctx: c, calls } = ctx({ response: { ok: false, json: async () => ({ error: { message: 'Table Is Busy' } }) } });
    await setTablePurpose(c, 'tournament');
    expect(JSON.parse(calls.fetches[0][1].body)).toEqual({ table_purpose: 'tournament', mode: 'tournament' });
    expect(calls.toasts.at(-1)).toEqual({ type: 'error', text: 'Table Is Busy' });
    expect(c.fetchTables).not.toHaveBeenCalled();
  });
});
