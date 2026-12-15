/**
 * Club Commander Free Rolls Phase 5 - UI, Dry-Run Simulator, Optimizer, Compliance Pack,
 * Kiosk Bilingual & Playwright E2E Law Suite
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { migrate } from '../../scripts/smarterdesign-palette.mjs';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const PHASE5_OWNED_UI_FILES = [
  'src/components/commander/FreerollEditorModal.jsx',
  'src/components/commander/FreerollOpsPanel.jsx',
  'src/components/commander/player/PlayerFreerollProgressPanel.jsx',
];

const E2E_SPEC_PATH = 'tests/e2e/freerolls-phase5-workflow.spec.ts';

describe('Free Rolls Phase 5 - #SMARTERDESIGN & Safety Laws', () => {
  it('enforces #SMARTERDESIGN palette, zero baby blue, zero #0F1E36, zero prohibited Tailwind hues, zero em-dashes, zero native alerts, and zero UTC date slicing', () => {
    const forbiddenHues = /\b(emerald|green|amber|yellow|purple|violet|teal|cyan)-(50|100|200|300|400|500|600|700|800|900|950)\b/;
    for (const rel of PHASE5_OWNED_UI_FILES) {
      const src = read(rel);
      expect(src, `${rel} must pass smarterdesign-palette.mjs with zero rewrites`).toBe(migrate(src));
      expect(src.toLowerCase(), `${rel} must not contain baby blue #0ea5e9`).not.toContain('#0ea5e9');
      expect(src.toLowerCase(), `${rel} must not contain #0f1e36`).not.toContain('#0f1e36');
      expect(src, `${rel} must not contain prohibited Tailwind color classes`).not.toMatch(forbiddenHues);
      expect(src, `${rel} must not contain em-dashes`).not.toContain('\u2014');
      expect(src, `${rel} must not call window.alert or window.confirm`).not.toMatch(/\bwindow\.(alert|confirm)\s*\(/);
      expect(src, `${rel} must not slice UTC toISOString() for local dates`).not.toContain('.toISOString().slice(0, 10)');
    }
  });
});

describe('Free Rolls Phase 5 - Editor, Ops Command Center & Kiosk Bilingual Wiring', () => {
  it('wires all 6 Phase 5 configuration sections in FreerollEditorModal.jsx', () => {
    const src = read('src/components/commander/FreerollEditorModal.jsx');
    // Feeder / Step-Up Ladder
    expect(src).toContain('feeder-ladder-config');
    expect(src).toContain('feeder_ladder');
    expect(src).toContain('target_freeroll_id');
    expect(src).toContain('top_n_advance');
    expect(src).toContain('advance_bonus_chips');
    // Bring-a-Friend Referral Bonus Chips
    expect(src).toContain('referral-bonus-config');
    expect(src).toContain('referral_bonus');
    expect(src).toContain('min_referee_hours');
    expect(src).toContain('bonus_chips_per_referral');
    // Ironman Consecutive-Week Streak Bonus
    expect(src).toContain('ironman-streak-config');
    expect(src).toContain('ironman_streak');
    expect(src).toContain('min_consecutive_weeks');
    expect(src).toContain('bonus_chips_per_streak');
    // Alternate Call-Up Countdown
    expect(src).toContain('alternate-callup-config');
    expect(src).toContain('alternate_callup');
    expect(src).toContain('claim_countdown_minutes');
    expect(src).toContain('auto_page_sms_push');
    // TV Bilingual & Cutoff Countdown Alerts
    expect(src).toContain('bilingual_enabled');
    expect(src).toContain('default_language');
    expect(src).toContain('cutoff_alerts_enabled');
    expect(src).toContain('cutoff_chime_enabled');
    // Embed Widget Theme
    expect(src).toContain('embed-theme-config');
    expect(src).toContain('embed_theme');
    expect(src).toContain('default_theme');
    expect(src).toContain('allow_sponsor_tracking');
  });

  it('wires Alternate Call-Up, Dry-Run Simulator, Turnout Optimizer, Compliance Pack, Toke Report & Winner Recap in FreerollOpsPanel.jsx', () => {
    const src = read('src/components/commander/FreerollOpsPanel.jsx');
    // Alternate Call-Up 5-Min Countdown
    expect(src).toContain('alternate-callup-panel');
    expect(src).toContain('call_next_alternate');
    expect(src).toContain('claim_called_alternate');
    expect(src).toContain('expire_called_alternate');
    // Safe Dry-Run Simulator
    expect(src).toContain('dry-run-simulator-drawer');
    expect(src).toContain('/simulate');
    expect(src).toContain('Read-Only Dry Run');
    // Historical Turnout & Threshold Optimizer
    expect(src).toContain('turnout-optimizer-drawer');
    expect(src).toContain('/optimizer');
    expect(src).toContain('-20% Threshold');
    expect(src).toContain('+20% Threshold');
    // Regulatory Compliance, IRS IRIS, Toke Pool & Winner Spotlight
    expect(src).toContain('compliance-closeout-section');
    expect(src).toContain('closeout-packet?format=html');
    expect(src).toContain('closeout-packet?format=iris_csv');
    expect(src).toContain('closeout-packet?format=tax_form_html&winner_index=0');
    expect(src).toContain('toke-report?format=html');
    expect(src).toContain('toke-report?format=csv');
    expect(src).toContain('generate_winner_recap');
    expect(src).toContain('sponsor-roi-pill');
  });

  it('wires EN/ES toggle, Ironman Streak & Referral badges, and Apple/Google Wallet Pass in PlayerFreerollProgressPanel.jsx', () => {
    const src = read('src/components/commander/player/PlayerFreerollProgressPanel.jsx');
    expect(src).toContain('kiosk-lang-toggle');
    expect(src).toContain('My Free Roll Progress');
    expect(src).toContain('Mi Progreso De Free Roll');
    expect(src).toContain('Calificado');
    expect(src).toContain('Reportar Horas Faltantes');
    expect(src).toContain('Pase QR De Calificado');
    expect(src).toContain('Agregar A Billetera');
    expect(src).toContain('player-ironman-streak-badge-');
    expect(src).toContain('player-referral-bonus-badge-');
    expect(src).toContain('player-wallet-pass-btn');
    expect(src).toContain('/wallet-pass');
  });
});

describe('Free Rolls Phase 5 - Playwright E2E Spec Registration & Flake Guards', () => {
  it('registers tests/e2e/freerolls-phase5-workflow.spec.ts in scripts/ci/browser-specs.txt and obeys zero-flake laws', () => {
    const specList = read('scripts/ci/browser-specs.txt');
    expect(specList).toContain(E2E_SPEC_PATH);

    const specSrc = read(E2E_SPEC_PATH);
    expect(specSrc).not.toContain('route.abort(');
    expect(specSrc).not.toContain('waitForTimeout(');
    expect(specSrc).not.toContain("waitForLoadState('networkidle'");
    expect(specSrc).not.toContain('.toISOString().slice(0, 10)');
    expect(specSrc).not.toContain('\u2014');
    expect(specSrc).toContain("serviceWorkers: 'block'");
    expect(specSrc).toContain('/commander/freerolls');
    expect(specSrc).toContain('/commander/freerolls/public/');
    expect(specSrc).toContain('/commander/displays/freerolls');
  });
});
