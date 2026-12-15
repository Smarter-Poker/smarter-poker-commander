/**
 * Regression & law test: Hard Stop is for Charity accounts ONLY.
 * Clubs (Club JAQK, The Felt Society, The Midway Club, casinos) and Home Games
 * must never display or enable Hard Stop in API or UI.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg, routePath } from './helpers/cmdgHarness';
import { hasFeature, TIER_NAMES } from '../../vendor/commander-shared/src/lib/commander/tierConfig';
import { canVenueUseHardStop, HARD_STOP_CHARITY_ONLY_ERROR } from '../../src/lib/commander/hardStopAccess';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));

const { default: settingsApi } = await import(routePath('pages/api/settings.js'));
const { default: adminSettingsApi } = await import(routePath('pages/api/admin/venues/[id]/settings.js'));

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const OWNER_CLUB = staffRow('own-club', 1996, 'owner');
const OWNER_HOME = staffRow('own-home', 3709, 'owner');
const OWNER_CHARITY = staffRow('own-charity', 4001, 'owner');

let db;

beforeEach(() => {
  db = resetCmdg({
    commander_staff: [OWNER_CLUB, OWNER_HOME, OWNER_CHARITY],
    poker_venues: [
      { id: 1996, name: 'Club JAQK', venue_type: 'poker_club', commander_tier: 'club', is_active: true },
      { id: 3709, name: 'Home Game Room', venue_type: 'home_group', commander_tier: 'home_game', is_active: true },
      { id: 4001, name: 'Charity Poker Room', venue_type: 'charity', commander_tier: 'charity', is_active: true },
    ],
    commander_subscriptions: [
      { id: 'sub-club', venue_id: 1996, tier: 'club', status: 'active', created_at: '2026-12-01T00:00:00Z' },
      { id: 'sub-home', venue_id: 3709, tier: 'home_game', status: 'active', created_at: '2026-12-01T00:00:00Z' },
      { id: 'sub-charity', venue_id: 4001, tier: 'charity', status: 'active', created_at: '2026-12-01T00:00:00Z' },
    ],
    commander_venue_settings: [
      // Even if a stale DB row has hard_stop_enabled=true on a club, API must mask it!
      { venue_id: 1996, hard_stop_enabled: true, hard_stop_time: '02:00', venue_type: 'texas', desk_customization: {} },
      { venue_id: 3709, hard_stop_enabled: true, hard_stop_time: '01:00', venue_type: 'texas', desk_customization: {} },
      { venue_id: 4001, hard_stop_enabled: true, hard_stop_time: '02:00', venue_type: 'charity', desk_customization: {} },
    ],
    commander_audit_logs: [],
  });
});

describe('Hard Stop is Charity accounts only', () => {
  it('tierConfig enables hard_stop exclusively for charity tier', () => {
    expect(hasFeature(TIER_NAMES.CHARITY, 'hard_stop')).toBe(true);
    expect(hasFeature(TIER_NAMES.CLUB, 'hard_stop')).toBe(false);
    expect(hasFeature(TIER_NAMES.ENTERPRISE, 'hard_stop')).toBe(false);
    expect(hasFeature(TIER_NAMES.HOME_GAME, 'hard_stop')).toBe(false);
    expect(canVenueUseHardStop('charity')).toBe(true);
    expect(canVenueUseHardStop('club')).toBe(false);
    expect(canVenueUseHardStop('home_game')).toBe(false);
    expect(canVenueUseHardStop(null)).toBe(false);
  });

  it('GET /api/settings masks hard_stop for clubs and home games, and exposes it for charity', async () => {
    const clubRes = await call(settingsApi, { method: 'GET', headers: await staffHeader(OWNER_CLUB) });
    expect(clubRes.statusCode).toBe(200);
    expect(clubRes.body.data.hard_stop_available).toBe(false);
    expect(clubRes.body.data.hard_stop_enabled).toBe(false);
    expect(clubRes.body.data.hard_stop_time).toBeNull();

    const homeRes = await call(settingsApi, { method: 'GET', headers: await staffHeader(OWNER_HOME) });
    expect(homeRes.statusCode).toBe(200);
    expect(homeRes.body.data.hard_stop_available).toBe(false);
    expect(homeRes.body.data.hard_stop_enabled).toBe(false);
    expect(homeRes.body.data.hard_stop_time).toBeNull();

    const charityRes = await call(settingsApi, { method: 'GET', headers: await staffHeader(OWNER_CHARITY) });
    expect(charityRes.statusCode).toBe(200);
    expect(charityRes.body.data.hard_stop_available).toBe(true);
    expect(charityRes.body.data.hard_stop_enabled).toBe(true);
    expect(charityRes.body.data.hard_stop_time).toBe('02:00');
  });

  it('PUT /api/settings refuses enabling hard_stop for clubs and home games, allows charity, and lets clubs save other settings', async () => {
    const clubEnable = await call(settingsApi, {
      method: 'PUT',
      body: { hard_stop_enabled: true, hard_stop_time: '02:00' },
      headers: await staffHeader(OWNER_CLUB),
    });
    expect(clubEnable.statusCode).toBe(403);
    expect(clubEnable.body.error).toBe(HARD_STOP_CHARITY_ONLY_ERROR);

    const homeEnable = await call(settingsApi, {
      method: 'PUT',
      body: { hard_stop_enabled: true, hard_stop_time: '01:00' },
      headers: await staffHeader(OWNER_HOME),
    });
    expect(homeEnable.statusCode).toBe(403);

    // Non-charity clubs can still save unrelated settings cleanly.
    const clubOther = await call(settingsApi, {
      method: 'PUT',
      body: { max_tables: 25, hard_stop_enabled: false, hard_stop_time: '04:00' },
      headers: await staffHeader(OWNER_CLUB),
    });
    expect(clubOther.statusCode).toBe(200);
    expect(clubOther.body.data.max_tables).toBe(25);
    expect(clubOther.body.data.hard_stop_enabled).toBe(false);
    expect(clubOther.body.data.hard_stop_time).toBeNull();

    // Charity venues can save hard_stop normally.
    const charitySave = await call(settingsApi, {
      method: 'PUT',
      body: { hard_stop_enabled: true, hard_stop_time: '03:00' },
      headers: await staffHeader(OWNER_CHARITY),
    });
    expect(charitySave.statusCode).toBe(200);
    expect(charitySave.body.data.hard_stop_enabled).toBe(true);
    expect(charitySave.body.data.hard_stop_time).toBe('03:00');
    const charityRow = db.tables.commander_venue_settings.find((r) => r.venue_id === 4001);
    expect(charityRow.hard_stop_time).toBe('03:00');
  });

  it('PATCH /api/admin/venues/[id]/settings refuses hard_stop_enabled=true for clubs', async () => {
    const res = await call(adminSettingsApi, {
      method: 'PATCH',
      query: { id: '1996' },
      body: { hard_stop_enabled: true, hard_stop_time: '02:00' },
      headers: await staffHeader(OWNER_CLUB),
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error).toBe(HARD_STOP_CHARITY_ONLY_ERROR);
  });

  it('UI pages gate Hard Stop strictly behind hard_stop feature', () => {
    const dashboard = read('pages/commander/dashboard.js');
    expect(dashboard).toContain("hasFeature(currentTier, 'hard_stop')");

    const presets = read('pages/commander/room-presets.js');
    expect(presets).toContain("hasFeature(currentTier, 'hard_stop')");
    expect(presets).not.toContain("hasFeature(currentTier, 'close_day')");

    const settings = read('pages/commander/settings.js');
    expect(settings).toContain("hasFeature(currentTier, 'hard_stop')");
    expect(settings).toContain('canHardStop,');
    expect(read('src/components/commander/settings/SettingsSecondarySections.jsx')).toContain('{canHardStop && (');
  });
});
