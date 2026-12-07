import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

// QA wave 2 A12 (2026-12-07): when anyone left a list, the position trigger
// renumbered the rest by join time, undoing Move Up / Pass / reorder.
describe('recalculate_waitlist_positions keeps the desk order', () => {
  const sql = fs.readFileSync('supabase/migrations/20261207203700_waitlist_renumber_keeps_relative_order.sql', 'utf8');
  const body = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION'));
  it('ranks by current position first', () => {
    expect(body).toMatch(/ROW_NUMBER\(\) OVER \(ORDER BY position ASC NULLS LAST, created_at ASC, id ASC\)/);
    expect(body).not.toMatch(/OVER \(ORDER BY created_at\)/);
  });
  it('does not rewrite rows whose number is unchanged', () => {
    expect(body).toMatch(/w\.position IS DISTINCT FROM r\.new_position/);
  });
});
