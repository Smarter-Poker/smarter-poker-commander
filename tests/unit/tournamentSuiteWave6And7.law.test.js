import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as wave6 from '../../src/lib/commander/tournamentOperationsWave6.js';
import * as wave7 from '../../src/lib/commander/tournamentOperationsWave7.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Club Commander Tournament Suite — Waves 6 & 7 Law & Integration Contracts', () => {
  it('all Wave 6 and Wave 7 pure engines survive null/undefined inputs without throwing', () => {
    for (const mod of [wave6, wave7]) {
      for (const [name, fn] of Object.entries(mod)) {
        if (typeof fn !== 'function') continue;
        expect(() => fn(null), `${name}(null)`).not.toThrow();
        expect(() => fn(undefined), `${name}(undefined)`).not.toThrow();
      }
    }
  });

  it('wires Wave 6 & Wave 7 backend telemetry, Realtime broadcast, ICS feed, and actions cleanly', () => {
    const clockApi = read('pages/api/tournaments/[id]/clock.js');
    expect(clockApi).toContain('wave6_telemetry');
    expect(clockApi).toContain('wave7_telemetry');
    expect(clockApi).toContain('record_chip_race');
    expect(clockApi).toContain('record_bsf_forfeiture');
    expect(clockApi).toContain('ingest_rfid_snapshot');
    expect(clockApi).toContain('dispatch_lifecycle_cadence');
    expect(clockApi).not.toContain('record_comp_accrual');

    const indexApi = read('pages/api/tournaments/index.js');
    expect(indexApi).toContain('buildTournamentSeriesIcsFeed');
    expect(indexApi).toContain('spawn_rolling_sng_satellite');

    const recApi = read('pages/api/tournaments/[id]/reconciliation.js');
    expect(recApi).toContain('wave6_audit_binder');
    const closeApi = read('pages/api/tournaments/[id]/closeout-pack.js');
    expect(closeApi).toContain('wave6_audit_binder');
  });

  it('keeps TabletWave5Drawer lazy-loaded out of TabletFleetPanels for first-load bundle headroom', () => {
    const panels = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    expect(panels).toContain("import('./TabletWave5Drawer')");
    expect(panels).not.toContain('tournamentOperationsWave5');
  });

  it('wires Wave 6 & 7 TD panels, series modal, print routing, public hub, and stream widgets cleanly', () => {
    expect(read('pages/commander/td/[tournamentId]/clock.js')).toContain('Wave6TdOperationsPanels');
    expect(read('pages/commander/td/[tournamentId]/reports.js')).toContain('Wave6TdOperationsPanels');
    expect(read('pages/commander/td/[tournamentId]/results.js')).toContain('Wave6TdOperationsPanels');
    expect(read('pages/commander/tournaments/index.js')).toContain('Wave6SeriesToolsModal');
    expect(read('pages/commander/print-station.js')).toContain('routeThermalPrintJobWithFailover');
    expect(read('pages/commander/tournaments/[id]/public.js')).toContain('public-seat-availability-meter');
    expect(read('pages/commander/tournaments/[id]/public.js')).toContain('public-satisfaction-pulse-card');
    expect(read('pages/commander/tournaments/[id]/public.js')).toContain('public-ics-subscribe-link');
    expect(read('pages/commander/displays/stream-overlay.js')).toContain('stream-sponsor-break-widget');
    expect(read('pages/commander/displays/stream-overlay.js')).toContain('stream-seat-availability-widget');
  });
});
