/**
 * Route audit 2026-12-10 (CMD-E), POST and DELETE /api/settings/logo: the old
 * logo file was removed by cutting whatever followed `/club-logos/` out of the
 * saved club_logo_url. That URL is a settings field a manager can set to any
 * text, so pointing it at another room's file made the next upload or delete
 * here remove the other room's logo from storage. Only a file in this room's
 * own folder, in the shape this route writes, is removed now.
 * Real handler, real auth.js, in-memory database and storage.
 * Pre-fix run: CMDE_PRE=<copy of the tree before this lane>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetCmde, routePath, bearer } from './helpers/cmdeHarness';

const { default: logo } = await import(routePath('pages/api/settings/logo.js'));

const MANAGER = staffRow('mgr-a', 12, 'manager');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
const urlFor = (path) => `https://example.invalid/storage/v1/object/public/club-logos/${path}`;
let db;

const seed = (club_logo_url) => {
  db = resetCmde({
    commander_staff: [MANAGER],
    commander_venue_settings: [{ venue_id: 12, club_logo_url, desk_customization: {} }],
  });
};
beforeEach(() => seed(null));

const upload = async () => call(logo, { method: 'POST', body: { data: PNG, contentType: 'image/png' }, headers: await staffHeader(MANAGER) });
const remove = async () => call(logo, { method: 'DELETE', headers: await staffHeader(MANAGER) });

describe('/api/settings/logo only ever removes this room\'s own stored file', () => {
  for (const [label, path] of [
    ['another room\'s logo', '99/logo-1765000000000.png'],
    ['a path that climbs out of the room folder', '12/../99/logo-1765000000000.png'],
    ['a file in this room\'s folder that this route did not write', '12/receipts/export.csv'],
  ]) {
    it(`restricted: an upload does not remove ${label}`, async () => {
      seed(urlFor(path));
      const res = await upload();
      expect(res.statusCode).toBe(200);
      expect(db.storageRemoved).toEqual([]);
    });

    it(`restricted: a delete does not remove ${label}`, async () => {
      seed(urlFor(path));
      const res = await remove();
      expect(res.statusCode).toBe(200);
      expect(db.storageRemoved).toEqual([]);
    });
  }

  it('allowed: replacing the logo removes this room\'s previous file and stores the new one', async () => {
    seed(urlFor('12/logo-1765000000000.png'));
    const res = await upload();
    expect(res.statusCode).toBe(200);
    expect(db.storageRemoved).toEqual(['club-logos/12/logo-1765000000000.png']);
    expect(db.storageUploaded).toHaveLength(1);
    expect(db.storageUploaded[0]).toMatch(/^club-logos\/12\/logo-\d+\.png$/);
  });

  it('allowed: deleting the logo removes this room\'s file and clears the setting', async () => {
    seed(urlFor('12/logo-1765000000000.webp'));
    const res = await remove();
    expect(res.statusCode).toBe(200);
    expect(db.storageRemoved).toEqual(['club-logos/12/logo-1765000000000.webp']);
    expect(db.tables.commander_venue_settings[0].club_logo_url).toBeNull();
  });
});
