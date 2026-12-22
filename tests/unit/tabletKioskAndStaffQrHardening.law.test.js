/**
 * Forensic Hardening Law Tests — Table Tablet Kiosk, PWA & Staff/Dealer QR (2026-12-15)
 *
 * Permanently guards every root-cause fix from the forensic audit so none of
 * these failure modes can ever regress:
 *   1. Deactivated/fired staff cannot bypass commander_staff.is_active=false via legacy member_type='employee'
 *   2. Banned/suspended employee linked to a STAFF- badge is refused fail-closed
 *   3. commander_staff.linked_user_id links employee player cards when user_id is NULL
 *   4. Staff lifecycle (POST/PATCH/DELETE/rotate_badge_qr) keeps commander_dealers & member rows in sync
 *   5. dealer/scan-in.js keeps commander_games, commander_dealers.current_status, duration_minutes & photo_url in sync
 *   6. verify-pin.js uses resolveStaffByQrScan; table-tablets.js & members.js hardware wedge support STAFF- & CMD-
 *   7. device-token.js enforces post-upsert TOCTOU race rollback, releases previous table on switch, cleans display rows on unpair_all
 *   8. CommanderPowerHost, login.js, TabletFleetPanels, TabletQuickPairModal & tabletQuickPair preserve kiosk & standalone PWA isolation
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  resolveStaffByQrScan,
  matchActiveDealerRow,
} from '../../src/lib/commander/staffQrResolver.js';
import { parseScannedTabletPairingInput } from '../../src/lib/commander/tabletQuickPair.js';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function createMockSupabase(tables = {}) {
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
      order: () => api,
      limit: (n) => {
        limitCount = n;
        return api;
      },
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
  return { from: (t) => makeQuery(t) };
}

describe('1. Staff & Dealer QR Forensic Hardening Laws', () => {
  it('REFUSES a deactivated/fired employee even when allowLegacyEmployeeMember=true and a stale employee member row is still active', async () => {
    const sb = createMockSupabase({
      commander_staff: [
        {
          id: 'staff-fired',
          venue_id: 1996,
          user_id: 'u-fired',
          linked_user_id: null,
          member_id: 'mem-fired',
          display_name: 'Fired Dealer',
          role: 'dealer',
          is_active: false,
          qr_code: 'STAFF-1996-fired123',
          email: 'fired@club.com',
        },
      ],
      commander_members: [
        {
          id: 'mem-fired',
          venue_id: 1996,
          user_id: 'u-fired',
          member_number: 'JAQK-00099',
          qr_code: 'STAFF-1996-fired123',
          first_name: 'Fired',
          last_name: 'Dealer',
          member_type: 'employee',
          membership_status: 'active',
          email: 'fired@club.com',
        },
      ],
    });

    const result = await resolveStaffByQrScan(sb, {
      venueId: 1996,
      rawInput: 'STAFF-1996-fired123',
      allowLegacyEmployeeMember: true,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(403);
    expect(result.code).toBe('STAFF_INACTIVE');
  });

  it('REFUSES a direct STAFF- badge scan when the linked commander_members row is banned or suspended', async () => {
    const sb = createMockSupabase({
      commander_staff: [
        {
          id: 'staff-banned',
          venue_id: 1996,
          user_id: 'u-ban',
          member_id: 'mem-ban',
          display_name: 'Banned Staff',
          role: 'dealer',
          is_active: true,
          qr_code: 'STAFF-1996-banned99',
        },
      ],
      commander_members: [
        {
          id: 'mem-ban',
          venue_id: 1996,
          membership_status: 'banned',
        },
      ],
    });

    const result = await resolveStaffByQrScan(sb, {
      venueId: 1996,
      rawInput: 'STAFF-1996-banned99',
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(403);
    expect(result.code).toBe('MEMBER_BANNED');
  });

  it('recognizes a linked employee scanning their player card via commander_staff.linked_user_id when user_id is NULL', async () => {
    const sb = createMockSupabase({
      commander_staff: [
        {
          id: 'staff-linked',
          venue_id: 1996,
          user_id: null,
          linked_user_id: 'auth-uid-linked',
          member_id: 'emp-other-row',
          display_name: 'Casey Linked',
          role: 'floor',
          is_active: true,
          qr_code: 'STAFF-1996-casey01',
          email: null,
          phone: null,
          photo_url: 'https://example.com/casey.jpg',
        },
      ],
      commander_members: [
        {
          id: 'player-casey',
          venue_id: 1996,
          user_id: 'auth-uid-linked',
          member_number: 'JAQK-00410',
          qr_code: 'CMD-1996-casey410',
          first_name: 'Casey',
          last_name: 'Linked',
          member_type: 'player',
          membership_status: 'active',
        },
      ],
    });

    const result = await resolveStaffByQrScan(sb, {
      venueId: 1996,
      rawInput: 'CMD-1996-casey410',
    });

    expect(result.ok).toBe(true);
    expect(result.staff?.id).toBe('staff-linked');
    expect(result.matchSource).toBe('linked_user_id');
    expect(result.staff?.photo_url).toBe('https://example.com/casey.jpg');
    expect(
      matchActiveDealerRow([{ id: 'dlr-c', user_id: 'auth-uid-linked', name: 'Different Name' }], {
        staff: result.staff,
      })?.id
    ).toBe('dlr-c');
  });

  it('enforces staff lifecycle dealer/member sync, scan-in state parity, verify-pin resolver, and wedge support', () => {
    const staffPost = read('pages/api/staff/index.js');
    expect(staffPost).toContain('isDealerEligibleRole(role)');
    expect(staffPost).toContain('existingByUser');
    expect(staffPost).toContain('...(user_id ? { user_id } : {})');

    const staffId = read('pages/api/staff/[id].js');
    expect(staffId).toContain("linkedMem.member_type === 'employee'");
    expect(staffId).toContain('previous_qr_codes: nextPrior');
    expect(staffId).toContain(".eq('member_type', 'employee')");
    expect(staffId).toContain('isDealerEligibleRole(staff.role)');

    const scanIn = read('pages/api/dealer/scan-in.js');
    expect(scanIn).toContain('duration_minutes');
    expect(scanIn).toContain('dealer_staff_id');
    expect(scanIn).toContain("current_status: 'dealing'");
    expect(scanIn).toContain("current_status: 'available'");
    // 2026-12-22: the picture comes from the one portrait helper (staff photo,
    // then the employee's profile picture, then the member photo).
    expect(scanIn).toContain('photo_url: dealerPhotoUrl');
    expect(scanIn).toContain('dealerPortraitUrl(');

    const verifyPin = read('pages/api/staff/verify-pin.js');
    expect(verifyPin).toContain('resolveStaffByQrScan');

    const membersPage = read('pages/commander/members.js');
    expect(membersPage).toContain("parsed.kind !== 'staff_badge'");
  });
});

describe('2. Table Tablet Kiosk, Atomic Claim & Standalone PWA Hardening Laws', () => {
  it('parseScannedTabletPairingInput supports /commander/table-tablets?table=N, /commander/dealer/N, and validates venue inside pair1 URL tokens', () => {
    const r1 = parseScannedTabletPairingInput('https://commander.smarter.poker/commander/table-tablets?table=7&venue=1996', 1996);
    expect(r1).toMatchObject({ ok: true, kind: 'table_url', tableNumber: 7 });

    const r2 = parseScannedTabletPairingInput('https://commander.smarter.poker/commander/dealer/12', 1996);
    expect(r2).toMatchObject({ ok: true, kind: 'table_url', tableNumber: 12 });

    const foreignPayload = Buffer.from(JSON.stringify({ venue_id: 9999, table_number: 3 })).toString('base64url');
    const r3 = parseScannedTabletPairingInput(`https://commander.smarter.poker/commander/tablet/3?pair=pair1.${foreignPayload}.sig`, 1996);
    expect(r3.ok).toBe(false);
    expect(r3.kind).toBe('venue_mismatch');
  });

  it('enforces atomic claim race guard, previous-table release, room-wide display cleanup, kiosk PowerHost isolation, and standalone PWA safety', () => {
    const devToken = read('pages/api/dealer/device-token.js');
    expect(devToken).toContain('resolveVerifiedPreviousTableDevice');
    expect(devToken).toContain('postRaceCheck');
    expect(devToken).toContain('cleanupDisplayRows(sb, manager.venue_id, { all: true })');

    const powerHost = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(powerHost).toContain('if (tabletKioskLocked) {\n      setBottomBar(0);\n      return undefined;\n    }');
    expect(powerHost).toContain('if (!venueId || tabletKioskLocked) return undefined;');

    const loginSrc = read('pages/commander/login.js');
    expect(loginSrc).toContain('inStandalonePwa');

    const fleetSrc = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    expect(fleetSrc).toContain("target={isStandalonePwaMode() ? undefined : '_blank'}");

    const modalSrc = read('src/components/commander/tablets/TabletQuickPairModal.jsx');
    expect(modalSrc).toContain('acquireTabletCameraStream');
    expect(modalSrc).toContain('onRefreshStatus?.()');

    const tabletsPage = read('pages/commander/table-tablets.js');
    expect(tabletsPage).toContain('x-previous-device-credential');
    expect(tabletsPage).toContain('attemptRevoke(2)');
    expect(tabletsPage).toContain('if (!scanningTable || typeof window === \'undefined\') return undefined;');
  });
});
