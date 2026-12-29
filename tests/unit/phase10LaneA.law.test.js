/**
 * Phase 10 Lane A Hardening Laws (LAW-RC83 .. LAW-RC84)
 *
 * LAW-RC83: 8 high-traffic staff pages migrated off LEGACY_POPUPS onto SatinDialog
 *           with all 11 new dialog IDs registered in SATIN_DIALOG_IDS.
 * LAW-RC84: Zero raw `fixed inset-0` / `role="dialog"` / `<dialog>` legacy overlays
 *           remain in those 8 pages and every rendered `<SatinDialog id="...">` matches
 *           its exact SATIN_DIALOG_IDS registry mapping.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { LEGACY_POPUPS, SATIN_DIALOG_IDS } from '../../src/components/commander/shared/staffRouteRegistry.js';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const MIGRATED_PAGES = [
  'pages/commander/dealers.js',
  'pages/commander/floor-calls.js',
  'pages/commander/notifications.js',
  'pages/commander/time-billing.js',
  'pages/commander/time-clock.js',
  'pages/commander/table-assignments.js',
  'pages/commander/tournament-settings.js',
  'pages/commander/displays/announcements.js',
];

const NEW_SATIN_DIALOG_MAPPINGS = {
  'dealers-form-modal': 'pages/commander/dealers.js',
  'dealers-rotate-modal': 'pages/commander/dealers.js',
  'floor-calls-new-call': 'pages/commander/floor-calls.js',
  'floor-calls-resolve': 'pages/commander/floor-calls.js',
  'notifications-broadcast-composer': 'pages/commander/notifications.js',
  'notifications-announcement-form': 'pages/commander/notifications.js',
  'time-billing-payment': 'pages/commander/time-billing.js',
  'time-clock-edit-timecard': 'pages/commander/time-clock.js',
  'table-assignments-edit': 'pages/commander/table-assignments.js',
  'tournament-launch-event': 'pages/commander/tournament-settings.js',
  'displays-announcements-form': 'pages/commander/displays/announcements.js',
};

const RAW_DIALOG_ROOT = /role=["']dialog["']|role=\{["']dialog["']\}|<dialog[\s>]/g;

describe('LAW-RC83: 8 high-traffic staff pages migrated off LEGACY_POPUPS onto SatinDialog', () => {
  it('removes all 8 migrated pages from LEGACY_POPUPS', () => {
    const legacyFiles = new Set(LEGACY_POPUPS.map((entry) => entry.file));
    for (const file of MIGRATED_PAGES) {
      expect(legacyFiles.has(file), `${file} must be removed from LEGACY_POPUPS`).toBe(false);
    }
  });

  it('imports and renders <SatinDialog> in every migrated page', () => {
    for (const file of MIGRATED_PAGES) {
      const src = read(file);
      expect(src, `${file} must import SatinDialog`).toMatch(/import\s*\{[^}]*\bSatinDialog\b[^}]*\}\s*from\s*['"][^'"]*Satin['"]/);
      expect(src, `${file} must render <SatinDialog>`).toMatch(/<SatinDialog\b/);
    }
  });

  it('registers all 11 new SatinDialog IDs in SATIN_DIALOG_IDS pointing to their owning page', () => {
    for (const [dialogId, expectedFile] of Object.entries(NEW_SATIN_DIALOG_MAPPINGS)) {
      expect(SATIN_DIALOG_IDS[dialogId], `${dialogId} must be registered in SATIN_DIALOG_IDS`).toBe(expectedFile);
      const src = read(expectedFile);
      const idPattern = new RegExp(`<SatinDialog[^>]*?\\bid=["']${dialogId}["']`, 's');
      expect(src, `${expectedFile} must render <SatinDialog id="${dialogId}">`).toMatch(idPattern);
    }
  });
});

describe('LAW-RC84: Zero raw legacy dialog overlays remain in the 8 migrated pages', () => {
  it('contains zero raw role="dialog" or <dialog> roots across all 8 migrated pages', () => {
    for (const file of MIGRATED_PAGES) {
      const src = read(file);
      const matches = src.match(RAW_DIALOG_ROOT) || [];
      expect(matches, `${file} still has raw dialog root(s)`).toEqual([]);
    }
  });

  it('contains zero legacy fixed inset-0 modal overlays in all 8 migrated pages', () => {
    for (const file of MIGRATED_PAGES) {
      const lines = read(file).split('\n');
      const legacyBackdrops = [];
      for (let i = 0; i < lines.length; i += 1) {
        if (/\bfixed\b/.test(lines[i]) && /\binset-0\b/.test(lines[i])) {
          legacyBackdrops.push(`${file}:${i + 1}: ${lines[i].trim()}`);
        }
      }
      expect(legacyBackdrops, `${file} still has fixed inset-0 backdrop(s)`).toEqual([]);
    }
  });

  it('every <SatinDialog> rendered across the 8 migrated pages has a literal id registered in SATIN_DIALOG_IDS', () => {
    for (const file of MIGRATED_PAGES) {
      const src = read(file);
      expect(
        src.match(/<SatinDialog(?![^>]*\bid=["'])[\s>]/),
        `${file} has a <SatinDialog> without a literal id`,
      ).toBeNull();
      const renderedIds = [...src.matchAll(/<SatinDialog[^>]*?\bid=["']([^"']+)["']/gs)].map((m) => m[1]);
      expect(renderedIds.length, `${file} should render at least one <SatinDialog>`).toBeGreaterThan(0);
      for (const id of renderedIds) {
        expect(SATIN_DIALOG_IDS[id], `${id} in ${file} must match SATIN_DIALOG_IDS`).toBe(file);
      }
    }
  });
});
