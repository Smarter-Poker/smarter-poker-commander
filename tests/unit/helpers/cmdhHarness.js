/**
 * CMD-H (2026-12-10) handler-test helpers.
 *
 * `routePath(rel)` resolves a route from the working tree or, with CMDH_PRE
 * set to a copy of the tree as it stood before this lane
 * (`git archive <base> pages src vendor package.json`), from that copy: that
 * is how each cmdh test was shown to fail on the old route.
 *
 * The database is the CMD-G one (real ilike, named-column selects) plus a
 * user table for bearer tokens.
 */
import { resetCmdg } from './cmdgHarness';
import { harness } from './w2cHarness';

export function routePath(rel) {
  const base = process.env.CMDH_PRE;
  return base ? `${base}/${rel}` : `../../${rel}`;
}

export function resetCmdh(seed = {}, users = {}) {
  const db = resetCmdg(seed);
  Object.assign(db.users, users);
  return db;
}

export { harness };
