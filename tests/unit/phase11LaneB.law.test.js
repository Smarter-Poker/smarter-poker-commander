/**
 * PHASE-11 LANE B FORENSIC REGRESSION LAW (P11-04..P11-06, LAW-RC91..LAW-RC92)
 *
 * Pins the migration of the final 12 LEGACY_POPUPS components/drawers onto
 * <SatinDialog>, guaranteeing:
 *  - LAW-RC91: All 12 migrated files are absent from LEGACY_POPUPS, import and
 *    render <SatinDialog, and every SatinDialog id is registered in
 *    SATIN_DIALOG_IDS pointing back to its exact file.
 *  - LAW-RC92: Zero raw role="dialog" or <dialog elements remain in any of
 *    those 12 files.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LEGACY_POPUPS,
  SATIN_DIALOG_IDS,
} from '../../src/components/commander/shared/staffRouteRegistry.js';

const ROOT = join(__dirname, '..', '..');

const PHASE11_LANE_B_FILES = [
  'src/components/commander/shared/PageHelp.jsx',
  'src/components/commander/tables/SeatActionDrawer.jsx',
  'src/components/commander/tables/TableRuleTagsDrawer.jsx',
  'src/components/commander/tablet/TabletFloorToolsBar.jsx',
  'src/components/commander/tournaments/DirectorActionSheet.jsx',
  'src/components/commander/tournaments/TournamentProMathDrawer.jsx',
  'src/components/commander/tournaments/TournamentReadiness.jsx',
  'src/components/commander/tournaments/TournamentScheduleDialog.jsx',
  'src/components/commander/waitlist/TableChangeDrawer.jsx',
  'src/components/commander/waitlist/WaitlistFairnessDrawer.jsx',
  'src/components/commander/waitlist/WaitlistHistoryDrawer.jsx',
  'src/components/commander/waitlist/WaitlistSeatPicker.jsx',
];

const RAW_DIALOG_PATTERN = /role=["']dialog["']|role=\{["']dialog["']\}|<dialog[\s>]/g;

describe('LAW-RC91: Phase-11 Lane B migrated popups use registered SatinDialog and are removed from LEGACY_POPUPS', () => {
  const legacyFiles = new Set(LEGACY_POPUPS.map((entry) => entry.file));

  it('removes all 12 migrated files from LEGACY_POPUPS', () => {
    const stillLegacy = PHASE11_LANE_B_FILES.filter((file) => legacyFiles.has(file));
    expect(stillLegacy).toEqual([]);
  });

  it('every migrated file imports and renders <SatinDialog with a literal id registered in SATIN_DIALOG_IDS', () => {
    for (const file of PHASE11_LANE_B_FILES) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      expect(src, `${file} must import SatinDialog`).toMatch(/import\s*\{[^}]*\bSatinDialog\b[^}]*\}\s*from\s*['"][^'"]*Satin['"]/);
      const ids = [...src.matchAll(/<SatinDialog[^>]*?\bid=["']([^"']+)["']/gs)].map((m) => m[1]);
      expect(ids.length, `${file} must render at least one <SatinDialog id="...">`).toBeGreaterThanOrEqual(1);
      for (const id of ids) {
        expect(SATIN_DIALOG_IDS[id], `${file}: id "${id}" must be registered in SATIN_DIALOG_IDS`).toBe(file);
      }
    }
  });
});

describe('LAW-RC92: Zero raw role="dialog" or <dialog elements remain in the 12 Phase-11 Lane B files', () => {
  it('has zero raw dialog roots across all 12 migrated files', () => {
    const offenders = [];
    for (const file of PHASE11_LANE_B_FILES) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      const matches = src.match(RAW_DIALOG_PATTERN) || [];
      if (matches.length > 0) {
        offenders.push(`${file}: ${matches.length} raw dialog match(es)`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
