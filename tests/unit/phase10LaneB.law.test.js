/**
 * PHASE-10 LANE B FORENSIC REGRESSION LAWS (LAW-RC85..LAW-RC86)
 *
 * Verifies the migration of 10 high-traffic shared Commander modals/drawers off
 * LEGACY_POPUPS onto <SatinDialog> with registered SATIN_DIALOG_IDS, zero raw
 * `fixed inset-0` legacy modal wrappers, and properly wired focus/dismissal props.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LEGACY_POPUPS,
  SATIN_DIALOG_IDS,
} from '../../src/components/commander/shared/staffRouteRegistry.js';

const ROOT = join(__dirname, '..', '..');

const MIGRATED_DIALOGS = [
  {
    id: 'dealers-toke-pool-modal',
    file: 'src/components/commander/dealers/TokePoolModal.jsx',
    requiresDisableEscape: false,
  },
  {
    id: 'ops-open-room-wizard-modal',
    file: 'src/components/commander/ops/OpenRoomWizardModal.jsx',
    requiresDisableEscape: true,
  },
  {
    id: 'ops-rulebook-lookup-modal',
    file: 'src/components/commander/ops/RulebookLookupModal.jsx',
    requiresDisableEscape: false,
  },
  {
    id: 'promotions-drawing-record-modal',
    file: 'src/components/commander/promotions/DrawingRecordModal.jsx',
    requiresDisableEscape: false,
  },
  {
    id: 'tables-add-table-modal',
    file: 'src/components/commander/tables/AddTableModal.jsx',
    requiresDisableEscape: false,
  },
  {
    id: 'tables-private-table-booking-modal',
    file: 'src/components/commander/tables/PrivateTableBookingModal.jsx',
    requiresDisableEscape: false,
  },
  {
    id: 'td-flight-merge-modal',
    file: 'src/components/commander/td/FlightMergeModal.jsx',
    requiresDisableEscape: false,
  },
  {
    id: 'tournaments-copy-day-modal',
    file: 'src/components/commander/tournaments/CopyDayModal.jsx',
    requiresDisableEscape: true,
  },
  {
    id: 'waitlist-add-player-modal',
    file: 'src/components/commander/waitlist/AddPlayerModal.jsx',
    requiresDisableEscape: true,
  },
  {
    id: 'conflict-resolution-drawer',
    file: 'src/components/commander/ConflictResolutionDrawer.jsx',
    requiresDisableEscape: false,
  },
];

function extractSatinDialogOpeningTag(src) {
  const start = src.search(/<SatinDialog\b/);
  if (start === -1) return null;
  let braceDepth = 0;
  let quote = null;
  for (let i = start + '<SatinDialog'.length; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '>' && braceDepth === 0) {
      return src.slice(start + '<SatinDialog'.length, i);
    }
  }
  return null;
}

describe('Phase-10 Lane B — SatinDialog Migration & Focus/Dismissal Laws', () => {
  it('LAW-RC85: all 10 migrated components are absent from LEGACY_POPUPS, render <SatinDialog>, and are registered in SATIN_DIALOG_IDS', () => {
    const legacyFiles = new Set(LEGACY_POPUPS.map((entry) => entry.file));
    const legacyIds = new Set(LEGACY_POPUPS.map((entry) => entry.id));

    for (const { id, file } of MIGRATED_DIALOGS) {
      expect(legacyFiles.has(file), `${file} must be removed from LEGACY_POPUPS`).toBe(false);
      expect(legacyIds.has(id), `${id} must be removed from LEGACY_POPUPS`).toBe(false);
      expect(SATIN_DIALOG_IDS[id], `${id} must be registered in SATIN_DIALOG_IDS`).toBe(file);

      const src = readFileSync(join(ROOT, file), 'utf8');
      expect(src, `${file} must import SatinDialog`).toMatch(/import\s*\{[^}]*\bSatinDialog\b[^}]*\}\s*from\s*['"][^'"]*shared\/Satin['"]/);
      expect(src, `${file} must render <SatinDialog id="${id}">`).toMatch(new RegExp(`<SatinDialog[\\s\\S]*?\\bid=["']${id}["']`));
      expect(src, `${file} must have zero raw role="dialog" or <dialog> markup`).not.toMatch(/role=["']dialog["']|role=\{["']dialog["']\}|<dialog[\s>]/);
    }
  });

  it('LAW-RC86: zero raw fixed inset-0 legacy modal wrappers remain in the 10 components and SatinDialog focus/dismissal props are wired', () => {
    for (const { id, file, requiresDisableEscape } of MIGRATED_DIALOGS) {
      const src = readFileSync(join(ROOT, file), 'utf8');

      expect(src, `${file} must not retain Tailwind fixed inset-0 overlay wrappers`).not.toMatch(/\bfixed\b[^\n"']*\binset-0\b|\binset-0\b[^\n"']*\bfixed\b/);
      expect(src, `${file} must not retain inline position: 'fixed', inset: 0 overlay wrappers`).not.toMatch(/position\s*:\s*['"]fixed['"][^}]*\binset\s*:\s*0/);

      const propsBlock = extractSatinDialogOpeningTag(src);
      expect(propsBlock, `${file} (${id}) must contain a <SatinDialog ...> opening tag`).not.toBeNull();

      expect(propsBlock, `${file} (${id}) must wire onDismiss on SatinDialog`).toMatch(/\bonDismiss=/);
      expect(propsBlock, `${file} (${id}) must wire open on SatinDialog`).toMatch(/\bopen(?:=|\s|$)/);
      expect(propsBlock, `${file} (${id}) must wire label or labelledBy on SatinDialog`).toMatch(/\b(?:label|labelledBy)=/);

      if (requiresDisableEscape) {
        expect(propsBlock, `${file} (${id}) must wire disableEscape while busy/submitting`).toMatch(/\bdisableEscape=/);
      }
    }
  });
});
