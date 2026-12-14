import { describe, it, expect } from 'vitest';
import { isReplayedTournamentCharge } from '../../src/lib/commander/tournamentChargeReplay';

const T = 'aaaaaaaa-0000-4000-8000-000000000001';
const ENTRY = 'eeeeeeee-0000-4000-8000-000000000001';
const OTHER = 'eeeeeeee-0000-4000-8000-000000000002';

function client(row, { error = null } = {}) {
  const b = {
    select() { return b; }, eq() { return b; }, limit() { return b; },
    maybeSingle() { return { then: (ok) => Promise.resolve({ data: row, error }).then(ok) }; },
  };
  return { from: () => b };
}
const row = (over = {}) => ({ id: 1, amount: 100, voided_at: null, notes: `Tournament Rebuy: Pat (ID: ${ENTRY})`, ...over });
const ask = (r, over = {}, opts) => isReplayedTournamentCharge(client(r, opts), { tournamentId: T, entryId: ENTRY, kind: 'rebuy', idempotencyKey: 'k1', ...over });

describe('a resubmitted rebuy/add-on key skips the pre-checks only for the same paid charge', () => {
  it('recognises the paid rebuy this player already made', async () => {
    expect(await ask(row())).toBe(true);
  });
  it('recognises a paid add-on by its own note', async () => {
    expect(await ask(row({ notes: `Tournament Add-on: Pat (ID: ${ENTRY})`, amount: 50 }), { kind: 'addon' })).toBe(true);
  });
  it('a free (0) rebuy proves nothing', async () => {
    expect(await ask(row({ amount: 0 }))).toBe(false);
  });
  it("another player's key never unlocks this player's checks", async () => {
    expect(await ask(row({ notes: `Tournament Rebuy: Sam (ID: ${OTHER})` }))).toBe(false);
  });
  it('a voided charge, a different kind, no row, a read error or no key all fall back to the normal checks', async () => {
    expect(await ask(row({ voided_at: '2026-12-14T00:00:00Z' }))).toBe(false);
    expect(await ask(row(), { kind: 'addon' })).toBe(false);
    expect(await ask(null)).toBe(false);
    expect(await ask(row(), {}, { error: { message: 'down' } })).toBe(false);
    expect(await ask(row(), { idempotencyKey: '' })).toBe(false);
    expect(await ask(row(), { entryId: '' })).toBe(false);
  });
});
