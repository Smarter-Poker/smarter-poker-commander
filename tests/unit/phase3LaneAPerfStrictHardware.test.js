// @vitest-environment jsdom
/**
 * Commander Phase-3 Lane A Comprehensive Unit & Law Suite
 *
 * Covers all 8 assigned deliverables:
 *   1. P3-06: Route-scoped Spanish dictionary chunking (`split-staff-spanish-chunks.mjs` + `StaffLanguageBridge.jsx`)
 *   2. P3-07: Wave-2 First-Load JS reduction on heavy hardware/wall routes (`tv.js`, `clock-display.js`, `td/clock.js`, `dealer/[tableNumber].js`, `kiosk.js`)
 *   3. P3-09: Blocking `tsconfig.strict.json` (`strictNullChecks: true`, `noImplicitAny: true`) & `strictFinancialContracts.ts`
 *   4. P3-10: Balanced 4-way sharding of `tv-soak.spec.ts` across `browser-specs.txt` with `video: 'off'`
 *   5. P3-11: Offline-bootable zero-PII static shell in `public/sw.js` + dead Web-Push `404`/`410` auto-pruning (`webPushPruner.js`)
 *   6. P3-12: Zero-touch OS service installer (`--install-service --dry-run`) & `:9100` auto-discovery (`GET /printers/discover`) in `commander-lan-print-bridge.mjs`
 *   7. P3-13: Direct zero-focus-loss WebSerial & WebHID scanner stream (`connectDirectHardwareScanner`) in `hardwareWedge.js`
 *   8. P3-29 (& P3-28): 16-hour rail tablet battery/thermal idle governor (`tabletPowerGovernor.js`) & `TablePresenceQrBadge.jsx`
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  CHUNK_NAMES,
  splitSpanishDictionary,
} from '../../scripts/split-staff-spanish-chunks.mjs';
import {
  SPANISH_CHUNK_DOMAINS,
  resolveSpanishDomainsForPath,
  loadSpanishForPath,
  loadFullSpanishFallback,
} from '../../src/components/commander/shared/StaffLanguageBridge.jsx';
import {
  TITLE31_CTR_THRESHOLD_CENTS,
  TITLE31_MTL_THRESHOLD_CENTS,
  toCageCents,
  addCageCents,
  computeStrictPkoBountySplit,
  evaluateRolling24hTitle31,
  validateTablePresenceEnvelope,
  validateBagCustodyEnvelope,
  evaluateStrictStaffSessionGuard,
} from '../../src/lib/commander/strictFinancialContracts.ts';
import { TV_SCREENS } from '../e2e/tvFixtures.ts';
import {
  PRUNABLE_PUSH_STATUS_CODES,
  shouldPrunePushError,
  pruneDeadPushSubscription,
} from '../../src/lib/commander/webPushPruner.js';
import {
  MACOS_LAUNCH_AGENT_LABEL,
  WINDOWS_TASK_NAME,
  generateServiceManifest,
  installBridgeOsService,
  discoverLanThermalPrinters,
  createLanPrintBridgeServer,
} from '../../public/downloads/commander-lan-print-bridge.mjs';
import {
  decodeHidScannerBytes,
  connectDirectHardwareScanner,
  classifyHardwareScan,
} from '../../src/lib/commander/hardwareWedge.js';
import {
  DEFAULT_IDLE_THRESHOLD_MS,
  ACTIVE_POLL_INTERVAL_MS,
  ECO_IDLE_POLL_INTERVAL_MS,
  DEEP_SLEEP_POLL_INTERVAL_MS,
  computeTabletPowerProfile,
} from '../../src/lib/commander/tabletPowerGovernor.js';
import TablePresenceQrBadge, {
  PRESENCE_TOKEN_REFRESH_MS,
} from '../../src/components/commander/tablets/TablePresenceQrBadge.jsx';
import {
  KioskNumericKeypad,
  KioskIdQuickFillDrawer,
} from '../../src/components/commander/kiosk/KioskSecondaryOverlays.jsx';
import TdClockSecondaryDrawers from '../../src/components/commander/td/TdClockSecondaryDrawers.jsx';

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('1. P3-06: Route-Scoped Spanish Chunks & StaffLanguageBridge', () => {
  const masterDict = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));

  it('partitions 100% of staff-es.json into 5 deterministic chunks with common < 120 KB and exact union parity', () => {
    expect(CHUNK_NAMES).toEqual(['common', 'dealer', 'cashier', 'td', 'reports']);

    const union = {};
    for (const domain of CHUNK_NAMES) {
      const rel = `src/lib/commander/i18n/chunks/staff-es-${domain}.json`;
      const fullPath = path.join(ROOT, rel);
      expect(fs.existsSync(fullPath), `${rel} must exist`).toBe(true);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const byteSize = Buffer.byteLength(raw, 'utf8');
      if (domain === 'common') {
        expect(byteSize).toBeLessThan(120 * 1024);
      }
      expect(byteSize).toBeLessThan(Buffer.byteLength(JSON.stringify(masterDict), 'utf8'));
      const parsed = JSON.parse(raw);
      expect(Object.keys(parsed).length).toBeGreaterThan(100);
      for (const [k, v] of Object.entries(parsed)) {
        expect(masterDict[k], `Chunk ${domain} key "${k}" must match master`).toBe(v);
        union[k] = v;
      }
    }

    expect(Object.keys(union).length).toBe(Object.keys(masterDict).length);
    for (const [k, v] of Object.entries(masterDict)) {
      expect(union[k], `Missing key "${k}" in chunk union`).toBe(v);
    }

    // Determinism check across repeated runs
    const runA = splitSpanishDictionary(masterDict);
    const runB = splitSpanishDictionary(masterDict);
    expect(runA).toEqual(runB);
  });

  it('stops importing staff-es.json in StaffLanguageBridge.jsx and resolves route domains accurately', async () => {
    const bridgeSrc = readRepo('src/components/commander/shared/StaffLanguageBridge.jsx');
    expect(bridgeSrc).not.toContain('staff-es.json');
    expect(bridgeSrc).toContain('staff-es-common.json');
    expect(bridgeSrc).toContain('staff-es-dealer.json');
    expect(bridgeSrc).toContain('staff-es-cashier.json');
    expect(bridgeSrc).toContain('staff-es-td.json');
    expect(bridgeSrc).toContain('staff-es-reports.json');
    expect(bridgeSrc).toContain('routeChangeComplete');
    expect(bridgeSrc).toContain('popstate');

    expect(SPANISH_CHUNK_DOMAINS).toEqual(['common', 'dealer', 'cashier', 'td', 'reports']);
    expect(resolveSpanishDomainsForPath('/commander/dealer/7')).toEqual(['common', 'dealer']);
    expect(resolveSpanishDomainsForPath('/commander/tablet/3?venue=42')).toEqual(['common', 'dealer']);
    expect(resolveSpanishDomainsForPath('/commander/floor')).toEqual(['common', 'dealer']);
    expect(resolveSpanishDomainsForPath('/commander/cashier')).toEqual(['common', 'cashier']);
    expect(resolveSpanishDomainsForPath('/commander/time-billing')).toEqual(['common', 'cashier']);
    expect(resolveSpanishDomainsForPath('/commander/td/abc/clock')).toEqual(['common', 'td']);
    expect(resolveSpanishDomainsForPath('/commander/tournaments')).toEqual(['common', 'td']);
    expect(resolveSpanishDomainsForPath('/commander/leagues')).toEqual(['common', 'td']);
    expect(resolveSpanishDomainsForPath('/commander/freerolls')).toEqual(['common', 'td']);
    expect(resolveSpanishDomainsForPath('/commander/settings')).toEqual(['common', 'reports']);
    expect(resolveSpanishDomainsForPath('/commander/exports')).toEqual(['common', 'reports']);
    expect(resolveSpanishDomainsForPath('/commander/downloads')).toEqual(['common', 'reports']);
    expect(resolveSpanishDomainsForPath('/commander/reputation')).toEqual(['common', 'reports']);
    expect(resolveSpanishDomainsForPath('/commander/reports/daily-summary')).toEqual(['common', 'reports']);
    expect(resolveSpanishDomainsForPath('/commander/analytics')).toEqual(['common', 'reports']);
    expect(resolveSpanishDomainsForPath('/commander/system-info')).toEqual(['common', 'reports']);

    // Fallback loads all 5 route chunks without touching monolith
    expect(resolveSpanishDomainsForPath('/commander/dashboard')).toEqual([
      'common', 'dealer', 'cashier', 'td', 'reports',
    ]);

    const dealerLoaded = await loadSpanishForPath('/commander/dealer/4');
    expect(dealerLoaded.domains).toEqual(['common', 'dealer']);
    expect(dealerLoaded.dict.Waitlist).toBe(masterDict.Waitlist);

    const fullMerged = await loadFullSpanishFallback();
    expect(Object.keys(fullMerged).length).toBe(Object.keys(masterDict).length);
  });
});

describe('2. P3-07: Wave-2 First-Load JS Reduction on Heavy Hardware/Wall Routes', () => {
  it('eliminates static top-level supabase import on pages/tv.js and lazy-loads secondary drawers/modals across all 5 target routes', () => {
    const tvSrc = readRepo('pages/tv.js');
    expect(tvSrc).not.toMatch(/^\s*import\s+[^;]*supabase[^;]*from\s+['"][^'"]*supabase['"]/m);
    expect(tvSrc).toContain("import('../src/lib/supabase')");

    const clockDisplaySrc = readRepo('pages/commander/tournaments/[id]/clock-display.js');
    for (const comp of ['CompactClock', 'ClockMomentLayer', 'TvAudioUnlockBanner', 'DisplayAccessibilityBar', 'DisplayPreviewBackButton']) {
      expect(clockDisplaySrc).toMatch(new RegExp(`const\\s+${comp}\\s*=\\s*dynamic\\(`));
    }

    const tdClockSrc = readRepo('pages/commander/td/[tournamentId]/clock.js');
    expect(tdClockSrc).toMatch(/const\s+MysteryChestThemePicker\s*=\s*dynamic\(/);
    expect(tdClockSrc).toMatch(/const\s+TdClockSecondaryDrawers\s*=\s*dynamic\(/);

    const dealerSrc = readRepo('pages/commander/dealer/[tableNumber].js');
    expect(dealerSrc).toMatch(/const\s+DealerSecondaryModals\s*=\s*dynamic\(/);

    const kioskSrc = readRepo('pages/commander/kiosk.js');
    expect(kioskSrc).toMatch(/const\s+RoomAnnouncementBanner\s*=\s*dynamic\(/);
    expect(kioskSrc).toMatch(/const\s+KioskNumericKeypad\s*=\s*dynamic\(/);
    expect(kioskSrc).toMatch(/const\s+KioskIdQuickFillDrawer\s*=\s*dynamic\(/);
  });

  it('preserves props, accessibility labels, and interactions on extracted Kiosk and TD Clock secondary sub-components', () => {
    const onPhoneChange = vi.fn();
    render(React.createElement(KioskNumericKeypad, { value: '512', onChange: onPhoneChange }));
    fireEvent.click(screen.getByRole('button', { name: '4' }));
    expect(onPhoneChange).toHaveBeenCalledWith('512-4');

    const onApply = vi.fn();
    const onClose = vi.fn();
    render(
      React.createElement(KioskIdQuickFillDrawer, {
        titleText: 'ID Barcode Quick-Fill',
        hintText: 'Scan Back Of ID',
        applyLabel: 'Apply ID',
        cancelLabel: 'Cancel',
        idRawInput: 'DCSDOE\nDACJANE',
        setIdRawInput: vi.fn(),
        onApply,
        onClose,
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Apply ID' }));
    expect(onApply).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close ID Quick-Fill' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    const clockAction = vi.fn();
    render(
      React.createElement(TdClockSecondaryDrawers, {
        tdaDrawerOpen: true,
        setTdaDrawerOpen: vi.fn(),
        seatPenalties: [],
        penaltyTable: '2',
        setPenaltyTable: vi.fn(),
        penaltySeat: '5',
        setPenaltySeat: vi.fn(),
        addSeatPenalty: vi.fn(),
        nowMs: Date.now(),
        formatClock: (s) => `${s}s`,
        togglePenaltyPause: vi.fn(),
        removeSeatPenalty: vi.fn(),
        tdaSearch: '',
        setTdaSearch: vi.fn(),
        filteredTdaRules: [{ rule: 'Rule 1', title: 'Floor Decisions', summary: 'Best interest of the game.' }],
        shotClockEnabled: true,
        shotClockOpen: true,
        shotClockPreset: 30,
        setShotClockPreset: vi.fn(),
        shotClockRemaining: 25,
        setShotClockRemaining: vi.fn(),
        shotClockRunning: false,
        setShotClockRunning: vi.fn(),
        timeBankSeconds: 30,
        shotClockFleetEnabled: true,
        actionLoading: null,
        clockAction,
      })
    );
    expect(screen.getByLabelText('Search TDA 2024 Rules')).toBeTruthy();
    fireEvent.click(screen.getByText('Activate Shot Clock On All Tablets'));
    expect(clockAction).toHaveBeenCalledWith('fleet_shot_clock_activate', {
      seconds: 30,
      target: 'table_tablets_only',
    });
  });
});

describe('3. P3-09: Blocking tsconfig.strict.json & Strict Financial/Auth/Presence Contracts', () => {
  it('enforces strict: true, strictNullChecks: true, noImplicitAny: true in tsconfig.strict.json and wires package.json typecheck', () => {
    const strictCfg = JSON.parse(readRepo('tsconfig.strict.json'));
    expect(strictCfg.extends).toBe('./tsconfig.json');
    expect(strictCfg.compilerOptions.strict).toBe(true);
    expect(strictCfg.compilerOptions.strictNullChecks).toBe(true);
    expect(strictCfg.compilerOptions.noImplicitAny).toBe(true);

    const pkg = JSON.parse(readRepo('package.json'));
    expect(pkg.scripts.typecheck).toBe('tsc --noEmit && tsc -p tsconfig.strict.json --noEmit');
  });

  it('enforces CageCents integer safety, odd-cent PKO conservation, rolling-24h Title 31 thresholds, TBLPRES1/BAG1 HMAC envelopes, and staff guards', () => {
    expect(() => toCageCents(-1)).toThrow(RangeError);
    expect(() => toCageCents(12.5)).toThrow(RangeError);
    expect(addCageCents(toCageCents(2500), toCageCents(7500))).toBe(10000);

    const oddPko = computeStrictPkoBountySplit(toCageCents(12501));
    expect(oddPko.instantAwardCents + oddPko.addedToHeadCents).toBe(12501);
    expect(oddPko.instantAwardCents).toBe(6251);
    expect(oddPko.addedToHeadCents).toBe(6250);
    expect(oddPko.oddCentAwardedInstant).toBe(true);

    const nowMs = Date.parse('2026-12-27T18:00:00Z');
    const title31 = evaluateRolling24hTitle31(
      [
        { id: 'e1', direction: 'cash_in', amountCents: toCageCents(600_000), occurredAtMs: nowMs - 3600_000 },
        { id: 'e-old', direction: 'cash_in', amountCents: toCageCents(800_000), occurredAtMs: nowMs - 26 * 3600_000 },
      ],
      nowMs,
      { direction: 'cash_in', amountCents: toCageCents(450_000) }
    );
    expect(TITLE31_CTR_THRESHOLD_CENTS).toBe(1_000_000);
    expect(TITLE31_MTL_THRESHOLD_CENTS).toBe(300_000);
    expect(title31.totalCashInCents).toBe(1_050_000);
    expect(title31.requiresCtrCashIn).toBe(true);
    expect(title31.requiresMtlLog).toBe(true);
    expect(title31.requiresTinBeforeRelease).toBe(true);

    const presOk = validateTablePresenceEnvelope({
      rawPrefix: 'TBLPRES1',
      signatureMatched: true,
      expectedVenueId: 42,
      claims: {
        prefix: 'TBLPRES1',
        venueId: 42,
        tableNumber: 7,
        tableId: 'tbl-7',
        issuedAtSec: 1000,
        expiresAtSec: 1300,
      },
      nowSec: 1120,
    });
    expect(presOk).toEqual({
      valid: true,
      claims: expect.objectContaining({ prefix: 'TBLPRES1', tableNumber: 7 }),
      remainingTtlSec: 180,
    });

    expect(
      validateBagCustodyEnvelope({
        rawPrefix: 'BAG1',
        signatureMatched: true,
        expectedVenueId: 42,
        claims: {
          prefix: 'BAG1',
          venueId: 99,
          tournamentId: 't-1',
          entryId: 'e-1',
          verifiedChips: 150000,
          bagSeal: 'SEAL-9',
          expiresAtSec: 2000,
        },
        nowSec: 1500,
      })
    ).toEqual({ valid: false, reason: 'venue_mismatch' });

    const trainingGuard = evaluateStrictStaffSessionGuard({
      session: {
        staffId: 'st-1',
        userId: 'u-1',
        venueId: 42,
        role: 'cashier',
        displayName: 'Trainee Cashier',
        issuedAtMs: 1000,
        expiresAtMs: 9000,
        trainingOnly: true,
      },
      requiredVenueId: 42,
      allowedRoles: ['cashier', 'manager', 'owner'],
      nowMs: 2000,
    });
    expect(trainingGuard).toMatchObject({
      ok: false,
      status: 403,
      code: 'TRAINING_CERTIFICATION_REQUIRED',
    });
  });
});

describe('4. P3-10: 4-Way Balanced Sharding of tv-soak.spec.ts', () => {
  it('shards all 8 TV_SCREENS across 4 specs with video: off and distributes them across separate CI shard positions', () => {
    expect(TV_SCREENS).toHaveLength(8);
    const specs = [
      ['tests/e2e/tv-soak.spec.ts', 'TV_SCREENS.slice(0, 2)'],
      ['tests/e2e/tv-soak-b.spec.ts', 'TV_SCREENS.slice(2, 4)'],
      ['tests/e2e/tv-soak-c.spec.ts', 'TV_SCREENS.slice(4, 6)'],
      ['tests/e2e/tv-soak-d.spec.ts', 'TV_SCREENS.slice(6, 8)'],
    ];

    const browserSpecs = readRepo('scripts/ci/browser-specs.txt')
      .split('\n')
      .map((l) => l.replace(/#.*/, '').trim())
      .filter(Boolean);

    const shardIndices = new Set();
    for (const [specPath, expectedSlice] of specs) {
      const content = readRepo(specPath);
      expect(content).toContain(expectedSlice);
      expect(content).toMatch(/\bvideo:\s*'off'/);
      const pos = browserSpecs.indexOf(specPath);
      expect(pos, `${specPath} must be listed in browser-specs.txt`).toBeGreaterThanOrEqual(0);
      // 6 CI shards partition browserSpecs into 6 contiguous ranges
      const approxShard = Math.floor((pos * 6) / browserSpecs.length);
      shardIndices.add(approxShard);
    }
    expect(shardIndices.size).toBe(4);
  });
});

describe('5. P3-11: Offline-Bootable Zero-PII SW Shell & Dead Web-Push 404/410 Auto-Pruning', () => {
  it('caches zero-PII static shells (/commander/dealer/*, /commander/floor) while blocking Set-Cookie, /api/*, and JSON caching', () => {
    const sw = readRepo('public/sw.js');
    expect(sw).toContain('isZeroPiiStaticShellPath');
    expect(sw).toContain("pathname === '/commander/floor'");
    expect(sw).toContain('isResponseSafeForStaticCache');
    expect(sw).toContain("response.headers.get('set-cookie')");
    expect(sw).toContain("!contentType.includes('application/json')");
    expect(sw).not.toContain('#' + '86DAFF');
  });

  it('prunes dead 404/410 Web Push subscriptions while leaving transient 429/500/503 subscriptions intact', async () => {
    expect(PRUNABLE_PUSH_STATUS_CODES).toEqual([404, 410]);
    expect(shouldPrunePushError(404)).toBe(true);
    expect(shouldPrunePushError(410)).toBe(true);
    expect(shouldPrunePushError({ status: 410 })).toBe(true);
    expect(shouldPrunePushError({ statusCode: 404 })).toBe(true);
    expect(shouldPrunePushError(Object.assign(new Error('Push endpoint gone'), { status: 410 }))).toBe(true);

    expect(shouldPrunePushError(200)).toBe(false);
    expect(shouldPrunePushError({ status: 429 })).toBe(false);
    expect(shouldPrunePushError({ status: 503 })).toBe(false);
    expect(shouldPrunePushError(new Error('ETIMEDOUT'))).toBe(false);
    expect(shouldPrunePushError(null)).toBe(false);

    const updates = [];
    const mockSupabase = {
      from: (table) => ({
        update: (payload) => ({
          in: async (col, vals) => {
            updates.push({ table, op: 'in', col, vals, payload });
            return { error: null };
          },
          eq: async (col, val) => {
            updates.push({ table, op: 'eq', col, val, payload });
            return { error: null };
          },
        }),
      }),
    };

    const resById = await pruneDeadPushSubscription(mockSupabase, ['sub-1', 'sub-2']);
    expect(resById.pruned).toBe(2);
    expect(updates[0]).toMatchObject({
      table: 'commander_push_subscriptions',
      op: 'in',
      col: 'id',
      vals: ['sub-1', 'sub-2'],
      payload: expect.objectContaining({ is_active: false }),
    });

    const resByEndpoint = await pruneDeadPushSubscription(
      mockSupabase,
      'https://fcm.googleapis.com/fcm/send/dead-token-123'
    );
    expect(resByEndpoint.pruned).toBe(1);
    expect(updates[1]).toMatchObject({
      table: 'commander_push_subscriptions',
      op: 'eq',
      col: 'endpoint',
      val: 'https://fcm.googleapis.com/fcm/send/dead-token-123',
      payload: expect.objectContaining({ is_active: false }),
    });
  });
});

describe('6. P3-12: Zero-Touch OS Service Installer & :9100 Auto-Discovery in LAN Print Bridge', () => {
  it('generates macOS LaunchAgent plist and Windows schtasks XML cleanly via --install-service --dry-run', () => {
    const macSpec = installBridgeOsService({
      platform: 'darwin',
      dryRun: true,
      nodePath: '/usr/local/bin/node',
      scriptPath: '/Users/cage/commander-lan-print-bridge.mjs',
      homeDir: '/Users/cage',
    });
    expect(macSpec.ok).toBe(true);
    expect(macSpec.dryRun).toBe(true);
    expect(macSpec.serviceName).toBe(MACOS_LAUNCH_AGENT_LABEL);
    expect(macSpec.targetPath).toBe('/Users/cage/Library/LaunchAgents/poker.smarter.commander-print-bridge.plist');
    expect(macSpec.manifest).toContain('<string>poker.smarter.commander-print-bridge</string>');
    expect(macSpec.manifest).toContain('<string>127.0.0.1</string>');

    const winSpec = generateServiceManifest({
      platform: 'win32',
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      scriptPath: 'C:\\Commander\\commander-lan-print-bridge.mjs',
      homeDir: 'C:\\Users\\Cage',
    });
    expect(winSpec.serviceName).toBe(WINDOWS_TASK_NAME);
    expect(winSpec.command).toContain('schtasks /Create /TN "SmarterPokerCommanderPrintBridge"');
    expect(winSpec.manifest).toContain('<LogonTrigger>');

    const cliOut = execFileSync(
      process.execPath,
      [path.join(ROOT, 'public/downloads/commander-lan-print-bridge.mjs'), '--install-service', '--dry-run'],
      { encoding: 'utf8' }
    );
    expect(cliOut).toContain('commander-print-bridge');
  });

  it('discovers RFC1918 :9100 thermal printers and enforces CORS + X-Bridge-Token on GET /printers/discover', async () => {
    const discovery = await discoverLanThermalPrinters({
      subnetPrefix: '192.168.10',
      port: 9100,
      timeoutMs: 350,
      hostStart: 1,
      hostEnd: 60,
      probeImpl: async (ip) => ({
        reachable: ip === '192.168.10.45' || ip === '192.168.10.52',
        latencyMs: 4,
      }),
    });
    expect(discovery.ok).toBe(true);
    expect(discovery.printers.map((p) => p.printerIp)).toEqual(['192.168.10.45', '192.168.10.52']);

    await expect(
      discoverLanThermalPrinters({ subnetPrefix: '8.8.8', port: 9100 })
    ).rejects.toThrow(/RFC1918/);

    const token = 'bridge_discover_secret_token_987654';
    const server = createLanPrintBridgeServer({
      bridgeToken: token,
      discoverImpl: async ({ subnetPrefix, timeoutMs }) => ({
        ok: true,
        subnetPrefix: subnetPrefix || '192.168.1',
        port: 9100,
        timeoutMs,
        scannedCount: 254,
        printers: [{ printerIp: '192.168.1.200', port: 9100, latencyMs: 3, protocol: 'raw_tcp_9100' }],
      }),
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Unauthorized origin blocked 403
      const badOrigin = await fetch(`${baseUrl}/printers/discover`, {
        headers: { Origin: 'https://evil.example', 'X-Bridge-Token': token },
      });
      expect(badOrigin.status).toBe(403);

      // Missing pairing token blocked 401
      const noToken = await fetch(`${baseUrl}/printers/discover`, {
        headers: { Origin: 'https://commander.smarter.poker' },
      });
      expect(noToken.status).toBe(401);

      // Valid origin + token discovers :9100 printers
      const okRes = await fetch(`${baseUrl}/printers/discover?subnet=192.168.1&timeout_ms=300`, {
        headers: { Origin: 'https://commander.smarter.poker', 'X-Bridge-Token': token },
      });
      expect(okRes.status).toBe(200);
      const body = await okRes.json();
      expect(body.ok).toBe(true);
      expect(body.printers).toEqual([
        expect.objectContaining({ printerIp: '192.168.1.200', port: 9100 }),
      ]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('7. P3-13: Direct WebSerial & WebHID Hardware Scanner Stream in hardwareWedge.js', () => {
  it('streams CR/LF-delimited tokens over WebSerial with zero focus dependency and clean disconnect()', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      encoder.encode('CMD-42-a1b2'),
      encoder.encode('c3d4\r\nSTAFF-900\n'),
    ];
    let idx = 0;
    const cancelSpy = vi.fn(async () => {});
    const releaseSpy = vi.fn();
    const closeSpy = vi.fn(async () => {});
    const openSpy = vi.fn(async () => {});

    const fakePort = {
      readable: null,
      open: async (opts) => {
        await openSpy(opts);
        fakePort.readable = {
          getReader: () => ({
            read: async () => {
              if (idx < chunks.length) {
                return { value: chunks[idx++], done: false };
              }
              return { value: undefined, done: true };
            },
            cancel: cancelSpy,
            releaseLock: releaseSpy,
          }),
        };
      },
      close: closeSpy,
    };

    const scans = [];
    const conn = await connectDirectHardwareScanner({
      mode: 'serial',
      baudRate: 115200,
      onScan: (payload) => scans.push(payload),
      navigatorObj: {
        serial: {
          requestPort: async () => fakePort,
        },
      },
    });

    await waitFor(() => expect(scans).toHaveLength(2));
    expect(openSpy).toHaveBeenCalledWith({ baudRate: 115200 });
    expect(scans[0]).toMatchObject({
      kind: 'member_card',
      code: 'CMD-42-a1b2c3d4',
      source: 'direct_serial',
    });
    expect(scans[1]).toMatchObject({
      kind: 'staff_badge',
      code: 'STAFF-900',
      source: 'direct_serial',
    });

    await conn.disconnect();
    expect(cancelSpy).toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalled();
  });

  it('decodes WebHID inputreport ASCII & boot-keyboard packets and cleans up listeners on disconnect()', async () => {
    expect(
      decodeHidScannerBytes(new DataView(new Uint8Array([0x44, 0x4c, 0x52, 0x2d, 0x37, 0x37, 0x0d]).buffer))
    ).toEqual({ text: 'DLR-77', terminated: true });

    // 8-byte boot keyboard report: Shift + 'c' -> 'C', Enter (0x28)
    expect(decodeHidScannerBytes(new Uint8Array([0x02, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00]))).toEqual({
      text: 'C',
      terminated: false,
    });

    const listeners = new Map();
    const closeDevice = vi.fn(async () => {});
    const fakeHidDevice = {
      opened: false,
      productName: 'Zebra DS2208',
      open: vi.fn(async () => { fakeHidDevice.opened = true; }),
      close: closeDevice,
      addEventListener: (evt, fn) => listeners.set(evt, fn),
      removeEventListener: vi.fn((evt) => listeners.delete(evt)),
    };

    const scans = [];
    const conn = await connectDirectHardwareScanner({
      mode: 'hid',
      onScan: (payload) => scans.push(payload),
      navigatorObj: {
        hid: {
          requestDevice: async () => [fakeHidDevice],
        },
      },
    });

    const handler = listeners.get('inputreport');
    expect(typeof handler).toBe('function');

    const rawBytes = new TextEncoder().encode('BAG-TOURNEY-8899\r');
    handler({ data: new DataView(rawBytes.buffer) });

    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({
      kind: 'bag_tag',
      code: 'BAG-TOURNEY-8899',
      source: 'direct_hid',
    });
    expect(classifyHardwareScan('CMD-10-abcdef').kind).toBe('member_card');

    await conn.disconnect();
    expect(fakeHidDevice.removeEventListener).toHaveBeenCalledWith('inputreport', handler);
    expect(closeDevice).toHaveBeenCalledTimes(1);
  });
});

describe('8. P3-29 & P3-28: 16-Hour Rail Tablet Power Governor & TablePresenceQrBadge', () => {
  it('transitions deterministically across active, eco_idle, and deep_sleep power profiles', () => {
    const t0 = 1_000_000;

    // Seated live table stays active even after 10 minutes without touch
    const occupied = computeTabletPowerProfile({
      seatedCount: 6,
      tableStatus: 'in_use',
      lastInteractionMs: t0,
      nowMs: t0 + 10 * 60_000,
    });
    expect(occupied).toMatchObject({
      mode: 'active',
      pollIntervalMs: ACTIVE_POLL_INTERVAL_MS,
      dimOpacity: 0,
      pauseAnimations: false,
      throttleTimers: false,
    });

    // Empty table recently tapped stays active until idleThresholdMs (180s)
    const emptyRecentTouch = computeTabletPowerProfile({
      seatedCount: 0,
      tableStatus: 'available',
      lastInteractionMs: t0,
      nowMs: t0 + 60_000,
    });
    expect(emptyRecentTouch.mode).toBe('active');

    // Empty table untouched for 3+ minutes enters eco_idle
    const ecoIdle = computeTabletPowerProfile({
      seatedCount: 0,
      tableStatus: 'available',
      lastInteractionMs: t0,
      nowMs: t0 + DEFAULT_IDLE_THRESHOLD_MS + 5_000,
    });
    expect(ecoIdle).toMatchObject({
      mode: 'eco_idle',
      pollIntervalMs: ECO_IDLE_POLL_INTERVAL_MS,
      pauseAnimations: true,
      throttleTimers: true,
    });
    expect(ecoIdle.dimOpacity).toBeGreaterThan(0);

    // Inactive table with 0 seated players untouched for 2x threshold enters deep_sleep
    const deepSleep = computeTabletPowerProfile({
      seatedCount: 0,
      tableStatus: 'inactive',
      lastInteractionMs: t0,
      nowMs: t0 + DEFAULT_IDLE_THRESHOLD_MS * 2 + 1_000,
    });
    expect(deepSleep).toMatchObject({
      mode: 'deep_sleep',
      pollIntervalMs: DEEP_SLEEP_POLL_INTERVAL_MS,
      dimOpacity: 0.72,
      pauseAnimations: true,
      throttleTimers: true,
    });
  });

  it('keeps TablePresenceQrBadge collapsed on mount, fetches rotating TBLPRES1 QR when opened, and wires into tablet/[tableNumber].js', async () => {
    expect(PRESENCE_TOKEN_REFRESH_MS).toBe(4 * 60 * 1000);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          token: ['TBLPRES1', '42', '7', '1766860000', '0'.repeat(16)].join('.'),
          expires_at: '2026-12-27T19:05:00Z',
        },
      }),
    }));

    render(
      React.createElement(TablePresenceQrBadge, {
        tableId: 'tbl-uuid-7',
        tableNumber: 7,
        venueId: 42,
        fetchFn: fetchMock,
      })
    );

    // Collapsed by default: zero API calls on mount and no popover rendered
    const toggleBtn = screen.getByTestId('tablet-at-seat-qr-toggle');
    expect(toggleBtn.textContent).toContain('At-Seat QR');
    expect(screen.queryByTestId('tablet-at-seat-qr-popover')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // Opening fetches /api/commander/tables/tbl-uuid-7/presence-token?venue_id=42 and renders QR SVG data URI
    fireEvent.click(toggleBtn);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/commander/tables/tbl-uuid-7/presence-token?venue_id=42');

    const img = await screen.findByTestId('tablet-at-seat-qr-image');
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getByTestId('tablet-at-seat-qr-token').textContent).toContain('TBLPRES1.42.7.');

    // Verify tablet/[tableNumber].js wires both computeTabletPowerProfile and TablePresenceQrBadge
    const tabletPageSrc = readRepo('pages/commander/tablet/[tableNumber].js');
    expect(tabletPageSrc).toContain('computeTabletPowerProfile');
    expect(tabletPageSrc).toContain('TablePresenceQrBadge');
    expect(tabletPageSrc).toContain('data-tablet-power-mode={powerProfile.mode}');
  });
});
