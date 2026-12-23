import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Club Commander Tournament Suite - Waves 6 to 8 Permanent Hardening Regression Locks', () => {
  it('clock.js: resolves fullNamesResolved unconditionally on GET and redacts sensitive Wave 6-8 telemetry for public callers', () => {
    const src = read('pages/api/tournaments/[id]/clock.js');

    // Unconditional fullNamesResolved resolution on GET
    expect(src).toMatch(/const\s+fullNamesResolved\s*=\s*await\s+clockCallerSeesFullNames\(/);

    // Public-caller PII / floor-ops redaction gated on fullNamesResolved
    expect(src).toMatch(/lifecycle_cadence_history\s*:\s*fullNamesResolved/);
    expect(src).toMatch(/floor_walk_queue\s*:\s*fullNamesResolved/);
    expect(src).toMatch(/wave6ChipRaceHistory\s*=\s*fullNamesResolved/);
    expect(src).toMatch(/chip_race_history\s*:\s*wave6ChipRaceHistory/);
    expect(src).toMatch(/rfid_feature_table\s*:\s*wave7RfidFeatureTable/);
    expect(src).toMatch(/wave7RfidFeatureTable\s*=[\s\S]{0,240}fullNamesResolved/);

    // Exposes break_sponsor_slides in wave6_telemetry
    expect(src).toMatch(/break_sponsor_slides\s*:/);

    // Uses serverNowMs for outage reconciliation snapshot timestamp on GET
    expect(src).toMatch(/captured_at_ms\s*:\s*serverNowMs/);
  });

  it('clock.js: secures table-tablet TDA penalty decrement and supports all hardened Wave 6-8 POST actions', () => {
    const src = read('pages/api/tournaments/[id]/clock.js');

    // record_tda_penalty serve_hand / decrement permitted for paired table tablets via resolveTableTabletCaller + denyWrongDeviceTable
    expect(src).toContain("action === 'record_tda_penalty'");
    expect(src).toMatch(/serve_hand|decrement/);
    expect(src).toContain('resolveTableTabletCaller');
    expect(src).toContain('denyWrongDeviceTable');

    // Required Wave 6-7 actions present
    expect(src).toContain('advance_player_penalty_hand');
    expect(src).toContain('approve_chip_edit_queue');
    expect(src).toContain('table_break_ready');

    // record_chip_race rejects empty seats
    const chipRaceIdx = src.indexOf("if (action === 'record_chip_race')");
    expect(chipRaceIdx).toBeGreaterThan(-1);
    const chipRaceBlock = src.slice(chipRaceIdx, chipRaceIdx + 1600);
    expect(chipRaceBlock).toMatch(/seats\.length\s*===\s*0|!Array\.isArray\([^)]*seats[^)]*\)\s*\|\|\s*[^)]*\.length\s*===\s*0/);

    // record_bsf_forfeiture supports both single-bag and array payloads
    const bsfIdx = src.indexOf("if (action === 'record_bsf_forfeiture')");
    expect(bsfIdx).toBeGreaterThan(-1);
    const bsfBlock = src.slice(bsfIdx, bsfIdx + 1800);
    expect(bsfBlock).toMatch(/Array\.isArray\(/);
    expect(bsfBlock).toMatch(/entry_id|player_name|chips|bag/i);

    // redraw_tables loads active entries and moves them through the one seat executor
    const redrawIdx = src.indexOf("if (action === 'redraw_tables')");
    expect(redrawIdx).toBeGreaterThan(-1);
    const redrawBlock = src.slice(redrawIdx, redrawIdx + 6500);
    expect(redrawBlock).toContain('commander_tournament_entries');
    expect(redrawBlock).toContain('executeSeatMoves(');

    // mystery_bounty_reveal marks the revealed envelope as claimed
    const mysteryIdx = src.indexOf("if (action === 'mystery_bounty_reveal')");
    expect(mysteryIdx).toBeGreaterThan(-1);
    const mysteryBlock = src.slice(mysteryIdx, mysteryIdx + 2600);
    expect(mysteryBlock).toMatch(/claimed\s*:\s*true/);

    // emit_webhook signs payloads using HMAC-SHA256
    const webhookIdx = src.indexOf("if (action === 'emit_webhook')");
    expect(webhookIdx).toBeGreaterThan(-1);
    const webhookBlock = src.slice(webhookIdx, webhookIdx + 2400);
    expect(webhookBlock).toMatch(/createHmac\(\s*['"]sha256['"]/);
  });

  it('floor-view.js & table-tablets.js: hydrates wave8_telemetry (tda_rulings) onto table-tablet _tournamentData', () => {
    const floorView = read('pages/api/tournaments/[id]/floor-view.js');
    expect(floorView).toContain('wave8_telemetry');
    expect(floorView).toContain('tda_rulings');

    const tableTablets = read('pages/commander/table-tablets.js');
    expect(tableTablets).toContain('wave8_telemetry');
    expect(tableTablets).toContain('_tournamentData');
  });

  it('reconciliation.js & closeout-pack.js: joins poker_venues, checks non-empty final_payouts, masks privacy_opt_out, and counts wave8 tda_penalties', () => {
    for (const rel of [
      'pages/api/tournaments/[id]/reconciliation.js',
      'pages/api/tournaments/[id]/closeout-pack.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} joins poker_venues`).toContain('poker_venues');
      expect(src, `${rel} checks non-empty final_payouts array`).toMatch(
        /Array\.isArray\(tournament\.final_payouts\)\s*&&\s*tournament\.final_payouts\.length\s*>\s*0/
      );
      expect(src, `${rel} masks privacy_opt_out in wave8_hendon_mob`).toContain('privacy_opt_out');
      expect(src, `${rel} includes wave8_state.tda_penalties in tda_rulings_count`).toMatch(/tda_penalties/);
      expect(src, `${rel} computes tda_rulings_count`).toContain('tda_rulings_count');
    }
  });

  it('register.js: reads early_bird_bonus and honors enabled flag', () => {
    const src = read('pages/api/tournaments/[id]/register.js');
    expect(src).toContain('early_bird_bonus');
    const ebIdx = src.indexOf('early_bird_bonus');
    expect(ebIdx).toBeGreaterThan(-1);
    const ebWindow = src.slice(ebIdx, ebIdx + 2500);
    expect(ebWindow).toMatch(/\.enabled\b|enabled\s*!==\s*false|enabled\s*===\s*true/);
  });

  it('tournaments/index.js & Wave6SeriesToolsModal.jsx: clone_series persists cloned events unless dry_run/preview and refreshes UI via onSeriesMutated', () => {
    const indexApi = read('pages/api/tournaments/index.js');
    const cloneIdx = indexApi.indexOf("action === 'clone_series'");
    expect(cloneIdx).toBeGreaterThan(-1);
    const cloneBlock = indexApi.slice(cloneIdx, cloneIdx + 6500);
    expect(cloneBlock).toMatch(/dry_run|preview/);
    expect(cloneBlock).toMatch(/\.insert\(/);

    const modal = read('src/components/commander/tournaments/Wave6SeriesToolsModal.jsx');
    expect(modal).toContain('onSeriesMutated');
    expect(modal).not.toMatch(/tournaments\s*:\s*clonedSeriesPreview\.events/);
    expect(modal).toMatch(/clone_series/);
  });

  it('cron/tournament-lifecycle.js: does not filter by updated_at and imports/calls sendPushNotification', () => {
    const src = read('pages/api/cron/tournament-lifecycle.js');
    expect(src).not.toMatch(/\.gte\(\s*['"]updated_at['"]/);
    expect(src).toMatch(/import[\s\S]*sendPushNotification/);
    expect(src).toMatch(/sendPushNotification\(/);
  });

  it('TD Console (clock.js, Wave6TdOperationsPanels, Wave8TdOperationsPanels): threads wave8Telemetry, requests tables+entries, and sends complete Wave 8 payloads', () => {
    const tdClock = read('pages/commander/td/[tournamentId]/clock.js');
    expect(tdClock).toContain('wave8Telemetry');
    expect(tdClock).toMatch(/floor-view\?include=[^'"`]*tables/);
    expect(tdClock).toMatch(/floor-view\?include=[^'"`]*entries/);

    const wave6Panels = read('src/components/commander/td/Wave6TdOperationsPanels.jsx');
    expect(wave6Panels).toContain('wave8Telemetry');

    const wave8Panels = read('src/components/commander/td/Wave8TdOperationsPanels.jsx');
    const redrawIdx = wave8Panels.indexOf("action: 'redraw_tables'");
    expect(redrawIdx).toBeGreaterThan(-1);
    const redrawPayload = wave8Panels.slice(redrawIdx, redrawIdx + 600);
    expect(redrawPayload).toMatch(/\bplayers\b/);
    expect(redrawPayload).toMatch(/\btables\b/);

    const lastLongerIdx = wave8Panels.indexOf("action: 'update_last_longer'");
    expect(lastLongerIdx).toBeGreaterThan(-1);
    const lastLongerPayload = wave8Panels.slice(lastLongerIdx, lastLongerIdx + 700);
    expect(lastLongerPayload).toMatch(/\bpromo\s*:/);
    expect(lastLongerPayload).toMatch(/\bname\b/);
    expect(lastLongerPayload).toMatch(/\bentries\b/);

    expect(wave8Panels).toContain("action: 'reconcile_outage_clock'");
    expect(wave8Panels).toMatch(/outage|disconnected|captured_at_ms|outageStartedAt/i);
  });

  it('TabletWave5Drawer.jsx: sends seats: mappedSeats on record_chip_race and contains zero em-dashes', () => {
    const drawer = read('src/components/commander/tablets/TabletWave5Drawer.jsx');
    expect(drawer).toContain('const mappedSeats = useMemo(');
    expect(drawer).toContain('seats: mappedSeats');
    expect(drawer).toContain("action: 'record_chip_race'");
    expect(drawer).not.toContain('\u2014');
    expect(drawer).not.toMatch(/#(132240|F59E0B)\b/i);
  });

  it('stream-overlay.js & public.js: renders configured sponsor slides and hydrates/persists satisfaction pulse', () => {
    const overlay = read('pages/commander/displays/stream-overlay.js');
    expect(overlay).toContain('settingsObj.wave6_sponsor_slides');
    expect(overlay).toContain('wave6Telemetry.sponsor_rotator?.active_slide');
    expect(overlay).not.toMatch(/shot[_-]?clock/i);

    const pub = read('pages/commander/tournaments/[id]/public.js');
    expect(pub).toContain('wave6Tel.satisfaction_pulse');
    expect(pub).toContain("action: 'record_satisfaction_pulse'");
  });

  it('print-station.js: passes isReprint for reprint jobs and checks brotherRollStatus.ok === false', () => {
    const src = read('pages/commander/print-station.js');
    expect(src).toMatch(/isReprint\s*:\s*job\?\.source\s*===\s*['"]reprint['"]/);
    expect(src).toMatch(/brotherRollStatus\??\.ok\s*===\s*false/);
  });
});
