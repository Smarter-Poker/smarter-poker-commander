import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import identify from '../../pages/api/members/identify';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));

const cashier = staffRow('cashier-12', 12, 'cashier');
const dealer = staffRow('dealer-12', 12, 'dealer');
const scanned = { first_name: 'Dana', last_name: 'Smith', id_number: 'DL.54321', id_state: 'IL', date_of_birth: '1990-06-23' };
const member = { ...scanned, id: 'm-dana', venue_id: 12, id_number: 'DL.54-321' };
const lookup = async (fields = scanned, role = cashier, venue = 12) =>
  call(identify, { method: 'POST', headers: await staffHeader(role), body: { ...fields, venue_id: venue } });

beforeEach(() => {
  const db = harness.reset({ commander_staff: [cashier, dealer], commander_members: [member] });
  // The shared memory fixture does not implement PostgREST's POSIX imatch.
  const from = db.client.from;
  db.client.from = table => {
    const q = from(table);
    q.filter = (column, operator, pattern) => {
      expect(operator).toBe('imatch');
      const regex = new RegExp(pattern.replaceAll('[[:space:]-]', '[\\s-]'), 'i');
      return q.in('id', db.tables[table].filter(row => regex.test(String(row[column]))).map(row => row.id));
    };
    return q;
  };
});

describe('desk ID lookup', () => {
  it('resolves a formatted document and changed surname beyond 50 same-surname records', async () => {
    for (let i = 0; i < 60; i++) harness.db.tables.commander_members.unshift({ ...member, id: String(i), id_number: 'noise' + i });
    const result = await lookup({ ...scanned, last_name: 'Jones' });
    expect(result.statusCode).toBe(200);
    expect(result.body.data.member.id).toBe(member.id);
    expect(result.body.data.member).not.toHaveProperty('id_number');
    expect(result.body.data.member).not.toHaveProperty('date_of_birth');
  });
  it('uses full name and DOB for an existing member with no document on file', async () => {
    harness.db.tables.commander_members[0] = { ...member, id_number: null };
    expect((await lookup()).body.data.member.id).toBe(member.id);
  });
  it('refuses duplicate identities, conflicting IDs and insufficient information for a namesake', async () => {
    harness.db.tables.commander_members.push({ ...member, id: 'duplicate' });
    const several = await lookup();
    expect(several.statusCode).toBe(409);
    // Staff choose from the records, which never carry the ID number or birth date.
    expect(several.body.data.candidates.map(row => row.id).sort()).toEqual(['duplicate', 'm-dana']);
    expect(JSON.stringify(several.body)).not.toMatch(/54.?321|1990-06-23|id_number|date_of_birth/);
    harness.db.tables.commander_members.pop();
    expect((await lookup({ ...scanned, id_number: 'DOTHER' })).statusCode).toBe(409);
    expect((await lookup({ first_name: 'Dana', last_name: 'Smith' })).statusCode).toBe(409);
  });
  it.each([{ id_state: null }, { date_of_birth: null }, { id_state: null, date_of_birth: null }])(
    'requires corroboration when the document matches but the full name conflicts', async missing => {
      harness.db.tables.commander_members[0] = { ...member, ...missing };
      expect((await lookup({ ...scanned, first_name: 'Other', last_name: 'Person' })).statusCode).toBe(409);
    }
  );
  it('keeps different issuers distinct and treats punctuation literally', async () => {
    const different = { ...scanned, last_name: 'New Person' };
    expect((await lookup({ ...different, id_state: 'TX' })).body.data.member).toBeNull();
    expect((await lookup({ ...different, id_number: 'DLx54321' })).body.data.member).toBeNull();
  });
  it('separates a confirmed absence from a failed read and enforces the venue/role boundary', async () => {
    expect((await lookup({ first_name: 'New', last_name: 'Person' })).body.data.member).toBeNull();
    expect((await lookup(scanned, cashier, 23)).statusCode).toBe(403);
    expect((await lookup(scanned, dealer)).statusCode).toBe(403);
    harness.db.failTables.commander_members = true;
    expect((await lookup()).statusCode).toBe(503);
  });
});
