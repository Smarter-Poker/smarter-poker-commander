/**
 * PERMANENT REGRESSION LAW SUITE - PHASE 4 LANE B
 * Floor Pit Integrity, Tablets, Dealers, Yield Pricing & 5-Locale Kiosk (P4-08 .. P4-13)
 *
 * Verifies:
 *   - P4-08: End-to-End Rathole Auto-Lock (`ratholeSessionBridge.js`) & Re-Entry Minimum Buy-In Enforcement
 *   - P4-09: Unified Server-Backed Absent-Seat Timers on Tablets (`TabletLivePitAlertsBanner.jsx`) + 1-Tap Seal-Bag Custody
 *   - P4-10: Room-Wide Live Bomb-Pot & Provably Fair Splash-Pot Broadcast + Full 3-Store Cash-Seat Union
 *   - P4-11: Dealer Self-Service Portal Workspace Fix, 1-Tap Links, `cancel_swap` UI, Conflict Retry & Dead-Table Cleanup
 *   - P4-12: Happy-Hour / Off-Peak Yield Rules Staff Editor + Live Time-Billing & `2x Comps` Integration
 *   - P4-13: True 5-Locale (`EN`/`ES`/`VI`/`ZH`/`KO`) Kiosk + Empirical Bayesian `~X-Y min` Waitlist ETA + 12-Type Incident Picker + Dynamic Split
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  extractRequestedBuyinCents,
  recordDepartureRatholeLock,
  enforceReentryRatholeLock,
} from '../../src/lib/commander/ratholeSessionBridge.js';
import {
  SUPPORTED_LANGS,
  DICTIONARY,
  setCommanderLang,
  t,
  formatSmsTemplate,
} from '../../src/lib/commander/i18n.js';
import { VALID_INCIDENT_TYPES } from '../../pages/api/incidents.js';
import { computeWaitlistEta } from '../../src/lib/commander/waitlistEtaEngine.js';
import { resolveEffectiveSeatRateAndComps } from '../../src/lib/commander/yieldPricingEngine.js';

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function createRatholeMockSupabase({
  venueRatholeMinutes = 120,
  tableGame = { id: 'tbl-1', game_type: 'NLH', stakes: '1/3', mode: 'cash' },
  existingLocks = [],
  staffRole = 'floor',
} = {}) {
  const insertedLocks = [];
  const updatedPatches = [];

  const sb = {
    insertedLocks,
    updatedPatches,
    from(table) {
      if (table === 'commander_venue_settings') {
        return {
          select() {
            return {
              eq() {
                return {
                  async maybeSingle() {
                    return { data: { rathole_lock_minutes: venueRatholeMinutes }, error: null };
                  },
                };
              },
            };
          },
        };
      }
      if (table === 'commander_tables') {
        return {
          select() {
            return {
              eq() {
                return {
                  eq() {
                    return {
                      async maybeSingle() {
                        return { data: tableGame, error: null };
                      },
                    };
                  },
                };
              },
            };
          },
        };
      }
      if (table === 'commander_staff') {
        return {
          select() {
            return {
              eq() {
                return {
                  eq() {
                    return {
                      async maybeSingle() {
                        return { data: { id: 'staff-sup-1', role: staffRole, is_active: true }, error: null };
                      },
                    };
                  },
                };
              },
            };
          },
        };
      }
      if (table === 'commander_rathole_locks') {
        return {
          insert(row) {
            const created = { id: `lock-${insertedLocks.length + 1}`, ...row, created_at: new Date().toISOString() };
            insertedLocks.push(created);
            return {
              select() {
                return {
                  async maybeSingle() {
                    return { data: created, error: null };
                  },
                };
              },
            };
          },
          select() {
            const chain = {
              eq() {
                return chain;
              },
              gt() {
                return chain;
              },
              async limit() {
                return { data: existingLocks, error: null };
              },
            };
            return chain;
          },
          update(patch) {
            updatedPatches.push(patch);
            const uChain = {
              eq() {
                return uChain;
              },
              then(resolve) {
                return Promise.resolve({ data: patch, error: null }).then(resolve);
              },
            };
            return uChain;
          },
        };
      }
      throw new Error(`Unexpected table in mock: ${table}`);
    },
  };

  return sb;
}

describe('Phase 4 Lane B - Floor Pit Integrity, Tablets, Dealers, Yield & 5-Locale Kiosk Laws', () => {
  it('P4-08: ratholeSessionBridge records departure locks, honors disabled <= 0 settings, blocks short re-entries, and consumes compliant/overridden locks', async () => {
    expect(extractRequestedBuyinCents({ requested_buyin_cents: 45000 })).toBe(45000);
    expect(extractRequestedBuyinCents({ buyin_amount: 300 })).toBe(30000);
    expect(extractRequestedBuyinCents({})).toBeNull();

    const baseNow = Date.parse('2026-12-27T08:00:00.000Z');
    const sb = createRatholeMockSupabase({ venueRatholeMinutes: 120 });

    // Graceful no-op when departedChipsCents <= 0 or missing identity
    const noChips = await recordDepartureRatholeLock(sb, {
      venueId: 1996,
      memberId: 'mem-1',
      departedChipsCents: 0,
      tableNumber: 3,
      nowMs: baseNow,
    });
    expect(noChips.ok).toBe(true);
    expect(noChips.skipped).toBe(true);
    expect(sb.insertedLocks).toHaveLength(0);

    const noIdentity = await recordDepartureRatholeLock(sb, {
      venueId: 1996,
      departedChipsCents: 90000,
      tableNumber: 3,
      nowMs: baseNow,
    });
    expect(noIdentity.skipped).toBe(true);
    expect(sb.insertedLocks).toHaveLength(0);

    // Graceful no-op when venue disables rathole locks (rathole_lock_minutes <= 0)
    const disabledSb = createRatholeMockSupabase({ venueRatholeMinutes: 0 });
    const disabledRes = await recordDepartureRatholeLock(disabledSb, {
      venueId: 1996,
      memberId: 'mem-1',
      playerName: 'Alex Player',
      departedChipsCents: 120000,
      tableNumber: 3,
      nowMs: baseNow,
    });
    expect(disabledRes.ok).toBe(true);
    expect(disabledRes.skipped).toBe(true);
    expect(disabledSb.insertedLocks).toHaveLength(0);

    // Active departure lock resolves (game_type, stakes) from table and records 120m window
    const recorded = await recordDepartureRatholeLock(sb, {
      venueId: 1996,
      memberId: 'mem-1',
      playerId: 'usr-1',
      playerName: 'Alex Player',
      departedChipsCents: 120000,
      tableNumber: 3,
      nowMs: baseNow,
    });
    expect(recorded.ok).toBe(true);
    expect(recorded.skipped).toBe(false);
    expect(recorded.lock.departing_stack_cents).toBe(120000);
    expect(recorded.lock.game_type).toBe('NLH');
    expect(recorded.lock.stakes).toBe('1/3');
    expect(recorded.lock.expires_at).toBe('2026-12-27T10:00:00.000Z');

    // Enforce re-entry against active $1,200 lock
    const enforceSb = createRatholeMockSupabase({
      existingLocks: [recorded.lock],
      staffRole: 'floor',
    });

    // Short buy-in ($300 < $1,200) -> REFUSED with RATHOLE_MINIMUM_BUYIN_REQUIRED
    const blocked = await enforceReentryRatholeLock(enforceSb, {
      venueId: 1996,
      memberId: 'mem-1',
      gameType: 'nlh',
      stakes: '$1/$3',
      requestedBuyinCents: 30000,
      nowMs: baseNow + 30 * 60_000,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.allowed).toBe(false);
    expect(blocked.code).toBe('RATHOLE_MINIMUM_BUYIN_REQUIRED');
    expect(blocked.required_min_buyin_cents).toBe(120000);
    expect(enforceSb.updatedPatches).toHaveLength(0);

    // Compliant buy-in ($1,200) -> ALLOWED and marks consumed_at
    const compliant = await enforceReentryRatholeLock(enforceSb, {
      venueId: 1996,
      memberId: 'mem-1',
      gameType: 'NLH',
      stakes: '1/3',
      requestedBuyinCents: 120000,
      nowMs: baseNow + 35 * 60_000,
    });
    expect(compliant.ok).toBe(true);
    expect(compliant.allowed).toBe(true);
    expect(enforceSb.updatedPatches).toHaveLength(1);
    expect(enforceSb.updatedPatches[0].consumed_at).toBeTruthy();

    // Supervisor override with audit reason -> ALLOWED and persists override_by_staff_id + override_reason
    const overridden = await enforceReentryRatholeLock(enforceSb, {
      venueId: 1996,
      memberId: 'mem-1',
      gameType: 'NLH',
      stakes: '1/3',
      requestedBuyinCents: 30000,
      overrideByStaffId: 'staff-sup-1',
      overrideReason: 'Original Table Broke Short-Handed',
      nowMs: baseNow + 40 * 60_000,
    });
    expect(overridden.ok).toBe(true);
    expect(overridden.allowed).toBe(true);
    expect(overridden.overridden).toBe(true);
    expect(enforceSb.updatedPatches[1].override_by_staff_id).toBe('staff-sup-1');
    expect(enforceSb.updatedPatches[1].override_reason).toBe('Original Table Broke Short-Handed');

    // Verify departure & re-entry route wiring + settings ALLOWED_FIELDS
    expect(readSrc('pages/api/time-billing/sessions/[id]/stop.js')).toContain('recordDepartureRatholeLock');
    expect(readSrc('pages/api/dealer/player-unseat.js')).toContain('recordDepartureRatholeLock');
    expect(readSrc('pages/api/waitlist/seat.js')).toContain('enforceReentryRatholeLock');
    expect(readSrc('pages/api/dealer/player-scan-in.js')).toContain('enforceReentryRatholeLock');

    const settingsApiSrc = readSrc('pages/api/settings.js');
    expect(settingsApiSrc).toContain("'rathole_lock_minutes'");
    expect(settingsApiSrc).toContain("'third_man_walking_meal_minutes'");
    expect(settingsApiSrc).toContain("'third_man_walking_limit_minutes'");

    const billingPanelSrc = readSrc('src/components/commander/settings/SettingsBillingPanel.jsx');
    expect(billingPanelSrc).toContain('rathole_lock_minutes');
    expect(billingPanelSrc).toContain('third_man_walking_meal_minutes');
    expect(billingPanelSrc).toContain('third_man_walking_limit_minutes');
  });

  it('P4-09: tablet-data returns absent_timers + live_pit_alerts, tablets mount dynamic TabletLivePitAlertsBanner, and FloorPitIntegrityPanel links seal_bag -> pickup_chips', () => {
    const tabletDataSrc = readSrc('pages/api/dealer/tablet-data.js');
    expect(tabletDataSrc).toContain("from('commander_table_absent_timers')");
    expect(tabletDataSrc).toContain('bomb_pot_config');
    expect(tabletDataSrc).toContain('absent_timers:');
    expect(tabletDataSrc).toContain('live_pit_alerts:');

    expect(existsSync(join(ROOT, 'src/components/commander/tablets/TabletLivePitAlertsBanner.jsx'))).toBe(true);
    const bannerSrc = readSrc('src/components/commander/tablets/TabletLivePitAlertsBanner.jsx');
    expect(bannerSrc).toContain('/api/commander/floor/absent-timers');
    expect(bannerSrc).toContain('Start Absent Timer');
    expect(bannerSrc).toContain('Player Returned');
    expect(bannerSrc).not.toMatch(/<button\b/);

    const tableTabletSrc = readSrc('pages/commander/tablet/[tableNumber].js');
    expect(tableTabletSrc).toMatch(/TabletLivePitAlertsBanner\s*=\s*dynamic\(/);
    expect(tableTabletSrc).toContain('<TabletLivePitAlertsBanner');
    expect(readSrc('src/lib/commander/tabletDeviceHooks.js')).toContain("from './tabletCredentialClient'");
    expect(readSrc('src/lib/commander/tabletDeviceHooks.js')).not.toContain("from './deviceCredentialClient'");

    const dealerTabletSrc = readSrc('pages/commander/dealer/[tableNumber].js');
    expect(dealerTabletSrc).toMatch(/TabletLivePitAlertsBanner\s*=\s*dynamic\(/);
    expect(dealerTabletSrc).toContain('<TabletLivePitAlertsBanner');

    const floorPitSrc = readSrc('src/components/commander/floor/FloorPitIntegrityPanel.jsx');
    expect(floorPitSrc).toContain('/api/commander/custody/abandoned-chip-bags');
    expect(floorPitSrc).toContain("action: 'seal_bag'");
    expect(floorPitSrc).toContain('seal_bag_id: sealBagId');
    expect(floorPitSrc).toContain("action: 'pickup_chips'");
    expect(floorPitSrc).not.toMatch(/<button\b/);
  });

  it('P4-10: bomb-pot-cadence unions all 3 cash-seat stores, persists last_splash_pot_draw + clearVenueSettingsCache, and push-string persists last_bomb_pot_trigger while keeping all 3 announce awaits', () => {
    const bombApiSrc = readSrc('pages/api/games/bomb-pot-cadence.js');
    expect(bombApiSrc).toContain("from('commander_table_sessions')");
    expect(bombApiSrc).toContain("from('commander_table_seats')");
    expect(bombApiSrc).toContain("from('commander_seats')");
    expect(bombApiSrc).toContain('last_splash_pot_draw');
    expect(bombApiSrc).toContain('clearVenueSettingsCache(venueId)');

    const floorPitSrc = readSrc('src/components/commander/floor/FloorPitIntegrityPanel.jsx');
    expect(floorPitSrc).toContain('nth_push');
    expect(floorPitSrc).toContain('board_count');
    expect(floorPitSrc).toContain('ante_dollars');
    expect(floorPitSrc).toContain('game_variant');
    expect(floorPitSrc).toContain('splash_amount_dollars');

    const pushStringApiSrc = readSrc('pages/api/dealers/push-string.js');
    expect(pushStringApiSrc).toContain('last_bomb_pot_trigger');
    expect(pushStringApiSrc).toContain('triggered_at');
    expect(pushStringApiSrc).toContain('clearVenueSettingsCache(venueId)');
    // Mandatory Push-String Law invariant: exact 3 occurrences of `...ommitted) await announce()`
    expect(pushStringApiSrc.match(/ommitted\) await announce\(\)/g)).toHaveLength(3);

    const pushStringPanelSrc = readSrc('src/components/commander/dealers/PushStringPanel.jsx');
    expect(pushStringPanelSrc).toContain('push-string-bomb-pot-banner');
    expect(pushStringPanelSrc).toContain('bomb_pot_trigger?.triggered');
    expect(pushStringPanelSrc).not.toMatch(/<button\b/);
  });

  it('P4-11: dealer-portal uses CobaltWorkspace section="staff", exposes cancel_swap, my-portal retries conflicts, 1-tap links exist, and dead commander_staff_time_entries is removed', () => {
    const portalPageSrc = readSrc('pages/commander/dealer-portal.js');
    expect(portalPageSrc).toContain('<CobaltWorkspace section="staff">');
    expect(portalPageSrc).not.toContain('<CobaltWorkspace section="dealers">');
    expect(portalPageSrc).toContain("action: 'cancel_swap'");
    expect(portalPageSrc).toContain('Cancel Swap');

    const myPortalApiSrc = readSrc('pages/api/dealers/my-portal.js');
    expect(myPortalApiSrc).toContain('saveShiftSwapsWithConflictRetry');
    expect(myPortalApiSrc).toContain('attempt < 3');
    expect(myPortalApiSrc).toContain('!saved?.conflict');

    expect(readSrc('pages/commander/dealers.js')).toContain('/commander/dealer-portal');
    expect(readSrc('pages/commander/dealer-rotation.js')).toContain('/commander/dealer-portal');

    const scheduleSrc = readSrc('pages/commander/schedule.js');
    expect(scheduleSrc).toContain('/commander/dealer-portal');
    expect(scheduleSrc).toContain('Pending Dealer Shift Swaps');
    expect(scheduleSrc).toContain('claimed_pending_approval');

    const tokePoolSrc = readSrc('pages/api/dealers/toke-pool.js');
    expect(tokePoolSrc).toContain("from('commander_time_clock')");
    expect(tokePoolSrc).not.toContain('commander_staff_time_entries');
  });

  it('P4-12: SettingsBillingPanel edits yield rules via active-yield API, time-billing accepts yield effective_hourly_rate, and stop/unseat/end multiply comps by active comp_multiplier', () => {
    const billingPanelSrc = readSrc('src/components/commander/settings/SettingsBillingPanel.jsx');
    expect(billingPanelSrc).toContain('Happy Hour &amp; Off-Peak Yield Rules');
    expect(billingPanelSrc).toContain('/active-yield');
    expect(billingPanelSrc).not.toMatch(/<button\b/);

    // Verify mathematical evaluation of yield pricing rules
    const yieldEval = resolveEffectiveSeatRateAndComps({
      baseHourlyRate: 12,
      baseCompRate: 1.5,
      occupancyPct: 35,
      timezone: 'UTC',
      nowMs: Date.parse('2026-12-28T14:00:00.000Z'), // Monday 14:00 UTC
      rules: [
        {
          id: 'hh-1',
          name: 'Weekday Happy Hour',
          enabled: true,
          days_of_week: [1, 2, 3, 4],
          start_hour: 10,
          end_hour: 16,
          max_occupancy_pct: 60,
          seat_fee_discount_pct: 50,
          early_bird_free_seats: 2,
          comp_multiplier: 2,
          badge_label: '50% Off + 2x Comps',
        },
      ],
    });
    expect(yieldEval.is_yield_active).toBe(true);
    expect(yieldEval.effective_hourly_rate).toBe(6);
    expect(yieldEval.comp_multiplier).toBe(2);

    const sessionsStartSrc = readSrc('pages/api/time-billing/sessions/index.js');
    expect(sessionsStartSrc).toContain('yield_pricing_rules');
    expect(sessionsStartSrc).toContain('resolveEffectiveSeatRateAndComps');

    for (const stopRoute of [
      'pages/api/time-billing/sessions/[id]/stop.js',
      'pages/api/dealer/player-unseat.js',
      'pages/api/dealer/sessions/[id]/end.js',
    ]) {
      const src = readSrc(stopRoute);
      expect(src, stopRoute).toContain('yield_pricing_rules');
      expect(src, stopRoute).toContain('resolveEffectiveSeatRateAndComps');
      expect(src, stopRoute).toContain('activeCompMultiplier');
    }
  });

  it('P4-13: i18n supports 5 locales including Korean, kiosk preserves vi/zh/ko & appends ?lang= QR, waitlist computes ~X-Y min Bayesian ETA, incidents exposes all 12 types, and dealer tablet dynamically splits modals', () => {
    expect(SUPPORTED_LANGS).toEqual(['en', 'es', 'zh', 'vi', 'ko']);
    expect(DICTIONARY.ko).toBeTruthy();
    expect(t('ko', 'checkIn')).toBe('체크인');
    expect(t('ko', 'joinWaitlist')).toBe('웨이팅 리스트 등록');
    expect(setCommanderLang('ko')).toBe('ko');
    expect(setCommanderLang('vi')).toBe('vi');
    expect(setCommanderLang('zh')).toBe('zh');
    expect(formatSmsTemplate('ko', 'seat_called', { venueName: 'Lodge', gameLabel: '1/3 NLH', timeoutMinutes: 10 })).toContain('좌석이 준비되었습니다');

    const kioskSrc = readSrc('pages/commander/kiosk.js');
    expect(kioskSrc).toContain('setLang(setCommanderLang(normalized))');
    expect(kioskSrc).not.toContain("setCommanderLang(normalized === 'es' ? 'es' : 'en')");
    expect(kioskSrc).toMatch(/KioskSelfSignup\s*=\s*dynamic\(/);
    expect(kioskSrc).toContain('lang=${encodeURIComponent(playerLocale)}');
    expect(kioskSrc).toContain('locale={playerLocale}');

    for (const kioskComp of [
      'src/components/commander/kiosk/KioskSelfSignup.jsx',
      'src/components/commander/kiosk/KioskWaiverResignPanel.jsx',
      'src/components/commander/kiosk/KioskTournamentPanel.jsx',
    ]) {
      const compSrc = readSrc(kioskComp);
      expect(compSrc, kioskComp).toContain('locale');
      expect(compSrc, kioskComp).not.toMatch(/<button\b/);
    }
    expect(readSrc('src/components/commander/kiosk/KioskSelfSignup.jsx')).toContain(
      "safeLocale === 'en' ? 'Mobile Phone' : t(safeLocale, 'mobilePhone', 'Mobile Phone')",
    );

    // Empirical Bayesian ~X-Y min ETA band
    const eta = computeWaitlistEta({
      queuePosition: 3,
      activeTableCount: 2,
      completedSessions: [],
      gameType: 'NLH',
      stakes: '1/3',
    });
    expect(eta.label).toMatch(/^~\d+-\d+ min$/);

    expect(readSrc('pages/api/waitlist/[id].js')).toContain('eta_band: etaBand');
    const waitlistStatusSrc = readSrc('pages/commander/waitlist/status/[id].js');
    expect(waitlistStatusSrc).toContain("'ko'");
    expect(waitlistStatusSrc).toContain('eta_band');
    expect(waitlistStatusSrc).toContain("get('lang')");

    const waitlistDeskSrc = readSrc('pages/commander/waitlist/desk.js');
    expect(waitlistDeskSrc).toContain('/api/commander/waitlist/eta?venue_id=');
    expect(waitlistDeskSrc).toContain('desk-game-eta-band');

    // All 12 API-valid incident types exposed in pages/commander/incidents.js
    const incidentsPageSrc = readSrc('pages/commander/incidents.js');
    expect(VALID_INCIDENT_TYPES).toHaveLength(12);
    for (const incType of VALID_INCIDENT_TYPES) {
      expect(incidentsPageSrc, `Missing incident type ${incType}`).toContain(`value: '${incType}'`);
    }

    // Dealer tablet secondary modal imports converted to next/dynamic
    const dealerTabletSrc = readSrc('pages/commander/dealer/[tableNumber].js');
    expect(dealerTabletSrc).toMatch(/DealerStrings\s*=\s*dynamic\(/);
    expect(dealerTabletSrc).toMatch(/MysteryKnockoutPicker\s*=\s*dynamic\(/);
    expect(dealerTabletSrc).toMatch(/CallClock\s*=\s*dynamic\(/);
  });

  it('Rule 0 Law: zero em-dashes or en-dashes across all new and rewritten Phase 4 Lane B modules and components', () => {
    const cleanFiles = [
      'src/lib/commander/ratholeSessionBridge.js',
      'src/lib/commander/i18n.js',
      'src/components/commander/tablets/TabletLivePitAlertsBanner.jsx',
      'src/components/commander/settings/SettingsBillingPanel.jsx',
      'src/components/commander/floor/FloorPitIntegrityPanel.jsx',
      'src/components/commander/kiosk/KioskSelfSignup.jsx',
      'src/components/commander/kiosk/KioskWaiverResignPanel.jsx',
      'src/components/commander/kiosk/KioskTournamentPanel.jsx',
      'pages/api/games/bomb-pot-cadence.js',
      'pages/api/dealers/my-portal.js',
    ];
    for (const rel of cleanFiles) {
      const content = readSrc(rel);
      expect(content, `${rel} contains forbidden em-dash or en-dash`).not.toMatch(/[\u2014\u2013]/);
    }
  });
});
