/**
 * PHASE-11 LANE A — LEGACY POPUPS -> SATINDIALOG MIGRATION LAWS
 *
 * LAW-RC89: All 12 Lane A files are absent from LEGACY_POPUPS; every dialog-bearing
 *           file imports & renders <SatinDialog with every id registered in SATIN_DIALOG_IDS.
 * LAW-RC90: Zero raw role="dialog" or <dialog elements remain in any of the 12 Lane A files.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LEGACY_POPUPS,
  SATIN_DIALOG_IDS,
} from '../../src/components/commander/shared/staffRouteRegistry.js';

const ROOT = join(__dirname, '..', '..');

const LANE_A_ALL_FILES = [
  'pages/commander/index.js',
  'pages/commander/kiosk.js',
  'pages/commander/poker-room.js',
  'pages/commander/register.js',
  'pages/commander/tablet/[tableNumber].js',
  'pages/commander/waitlist/desk.js',
  'src/components/commander/SandboxPreviewModal.jsx',
  'src/components/commander/auth/LoginAuthModals.jsx',
  'src/components/commander/dashboard/DashboardToolsDialog.jsx',
  'src/components/commander/dashboard/DashboardUpgradeModal.jsx',
  'src/components/commander/security/SecondFactorDialog.jsx',
  'src/components/commander/shared/CommanderPowerHost.jsx',
];

const LANE_A_DIALOG_FILES = {
  'pages/commander/index.js': ['commander-landing-walkthrough'],
  'pages/commander/kiosk.js': ['kiosk-unlock-pin'],
  'pages/commander/poker-room.js': ['poker-room-closeout'],
  'pages/commander/register.js': ['register-phone-verify'],
  'pages/commander/tablet/[tableNumber].js': ['tablet-qr-concierge'],
  'src/components/commander/SandboxPreviewModal.jsx': ['sandbox-guided-preview'],
  'src/components/commander/auth/LoginAuthModals.jsx': ['login-auth-modal'],
  'src/components/commander/dashboard/DashboardToolsDialog.jsx': ['dashboard-room-tools'],
  'src/components/commander/dashboard/DashboardUpgradeModal.jsx': ['dashboard-upgrade-required'],
  'src/components/commander/security/SecondFactorDialog.jsx': ['security-second-factor'],
  'src/components/commander/shared/CommanderPowerHost.jsx': [
    'power-host-command-palette',
    'power-host-keyboard-shortcuts',
  ],
};

const RAW_DIALOG_RE = /role=["']dialog["']|role=\{["']dialog["']\}|<dialog[\s>]/g;

describe('Phase-11 Lane A — SatinDialog migration laws', () => {
  it('LAW-RC89: all 12 files are absent from LEGACY_POPUPS and every SatinDialog id is registered in SATIN_DIALOG_IDS', () => {
    const legacyFiles = new Set(LEGACY_POPUPS.map((entry) => entry.file));
    for (const file of LANE_A_ALL_FILES) {
      expect(legacyFiles.has(file), `${file} must be removed from LEGACY_POPUPS`).toBe(false);
    }

    for (const [file, expectedIds] of Object.entries(LANE_A_DIALOG_FILES)) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      expect(src, `${file} must import SatinDialog`).toMatch(/import\s*\{[^}]*\bSatinDialog\b[^}]*\}\s*from\s*['"][^'"]*Satin['"]/);
      expect(src, `${file} must render <SatinDialog`).toContain('<SatinDialog');

      const foundIds = [...src.matchAll(/<SatinDialog[^>]*?\bid=["']([^"']+)["']/gs)].map((m) => m[1]);
      expect(foundIds.sort(), `${file} SatinDialog ids`).toEqual([...expectedIds].sort());

      for (const id of expectedIds) {
        expect(SATIN_DIALOG_IDS[id], `SATIN_DIALOG_IDS[${id}] must point to ${file}`).toBe(file);
      }
    }
  });

  it('LAW-RC90: zero raw role="dialog" or <dialog elements remain in the 12 Lane A files', () => {
    for (const file of LANE_A_ALL_FILES) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      const matches = src.match(RAW_DIALOG_RE) || [];
      expect(matches, `${file} must have zero raw role="dialog" or <dialog> roots`).toEqual([]);
    }
  });
});
