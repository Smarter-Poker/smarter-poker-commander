import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as wave3 from '../../src/lib/commander/tournamentOperationsWave3.js';
import * as wave4 from '../../src/lib/commander/tournamentOperationsWave4.js';
import * as wave5 from '../../src/lib/commander/tournamentOperationsWave5.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Club Commander Tournament Suite — Permanent Forensic Hardening Law Tests', () => {
  it('all Wave 3, Wave 4, and Wave 5 pure engines survive null/undefined inputs without throwing', () => {
    for (const mod of [wave3, wave4, wave5]) {
      for (const [name, fn] of Object.entries(mod)) {
        if (typeof fn !== 'function') continue;
        expect(() => fn(null, null, null), `${name}(null, null, null)`).not.toThrow();
        expect(() => fn(undefined, undefined, undefined), `${name}(undefined)`).not.toThrow();
      }
    }
  });

  it('locks down Wave 4/5 backend API wiring invariants so fixed mismatches can never regress', () => {
    const clockApi = read('pages/api/tournaments/[id]/clock.js');
    expect(clockApi).toContain('secondsUntilLateRegClose');
    expect(clockApi).toContain('req.body?.submissions');
    expect(clockApi).toContain('tag_team_swap');
    expect(clockApi).toContain('wave5_settings_patch');

    const payoutApi = read('pages/api/tournaments/[id]/payout.js');
    expect(payoutApi).toContain('record_split_tender_payout');
    expect(payoutApi).toContain('wave5_deal_config');

    const regApi = read('pages/api/tournaments/[id]/register.js');
    expect(regApi).toContain('voucher_code');
    expect(regApi).toContain('applyTournamentSettingsPatch');

    const recApi = read('pages/api/tournaments/[id]/reconciliation.js');
    expect(recApi).toContain('issuedTokens');
    expect(recApi).toContain('redeemedAtCage');

    const closeoutApi = read('pages/api/tournaments/[id]/closeout-pack.js');
    expect(closeoutApi).toContain('feature_moments');

    const bagApi = read('pages/api/tournaments/[id]/bag-and-tag.js');
    expect(bagApi).toContain('bag_photo_proof');
    expect(bagApi).toContain('resolveTableTabletCaller');

    const tplApi = read('pages/api/tournaments/templates.js');
    expect(tplApi).toContain('persisted:');
  });

  it('locks down Wave 5 TD panels and governance modals: real commanderFetch wiring, zero fake sample players/devices, zero broken ternaries', () => {
    const tdPanels = read('src/components/commander/td/Wave5TdOperationsPanels.jsx');
    const govModals = read('src/components/commander/tournaments/Wave5GovernanceModals.jsx');
    const w4Panels = read('src/components/commander/td/Wave4TdOperationsPanels.jsx');

    expect(tdPanels).toContain('commanderFetch');
    expect(govModals).toContain('commanderFetch');

    // Zero fake sample players/devices/games
    expect(govModals).not.toContain('Alex Rivera');
    expect(govModals).not.toContain('Jordan Chen');
    expect(govModals).not.toContain('Series Leader #1');
    expect(tdPanels).not.toContain('Seat 1 Chip Leader');
    expect(tdPanels).not.toContain('Main Clock TV');
    expect(w4Panels).not.toContain('$1/$3 NLH');

    // Zero broken identical-branch border ternaries
    expect(tdPanels).not.toContain("? '#1054AE' : '#1054AE'");

    // Zero Light Mode contrast-breaking #132240 badges
    expect(tdPanels).not.toContain('#132240');
    expect(govModals).not.toContain('#132240');
  });

  it('locks down tablets, stream overlay, public hub, and print XSS/date/telemetry hardening', () => {
    const tabletPanels = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    const dealerPage = read('pages/commander/dealer/[tableNumber].js');
    const streamOverlay = read('pages/commander/displays/stream-overlay.js');
    const publicHub = read('pages/commander/tournaments/[id]/public.js');
    const printLib = read('src/lib/commander/printStructureSheet.js');

    // Collapsible Floor Tools pills (never occluding seats by default)
    expect(tabletPanels).toContain('fullscreen-w5-toggle');
    expect(dealerPage).toContain('dealer-w5-toggle-btn');

    // Live wave5_telemetry hydration on tablets (lazy-loaded drawer), stream overlay, and public hub
    const tabletDrawer = read('src/components/commander/tablets/TabletWave5Drawer.jsx');
    expect(tabletDrawer).toContain('wave5_mixed_game');
    expect(tabletDrawer).toContain('tag_team_swap');
    expect(dealerPage).toContain('wave5_telemetry');
    expect(streamOverlay).toContain('wave5_telemetry');
    expect(streamOverlay).toContain('/api/commander/tournaments/leaderboards');
    expect(publicHub).toContain('wave5_telemetry');
    expect(publicHub).toContain('public-qr-deeplink-card');

    // Single-quote HTML escaping & Invalid Date guards in print builders
    expect(printLib).toContain('&#39;');
    expect(printLib).toContain('Number.isFinite');

    // Zero #132240 in stream overlay, public hub, or print builders
    expect(streamOverlay).not.toContain('#132240');
    expect(publicHub).not.toContain('#132240');
    expect(printLib).not.toContain('#132240');
  });
});
