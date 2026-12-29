/**
 * Phase 6 Lane C Hardening Laws (LAW-RC68 .. LAW-RC70)
 *
 * LAW-RC68: Dealer & Player Tablet Rules Card, PrePushPacingBanner, 1-tap Chip
 *           Runner, and Legacy Dialog Migration to SatinDialog.
 * LAW-RC69: Outbound Partner Webhooks live non-throwing dispatch & Settings Console.
 * LAW-RC70: Emergency Kill-Switch API & Settings Panel + Playwright E2E spec registration.
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { dispatchPartnerWebhook } from '../../src/lib/commander/partnerWebhookDispatch.js';
import {
  encryptWebhookSecret,
  generateWebhookSigningSecret,
  verifyWebhookSignature,
} from '../../src/lib/commander/partnerWebhooks.js';
import { resolveTableRulesDisplay } from '../../src/components/commander/tablets/TableRulesCard.jsx';
import { LEGACY_POPUPS, SATIN_DIALOG_IDS } from '../../src/components/commander/shared/staffRouteRegistry.js';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('LAW-RC68: Dealer & Player Tablet Wiring, TableRulesCard & Legacy Dialog Migration', () => {
  it('resolves table rules cleanly with defaults and explicit overrides', () => {
    const defaults = resolveTableRulesDisplay();
    expect(defaults.straddlePolicy).toBe('UTG Straddle Allowed');
    expect(defaults.ratholeTimer).toBe('60 Min Lock');

    const custom = resolveTableRulesDisplay({
      game: { min_buyin: 200, max_buyin: 1000 },
      venueSettings: { time_billing_rate: 14, rathole_lock_minutes: 90, bomb_pot_config: { enabled: true, interval_minutes: 30 } },
      table: { features: { straddle_policy: 'Mississippi Straddle' } },
    });
    expect(custom.straddlePolicy).toBe('Mississippi Straddle');
    expect(custom.bombPotCadence).toBe('Every 30 Min');
    expect(custom.buyInText).toBe('$200 - $1,000');
    expect(custom.rakeOrTimeCap).toBe('$14 / Hr Seat Time');
    expect(custom.ratholeTimer).toBe('90 Min Lock');
  });

  it('dynamically mounts PrePushPacingBanner, TableRulesCard, and 1-tap Chip Runner on Dealer Tablet, and TableRulesCard on Player Tablet', () => {
    const dealerSrc = read('pages/commander/dealer/[tableNumber].js');
    const playerSrc = read('pages/commander/player/[tableNumber].js');

    expect(dealerSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*PrePushPacingBanner/);
    expect(dealerSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*TableRulesCard/);
    expect(dealerSrc).toContain('<PrePushPacingBanner');
    expect(dealerSrc).toContain('<TableRulesCard');
    expect(dealerSrc).toContain('dealer-quick-chip-runner-btn');

    expect(playerSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*TableRulesCard/);
    expect(playerSrc).toContain('<TableRulesCard');
  });

  it('migrated at least 5 dealer tablet legacy dialogs to SatinDialog and updated staffRouteRegistry', () => {
    const entry = LEGACY_POPUPS.find((p) => p.id === 'page-dealer-table-number');
    expect(entry).toBeTruthy();
    expect(entry.count).toBeLessThanOrEqual(6);

    for (const id of [
      'dealer-confirm-remove-all',
      'dealer-cash-move-seat',
      'dealer-high-hand-alert',
      'dealer-tournament-move-seat',
      'dealer-td-notice',
      'dealer-restore-confirm',
      'dealer-chip-entry',
    ]) {
      expect(SATIN_DIALOG_IDS[id]).toBe('pages/commander/dealer/[tableNumber].js');
    }
  });
});

describe('LAW-RC69: Outbound Partner Webhooks Live Dispatch & Settings Console', () => {
  it('dispatches signed pending webhook deliveries without throwing', async () => {
    const prevKey = process.env.ACCOUNTING_TOKEN_KEY;
    const rawKey = Buffer.alloc(32, 7).toString('base64');
    process.env.ACCOUNTING_TOKEN_KEY = rawKey;

    try {
      const secret = generateWebhookSigningSecret();
      const encrypted = encryptWebhookSecret(secret, { venueId: 42, webhookId: 'wh-1' });
      const insertedRows = [];

      const mockSupabase = {
        from(table) {
          if (table === 'commander_partner_webhooks') {
            return {
              select() { return this; },
              eq() { return this; },
              limit() {
                return Promise.resolve({
                  data: [
                    {
                      id: 'wh-1',
                      venue_id: 42,
                      endpoint_url: 'https://partner.example.com/hook',
                      signing_secret_encrypted: encrypted,
                      subscribed_events: ['waitlist.called', 'member.enrolled'],
                      is_active: true,
                    },
                    {
                      id: 'wh-2',
                      venue_id: 42,
                      endpoint_url: 'https://other.example.com/hook',
                      signing_secret_encrypted: encrypted,
                      subscribed_events: ['day.closed'],
                      is_active: true,
                    },
                  ],
                  error: null,
                });
              },
            };
          }
          if (table === 'commander_webhook_deliveries') {
            return {
              insert(row) {
                insertedRows.push(row);
                return {
                  select() {
                    return {
                      maybeSingle: () => Promise.resolve({ data: { id: 'deliv-1' }, error: null }),
                    };
                  },
                };
              },
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      };

      const res = await dispatchPartnerWebhook(mockSupabase, {
        venueId: 42,
        eventType: 'waitlist.called',
        payload: { waitlist_id: 'wl-9', table_number: 3 },
      });

      expect(res.ok).toBe(true);
      expect(res.queued).toBe(1);
      expect(res.deliveryIds).toEqual(['deliv-1']);
      expect(insertedRows).toHaveLength(1);
      expect(insertedRows[0].status).toBe('pending');
      expect(insertedRows[0].webhook_id).toBe('wh-1');
      expect(insertedRows[0].event_type).toBe('waitlist.called');

      const { _signature_header: sigHeader, ...envelope } = insertedRows[0].payload;
      expect(sigHeader).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
      const verified = verifyWebhookSignature(secret, sigHeader, JSON.stringify(envelope));
      expect(verified.valid).toBe(true);
    } finally {
      if (prevKey === undefined) delete process.env.ACCOUNTING_TOKEN_KEY;
      else process.env.ACCOUNTING_TOKEN_KEY = prevKey;
    }
  });

  it('never throws when Supabase fails', async () => {
    const brokenSupabase = {
      from() {
        throw new Error('Simulated DB Outage');
      },
    };
    const res = await dispatchPartnerWebhook(brokenSupabase, {
      venueId: 42,
      eventType: 'day.closed',
      payload: {},
    });
    expect(res.ok).toBe(false);
    expect(res.queued).toBe(0);
    expect(res.errors.length).toBeGreaterThan(0);
  });

  it('wires dispatchPartnerWebhook into waitlist/call, verify-jackpot, close-day, and members/enroll, and mounts PartnerWebhooksPanel in settings', () => {
    for (const file of [
      'pages/api/waitlist/call.js',
      'pages/api/high-hands/[id]/verify-jackpot.js',
      'pages/api/close-day.js',
      'pages/api/members/enroll.js',
    ]) {
      const src = read(file);
      expect(src, file).toContain('dispatchPartnerWebhook');
    }
    const settingsSrc = read('pages/commander/settings.js');
    expect(settingsSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*PartnerWebhooksPanel/);
  });
});

describe('LAW-RC70: Emergency Kill-Switch & Phase 5-6 Playwright E2E Registration', () => {
  it('enforces guardStaff, owner/manager role guard, cross-venue check, rate limit, no-store, and logAudit on emergency-revoke API', () => {
    const src = read('pages/api/admin/emergency-revoke.js');
    expect(src).toContain('guardStaff');
    expect(src).toContain('denyUnlessRole');
    expect(src).toContain('denyCrossVenue');
    expect(src).toContain('applyRateLimit');
    expect(src).toContain('private, no-store');
    expect(src).toContain('revoke_staff_sessions');
    expect(src).toContain('lock_all_tablets');
    expect(src).toContain('logAudit');

    const settingsSrc = read('pages/commander/settings.js');
    expect(settingsSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*EmergencyKillSwitchPanel/);
  });

  it('registers tests/e2e/phase5-icm-cage-and-floor.spec.ts in scripts/ci/browser-specs.txt', () => {
    const specPath = path.join(ROOT, 'tests/e2e/phase5-icm-cage-and-floor.spec.ts');
    expect(fs.existsSync(specPath)).toBe(true);
    const list = read('scripts/ci/browser-specs.txt');
    expect(list).toContain('tests/e2e/phase5-icm-cage-and-floor.spec.ts');
  });
});
