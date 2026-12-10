/**
 * NO-CHANGE SETTINGS SAVE LAW (2026-12-08)
 *
 * The hourly sign-in probe signs in as an owner of a REAL room and saves the
 * room_open value it just read. Each run wrote the row, logged an owner
 * "settings changed" audit entry and told every screen in that public room to
 * refetch, about three times an hour. A save that changes nothing must write
 * nothing, log nothing and push nothing; a real change must still do all three.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { deskPatch } from './helpers/cmdRpcHarness';

const state = { row: null, upserts: 0, patches: 0, audits: [] };

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        upsert: (row) => { state.upserts += 1; state.row = { ...state.row, ...row }; return chain; },
        maybeSingle: async () => ({ data: state.row, error: null }),
      };
      return chain;
    },
    // 2026-12-10 (lane CMD-RPC): desk_customization keys are written through
    // fn_commander_desk_patch; the stand-in patches state.row as it would.
    rpc: async (fn, args) => {
      if (fn !== 'fn_commander_desk_patch') return { data: null, error: null };
      state.patches += 1;
      return { data: deskPatch({ tables: { commander_venue_settings: [state.row] } }, args), error: null };
    },
  }),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => ({ id: 's1', venue_id: 7, role: 'owner' })),
  guardManager: vi.fn(async () => ({ id: 's1', venue_id: 7, role: 'owner' })),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async (action, opts) => { state.audits.push(opts?.changes); }),
  AuditActions: { SETTINGS_UPDATE: 'settings_update' },
}));

const NO_CHANGE = Symbol.for('commander.venuePush.noChange');

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null, headersSent: false };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  return res;
}

let handler;
beforeEach(async () => {
  vi.resetModules();
  state.row = {
    venue_id: 7,
    room_open: true,
    default_stakes: '1/3',
    desk_customization: { tc_config: { kiosk_exit_pin: '1234' } },
  };
  state.upserts = 0;
  state.patches = 0;
  state.audits = [];
  handler = (await import('../../pages/api/settings.js')).default;
});

describe('settings save that changes nothing', () => {
  it('writes nothing, logs nothing, pushes nothing, and returns current settings', async () => {
    const res = mockRes();
    await handler({ method: 'PUT', headers: {}, body: { room_open: true, default_stakes: '1/3' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, unchanged: true, data: { room_open: true } });
    expect(res.body.data.desk_customization.tc_config.kiosk_exit_pin).toBeUndefined();
    expect(state.upserts).toBe(0);
    expect(state.audits).toEqual([]);
    expect(res[NO_CHANGE]).toBe(true);
  });

  it('a real change still saves, logs and pushes', async () => {
    const res = mockRes();
    await handler({ method: 'PUT', headers: {}, body: { room_open: false } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.unchanged).toBeUndefined();
    expect(state.upserts).toBe(1);
    expect(state.row.room_open).toBe(false);
    expect(state.audits).toEqual([{ room_open: false }]);
    expect(res[NO_CHANGE]).toBeUndefined();
  });

  it('an unchanged extended setting is a no-op; a changed one saves', async () => {
    const same = mockRes();
    await handler({ method: 'PUT', headers: {}, body: { kiosk_exit_pin: '1234' } }, same);
    expect(same.body.unchanged).toBe(true);
    expect(state.upserts).toBe(0);
    expect(state.patches).toBe(0);
    const changed = mockRes();
    await handler({ method: 'PUT', headers: {}, body: { kiosk_exit_pin: '5678' } }, changed);
    expect(changed.body.unchanged).toBeUndefined();
    expect(state.upserts).toBe(1);
    expect(state.patches).toBe(1);
    expect(state.row.desk_customization.tc_config.kiosk_exit_pin).toBe('5678');
  });
});

describe('venue push honours a no-change mark', () => {
  it('sends no broadcast for a write marked as changing nothing', async () => {
    const { attachVenuePush, markNoVenueChange } = await import('../../src/lib/commander/venuePush');
    const fetchImpl = vi.fn();
    vi.stubGlobal('fetch', fetchImpl);
    try {
      const res = { statusCode: 200, ended: null };
      res.end = (...args) => { res.ended = args; return res; };
      attachVenuePush({ method: 'PUT', url: '/api/commander/settings', body: { venue_id: 7 }, headers: {} }, res);
      markNoVenueChange(res);
      res.end('ok');
      expect(res.ended).toEqual(['ok']);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
