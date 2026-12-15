import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { coerceBoundedNumber, settingsAuditChanges } from '../../pages/api/settings.js';

// QA sweep D (2026-12-07): staff, settings, access and the front door.

describe('settings numbers', () => {
  it('a cleared numeric setting stays empty instead of becoming 0', () => {
    // Number(null) is 0. A stored 0 then failed the 100-chip minimum on every
    // later save, so the room could never save Settings again.
    expect(coerceBoundedNumber('default_starting_chips', null)).toBeNull();
    expect(coerceBoundedNumber('late_reg_levels', '')).toBeNull();
    expect(coerceBoundedNumber('default_starting_chips', '15000.4')).toBe(15000);
    expect(coerceBoundedNumber('time_billing_rate', '9.5')).toBe(9.5);
  });

  it('range errors name the setting in Title Case', () => {
    const src = fs.readFileSync('pages/api/settings.js', 'utf8');
    expect(src).toContain('`${settingLabel(key)} Must Be Between');
    expect(src).not.toContain("${key.replace(/_/g, ' ')} Must Be Between");
  });
});

describe('settings audit trail', () => {
  it('records which settings changed and never the kiosk exit PIN', () => {
    const out = settingsAuditChanges({ max_tables: 12, kiosk_exit_pin: '2468', house_rules: undefined });
    expect(out).toEqual({ max_tables: 12, kiosk_exit_pin: '[changed]' });
  });

  it('a settings save writes an audit row', () => {
    const src = fs.readFileSync('pages/api/settings.js', 'utf8');
    expect(src).toMatch(/logAction\(AuditActions\.SETTINGS_UPDATE,/);
  });
});

describe('time clock breaks', () => {
  it('an unstorable break answers with a reason, not a 500', () => {
    const src = fs.readFileSync('pages/api/time-clock.js', 'utf8');
    const guards = src.match(/if \(error && isMissingColumnError\(error\)\) return breaksUnavailable\(res\);/g) || [];
    expect(guards).toHaveLength(2);
    expect(src).toMatch(/res\.status\(501\)\.json\(\{ success: false, error: BREAKS_UNAVAILABLE_MESSAGE/);
  });
});

describe('front door links', () => {
  it('Privacy goes to the privacy page, not Terms', () => {
    const src = fs.readFileSync('pages/commander/index.js', 'utf8');
    expect(src).toMatch(/href="https:\/\/smarter\.poker\/privacy"[^>]*>\s*Privacy/);
  });

  it('no link points at the missing status site or support page', () => {
    for (const f of ['pages/commander/docs/index.js', 'pages/commander/docs/troubleshooting.js', 'pages/commander/system-info.js', 'src/components/commander/system/SystemInfoDetails.jsx']) {
      const src = fs.readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/href[=:]\s*["'{`]*https:\/\/status\.smarter\.poker/);
      expect(src, f).not.toContain('https://smarter.poker/support');
    }
  });
});

describe('dealer roster and toke payroll are manager actions', () => {
  it('a dealer or cashier session cannot add, edit, delete dealers or finalize tokes', () => {
    // Found live 2026-12-07: a dealer PIN session created a dealer, a cashier
    // session deleted it, and floor, cashier and dealer each finalized a toke
    // payroll run, all with 200.
    const index = fs.readFileSync('pages/api/dealers/index.js', 'utf8');
    const byId = fs.readFileSync('pages/api/dealers/[id].js', 'utf8');
    const toke = fs.readFileSync('pages/api/dealers/toke-pool.js', 'utf8');
    expect(index).toMatch(/req\.method !== 'GET' && denyUnlessRole\(res, staff, MANAGER_ROLES,/);
    expect(byId).toMatch(/req\.method !== 'GET' && denyUnlessRole\(res, staff, MANAGER_ROLES,/);
    expect(toke).toMatch(/denyUnlessRole\(res, staff, MANAGER_ROLES, 'Finalizing The Toke Pool'\)/);
  });
});
