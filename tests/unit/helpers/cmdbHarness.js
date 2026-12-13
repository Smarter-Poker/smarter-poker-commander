/**
 * CMD-B (2026-12-10) additions to the wave-2 handler harness: the builder
 * calls the tournament, squad and jackpot routes use that the in-memory
 * database does not have (like, not, lte, head counts). Each is a real filter
 * over the seeded rows, expressed through the base builder's `in` filter so
 * the shared helper file is not changed.
 */
import { harness } from './w2cHarness';

const predicate = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
const isNullish = (s) => s === 'null' || s === 'undefined';

export function resetWithExtras(seed = {}) {
  const db = harness.reset(seed);
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const baseSelect = b.select;
    let headCount = false;
    b.select = (cols, opts) => { headCount = Boolean(opts && opts.head); return baseSelect.call(b, cols, opts); };
    b.like = (col, pattern) => {
      const prefix = String(pattern).replace(/%$/, '');
      return b.in(col, predicate((cell) => cell.startsWith(prefix)));
    };
    b.not = (col, op, value) => {
      if (op === 'is' && value === null) return b.in(col, predicate((cell) => !isNullish(cell)));
      if (op === 'eq') return b.in(col, predicate((cell) => cell !== String(value)));
      if (op === 'in') {
        const items = String(value).replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''));
        return b.in(col, predicate((cell) => !items.includes(cell)));
      }
      throw new Error(`cmdbHarness: not(${op}) is not emulated`);
    };
    b.lte = (col, value) => b.in(col, predicate((cell) => !isNullish(cell) && cell <= String(value)));
    const baseThen = b.then;
    b.then = (ok, bad) => baseThen.call(b, (res) => ok(headCount && !res.error ? { data: null, error: null, count: res.count } : res), bad);
    return b;
  };
  return db;
}
