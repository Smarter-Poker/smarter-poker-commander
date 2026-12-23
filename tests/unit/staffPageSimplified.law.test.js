/**
 * The Staff page stays simple (owner order 2026-12-22): advanced tools live in
 * the Settings dialog, per-person tools live in Edit, and nothing that moved
 * loses its way of working. See docs/changelog/staff-page-simplified.md.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const page = readFileSync(join(root, 'pages/commander/staff.js'), 'utf8');
const api = readFileSync(join(root, 'pages/api/staff/[id].js'), 'utf8');
const css = readFileSync(join(root, 'styles/commander-satin-primitives.css'), 'utf8');

const settingsAt = page.indexOf('id="staff-page-settings"');
const settingsEnd = page.indexOf('</SatinDialog>', settingsAt);
const settings = page.slice(settingsAt, settingsEnd);
const main = page.slice(page.indexOf('<PageBar'), page.indexOf('</main>'));

describe('Staff page: simple page, tools in Settings', () => {
  it('keeps every advanced tool in Settings and off the page', () => {
    expect(settingsAt).toBeGreaterThan(0);
    for (const tool of [
      'Change My PIN', 'staff-sync-dealers-btn', 'staff-desk-badge-verifier', '<BadgeCheckPanel',
      'guest-series-dealer-pass-panel', 'aria-label="Staff Status Filter"', 'All Roles (',
    ]) {
      expect(settings, tool).toContain(tool);
      expect(main, tool).not.toContain(tool);
    }
  });

  it('shows page messages above an open dialog', () => {
    const scrim = Number(/\.cmd-satin-scrim[^{]*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1]);
    const toast = Number(/right: 24,[\s\S]{0,160}?zIndex: (\d+)/.exec(page)?.[1]);
    expect(scrim).toBeGreaterThan(0);
    expect(toast).toBeGreaterThan(scrim);
  });

  it('lets a person with no badge code get one from Edit', () => {
    expect(page).toContain("{isEditing && (staff?.qr_code || staff?.is_active !== false) && (");
    expect(page).toContain('{staff.qr_code && (');
  });

  it('refuses self-deactivation on the page and on the server PATCH', () => {
    expect(page).toContain('disabled={isSelf && isActive}');
    const patch = api.slice(0, api.indexOf('async function handleDelete'));
    expect(patch).toContain('is_active === false && String(authResult.staff?.id) === String(id)');
  });

  it('gives every person their own form, routes scans through the rules, and saves only changes', () => {
    expect(page).toContain("key={editingStaff ? String(editingStaff.id) : 'new'}");
    expect(page).toContain('staffScanAction({');
    expect(page).toContain('changedStaffFields(buildStaffPatchPayload(loadedForm), payload)');
    expect(page).toContain('setToast(dealerSyncMessage(json.data))');
    expect(page.match(/purpose: 'desk_test'/g)).toHaveLength(1);
  });

  it('opens Add and Edit on the essentials, with the rest behind More Details', () => {
    const form = page.slice(page.indexOf('function StaffModal('));
    const more = form.indexOf('{showMore && (');
    for (const essential of ['Employee Name *', '{/* Role */}', '{/* 4-Digit PIN', 'Active Status']) {
      expect(form.indexOf(essential), essential).toBeGreaterThan(0);
      expect(form.indexOf(essential), essential).toBeLessThan(more);
    }
    for (const extra of ['{/* Email */}', '{/* Government ID */}', 'Smarter.Poker Account', 'Custom Permissions']) {
      expect(form.indexOf(extra), extra).toBeGreaterThan(more);
    }
  });
});
