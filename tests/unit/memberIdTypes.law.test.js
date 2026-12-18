/**
 * MEMBER ID TYPES: ONE LIST (2026-12-18)
 *
 * The member routes each kept a copy of the accepted ID types. The shared
 * Member Detail panel gained "Temporary Paper ID (30-Day)" upstream, none of
 * the three copies had it, and the panel could not be synced without the
 * cashier-adjacent member edit answering "Invalid ID Type". The list now lives
 * in src/lib/commander/memberIdTypes.js. This law fails when:
 *  - a member route declares an ID-type list of its own;
 *  - the Member Detail panel offers a type the list does not accept;
 *  - a temporary paper ID is accepted without an expiry.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MEMBER_ID_TYPES,
  idExpiryRequirement,
  normalizeMemberIdType,
} from '../../src/lib/commander/memberIdTypes';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const ROUTES = ['pages/api/members/index.js', 'pages/api/members/enroll.js', 'pages/api/members/[id].js'];
const PANEL = 'vendor/commander-shared/src/components/commander/members/MemberDetailPanel.jsx';

describe('member ID types come from one list', () => {
  it.each(ROUTES)('%s uses the shared module and keeps no list of its own', (route) => {
    const src = read(route);
    expect(src).toContain("from '../../../src/lib/commander/memberIdTypes'");
    expect(src).toContain('normalizeMemberIdType(');
    expect(src).not.toMatch(/ALLOWED_ID_TYPES|new Set\(\[\s*'drivers_license'/);
    expect(src).toContain('idExpiryRequirement(');
  });

  it('every type the Member Detail panel offers is accepted', () => {
    const select = read(PANEL).match(/<Field label="ID Type">([\s\S]*?)<\/select>/);
    expect(select).toBeTruthy();
    const offered = [...select[1].matchAll(/<option value="([a-z_]+)"/g)].map((m) => m[1]);
    expect(offered.length).toBeGreaterThan(5);
    for (const type of offered) expect(MEMBER_ID_TYPES).toContain(type);
  });

  it('normalizes case and space, refuses unknown types', () => {
    expect(normalizeMemberIdType(' Temporary_Paper_ID ')).toBe('temporary_paper_id');
    expect(normalizeMemberIdType('passport')).toBe('passport');
    expect(normalizeMemberIdType('library_card')).toBeNull();
    expect(normalizeMemberIdType(null)).toBeNull();
    expect(normalizeMemberIdType(7)).toBeNull();
  });

  it('a temporary paper ID needs an expiry; other types do not', () => {
    expect(idExpiryRequirement('temporary_paper_id', null)?.body.code).toBe('ID_EXPIRY_REQUIRED');
    expect(idExpiryRequirement('temporary_paper_id', '  ')?.status).toBe(400);
    expect(idExpiryRequirement('temporary_paper_id', '2027-01-15')).toBeNull();
    expect(idExpiryRequirement('drivers_license', null)).toBeNull();
  });
});
