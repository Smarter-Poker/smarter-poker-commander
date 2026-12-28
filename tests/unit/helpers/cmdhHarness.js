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
  db.rpcHandlers.hg_apply_group_patch = (a) => {
    const rows = db.tables.commander_home_groups || [];
    const cur = rows.find((r) => String(r.id) === String(a.p_group) && String(r.owner_id) === String(a.p_owner));
    if (!cur) return { data: null, error: null };
    if ((cur.updated_at ?? null) !== (a.p_expected_updated_at ?? null)) return { data: null, error: null };
    const patch = { ...(a.p_updates || {}) };
    delete patch.id;
    delete patch.owner_id;
    delete patch.created_at;
    delete patch.is_active;
    Object.assign(cur, patch);
    db.writes.push({ table: 'commander_home_groups', op: 'rpc:hg_apply_group_patch', actor: a.p_actor, payload: patch });
    return { data: { ...cur }, error: null };
  };
  return db;
}

export { harness };
