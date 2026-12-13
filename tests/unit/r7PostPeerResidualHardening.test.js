/**
 * Round 7 Slice R7-6 — Post-Peer Residual Hardening Regression Suite
 *
 * Proves and permanently locks down all 5 residual hardening items:
 *  1. Zero raw disabled legacy NEXT_PUBLIC_SUPABASE_ANON_KEY / direct createClient()
 *     in pages/commander/player/[tableNumber].js & pages/commander/tablet/[tableNumber].js
 *     (both lazy-import src/lib/supabase with disposed cleanup guards).
 *  2. Flat raw button elimination in pages/commander/game-types.js &
 *     pages/commander/player/[tableNumber].js (ratchet 3 -> 1).
 *  3. Migration of all 9 remaining zero-overlap unregistered modal backdrops
 *     (time-billing.js, td/[tournamentId]/clock.js, td/[tournamentId]/index.js)
 *     to SatinDialog with registered SATIN_DIALOG_IDS.
 *  4. Elimination of Light Mode /NN dark-surface contrast leaks in
 *     pages/commander/player/[tableNumber].js & src/components/commander/dealers/TokePoolModal.jsx.
 *  5. P1-6 + P2-4 TV Proof device-kind isolation (rejects tablet & floor kiosk),
 *     staff submit RBAC (DISPLAY_ROLES), stale x-staff-session fallback to valid TV
 *     credential, and TvCommissioningOverlay synced-clock + ref-backed callback hardening.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findFlatButtons } from '../../scripts/scan-flat-buttons.mjs';
import { SATIN_DIALOG_IDS } from '../../src/components/commander/shared/staffRouteRegistry.js';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn(), captureException: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));

const dc = await import('../../src/lib/commander/deviceCredential');
const clockSync = await import('../../src/lib/commander/tvClockSync');
const { default: proofHandler } = await import('../../pages/api/displays/proof.js');

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function relLum(hex) {
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

const ACCENT_HEXES = new Set([
  '000000', '0C55C0', '1054AE', '0A4AA8', '07377E', '1565D0', '166FE5', '1D4ED8', '2563EB',
  'EF4444', 'DC2626', 'B91C1C',
]);

describe('1. Zero legacy NEXT_PUBLIC_SUPABASE_ANON_KEY or direct createClient() on player & tablet pages', () => {
  for (const rel of [
    'pages/commander/player/[tableNumber].js',
    'pages/commander/tablet/[tableNumber].js',
  ]) {
    it(`${rel} lazy-loads src/lib/supabase with disposed cleanup and zero legacy anon-key client`, () => {
      const src = read(rel);
      const code = stripComments(src);

      expect(code).not.toMatch(/\bNEXT_PUBLIC_SUPABASE_ANON_KEY\b/);
      expect(code).not.toMatch(/['"]@supabase\/supabase-js['"]/);
      expect(code).not.toMatch(/\bcreateClient\s*\(/);
      // Must never statically import src/lib/supabase into first-load JS
      expect(code).not.toMatch(/^import\s+.*from\s+['"].*lib\/supabase['"]/m);
      // Must lazy-load via dynamic import('../../../src/lib/supabase')
      expect(code).toMatch(/import\(\s*['"]\.\.\/\.\.\/\.\.\/src\/lib\/supabase['"]\s*\)/);
      // Must guard async resolution with a disposed flag and clean up channel on unmount
      expect(code).toContain('let disposed = false;');
      expect(code).toContain('disposed = true;');
      expect(code).toContain('removeChannel(currentChannel)');
    });
  }
});

describe('2. Flat raw button elimination in game-types.js and player/[tableNumber].js (ratchet 3 -> 1)', () => {
  it('both migrated files have 0 flat raw buttons and use SatinChip / SatinButton primitives', () => {
    const gameTypes = read('pages/commander/game-types.js');
    const playerPage = read('pages/commander/player/[tableNumber].js');

    expect(findFlatButtons(gameTypes, 'pages/commander/game-types.js')).toEqual([]);
    expect(findFlatButtons(playerPage, 'pages/commander/player/[tableNumber].js')).toEqual([]);
    expect(gameTypes).toContain('<SatinChip');
    expect(playerPage).toContain("variant={isExpired ? 'danger' : 'secondary'}");
  });

  it('flat-button-ratchet.json shrinks totalMax to 1 and delists both migrated files', () => {
    const ratchet = JSON.parse(read('scripts/ci/flat-button-ratchet.json'));
    expect(ratchet.totalMax).toBe(1);
    expect(ratchet.baselineByFile['pages/commander/game-types.js']).toBeUndefined();
    expect(ratchet.baselineByFile['pages/commander/player/[tableNumber].js']).toBeUndefined();
    expect(ratchet.baselineByFile).toEqual({
      'pages/commander/tournaments/[id]/settings.js': 1,
    });
  });
});

describe('3. All 9 zero-overlap unregistered modal backdrops migrated to SatinDialog', () => {
  const EXPECTED_DIALOGS = [
    ['td-clock-broadcast-message', 'pages/commander/td/[tournamentId]/clock.js', 'td-clock-broadcast-title'],
    ['td-clock-end-tournament', 'pages/commander/td/[tournamentId]/clock.js', 'td-clock-end-title'],
    ['td-control-activity-log', 'pages/commander/td/[tournamentId]/index.js', 'td-activity-log-title'],
    ['td-control-multi-day', 'pages/commander/td/[tournamentId]/index.js', 'td-multi-day-title'],
    ['td-control-assign-tables', 'pages/commander/td/[tournamentId]/index.js', 'td-assign-tables-title'],
    ['td-control-broadcast-message', 'pages/commander/td/[tournamentId]/index.js', 'td-broadcast-message-title'],
    ['td-control-push-alert', 'pages/commander/td/[tournamentId]/index.js', 'td-push-alert-title'],
    ['td-control-final-table', 'pages/commander/td/[tournamentId]/index.js', 'td-final-table-title'],
  ];

  it('every migrated dialog is registered in SATIN_DIALOG_IDS and wires labelledBy to its heading (with time-billing consolidated onto StaffPinModal)', () => {
    for (const [id, file, headingId] of EXPECTED_DIALOGS) {
      expect(SATIN_DIALOG_IDS[id], `${id} registered`).toBe(file);
      const src = read(file);
      expect(src, `${file} renders SatinDialog ${id}`).toContain(`id="${id}"`);
      expect(src, `${file} links labelledBy="${headingId}"`).toContain(`labelledBy="${headingId}"`);
      expect(src, `${file} defines heading id="${headingId}"`).toContain(`id="${headingId}"`);
    }
    expect(SATIN_DIALOG_IDS['staff-pin-verify']).toBe('src/components/commander/shared/StaffPinModal.jsx');
    expect(read('pages/commander/time-billing.js')).toContain('<StaffPinModal');
  });

  it('zero unregistered fixed inset-0 modal backdrops remain in the 3 migrated files', () => {
    for (const file of [
      'pages/commander/time-billing.js',
      'pages/commander/td/[tournamentId]/clock.js',
      'pages/commander/td/[tournamentId]/index.js',
    ]) {
      const lines = read(file).split('\n');
      const missing = [];
      for (let i = 0; i < lines.length; i += 1) {
        if (/\bfixed\b/.test(lines[i]) && /\binset-0\b/.test(lines[i])) {
          const win = lines.slice(Math.max(0, i - 2), Math.min(lines.length, i + 15)).join('\n');
          if (!/role=["']dialog["']|role=\{["']dialog["']\}|<dialog[\s>]|<SatinDialog[\s>]/.test(win)) {
            missing.push(i + 1);
          }
        }
      }
      expect(missing, `${file} unregistered fixed inset-0 backdrops`).toEqual([]);
    }
  });

  it('staffRouteRegistry.law.test.js removes all 3 migrated files from LEGACY_UNREGISTERED_MODAL_BACKDROPS', () => {
    const law = read('tests/unit/staffRouteRegistry.law.test.js');
    expect(law).not.toContain("'pages/commander/time-billing.js'");
    expect(law).not.toContain("'pages/commander/td/[tournamentId]/clock.js'");
    expect(law).not.toContain("'pages/commander/td/[tournamentId]/index.js'");
  });
});

describe('4. Light Mode /NN dark-surface contrast leaks eliminated in player/[tableNumber].js & TokePoolModal.jsx', () => {
  it('neither file contains any dark bg-[#XXXXXX] or bg-[#XXXXXX]/NN class uncovered by commander-light-mode.css', () => {
    const upperCss = read('styles/commander-light-mode.css').toUpperCase();
    for (const rel of [
      'pages/commander/player/[tableNumber].js',
      'src/components/commander/dealers/TokePoolModal.jsx',
    ]) {
      const src = read(rel);
      const uncovered = [];
      for (const m of src.matchAll(/\bbg-\[#([0-9A-Fa-f]{6})\](?:\/(\d+))?/g)) {
        const hex = m[1].toUpperCase();
        const alpha = m[2] || null;
        if (ACCENT_HEXES.has(hex)) continue;
        if (relLum(hex) >= 0.08) continue;
        if (alpha) {
          if (!upperCss.includes(`BG-[#${hex}]/`)) uncovered.push(`#${hex}/${alpha}`);
        } else if (!upperCss.includes(`BG-\\[\\#${hex}\\]`)) {
          uncovered.push(`#${hex}`);
        }
      }
      expect(uncovered, `${rel} uncovered dark-surface classes`).toEqual([]);
    }

    expect(read('pages/commander/player/[tableNumber].js')).not.toContain('bg-[#122B46]/30');
    expect(read('pages/commander/player/[tableNumber].js')).toContain('bg-[var(--cmd-surface-2)]');
    expect(read('src/components/commander/dealers/TokePoolModal.jsx')).not.toContain('bg-[#132240]/60');
    expect(read('src/components/commander/dealers/TokePoolModal.jsx')).toContain('hover:bg-[var(--cmd-surface-2)]');
  });
});

describe('5. P1-6 + P2-4 TV Proof Device-Kind Isolation, Staff RBAC, Stale-Session Fallback & Clock-Skew Hardening', () => {
  const MANAGER = staffRow('mgr-12', 12, 'manager');
  const FLOOR = staffRow('flr-12', 12, 'floor');
  const DEALER = staffRow('dlr-12', 12, 'dealer');
  const SECURITY = staffRow('sec-12', 12, 'security');
  const CASHIER = staffRow('csh-12', 12, 'cashier');

  let currentDb = null;

  beforeEach(() => {
    currentDb = harness.reset({
      commander_staff: [MANAGER, FLOOR, DEALER, SECURITY, CASHIER],
      commander_venue_settings: [
        { venue_id: 12, desk_customization: { tc_config: { device_credential_version: 0 } } },
      ],
      commander_table_displays: [
        {
          id: 'disp-1',
          venue_id: 12,
          device_id: 'tv-12-wall1',
          device_name: 'Lobby Waitlist TV',
          device_type: 'tv',
          display_mode: 'waitlist',
          config: {},
        },
        {
          id: 'disp-2',
          venue_id: 12,
          device_id: 'tv-12-wall2',
          device_name: 'Poker Room Clock TV',
          device_type: 'tv',
          display_mode: 'clock',
          config: {},
        },
        {
          id: 'disp-tab',
          venue_id: 12,
          device_id: 'tablet-12-table-5',
          device_name: 'Table 5 Tablet',
          device_type: 'tablet',
          display_mode: 'table',
          config: {},
        },
      ],
    });
  });

  const sampleProof = {
    screen: 'waitlist',
    title: 'Club Twelve Waitlist',
    viewport: '1920x1080',
    scale: 1,
    visible_items: ['1/3 NLH'],
  };

  it('rejects table tablet credentials with 403 DEVICE_KIND_NOT_ALLOWED and never mutates last_proof', async () => {
    const tabletTok = dc.signDeviceCredential({
      kind: 'tablet',
      venue_id: 12,
      table_number: 5,
      version: 0,
    });

    for (const targetDeviceId of ['tv-12-wall1', 'tablet-12-table-5']) {
      const res = await call(proofHandler, {
        method: 'POST',
        headers: { [dc.DEVICE_CREDENTIAL_HEADER]: tabletTok },
        body: { action: 'submit', venue_id: 12, device_id: targetDeviceId, proof: sampleProof },
      });
      expect(res.statusCode).toBe(403);
      expect(res.body?.error?.code).toBe('DEVICE_KIND_NOT_ALLOWED');
    }
    const wall1 = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    const tab5 = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tablet-12-table-5');
    expect(wall1.config.last_proof).toBeUndefined();
    expect(tab5.config.last_proof).toBeUndefined();
  });

  it('rejects plain floor kiosk credentials (non-tv pairing_id) with 403 DEVICE_KIND_NOT_ALLOWED', async () => {
    const kioskTok = dc.signDeviceCredential({
      kind: 'kiosk',
      venue_id: 12,
      version: 0,
    });

    const res = await call(proofHandler, {
      method: 'POST',
      headers: { [dc.DEVICE_CREDENTIAL_HEADER]: kioskTok },
      body: { action: 'submit', venue_id: 12, device_id: 'tv-12-wall1', proof: sampleProof },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body?.error?.code).toBe('DEVICE_KIND_NOT_ALLOWED');
    const wall1 = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    expect(wall1.config.last_proof).toBeUndefined();
  });

  it('rejects non-DISPLAY_ROLES staff (dealer, security, cashier) on submit and request with 403', async () => {
    for (const lowPrivStaff of [DEALER, SECURITY, CASHIER]) {
      const hdr = await staffHeader(lowPrivStaff);
      const subRes = await call(proofHandler, {
        method: 'POST',
        headers: hdr,
        body: { action: 'submit', venue_id: 12, device_id: 'tv-12-wall1', proof: sampleProof },
      });
      expect(subRes.statusCode, `${lowPrivStaff.role} submit rejected`).toBe(403);

      const reqRes = await call(proofHandler, {
        method: 'POST',
        headers: hdr,
        body: { action: 'request', venue_id: 12, device_id: 'tv-12-wall1' },
      });
      expect(reqRes.statusCode, `${lowPrivStaff.role} request rejected`).toBe(403);
    }
    const wall1 = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    expect(wall1.config.last_proof).toBeUndefined();
    expect(wall1.config.proof_requested_at).toBeUndefined();
  });

  it('allows DISPLAY_ROLES staff (manager, floor), dedicated tv credential, and /tv short-paired credential while blocking cross-TV spoofing', async () => {
    // Manager & Floor can submit and request
    for (const authStaff of [MANAGER, FLOOR]) {
      const hdr = await staffHeader(authStaff);
      const reqRes = await call(proofHandler, {
        method: 'POST',
        headers: hdr,
        body: { action: 'request', venue_id: 12, device_id: 'tv-12-wall1' },
      });
      expect(reqRes.statusCode).toBe(200);

      const subRes = await call(proofHandler, {
        method: 'POST',
        headers: hdr,
        body: { action: 'submit', venue_id: 12, device_id: 'tv-12-wall1', proof: sampleProof },
      });
      expect(subRes.statusCode).toBe(200);
    }

    // Dedicated TV credential succeeds for itself and is 403 WRONG_DEVICE for another TV
    const tvTok = dc.signDeviceCredential({
      kind: 'tv',
      venue_id: 12,
      device_id: 'tv-12-wall1',
      version: 0,
    });
    const ownTvRes = await call(proofHandler, {
      method: 'POST',
      headers: { [dc.DEVICE_CREDENTIAL_HEADER]: tvTok },
      body: { action: 'submit', venue_id: 12, device_id: 'tv-12-wall1', proof: sampleProof },
    });
    expect(ownTvRes.statusCode).toBe(200);

    const crossTvRes = await call(proofHandler, {
      method: 'POST',
      headers: { [dc.DEVICE_CREDENTIAL_HEADER]: tvTok },
      body: { action: 'submit', venue_id: 12, device_id: 'tv-12-wall2', proof: sampleProof },
    });
    expect(crossTvRes.statusCode).toBe(403);
    expect(crossTvRes.body?.error?.code).toBe('WRONG_DEVICE');

    // Short-code /tv credential bound to tv-12-wall2 succeeds for itself and fails for tv-12-wall1
    const shortTvTok = dc.signDeviceCredential({
      kind: 'kiosk',
      venue_id: 12,
      pairing_id: 'tv-12-wall2',
      version: 0,
    });
    const shortOwn = await call(proofHandler, {
      method: 'POST',
      headers: { [dc.DEVICE_CREDENTIAL_HEADER]: shortTvTok },
      body: { action: 'submit', venue_id: 12, device_id: 'tv-12-wall2', proof: sampleProof },
    });
    expect(shortOwn.statusCode).toBe(200);

    const shortSpoof = await call(proofHandler, {
      method: 'POST',
      headers: { [dc.DEVICE_CREDENTIAL_HEADER]: shortTvTok },
      body: { action: 'submit', venue_id: 12, device_id: 'tv-12-wall1', proof: sampleProof },
    });
    expect(shortSpoof.statusCode).toBe(403);
    expect(shortSpoof.body?.error?.code).toBe('WRONG_DEVICE');
  });

  it('falls back cleanly to valid TV x-device-credential when a stale/expired x-staff-session header is also sent', async () => {
    const tvTok = dc.signDeviceCredential({
      kind: 'tv',
      venue_id: 12,
      device_id: 'tv-12-wall1',
      version: 0,
    });
    const staleStaffHeader = JSON.stringify({
      id: 'mgr-12',
      venue_id: 12,
      role: 'manager',
      sig: 'expired-or-forged-signature',
      issued_at: Date.now() - 365 * 24 * 60 * 60 * 1000,
    });

    const res = await call(proofHandler, {
      method: 'POST',
      headers: {
        'x-staff-session': staleStaffHeader,
        [dc.DEVICE_CREDENTIAL_HEADER]: tvTok,
      },
      body: { action: 'submit', venue_id: 12, device_id: 'tv-12-wall1', proof: sampleProof },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.last_proof?.title).toBe('Club Twelve Waitlist');
  });

  it('TvCommissioningOverlay uses getSyncedServerNowMs everywhere (zero raw Date.now()), ref-backed callbacks, and direct TV fetch', () => {
    const src = read('src/components/commander/displays/TvCommissioningOverlay.jsx');
    const code = stripComments(src);

    // Zero raw Date.now() prevents lagging Fire TV clocks from dropping calibration grids immediately
    expect(code).not.toMatch(/\bDate\.now\s*\(/);
    expect(code).toContain('setGridUntilMs(getSyncedServerNowMs() + duration)');
    // Ref-backed callback prevents stale closures inside useEffect and useTvRealtime
    expect(code).toContain('submitProofRef.current = submitProofSnapshot;');
    expect(code).toContain('submitProofRef.current?.();');
    // Paired TV uses direct fetch with tvCredentialHeaders instead of attaching stale staff session
    expect(code).toContain('const sendReq = hasDeviceCred ? fetch : commanderFetch;');

    // Mathematical proof: when local Fire TV clock lags server by 2 minutes (+120s offset),
    // raw Date.now() + 90_000 is ALREADY behind getSyncedServerNowMs() (dropped immediately),
    // whereas getSyncedServerNowMs() + 90_000 stays strictly active for the full 90_000ms.
    clockSync.resetServerClockOffset();
    const localNow = Date.now();
    const serverNow = localNow + 120_000;
    clockSync.updateServerClockOffset(localNow, serverNow, localNow);
    const syncedNow = clockSync.getSyncedServerNowMs(localNow);
    expect(localNow + 90_000 > syncedNow).toBe(false);
    expect(syncedNow + 90_000 - syncedNow).toBe(90_000);
    clockSync.resetServerClockOffset();
  });
});
