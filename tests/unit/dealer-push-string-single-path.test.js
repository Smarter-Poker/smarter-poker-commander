/**
 * Dealer Rotation has one way to advance the dealer string (2026-12-11).
 *
 * The page-level Push String built its own plan from a locally reordered
 * table list and posted it to /dealers/rotations, while the panel's Advance
 * Entire String posted the server's slot order to /dealers/push-string. Both
 * minted their operation key in the same 'push' slot, and the panel's key
 * covered only the slots, not the interval it also sent. A retry could replay
 * or collide with a different push. Now the page calls the panel's handler,
 * and the key is minted over the exact request that is sent.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

let counter = 0;
beforeEach(() => {
  counter = 0;
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('crypto', { randomUUID: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}` });
});

const slots = [
  { table_id: 't1', table_number: 1, rotation_id: 'r1', dealer_id: 'd1', dealer_name: 'Ash' },
  { table_id: 't2', table_number: 2, rotation_id: 'r2', dealer_id: 'd2', dealer_name: 'Sam' },
];

describe('PushStringPanel advance request', () => {
  it('binds the operation key to the exact request it is sent with', async () => {
    const { buildAdvanceRequest } = await import('../../src/components/commander/dealers/PushStringPanel.jsx');
    const a = buildAdvanceRequest({ venueId: 42, intervalMinutes: 30, stringSlots: slots, incomingDealerId: 'd3' });
    expect(a).toEqual({
      action: 'advance', venue_id: 42, push_interval_minutes: 30,
      slots: [{ table_id: 't1', rotation_id: 'r1', dealer_id: 'd1' }, { table_id: 't2', rotation_id: 'r2', dealer_id: 'd2' }],
      incoming_dealer_id: 'd3', request_id: a.request_id,
    });
    // A retry of the same request replays the same key.
    expect(buildAdvanceRequest({ venueId: 42, intervalMinutes: 30, stringSlots: slots, incomingDealerId: 'd3' }).request_id)
      .toBe(a.request_id);
    // Any change to what is sent (here only the interval) gets a fresh key, so
    // the server never replays the receipt of a different request.
    const b = buildAdvanceRequest({ venueId: 42, intervalMinutes: 20, stringSlots: slots, incomingDealerId: 'd3' });
    expect(b.request_id).not.toBe(a.request_id);
    // And the stored key now belongs to the newest request, not to the first.
    const saved = JSON.parse(sessionStorage.getItem('cmd_floor_request:42:push'));
    expect(saved.key).toBe(b.request_id);
    expect(JSON.parse(saved.signature)).toMatchObject({ endpoint: '/api/commander/dealers/push-string', push_interval_minutes: 20 });
  });

  it('gives every blocked reason a way to fix it', async () => {
    const { advanceBlock } = await import('../../src/components/commander/dealers/PushStringPanel.jsx');
    const base = { loading: false, errorMsg: null, slotCount: 2, hasAnySeatedDealer: true, hasIncoming: true };
    expect(advanceBlock(base)).toBeNull();
    const noTables = advanceBlock({ ...base, slotCount: 0 });
    expect(noTables.actions.map((a) => a.href)).toEqual(['/commander/open-game', '/commander/tables']);
    const noDealer = advanceBlock({ ...base, hasAnySeatedDealer: false, hasIncoming: false });
    expect(noDealer.actions.map((a) => a.href)).toEqual(['/commander/dealers', '/commander/table-assignments']);
    const failed = advanceBlock({ ...base, errorMsg: 'Could Not Load Push String' });
    expect(failed.actions).toEqual([{ label: 'Refresh Push String', action: 'refresh' }]);
    for (const block of [noTables, noDealer, failed]) {
      expect(block.actions.length).toBeGreaterThan(0);
      for (const item of block.actions) expect(item.label).toMatch(/^([A-Z][A-Za-z]*)( [A-Z][A-Za-z]*)*$/);
    }
    expect(advanceBlock({ ...base, loading: true }).actions).toEqual([]);
  });
});

describe('Dealer Rotation page has a single advance path', () => {
  const page = read('pages/commander/dealer-rotation.js');

  it('never builds its own push plan or push key', () => {
    expect(page).not.toMatch(/floorOperationKey\(\s*venueId\s*,\s*'push'/);
    expect(page).not.toContain("'push_string'");
    expect(page).not.toContain('cmd_dealer_string_');
  });

  it('routes Push String through the panel handler and shows the panel reason inline', () => {
    expect(page).toMatch(/advanceRef=\{pushAdvanceRef\}/);
    expect(page).toMatch(/onAdvanceStateChange=\{handlePushAdvanceState\}/);
    expect(page).toMatch(/const handlePushString = \(\) => \{\s*if \(typeof pushAdvanceRef\.current === 'function'\) pushAdvanceRef\.current\(\);/);
    expect(page).toMatch(/pushAdvance\.block\.actions\.map/);
  });

  it('lands the operator on the table from Needs Attention', () => {
    expect(page).toMatch(/focusTableId=\{focusedTable \? focusedTable\.id : null\}/);
    const panel = read('src/components/commander/dealers/PushStringPanel.jsx');
    expect(panel).toMatch(/aria-current=\{isFocusedSlot \? 'location' : undefined\}/);
    expect(panel).toMatch(/scrollIntoView\(/);
    expect(panel).toMatch(/outline-\[#1054AE\]/);
  });

  it('keeps every push control at least 44px tall', () => {
    const panel = read('src/components/commander/dealers/PushStringPanel.jsx');
    expect(panel).toMatch(/aria-label="Refresh Push String"\s+className="inline-flex h-11 w-11 /);
    expect(panel).toMatch(/onClick=\{handleAdvanceClick\}\s+disabled=\{!canAdvance\}\s+className="inline-flex min-h-\[44px\]/);
    expect(panel).toMatch(/className="min-h-\[44px\] rounded-lg bg-\[#1054AE\][^"]*"\s*>\s*Advance Now/);
    expect(page).not.toMatch(/height: 40,/);
  });
});
