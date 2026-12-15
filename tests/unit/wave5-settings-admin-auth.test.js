/**
 * Wave 5E Regression Suite — Settings, System Info, Auth, Admin Portal, PWA & Docs
 * Proves all P0 security, multi-tenant, auth, registration, settings, admin, PWA, and docs fixes.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('Wave 5E — Security P0s (Admin Multi-Tenant, Pin Setup/Verify, Settings, System Info)', () => {
  it('pages/api/settings.js restricts security_gate_enabled to owner role only and validates ranges', () => {
    const src = read('pages/api/settings.js');
    expect(src).toMatch(/updates\.security_gate_enabled !== undefined && staff\.role !== 'owner'/);
    expect(src).toMatch(/status\(403\)/);
    expect(src).toMatch(/Cache-Control.*private, no-store/);
    expect(src).toMatch(/NUMERIC_BOUNDS/);
    expect(src).toMatch(/test_sms/);
  });

  it('pages/api/admin/pin-setup.js and pin-verify.js enforce rate limiting and block venue managers', () => {
    for (const file of ['pages/api/admin/pin-setup.js', 'pages/api/admin/pin-verify.js']) {
      const src = read(file);
      expect(src, file).toMatch(/applyRateLimit\(req,\s*res,\s*LIMITS\.auth\)/);
      expect(src, file).toMatch(/COMMANDER_PLATFORM_ADMIN_EMAILS/);
      expect(src, file).toMatch(/\.eq\('role',\s*'owner'\)/);
      // Must NOT allow regular 'manager' role to enroll/verify platform admin PIN
      expect(src, file).not.toMatch(/\.in\('role',\s*\[[^\]]*'manager'/);
      expect(src, file).toMatch(/status\(403\)/);
    }
  });

  it('pages/api/admin/venues/[id]/settings.js uses an explicit allowlist and prevents venue_id override', () => {
    const src = read('pages/api/admin/venues/[id]/settings.js');
    expect(src).toMatch(/const ALLOWED_FIELDS\s*=/);
    expect(src).not.toMatch(/\.\.\.req\.body/);
    expect(src).toMatch(/\.\.\.filtered,\s*\n\s*venue_id:\s*id/);
    expect(src).toMatch(/authorizeVenueAccess/);
    expect(src).toMatch(/status\(403\)/);
    // GET error returns 500 instead of swallowing as { settings: {} }
    expect(src).toMatch(/if \(error\) \{\s*\n\s*return res\.status\(500\)/);
  });

  it('pages/api/admin/leads.js and pilots.js require platform super-admin and fix P0 data bugs', () => {
    const leads = read('pages/api/admin/leads.js');
    expect(leads).toMatch(/isPlatformSuperAdmin/);
    expect(leads).toMatch(/Platform Admin Access Required/);
    expect(leads).toContain('stats: partial ? null : stats');
    expect(leads).toContain('total: partial ? null : allLeads.length');

    const pilots = read('pages/api/admin/pilots.js');
    expect(pilots).toMatch(/isPlatformSuperAdmin/);
    expect(pilots).toMatch(/Platform Admin Access Required/);
    expect(pilots).toMatch(/LIMITS\.write/);
    expect(pilots).toMatch(/req\.method === 'PATCH'/);
    expect(pilots).toMatch(/req\.method === 'DELETE'/);
    // Preserves null instead of coercing `|| 0`
    expect(pilots).toMatch(/nullableFloat\(pilot\.uptime_percentage\)/);
    expect(pilots).not.toMatch(/parseFloat\(pilot\.uptime_percentage\)\s*\|\|\s*0/);
  });

  it('pages/api/admin/api-keys/[id].js verifies key venue_id ownership before revocation', () => {
    const src = read('pages/api/admin/api-keys/[id].js');
    expect(src).toMatch(/select\('id, venue_id'\)/);
    expect(src).toMatch(/isAuthorizedForVenue\(supabase,\s*req,\s*res,\s*staff,\s*keyRow\.venue_id\)/);
    expect(src).toMatch(/\.eq\('venue_id',\s*keyRow\.venue_id\)/);
  });

  it('pages/api/system-info.js uses guardStaff instead of raw Bearer bypass and reports live build/hardware', () => {
    const src = read('pages/api/system-info.js');
    expect(src).toMatch(/const staff = await guardStaff\(req,\s*res\)/);
    expect(src).not.toMatch(/\.auth\.getUser\(/);
    expect(src).toMatch(/import pkg from '\.\.\/\.\.\/package\.json'/);
    expect(src).toMatch(/commander_table_displays/);
    expect(src).toMatch(/commander_print_jobs/);
  });
});

describe('Wave 5E — Auth, Login & Registration P0s', () => {
  it('pages/commander/login.js wires Forgot Password to lazy modal, visible Remember Me, and keeps budget-safe dynamic import', () => {
    const src = read('pages/commander/login.js');
    expect(src).not.toMatch(/<a[^>]*href="#"[^>]*title="Forgot Password"/);
    expect(src).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/auth\/LoginAuthModals['"]\)/);
    expect(src).toMatch(/setActiveAuthModal\('forgot'\)/);
    expect(src).toMatch(/setActiveAuthModal\('pin'\)/);
    // The shared entry shell owns the eagerly loaded hero after the
    // 2026-12-09 redesign; auth modal code must still stay lazy in this page.
    expect(src).toMatch(/<CommanderEntryShell\b/);
    const entryShell = read('src/components/commander/auth/CommanderEntryShell.jsx');
    expect(entryShell).toMatch(/fetchPriority="high"/);
    expect(entryShell).not.toMatch(/fetchpriority="high"/);

    const modals = read('src/components/commander/auth/LoginAuthModals.jsx');
    expect(modals).toMatch(/supabase\.auth\.resetPasswordForEmail/);
    expect(modals).toMatch(/\/api\/commander\/staff\/verify-pin/);
  });

  it('pages/api/check-subscription.js resolves non-owner commander_staff accounts cleanly', () => {
    const src = read('pages/api/check-subscription.js');
    expect(src).toMatch(/from\('commander_staff'\)/);
    expect(src).toMatch(/user_id\.eq\.\$\{userId\},linked_user_id\.eq\.\$\{userId\}/);
    expect(src).toMatch(/signStaffSession\(\{/);
  });

  it('pages/commander/register.js & create-subscription.js fix lockedTier, Apply Promo, Step 2 errors, ?return=, and 2nd-venue free mode', () => {
    const reg = read('pages/commander/register.js');
    expect(reg).not.toMatch(/CalibrationPanel/);
    expect(reg).not.toMatch(/Paste Them To The AI/);
    expect(reg).toMatch(/onClick=\{\(\) => validatePromoCode\(promoCode\)\}/);
    expect(reg).toMatch(/id="terms-inline"/);
    expect(reg).toMatch(/onClick=\{handleCompletionCta\}/);
    expect(reg).not.toMatch(/href="\/terms"/);
    expect(reg).toMatch(/https:\/\/smarter\.poker\/terms/);

    const api = read('pages/api/create-subscription.js');
    expect(api).toMatch(/const requiresPaymentNow = hasUsedFreeTrial && !skipPayment && !COMMANDER_FREE_MODE/);
    expect(api).toMatch(/addrQuery = addrQuery\.ilike\('city'/);
    expect(api).toMatch(/addrQuery = addrQuery\.ilike\('state'/);
  });
});

describe('Wave 5E — Settings, System Info & Admin UI P0s', () => {
  it('pages/commander/settings.js removes stale x-staff-session override, guards logo onError, and checks effective permissions', () => {
    const src = read('pages/commander/settings.js');
    expect(src).not.toMatch(/'x-staff-session':\s*storedStaffData/);
    expect(src).not.toMatch(/nextSibling\.style/);
    expect(src).toMatch(/logoLoadError/);
    expect(src).toMatch(/getEffectivePermissions\(staff\)/);
    expect(src).toMatch(/isDirtyRef\.current/);
    expect(src).toMatch(/<LoadError/);
  });

  it('pages/commander/system-info.js fixes AbortSignal arg mismatch and guards null action', () => {
    const src = read('pages/commander/system-info.js');
    expect(src).toMatch(/async \(\{ showRefresh = false, signal \} = \{\}\)/);
    expect(src).toContain("import('../../src/components/commander/system/SystemInfoDetails')");
    expect(src).toContain('<SystemInfoDetails');
    const details = read('src/components/commander/system/SystemInfoDetails.jsx');
    expect(details).toMatch(/String\(entry\?\.action \|\| 'Unknown'\)\.replace/);
    expect(details).toMatch(/Copy Support Diagnostics/);
    expect(src).toMatch(/runRealtimeProbe/);
  });

  it('pages/api/admin/audit-logs.js wires all 4 filters and businessDayRange', () => {
    const src = read('pages/api/admin/audit-logs.js');
    expect(src).toMatch(/action_category/);
    expect(src).toMatch(/dateFrom/);
    expect(src).toMatch(/dateTo/);
    expect(src).toMatch(/businessDayRange/);
    expect(src).toMatch(/has_more/);
  });

  it('pages/api/admin/venues.js returns live/today/week KPIs and scopes by tenant', () => {
    const src = read('pages/api/admin/venues.js');
    expect(src).toMatch(/total_active_games/);
    expect(src).toMatch(/total_waitlist/);
    expect(src).toMatch(/commander_games/);
    expect(src).toMatch(/commander_waitlist/);
    expect(src).toMatch(/authorizedVenueIds/);
  });

  it('admin pages wire Lock Admin, TX/NV state codes, all 10 lead statuses + notes, and fresh getSession in pin-entry', () => {
    const adminIdx = read('pages/commander/admin/index.js');
    expect(adminIdx).toMatch(/\/api\/commander\/admin\/pin-logout/);
    expect(adminIdx).toMatch(/Lock Admin/);
    expect(adminIdx).not.toMatch(/confirm\(/);

    const leads = read('pages/commander/admin/leads.js');
    expect(leads).toMatch(/<CommanderLayout/);
    expect(leads).not.toMatch(/\.slice\(0,\s*6\)/);
    expect(leads).toMatch(/handleSaveNotes/);

    const pilots = read('pages/commander/admin/pilots.js');
    expect(pilots).toMatch(/<CommanderLayout/);
    expect(pilots).toMatch(/STATE_NAME_TO_CODE/);
    expect(pilots).toMatch(/code:\s*'TX'/);
    expect(pilots).toMatch(/code:\s*'NV'/);
    expect(pilots).not.toMatch(/region\.region\.substring\(0,\s*2\)/);

    const pinEntry = read('pages/commander/admin/pin-entry.tsx');
    expect(pinEntry).toMatch(/supabase\.auth\.getSession\(\)/);
    expect(pinEntry).toMatch(/noindex=\{true\}/);
  });
});

describe('Wave 5E — Onboarding, Landing, PWA, Downloads & Docs P0s', () => {
  it('public/manifest.json exists and is valid standalone PWA JSON', () => {
    const manifestPath = join(ROOT, 'public/manifest.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest.name).toBe('Club Commander');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/commander/dashboard');
    expect(Array.isArray(manifest.icons) && manifest.icons.length >= 2).toBe(true);
  });

  it('install.js wires beforeinstallprompt, accurate login URL, and contains zero emojis', () => {
    const src = read('pages/commander/install.js');
    expect(src).toMatch(/beforeinstallprompt/);
    expect(src).toMatch(/commander\.smarter\.poker\/commander\/login/);
    expect(src).toMatch(/href="\/manifest\.json"/);
    expect(src).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('downloads.js renders Lucide Tablet icon and AbortController cleanup', () => {
    const src = read('pages/commander/downloads.js');
    expect(src).toMatch(/<Tablet\b/);
    expect(src).toMatch(/new AbortController\(\)/);
    expect(src).not.toMatch(/<span className="text-3xl"><\/span>/);
  });

  it('onboarding.js & onboarding/request.js read query params, escape HTML, and fix admin leads link', () => {
    const page = read('pages/commander/onboarding.js');
    expect(page).toMatch(/router\.query\.email/);
    expect(page).toMatch(/router\.query\.plan/);
    expect(page).toMatch(/\['WY',\s*'Wyoming'\]/);

    const api = read('pages/api/onboarding/request.js');
    expect(api).toMatch(/function escapeHtml/);
    expect(api).toMatch(/https:\/\/commander\.smarter\.poker\/commander\/admin\/leads/);
    expect(api).not.toMatch(/https:\/\/smarter\.poker\/admin\/leads\//);
  });

  it('index.js fixes dead /terms links and leads.js returns 500 on unexpected DB errors', () => {
    const landing = read('pages/commander/index.js');
    expect(landing).not.toMatch(/href="\/terms"/);
    expect(landing).toMatch(/https:\/\/smarter\.poker\/terms/);

    const leadsApi = read('pages/api/leads.js');
    expect(leadsApi).toMatch(/return res\.status\(500\)/);
  });

  it('docs pages fix text-[#5AA9FF] typo, session TTLs, CSV/JSON formats, and keep exact CommanderLayout wrapper', () => {
    const staff = read('pages/commander/docs/staff-guide.js');
    expect(staff).not.toContain('text--[#5AA9FF]');
    expect(staff).toContain('text-[#F2F7FF]');

    const ts = read('pages/commander/docs/troubleshooting.js');
    expect(ts).toContain('24 Hours');
    expect(ts).toContain('12 Hours');
    expect(ts).toContain('30 Minutes');
    expect(ts).not.toContain('Excel (XLSX)');
    expect(ts).toMatch(/mailto:support@smarter\.poker/);

    const mgr = read('pages/commander/docs/manager-guide.js');
    expect(mgr).not.toContain('Or Excel');
    expect(mgr).toMatch(/\/commander\/system-info/);
  });
});
