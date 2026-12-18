/**
 * Duplicate member finder (2026-12-18): the pure grouping rules in
 * src/lib/commander/memberDuplicates.js and the manager-only, venue-scoped,
 * read-only route pages/api/members/duplicates.js.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const {
  normalizeNamePart, normalizeIdNumber, withinOneEdit, namesSimilar, findDuplicateGroups, pageGroups,
  duplicateMemberView, MAX_DOB_BUCKET,
} = await import('../../src/lib/commander/memberDuplicates.js');
const { default: duplicates, MAX_SCAN, SCAN_PAGE } = await import('../../pages/api/members/duplicates.js');

const m = (id, extra = {}) => ({
  id, first_name: 'Pat', last_name: 'Doe', date_of_birth: null, id_number: null, id_state: null,
  created_at: `2026-01-${String(10 + (id.charCodeAt(0) % 20)).padStart(2, '0')}T00:00:00Z`, ...extra,
});

describe('normalisation', () => {
  it('ignores case, accents, spacing and punctuation in names', () => {
    expect(normalizeNamePart('  José-María ')).toBe('josemaria');
    expect(normalizeNamePart("O'Brien")).toBe('obrien');
  });
  it('keeps only letters and digits of an ID number and drops short ones', () => {
    expect(normalizeIdNumber('d12-345 678')).toBe('D12345678');
    expect(normalizeIdNumber('12 3')).toBe('');
  });
  it('one edit: replace, insert, delete, neighbour swap; never two', () => {
    expect(withinOneEdit('johnson', 'jonson')).toBe(true);
    expect(withinOneEdit('smith', 'smyth')).toBe(true);
    expect(withinOneEdit('smith', 'msith')).toBe(true);
    expect(withinOneEdit('smith', 'smiths')).toBe(true);
    expect(withinOneEdit('smith', 'smythe')).toBe(false);
    expect(withinOneEdit('', 'a')).toBe(false);
  });
  it('similar names: one character, or first and last swapped', () => {
    expect(namesSimilar({ first_name: 'Ana', last_name: 'García' }, { first_name: 'ana', last_name: 'garcia' })).toBe(true);
    expect(namesSimilar({ first_name: 'Ana', last_name: 'Garcia' }, { first_name: 'Garcia', last_name: 'Ana' })).toBe(true);
    expect(namesSimilar({ first_name: 'Ana', last_name: 'Garcia' }, { first_name: 'Anna', last_name: 'Garcia' })).toBe(true);
    expect(namesSimilar({ first_name: 'Ana', last_name: 'Garcia' }, { first_name: 'Bob', last_name: 'Garcia' })).toBe(false);
  });
});

describe('findDuplicateGroups', () => {
  it('groups the same ID number when states agree or one is missing, not when states differ', () => {
    const { groups } = findDuplicateGroups([
      m('a', { id_number: 'D123-4567', id_state: 'TX', first_name: 'Al' }),
      m('b', { id_number: 'd1234567', id_state: null, first_name: 'Bo' }),
      m('c', { id_number: 'D1234567', id_state: 'CA', first_name: 'Cy' }),
    ]);
    // a~b (TX vs missing) and b~c (missing vs CA) join transitively; a and c alone would not.
    expect(groups).toHaveLength(1);
    expect(groups[0].member_ids.sort()).toEqual(['a', 'b', 'c']);
    expect(groups[0].reasons).toEqual(['same_id_number']);
    const { groups: apart } = findDuplicateGroups([
      m('a', { id_number: 'D1234567', id_state: 'TX' }),
      m('c', { id_number: 'D1234567', id_state: 'CA' }),
    ]);
    expect(apart).toEqual([]);
  });

  it('groups the same date of birth with a similar name, never a different name', () => {
    const { groups } = findDuplicateGroups([
      m('a', { first_name: 'Jon', last_name: 'Smith', date_of_birth: '1980-02-03' }),
      m('b', { first_name: 'John', last_name: 'Smith', date_of_birth: '1980-02-03' }),
      m('c', { first_name: 'Smith', last_name: 'Jon', date_of_birth: '1980-02-03' }),
      m('d', { first_name: 'Mary', last_name: 'Smith', date_of_birth: '1980-02-03' }),
      m('e', { first_name: 'Jon', last_name: 'Smith', date_of_birth: '1981-02-03' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].member_ids.sort()).toEqual(['a', 'b', 'c']);
    expect(groups[0].reasons).toEqual(['same_dob_similar_name']);
  });

  it('leaves lawfully erased records out and lists the oldest record first', () => {
    const { groups } = findDuplicateGroups([
      m('x', { id_number: 'ABCD1234', created_at: '2026-03-01T00:00:00Z' }),
      m('y', { id_number: 'ABCD1234', created_at: '2025-03-01T00:00:00Z' }),
      m('z', { id_number: 'ABCD1234', notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-01-01]' }),
    ]);
    expect(groups).toEqual([{ key: 'y:x', member_ids: ['y', 'x'], reasons: ['same_id_number'] }]);
  });

  it('skips a placeholder date of birth shared by too many records instead of comparing them all', () => {
    const many = Array.from({ length: MAX_DOB_BUCKET + 1 }, (_, i) => m(`p${i}`, { date_of_birth: '1900-01-01' }));
    const res = findDuplicateGroups(many);
    expect(res.groups).toEqual([]);
    expect(res.skipped_dob_buckets).toBe(1);
  });

  it('pages groups and says when more remain', () => {
    const groups = Array.from({ length: 5 }, (_, i) => ({ key: String(i), member_ids: ['a', 'b'], reasons: [] }));
    expect(pageGroups(groups, { limit: 2, offset: 0 })).toMatchObject({ total: 5, truncated: true, limit: 2, offset: 0 });
    expect(pageGroups(groups, { limit: 2, offset: 4 })).toMatchObject({ total: 5, truncated: false });
    expect(pageGroups(groups, { limit: 999 }).limit).toBe(100);
  });

  it('never shows a raw ID number, and shows no ID fields to a role below the desk', () => {
    const row = { id: 'a', first_name: 'A', last_name: 'B', id_number: 'D1234567', id_state: 'TX', date_of_birth: '1980-01-01', user_id: 'u1' };
    const mgr = duplicateMemberView({ role: 'manager' }, row);
    expect(JSON.stringify(mgr)).not.toContain('D1234567');
    expect(mgr).toMatchObject({ id_number_masked: '••••4567', id_state: 'TX', date_of_birth: '1980-01-01', linked: true });
    const dealer = duplicateMemberView({ role: 'dealer' }, row);
    expect(dealer.id_number_masked).toBeUndefined();
    expect(dealer.date_of_birth).toBeUndefined();
  });
});

describe('GET /api/members/duplicates', () => {
  const VENUE = 41;
  const MANAGER = staffRow('mgr-1', VENUE, 'manager');
  const CASHIER = staffRow('cash-1', VENUE, 'cashier');
  const OTHER_MANAGER = staffRow('mgr-2', 42, 'manager');

  beforeEach(() => {
    harness.reset({
      commander_staff: [MANAGER, CASHIER, OTHER_MANAGER],
      commander_members: [
        { venue_id: VENUE, ...m('11111111-1111-4111-8111-111111111111', { id_number: 'X9999999', first_name: 'Ann', created_at: '2025-01-01' }) },
        { venue_id: VENUE, ...m('22222222-2222-4222-8222-222222222222', { id_number: 'x-9999999', first_name: 'Anne', created_at: '2026-01-01' }) },
        { venue_id: 42, ...m('33333333-3333-4333-8333-333333333333', { id_number: 'X9999999' }) },
      ],
    });
  });

  it('returns this venue’s groups to a manager, masked, with paging fields', async () => {
    const res = await call(duplicates, { query: { venue_id: String(VENUE) }, headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    const d = res.body.data;
    expect(d.total).toBe(1);
    expect(d.truncated).toBe(false);
    expect(d.scan_truncated).toBe(false);
    expect(d.groups[0].members.map((x) => x.id)).toEqual([
      '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
    ]);
    expect(d.groups[0].reason_labels).toEqual(['Same ID Number']);
    expect(JSON.stringify(d)).not.toContain('9999999"');
    expect(harness.db.writes).toEqual([]);
  });

  it('refuses a cashier and another venue’s manager', async () => {
    const cashier = await call(duplicates, { query: { venue_id: String(VENUE) }, headers: await staffHeader(CASHIER) });
    expect(cashier.statusCode).toBe(403);
    const other = await call(duplicates, { query: { venue_id: String(VENUE) }, headers: await staffHeader(OTHER_MANAGER) });
    expect(other.statusCode).toBe(403);
  });

  it('says 503 when the roster cannot be read, never an empty list', async () => {
    harness.db.failTables.commander_members = true;
    // The staff guard reads commander_staff, not commander_members, so the guard still passes.
    const res = await call(duplicates, { query: { venue_id: String(VENUE) }, headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('DUPLICATE_SCAN_UNAVAILABLE');
  });

  it('reads in pages and caps the scan', () => {
    expect(MAX_SCAN % SCAN_PAGE).toBe(0);
    expect(MAX_SCAN).toBeGreaterThanOrEqual(SCAN_PAGE);
  });
});
