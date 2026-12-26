/**
 * Staff & Dealer QR Recognition Tests (2026-12-14)
 *
 * Verifies that employees who are also registered players (with a different
 * player club number / member_type = 'player') are recognized when scanning
 * their player card or staff badge on table tablets, dealer push-in, and
 * time clock — while pure non-staff players and cross-venue staff remain blocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  resolveActiveStaffForMember,
  resolveStaffByQrScan,
  matchActiveDealerRow,
  normalizePhoneDigits,
} from '../../src/lib/commander/staffQrResolver.js';

function createMockSupabase(tables = {}) {
  const inserted = [];
  const makeQuery = (tableName) => {
    const rows = Array.isArray(tables[tableName]) ? tables[tableName] : [];
    const filters = [];
    let limitCount = null;
    const api = {
      select: () => api,
      eq: (col, val) => {
        filters.push((r) => String(r?.[col] ?? '') === String(val ?? ''));
        return api;
      },
      ilike: (col, val) => {
        const needle = String(val ?? '').replace(/\\([%_\\])/g, '$1').toLowerCase();
        filters.push((r) => String(r?.[col] ?? '').toLowerCase() === needle);
        return api;
      },
      in: (col, vals) => {
        const set = new Set((vals || []).map(String));
        filters.push((r) => set.has(String(r?.[col] ?? '')));
        return api;
      },
      not: (col, op, val) => {
        if (op === 'is' && val === null) {
          filters.push((r) => r?.[col] !== null && r?.[col] !== undefined);
        }
        return api;
      },
      is: (col, val) => {
        filters.push((r) => (val === null ? r?.[col] == null : r?.[col] === val));
        return api;
      },
      limit: (n) => {
        limitCount = n;
        return api;
      },
      insert: (payload) => {
        const row = { id: `created-${tableName}-${inserted.length + 1}`, ...payload };
        inserted.push({ table: tableName, row });
        if (Array.isArray(tables[tableName])) tables[tableName].push(row);
        return {
          select: () => ({
            maybeSingle: async () => ({ data: row, error: null }),
            single: async () => ({ data: row, error: null }),
          }),
          then: (resolve) => Promise.resolve({ data: [row], error: null }).then(resolve),
        };
      },
      update: () => api,
      maybeSingle: async () => {
        const matched = rows.filter((r) => filters.every((fn) => fn(r)));
        return { data: matched[0] || null, error: null };
      },
      then: (resolve, reject) => {
        const matched = rows.filter((r) => filters.every((fn) => fn(r)));
        const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
        return Promise.resolve({ data: sliced, error: null }).then(resolve, reject);
      },
    };
    return api;
  };
  return { from: (t) => makeQuery(t), _inserted: inserted };
}

describe('staffQrResolver — Dual Player/Employee Recognition & Strict Venue Isolation', () => {
  it('recognizes an employee scanning their player card (different club number) via shared user_id', async () => {
    const sb = createMockSupabase({
      commander_staff: [
        {
          id: 'staff-1',
          venue_id: 1996,
          user_id: 'user-alex',
          member_id: 'emp-member-99', // different club member row from player card!
          display_name: 'Alex Dealer',
          role: 'dealer',
          is_active: true,
          qr_code: 'STAFF-1996-aaaa1111',
          email: 'alex@club.com',
          phone: '555-111-2222',
        },
      ],
      commander_members: [
        {
          id: 'player-member-7',
          venue_id: 1996,
          user_id: 'user-alex',
          member_number: 'JAQK-00007',
          qr_code: 'CMD-1996-player77',
          first_name: 'Alex',
          last_name: 'Dealer',
          member_type: 'player',
          membership_status: 'active',
          email: 'alex@club.com',
          phone: '555-111-2222',
        },
      ],
    });

    const result = await resolveStaffByQrScan(sb, {
      venueId: 1996,
      rawInput: 'CMD-1996-player77',
    });

    expect(result.ok).toBe(true);
    expect(result.staff?.id).toBe('staff-1');
    expect(result.staff?.role).toBe('dealer');
    expect(result.matchSource).toBe('user_id');
    expect(result.member?.member_number).toBe('JAQK-00007');
  });

  it('recognizes an employee scanning their player card via email when user_id and member_id are unlinked', async () => {
    const sb = createMockSupabase({
      commander_staff: [
        {
          id: 'staff-2',
          venue_id: 1996,
          user_id: null,
          member_id: 'emp-member-88',
          display_name: 'Sam Dualrate',
          role: 'dualrate',
          is_active: true,
          qr_code: 'STAFF-1996-bbbb2222',
          email: 'Sam@Club.com',
          phone: null,
        },
      ],
      commander_members: [
        {
          id: 'player-member-12',
          venue_id: 1996,
          user_id: null,
          member_number: 'JAQK-00012',
          qr_code: 'CMD-1996-sam12',
          first_name: 'Sam',
          last_name: 'Dualrate',
          member_type: 'player',
          membership_status: 'active',
          email: 'sam@club.com',
          phone: null,
        },
      ],
    });

    const result = await resolveStaffByQrScan(sb, {
      venueId: 1996,
      rawInput: 'CMD-1996-sam12',
    });

    expect(result.ok).toBe(true);
    expect(result.staff?.id).toBe('staff-2');
    expect(result.matchSource).toBe('email');
  });

  it('recognizes an employee scanning their player card via normalized phone digits', async () => {
    expect(normalizePhoneDigits('+1 (312) 555-9876')).toBe('3125559876');
    const sb = createMockSupabase({
      commander_staff: [
        {
          id: 'staff-3',
          venue_id: 1996,
          user_id: null,
          member_id: null,
          display_name: 'Jordan Floor',
          role: 'floor',
          is_active: true,
          qr_code: 'STAFF-1996-cccc3333',
          email: null,
          phone: '(312) 555-9876',
        },
      ],
      commander_members: [
        {
          id: 'player-member-33',
          venue_id: 1996,
          user_id: null,
          member_number: 'JAQK-00033',
          qr_code: 'CMD-1996-jordan33',
          first_name: 'Jordan',
          last_name: 'Floor',
          member_type: 'player',
          membership_status: 'active',
          email: null,
          phone: '+13125559876',
        },
      ],
    });

    const result = await resolveStaffByQrScan(sb, {
      venueId: 1996,
      rawInput: 'JAQK-00033',
      allowMemberNumber: true,
    });

    expect(result.ok).toBe(true);
    expect(result.staff?.id).toBe('staff-3');
    expect(result.matchSource).toBe('phone');
  });

  it('still rejects a pure player card with 403 NOT_STAFF_MEMBER when not in commander_staff at this venue', async () => {
    const sb = createMockSupabase({
      commander_staff: [
        // Same user_id is staff at ANOTHER venue (2000), NOT 1996!
        {
          id: 'staff-other-venue',
          venue_id: 2000,
          user_id: 'user-pat',
          member_id: null,
          display_name: 'Pat OtherClub',
          role: 'dealer',
          is_active: true,
          qr_code: 'STAFF-2000-dddd4444',
          email: 'pat@example.com',
          phone: '5559990000',
        },
      ],
      commander_members: [
        {
          id: 'player-pat',
          venue_id: 1996,
          user_id: 'user-pat',
          member_number: 'JAQK-00050',
          qr_code: 'CMD-1996-pat50',
          first_name: 'Pat',
          last_name: 'OtherClub',
          member_type: 'player',
          membership_status: 'active',
          email: 'pat@example.com',
          phone: '5559990000',
        },
      ],
    });

    const result = await resolveStaffByQrScan(sb, {
      venueId: 1996,
      rawInput: 'CMD-1996-pat50',
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(403);
    expect(result.code).toBe('NOT_STAFF_MEMBER');
  });

  it('matches active commander_dealers by id, user_id, employee_id, or name', () => {
    const dealers = [
      { id: 'dlr-1', user_id: 'u-1', name: 'Alex Dealer', employee_id: 'staff-1' },
      { id: 'dlr-2', user_id: null, name: 'Maria Elena Garcia', employee_id: 'JAQK-00020' },
    ];
    expect(matchActiveDealerRow(dealers, { staff: { id: 'staff-1' } })?.id).toBe('dlr-1');
    expect(matchActiveDealerRow(dealers, { member: { user_id: 'u-1' } })?.id).toBe('dlr-1');
    expect(matchActiveDealerRow(dealers, { member: { member_number: 'jaqk-00020' } })?.id).toBe('dlr-2');
    expect(
      matchActiveDealerRow(dealers, { member: { first_name: 'Maria', last_name: 'Garcia' } })?.id
    ).toBe('dlr-2');
  });
});
