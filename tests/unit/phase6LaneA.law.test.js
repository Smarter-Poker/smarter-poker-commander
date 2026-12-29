/**
 * Commander Phase 6 - Lane A Regression & Wiring Laws (LAW-RC59 through LAW-RC63)
 *
 * Covers:
 *   - LAW-RC59: Cashier dynamic mounting of ChipRunnerPanel & FrontMoneyPanel (P6-01, P6-02)
 *   - LAW-RC60: HardwareFleetWidget + 60s SSR-safe hardwareFleetReporter (P6-03)
 *   - LAW-RC61: FloorPaController, EmergencyPaperSheet & Training Simulator wiring (P6-04, P6-05, P6-10)
 *   - LAW-RC62: Dual-custody IRS IRIS XML / Form 8027, Unclaimed Prize Escrow & TD Clock ICM pre-population (P6-07, P6-09, P6-11)
 *   - LAW-RC63: /commander/login First-Load JS lazy split & tsconfig.strict.json expansion (P6-14, P6-15)
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  readBatterySample,
  buildHardwareHeartbeatPayload,
  sendHardwareFleetHeartbeat,
  startHardwareFleetReporter,
} from '../../src/lib/commander/hardwareFleetReporter';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

afterEach(() => {
  vi.useRealTimers();
});

describe('LAW-RC59: Cashier dynamically mounts ChipRunnerPanel & FrontMoneyPanel (P6-01, P6-02)', () => {
  it('pages/commander/cashier.js uses next/dynamic({ ssr: false }) for both panels and exposes tab controls', () => {
    const src = read('pages/commander/cashier.js');
    expect(src).toMatch(/const ChipRunnerPanel = dynamic\(\s*\(\) => import\(['"]\.\.\/\.\.\/src\/components\/commander\/cashier\/ChipRunnerPanel['"]\),\s*\{\s*ssr:\s*false\s*\}/);
    expect(src).toMatch(/const FrontMoneyPanel = dynamic\(\s*\(\) => import\(['"]\.\.\/\.\.\/src\/components\/commander\/cashier\/FrontMoneyPanel['"]\),\s*\{\s*ssr:\s*false\s*\}/);
    expect(src).not.toMatch(/^import\s+ChipRunnerPanel\s+from/m);
    expect(src).not.toMatch(/^import\s+FrontMoneyPanel\s+from/m);
    expect(src).toContain('Chip-Runner Custody');
    expect(src).toContain('Front-Money &amp; FX');
    expect(src).toContain('<ChipRunnerPanel venueId={venueId} />');
    expect(src).toContain('<FrontMoneyPanel venueId={venueId} selectedMemberId={selectedPlayer?.id || \'\'} />');
  });
});

describe('LAW-RC60: Hardware Fleet Watchdog & 60s Client Telemetry Reporter (P6-03)', () => {
  it('system-info.js dynamically mounts HardwareFleetWidget; print-station.js and tablet/[tableNumber].js wire hardwareFleetReporter', () => {
    const sysInfo = read('pages/commander/system-info.js');
    expect(sysInfo).toMatch(/const HardwareFleetWidget = dynamic\(\s*\(\) => import\(['"]\.\.\/\.\.\/src\/components\/commander\/HardwareFleetWidget['"]\),\s*\{\s*ssr:\s*false\s*\}/);
    expect(sysInfo).toContain('<HardwareFleetWidget venueId={staff.venue_id} />');

    const printStation = read('pages/commander/print-station.js');
    expect(printStation).toContain("import('../../src/lib/commander/hardwareFleetReporter')");
    expect(printStation).toContain('startHardwareFleetReporter');
    expect(printStation).toContain("deviceType: 'print_station'");

    const tablet = read('pages/commander/tablet/[tableNumber].js');
    expect(tablet).toContain("import('../../../src/lib/commander/hardwareFleetReporter')");
    expect(tablet).toContain('startHardwareFleetReporter');
    expect(tablet).toContain("deviceType: 'table_tablet'");
  });

  it('readBatterySample reads navigator.getBattery() safely and handles errors without throwing', async () => {
    const okSample = await readBatterySample({
      getBattery: async () => ({ level: 0.42, charging: true }),
    });
    expect(okSample).toEqual({ battery_pct: 42, is_charging: true });

    const errSample = await readBatterySample({
      getBattery: async () => { throw new Error('Battery API blocked'); },
    });
    expect(errSample).toEqual({ battery_pct: null, is_charging: false });

    const missingSample = await readBatterySample(null);
    expect(missingSample).toEqual({ battery_pct: null, is_charging: false });
  });

  it('sendHardwareFleetHeartbeat posts sanitized telemetry to POST /api/system/hardware-fleet and never throws', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    };

    const res = await sendHardwareFleetHeartbeat({
      venueId: 101,
      deviceKey: 'print-station-main',
      label: 'Cage Print Station',
      deviceType: 'print_station',
      printerStatus: () => 'paper_low',
      scannerConnected: true,
      fetchImpl,
      navigatorRef: { getBattery: async () => ({ level: 0.12, charging: false }) },
    });

    expect(res).toEqual({ ok: true, status: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/system/hardware-fleet');
    expect(calls[0].init.method).toBe('POST');
    const body = JSON.parse(calls[0].init.body);
    expect(body.venue_id).toBe(101);
    expect(body.device_key).toBe('print-station-main');
    expect(body.battery_pct).toBe(12);
    expect(body.is_charging).toBe(false);
    expect(body.printer_status).toBe('paper_low');
    expect(body.scanner_connected).toBe(true);

    // Non-throwing on network failure
    const failed = await sendHardwareFleetHeartbeat({
      venueId: 101,
      deviceKey: 'table-tablet-1',
      fetchImpl: async () => { throw new Error('offline'); },
      navigatorRef: null,
    });
    expect(failed).toEqual({ ok: false });

    // Skips cleanly on missing venueId
    const skipped = await sendHardwareFleetHeartbeat({
      venueId: null,
      deviceKey: 'table-tablet-1',
      fetchImpl,
    });
    expect(skipped).toEqual({ ok: false, skipped: true });
  });

  it('startHardwareFleetReporter fires immediately, repeats every 60s, and stops cleanly', async () => {
    vi.useFakeTimers();
    expect(DEFAULT_HEARTBEAT_INTERVAL_MS).toBe(60000);

    let count = 0;
    const stop = startHardwareFleetReporter({
      venueId: 55,
      deviceKey: 'table-tablet-7',
      label: 'Table 7 Tablet',
      deviceType: 'table_tablet',
      fetchImpl: async () => {
        count += 1;
        return { ok: true, status: 200 };
      },
      navigatorRef: null,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(count).toBe(1);

    vi.advanceTimersByTime(60000);
    await Promise.resolve();
    await Promise.resolve();
    expect(count).toBe(2);

    stop();
    vi.advanceTimersByTime(120000);
    await Promise.resolve();
    expect(count).toBe(2);
  });

  it('buildHardwareHeartbeatPayload clamps invalid printer/venue values safely', () => {
    const payload = buildHardwareHeartbeatPayload(
      { venueId: '14', deviceKey: 'dev-1', printerStatus: '  COVER_OPEN ' },
      { battery_pct: 88, is_charging: false }
    );
    expect(payload.venue_id).toBe(14);
    expect(payload.printer_status).toBe('cover_open');
    expect(payload.battery_pct).toBe(88);
  });
});

describe('LAW-RC61: Floor PA, Emergency Paper Sheet & Training Simulator Wiring (P6-04, P6-05, P6-10)', () => {
  it('waitlist desk and waitlist display dynamically mount FloorPaController with ssr: false', () => {
    const desk = read('pages/commander/waitlist/desk.js');
    expect(desk).toMatch(/const FloorPaController = dynamic\(\s*\(\) => import\(['"]\.\.\/\.\.\/\.\.\/src\/components\/commander\/FloorPaController['"]\),\s*\{\s*ssr:\s*false\s*\}/);
    expect(desk).toContain('<FloorPaController />');

    const display = read('pages/commander/displays/waitlist.js');
    expect(display).toMatch(/const FloorPaController = dynamic\(\s*\(\) => import\(['"]\.\.\/\.\.\/\.\.\/src\/components\/commander\/FloorPaController['"]\),\s*\{\s*ssr:\s*false\s*\}/);
    expect(display).toContain('<FloorPaController />');
  });

  it('system-info and dashboard dynamically mount EmergencyPaperSheet with 1-click launch buttons', () => {
    const sysInfo = read('pages/commander/system-info.js');
    expect(sysInfo).toMatch(/const EmergencyPaperSheet = dynamic\(\s*\(\) => import\(['"]\.\.\/\.\.\/src\/components\/commander\/EmergencyPaperSheet['"]\),\s*\{\s*ssr:\s*false\s*\}/);
    expect(sysInfo).toContain('Emergency Paper Floor Sheet');
    expect(sysInfo).toContain('<EmergencyPaperSheet venueId={staff.venue_id} />');

    const dash = read('pages/commander/dashboard.js');
    expect(dash).toMatch(/const EmergencyPaperSheet = dynamic\(\s*\(\) => import\(['"]\.\.\/\.\.\/src\/components\/commander\/EmergencyPaperSheet['"]\),\s*\{\s*ssr:\s*false\s*\}/);
    expect(dash).toContain('Emergency Paper Sheet');
    expect(dash).toContain('<EmergencyPaperSheet venueId={staff.venue_id} />');
  });

  it('dashboard and onboarding link cleanly to /commander/training-simulator', () => {
    const dash = read('pages/commander/dashboard.js');
    expect(dash).toContain('/commander/training-simulator');
    expect(dash).toContain('Training Simulator');

    const onboarding = read('pages/commander/onboarding.js');
    expect(onboarding).toContain('/commander/training-simulator');
    expect(onboarding).toContain('Launch Training Simulator');
  });
});

describe('LAW-RC62: IRS IRIS XML / Form 8027, Unclaimed Escrow & TD Clock ICM Pre-Population (P6-07, P6-09, P6-11)', () => {
  it('tax-compliance.js wires dual-custody POST /api/tax/iris-export (W-2G & 1099-MISC) and GET /api/tax/form-8027 CSV', () => {
    const src = read('pages/commander/reports/tax-compliance.js');
    expect(src).toContain("'/api/tax/iris-export'");
    expect(src).toContain('1099-MISC');
    expect(src).toContain('W-2G');
    expect(src).toContain('approver_pin');
    expect(src).toContain('/api/tax/form-8027?');
    expect(src).toContain("format: 'csv'");
    expect(src).toContain('Export IRS IRIS XML');
    expect(src).toContain('Export Form 8027 / GITCA CSV');
  });

  it('td/[tournamentId]/payouts.js wires Unclaimed Prize Escrow move & claim actions', () => {
    const src = read('pages/commander/td/[tournamentId]/payouts.js');
    expect(src).toContain('/unclaimed-escrow');
    expect(src).toContain('Move Unpaid Winner To Escrow');
    expect(src).toContain('Claim Escrowed Prize');
    expect(src).toContain("action: 'escrow'");
    expect(src).toContain("action: 'claim'");
  });

  it('td/[tournamentId]/clock.js passes mapped live seated entries into IcmChopButton instead of players={[]}', () => {
    const src = read('pages/commander/td/[tournamentId]/clock.js');
    expect(src).not.toMatch(/<IcmChopButton[\s\S]{0,600}players=\{\[\]\}/);
    expect(src).toContain('entry_id: e.id ?? e.entry_id');
    expect(src).toContain('member_id: e.member_id ?? e.player_id ?? null');
    expect(src).toContain('player_name:');
    expect(src).toContain('current_chips:');
  });
});

describe('LAW-RC63: Login First-Load Budget Split & Strict TypeScript Expansion (P6-14, P6-15)', () => {
  it('pages/commander/login.js drops lucide-react and lazy-loads secondary auth helpers', () => {
    const src = read('pages/commander/login.js');
    expect(src).not.toMatch(/from\s+['"]lucide-react['"]/);
    expect(src).not.toMatch(/^import\s+.*from\s+['"]\.\.\/\.\.\/src\/lib\/commander\/deviceClub['"]/m);
    expect(src).not.toMatch(/^import\s+.*from\s+['"]\.\.\/\.\.\/src\/lib\/authFlowMonitor['"]/m);
    expect(src).not.toMatch(/^import\s+.*from\s+['"]\.\.\/\.\.\/src\/lib\/commander\/staleStaffSession['"]/m);
    expect(src).toContain("import('../../src/lib/commander/loginLazyHelpers')");
    expect(src).toContain("import('../../src/components/commander/auth/LoginAuthModals')");
  });

  it('tsconfig.strict.json includes Phase-5/6 financial, tax, escrow, and hardware reporter modules', () => {
    const cfg = JSON.parse(read('tsconfig.strict.json'));
    const include = Array.isArray(cfg.include) ? cfg.include : [];
    for (const file of [
      'src/lib/commander/icmCalculator.js',
      'src/lib/commander/fxRates.js',
      'src/lib/commander/irsIrisGenerator.js',
      'src/lib/commander/unclaimedPrizeEscrow.js',
      'src/lib/commander/hardwareFleetReporter.js',
      'pages/api/tax/form-8027.js',
    ]) {
      expect(include, `tsconfig.strict.json must include ${file}`).toContain(file);
    }
  });
});
