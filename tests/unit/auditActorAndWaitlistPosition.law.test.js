/**
 * LAW: an audit row names its actor in the column that can hold it, and a
 * waitlist position comes from the list itself.
 *
 * 2026-12-07. An export by a PIN staff member wrote the staff id into
 * commander_audit_logs.user_id (a profile) and the row was refused unseen.
 * Every waitlist join also called get_next_waitlist_position, a stub that
 * returns 1 and takes a uuid venue, with an integer venue: 55 refusals in a day
 * for an answer the route already computed beside it.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel, out);
    else if (e.name.endsWith('.js')) out.push(rel);
  }
  return out;
};
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('audit actor and waitlist position', () => {
  it('no logAction or logAudit call falls back to a staff id for userId', () => {
    const bad = [];
    for (const f of walk('pages/api')) {
      for (const m of read(f).matchAll(/log(?:Action|Audit)\([\s\S]{0,900}?\buserId:\s*([^\n]+?),?\n/g)) {
        if (/\bstaff\??\.id\b/.test(m[1])) bad.push(`${f}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('log_audit_event files each id in the column whose table holds it and never drops the row', () => {
    const sql = read('supabase/migrations/20261207_commander_audit_actor_is_never_a_lost_row.sql');
    expect(sql).toContain("'d9a6215c312a80fde47201c3ad0ea4ec'");
    expect(sql).toContain('p_venue_id, v_user, v_staff,');
    expect(sql).toContain("jsonb_build_object('unresolved_actor_id', v_actor)");
  });

  it('nothing calls the waitlist position stub', () => {
    const callers = [...walk('pages'), ...walk('src')].filter((f) => read(f).includes('get_next_waitlist_position'));
    expect(callers).toEqual([]);
  });
});
