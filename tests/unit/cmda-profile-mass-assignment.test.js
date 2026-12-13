/**
 * Route audit 2026-12-10 (Critical), PATCH /api/profile: the handler wrote
 * the request body to the caller's `profiles` row with the service role.
 * `profiles` is the platform account table and its guard triggers stand aside
 * for the service role, so one request from any signed-in player could set
 * role, is_admin, is_vip, diamonds, kyc_status, phone_verified and the rest on
 * their own account. `preferences` was spread after `player_id`, so a request
 * could also overwrite another player's preferences row.
 *
 * Now: only the fields the profile screens send are accepted, and the write
 * is made as the caller (their token), so the database applies row-level
 * security and its own guards.
 * Real handler, in-memory database.
 * Pre-fix run: CMDA_PROFILE=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';

// Every table write is tagged with the client that made it.
const writers = [];
function tagged(label) {
  return new Proxy({}, {
    get: (_t, prop) => {
      if (prop !== 'from') return harness.db.client[prop];
      return (name) => {
        const b = harness.db.client.from(name);
        for (const op of ['update', 'upsert', 'insert', 'delete']) {
          const base = b[op];
          b[op] = (...a) => { writers.push({ by: label, table: name, op, payload:a[0], options:a[1] }); return base(...a); };
        }
        return b;
      };
    },
  });
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => tagged('service') }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => tagged('service') }));
vi.mock('../../src/lib/home-games/rpcBridge', () => ({ getUserScopedClient: (token) => tagged(`caller:${token}`) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: profile } = await import(process.env.CMDA_PROFILE || '../../pages/api/profile/index.js');

const ME = {
  id: 'user-me', display_name: 'Pat', email: 'pat@example.test', phone: '5550100', bio: null, avatar_url: null, settings: {},
  role: 'player', is_admin: false, is_vip: false, diamonds: 10, kyc_status: 'none', phone_verified: false, access_tier: 'free',
};
const OTHER_PREFS = { id: 'pref-other', player_id: 'user-other', preferred_games: ['plo'], notes: 'theirs' };

beforeEach(() => {
  writers.length = 0;
  harness.reset({
    profiles: [{ ...ME }],
    commander_player_preferences: [{ ...OTHER_PREFS }],
  });
  harness.db.users['token-me'] = { id: 'user-me' };
});

const me = () => harness.db.tables.profiles[0];
const patch = (body, token = 'token-me') => call(profile, { method: 'PATCH', headers: { authorization: `Bearer ${token}` }, body });

describe('PATCH /api/profile', () => {
  it('restricted: a player cannot make themselves an admin, a VIP, verified or rich', async () => {
    const res = await patch({ role: 'admin', is_admin: true, is_vip: true, diamonds: 999999, kyc_status: 'approved', phone_verified: true, access_tier: 'full' });
    expect(res.statusCode).toBe(400);
    expect(me()).toEqual(ME);
    expect(writers).toHaveLength(0);
  });

  it('restricted: one privileged field among ordinary ones refuses the whole request', async () => {
    const res = await patch({ display_name: 'Pat Two', is_admin: true });
    expect(res.statusCode).toBe(400);
    expect(me().display_name).toBe('Pat');
    expect(me().is_admin).toBe(false);
  });

  it('restricted: preferences cannot name another player\'s row', async () => {
    const res = await patch({ preferences: { player_id: 'user-other', notes: 'overwritten' } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_player_preferences).toEqual([OTHER_PREFS]);
  });

  it('restricted: the profile row is never written with the service role', async () => {
    const res = await patch({ display_name: 'Pat Two', settings: { notifications_sms: true }, preferences: { notes: 'mine' } });
    expect(res.statusCode).toBe(200);
    expect(writers.length).toBeGreaterThan(0);
    expect(writers.every((w) => w.by === 'caller:token-me')).toBe(true);
  });

  it('ordinary GET to PATCH preferences roundtrip omits the consent-owner keys', async () => {
    const receipt = {accepted:true,source:'authenticated_player_preferences',version:'commander-marketing-sms-v1'};
    const existing = {id:'mine',player_id:'user-me',venue_id:null,notification_preferences:{sms:true,promotions:true,marketing_sms:true,marketing_sms_consent:receipt},preferred_games:['nlh']};
    harness.db.tables.commander_player_preferences.push(existing);
    const response = await call(profile,{method:'GET',headers:{authorization:'Bearer token-me'}});
    expect(response.statusCode).toBe(200);
    const ordinary = response.body.data.profile.preferences;
    expect(ordinary.notification_preferences).toEqual({sms:true,promotions:true});
    expect(existing.notification_preferences.marketing_sms_consent).toEqual(receipt);
    const saved = await patch({preferences:{preferred_games:ordinary.preferred_games,notification_preferences:ordinary.notification_preferences}});
    expect(saved.statusCode).toBe(200);
    const outbound = writers.find(w=>w.table==='commander_player_preferences').payload;
    expect(outbound.notification_preferences).toEqual({sms:true,promotions:true});
    // Real PostgreSQL test-marketing-consent proves this exact omitted-key
    // ON CONFLICT payload preserves reserved consent through the DB trigger.
  });

  it.each([{marketing_sms:true},{marketing_sms_consent:{accepted:true}},{marketing_sms:'true'}])('profile PATCH refuses consent-owner forgery %j before any write', async (reserved) => {
    const response = await patch({display_name:'Should Not Save',preferences:{notification_preferences:{sms:true,...reserved}}});
    expect(response.statusCode).toBe(400);
    expect(response.body.error.message).toMatch(/Alert Preferences/);
    expect(writers).toHaveLength(0);
  });

  it('profile PATCH permits explicit marketing withdrawal', async () => {
    expect((await patch({preferences:{notification_preferences:{marketing_sms:false}}})).statusCode).toBe(200);
    expect(writers.find(w=>w.table==='commander_player_preferences').payload.notification_preferences).toEqual({marketing_sms:false});
  });

  it.each([[], 'not an object', true])('refuses malformed notification preferences before any profile write (%j)', async (notification_preferences) => {
    const response = await patch({display_name:'Should Not Save',preferences:{notification_preferences}});
    expect(response.statusCode).toBe(400);
    expect(writers).toHaveLength(0);
  });

  it('restricted: a request with no valid sign-in changes nothing', async () => {
    const res = await patch({ display_name: 'Nobody' }, 'token-unknown');
    expect(res.statusCode).toBe(401);
    expect(me().display_name).toBe('Pat');
  });

  it('allowed: the profile edit screen saves its five fields', async () => {
    const res = await patch({ display_name: 'Pat Player', email: 'pat2@example.test', phone: '5550199', bio: 'Plays 1/3', avatar_url: 'https://example.test/a.png' });
    expect(res.statusCode).toBe(200);
    expect(me()).toMatchObject({ display_name: 'Pat Player', email: 'pat2@example.test', phone: '5550199', bio: 'Plays 1/3', avatar_url: 'https://example.test/a.png' });
    expect(me().role).toBe('player');
  });

  it('allowed: the settings screen saves its settings object, and preferences save on the caller\'s own row', async () => {
    const res = await patch({ settings: { notifications_push: false, display_compact_mode: true }, preferences: { preferred_games: ['nlh'], auto_join_waitlist: true } });
    expect(res.statusCode).toBe(200);
    expect(me().settings).toEqual({ notifications_push: false, display_compact_mode: true });
    const mine = harness.db.tables.commander_player_preferences.find((p) => p.player_id === 'user-me');
    expect(mine).toMatchObject({ preferred_games: ['nlh'], auto_join_waitlist: true });
    expect(mine.venue_id).toBe(null);
    expect(writers.find(w=>w.table==='commander_player_preferences').options).toEqual({onConflict:'player_id,venue_id'});
    expect(harness.db.tables.commander_player_preferences.find((p) => p.player_id === 'user-other')).toEqual(OTHER_PREFS);
  });

  it('global profile reads and partial saves preserve opt-outs without moving another room', async () => {
    const room = {id:'room',player_id:'user-me',venue_id:12,notification_preferences:{sms:true,marketing_sms:true,marketing_sms_consent:{accepted:true}}};
    const global = {id:'global',player_id:'user-me',venue_id:null,notification_preferences:{sms:false,promotional:false,email:true}};
    harness.db.tables.commander_player_preferences.push(room,global);
    const response = await call(profile,{method:'GET',headers:{authorization:'Bearer token-me'}});
    expect(response.body.data.profile.preferences.id).toBe('global');
    expect((await patch({preferences:{notification_preferences:{email:false}}})).statusCode).toBe(200);
    expect(global.notification_preferences).toEqual({sms:false,promotional:false,email:false});
    expect(room.notification_preferences.marketing_sms_consent.accepted).toBe(true);
    expect(room.venue_id).toBe(12);
  });

  it('a stale profile notification save cannot undo concurrent global withdrawal', async () => {
    const original = {sms:true,email:true};
    const global = {id:'global',player_id:'user-me',venue_id:null,notification_preferences:original};
    harness.db.tables.commander_player_preferences.push(global);
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      const builder = baseFrom(table);
      if (table === 'commander_player_preferences') {
        const update = builder.update;
        builder.update = (payload) => {
          global.notification_preferences = {...original,sms:false};
          return update(payload);
        };
      }
      return builder;
    };
    const response = await patch({preferences:{notification_preferences:{email:false}}});
    expect(response.statusCode).toBe(409);
    expect(global.notification_preferences).toEqual({sms:false,email:true});
  });
});
