import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 2026-12-11: the signed-in staff census recognised the admin PIN screen as
// "a main element with a heading and a password input". Settings gained both a
// heading and its kiosk exit PIN field, the census read the unlocked Settings
// page as the admin gate and every scheduled production probe failed. The gate
// is now recognised only by the marker the admin PIN screen sets on itself.
const census = readFileSync('tests/e2e/staff-headers.spec.ts', 'utf8');
const adminPin = readFileSync('pages/commander/admin/pin-entry.tsx', 'utf8');

describe('staff census recognises the admin PIN gate by its own marker', () => {
  it('the admin PIN screen carries data-admin-pin-gate on its main element', () => {
    expect(adminPin).toMatch(/<main data-admin-pin-gate\b/);
  });

  it('the census locates the gate by that marker and never by page shape', () => {
    expect(census).toContain("page.locator('main[data-admin-pin-gate]')");
    expect(census).not.toMatch(/:has\(input\[type=["']password["']\]\)/);
  });
});
