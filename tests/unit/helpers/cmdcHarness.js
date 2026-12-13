/**
 * CMD-C (2026-12-10) additions to the handler harness, kept in their own file
 * so the shared helpers are not changed.
 *
 * - prelude(): the mocks every cmdc test needs are declared in the test file
 *   (vi.mock is hoisted); this file only holds plain helpers.
 * - raceOnRead(): makes the first read of one table behave as if another
 *   request saved in between: `mutate(rows)` runs right after that first read
 *   returns, so the handler under test is holding a stale copy.
 * - overrideHeader(): a second, PIN-verified staff session as the screens send
 *   it (X-Staff-Override).
 */
import { harness } from './w2cHarness';

export function raceOnRead(db, table, mutate) {
  const baseFrom = db.client.from;
  let fired = false;
  db.client.from = (name) => {
    const b = baseFrom(name);
    if (name !== table) return b;
    let isSelect = true;
    for (const op of ['insert', 'update', 'upsert', 'delete']) {
      const orig = b[op];
      b[op] = (...args) => { isSelect = false; return orig.apply(b, args); };
    }
    const baseMaybe = b.maybeSingle;
    b.maybeSingle = () => ({
      then(ok, bad) {
        return Promise.resolve(baseMaybe.call(b)).then((out) => {
          if (isSelect && !fired) {
            fired = true;
            mutate(db.tables[table]);
          }
          return out;
        }).then(ok, bad);
      },
    });
    return b;
  };
  return () => fired;
}

export async function overrideHeader(row) {
  const { signStaffSession } = await import('../../../src/lib/commander/auth');
  return { 'x-staff-override': JSON.stringify(signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role })) };
}

export { harness };
