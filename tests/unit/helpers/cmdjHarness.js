/**
 * CMD-J (2026-12-10) handler-test helpers.
 *
 * `routePath(rel)` resolves a route from the working tree or, with CMDJ_PRE
 * set to a copy of the tree as it stood before this lane
 * (`git archive <base> pages src vendor package.json`), from that copy: that
 * is how each cmdj test was shown to fail on the old route.
 *
 * `resetCmdj(seed, unique)` is the CMD-I database plus `.range(from, to)`
 * (PostgREST's offset window) on every builder.
 */
import { resetCmdi } from './cmdiHarness';
import { harness } from './w2cHarness';

export function routePath(rel) {
  const base = process.env.CMDJ_PRE;
  return base ? `${base}/${rel}` : `../../${rel}`;
}

export function resetCmdj(seed = {}, unique = {}) {
  const db = resetCmdi(seed, unique);
  db.ranges = [];
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    let window = null;
    b.range = (lo, hi) => {
      window = [lo, hi];
      db.ranges.push({ table: name, from: lo, to: hi });
      return b;
    };
    const baseThen = b.then;
    b.then = (ok, bad) => baseThen.call(b, (res) => ok(window && res && Array.isArray(res.data)
      ? { ...res, data: res.data.slice(window[0], window[1] + 1) }
      : res), bad);
    return b;
  };
  return db;
}

export { harness };
