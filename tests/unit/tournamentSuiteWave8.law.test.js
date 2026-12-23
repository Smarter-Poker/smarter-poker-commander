import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as wave8 from '../../src/lib/commander/tournamentOperationsWave8.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Club Commander Tournament Suite - Wave 8 Law & Integration Contracts', () => {
  it('all Wave 8 pure engines survive null/undefined inputs without throwing and preserve TV safety', () => {
    for (const [name, fn] of Object.entries(wave8)) {
      if (typeof fn !== 'function') continue;
      expect(() => fn(null), `${name}(null)`).not.toThrow();
      expect(() => fn(undefined), `${name}(undefined)`).not.toThrow();
    }

    const podium = wave8.computeMysteryBountyPodiumState(
      [
        { id: 'e1', amount: 25000, claimed: false },
        { id: 'e2', amount: 10000, claimed: false },
        { id: 'e3', amount: 10000, claimed: false },
      ],
      { player_name: 'Maya Chen', amount: 25000 }
    );
    expect(podium.tv_safe_no_shot_clock).toBe(true);
    expect(podium.remaining_pool).toBe(45000);
    expect(podium.active_reveal?.is_grand_prize).toBe(true);

    const pass = wave8.buildMobileWalletPassPayload(
      { id: 'entry-1', player_name: 'Maya Chen', table_number: 4, seat_number: 7, current_chips: 148000 },
      { id: 't-1', name: 'Main Event', venue_name: 'Riverside Card Room' }
    );
    expect(pass.serial_number).toMatch(/^CMD-/);
    expect(pass.apple_wallet_compatible).toBe(true);
    expect(pass.google_wallet_compatible).toBe(true);

    const card = wave8.buildShareableFinisherCard(
      { player_name: 'Maya Chen', finish_position: 1, payout_amount: 18200 },
      { id: 't-1', name: 'Main Event', total_entries: 78 }
    );
    expect(card.badge).toBe('CHAMPION');
    expect(card.verification_code).toMatch(/^VER-/);
    expect(card.share_text).toContain('Maya Chen');
  });

  it('wires all Wave 8 backend routes, actions, and Vercel cron registration cleanly', () => {
    const clockApi = read('pages/api/tournaments/[id]/clock.js');
    expect(clockApi).toContain('wave8_telemetry');
    expect(clockApi).not.toContain("action === 'redraw_tables'");
    expect(clockApi).toContain("action === 'mystery_bounty_reveal'");
    expect(clockApi).toContain("action === 'record_tda_penalty'");
    expect(clockApi).toContain("action === 'publish_media_update'");
    expect(clockApi).toContain("action === 'enroll_satellite_winner'");
    expect(clockApi).not.toContain("action === 'update_last_longer'");
    expect(clockApi).not.toContain("action === 'reconcile_outage_clock'");
    expect(clockApi).toContain("action === 'alternates_queue_action'");
    expect(clockApi).not.toContain("action === 'emit_webhook'");
    expect(clockApi).toContain("action === 'save_fx_currency'");
    expect(clockApi).toContain("action === 'replay_offline_queue'");

    const registerApi = read('pages/api/tournaments/[id]/register.js');
    expect(registerApi).toContain('evaluateEarlyBirdAndBubbleProtection');
    expect(registerApi).toContain('wave8_early_bird');
    expect(registerApi).toContain('wave8_alternates_queue');

    const indexApi = read('pages/api/tournaments/index.js');
    expect(indexApi).toContain('cloneTournamentSeriesWithOffset');

    const recApi = read('pages/api/tournaments/[id]/reconciliation.js');
    expect(recApi).toContain('wave8_hendon_mob');
    expect(recApi).toContain('wave8_staff_toke_pool');

    const closeApi = read('pages/api/tournaments/[id]/closeout-pack.js');
    expect(closeApi).toContain('wave8_hendon_mob');
    expect(closeApi).toContain('wave8_staff_toke_pool');

    expect(fs.existsSync(path.join(ROOT, 'pages/api/cron/tournament-lifecycle.js'))).toBe(true);
    const vercelConfig = JSON.parse(read('vercel.json'));
    const cronPaths = (vercelConfig.crons || []).map((c) => c.path);
    expect(cronPaths).toContain('/api/cron/tournament-lifecycle');
  });

  it('keeps Wave8TdOperationsPanels lazy-loaded out of TD console pages for bundle headroom', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/components/commander/td/Wave8TdOperationsPanels.jsx'))).toBe(true);
    const wave6Panels = read('src/components/commander/td/Wave6TdOperationsPanels.jsx');
    expect(wave6Panels).toMatch(/Wave8TdOperationsPanels\s*=\s*dynamic\([\s\S]*?import\('\.\/Wave8TdOperationsPanels'\)/);
  });

  it('wires Wave 8 TDA Penalty Orbit Countdown on table tablets with zero em-dashes and zero first-load impact', () => {
    const drawer = read('src/components/commander/tablets/TabletWave5Drawer.jsx');
    expect(drawer).toContain('wave8_telemetry');
    expect(drawer).toContain('tda_rulings?.active_penalties');
    expect(drawer).toContain('fullscreen-w8-tda-orbit-countdown');
    expect(drawer).toContain('-1 Hand Served');
    expect(drawer).toContain("action: 'record_tda_penalty'");
    expect(drawer).not.toContain('\u2014');
    expect(drawer).not.toMatch(/#(132240|F59E0B)\b/i);

    const panels = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    expect(panels).toContain("import('./TabletWave5Drawer')");
    expect(panels).not.toContain('tournamentOperationsWave8');
  });

  it('wires Mystery Bounty Live Podium TV widget on stream-overlay with ZERO shot clocks', () => {
    const overlay = read('pages/commander/displays/stream-overlay.js');
    expect(overlay).toContain('computeMysteryBountyPodiumState');
    expect(overlay).toContain("'mystery-bounty'");
    expect(overlay).toContain('stream-mystery-bounty-widget');
    expect(overlay).toContain('stream-mystery-bounty-reveal');
    expect(overlay).toContain('Live Podium Reveal');
    expect(overlay).not.toMatch(/shot[_-]?clock/i);
    expect(overlay).not.toMatch(/#(132240|F59E0B)\b/i);
  });

  it('wires Public Hub Wave 8 cards (Live Media Updates, Wallet Pass, Shareable Finisher, Alternates Queue)', () => {
    const pub = read('pages/commander/tournaments/[id]/public.js');
    expect(pub).toContain('buildMobileWalletPassPayload');
    expect(pub).toContain('buildShareableFinisherCard');
    expect(pub).toContain('buildLiveMediaUpdateEntry');
    expect(pub).toContain('public-live-media-feed');
    expect(pub).toContain('public-wallet-pass-card');
    expect(pub).toContain('public-wallet-pass-download-btn');
    expect(pub).toContain('public-finisher-card');
    expect(pub).toContain('public-finisher-copy-btn');
    expect(pub).toContain('public-alternates-queue-badge');
    expect(pub).not.toMatch(/#(132240|F59E0B)\b/i);
  });
});
