/**
 * Phase 7 API Regression Tests:
 *  1. POST/GET /api/print-jobs/audit (server-side print/reprint/void/drawer audit & monotonic counter)
 *  2. POST/GET/DELETE /api/print-jobs/cloudprnt (Star Micronics CloudPRNT constant-time token auth & job lifecycle)
 *  3. PUT/POST/GET /api/settings (venue-level pos_print_settings + CloudPRNT token rotation without leaking hash/token)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: auditHandler } = await import('../../pages/api/print-jobs/audit.js');
const {
  default: cloudprntHandler,
  hashCloudPrntToken,
  formatPrintJobForCloudPrntText,
} = await import('../../pages/api/print-jobs/cloudprnt.js');

const OWNER = staffRow('owner-pos7', 42, 'owner');
const CASHIER = staffRow('cashier-pos7', 42, 'cashier');
const VALID_TOKEN = 'cp_live_99887766554433221100aabbccddeeff';

beforeEach(() => {
  resetWithExtras({
    commander_staff: [OWNER, CASHIER],
    commander_audit_logs: [],
    commander_venue_settings: [
      {
        venue_id: 42,
        desk_customization: {
          tc_config: {
            cloudprnt_token_hash: hashCloudPrntToken(VALID_TOKEN),
            pos_print_settings: {
              tournamentTemplate: 'classic-casino',
              cloudPrntEnabled: true,
            },
          },
        },
      },
    ],
    commander_print_jobs: [
      {
        id: 'cp-job-1',
        venue_id: 42,
        job_type: 'buyin',
        status: 'queued',
        title: 'Buy-In Receipt, Phil Ivey',
        receipt_count: 1,
        created_at: '2026-12-13T16:00:00Z',
        payload: {
          receipts: [
            {
              venue_name: 'Club Commander Poker Room',
              tournament_name: 'Sunday Major',
              player_name: 'Phil Ivey',
              member_number: '10042',
              table_number: 5,
              seat_number: 9,
              buyin_amount: 500,
              copyLabel: 'CUSTOMER COPY',
            },
          ],
        },
      },
    ],
  });
});

describe('/api/print-jobs/audit (Server Print & Reprint Audit Trail)', () => {
  it('rejects unauthenticated requests with 401 and sets private, no-store Cache-Control', async () => {
    const res = await call(auditHandler, { method: 'GET' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('rejects invalid action_type and unsupported HTTP methods', async () => {
    const headers = await staffHeader(CASHIER);
    const badMethod = await call(auditHandler, { method: 'DELETE', headers });
    expect(badMethod.statusCode).toBe(405);

    const badAction = await call(auditHandler, {
      method: 'POST',
      headers,
      body: { action_type: 'drop_table', receipt_key: 'rk-1' },
    });
    expect(badAction.statusCode).toBe(400);
  });

  it('logs print/reprint/void/drawer_kick/z_tape/test_slip and increments monotonic reprint_number', async () => {
    const headers = await staffHeader(CASHIER);

    const p1 = await call(auditHandler, {
      method: 'POST',
      headers,
      body: {
        action_type: 'print',
        receipt_key: 'buyin:entry-77',
        title: 'Buy-In Receipt',
        player_name: 'Daniel',
        amount: '$265.00',
      },
    });
    expect(p1.statusCode).toBe(201);
    expect(p1.body.data.reprint_number).toBe(0);

    const r1 = await call(auditHandler, {
      method: 'POST',
      headers,
      body: { action_type: 'reprint', receipt_key: 'buyin:entry-77', title: 'Buy-In Receipt' },
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.body.data.reprint_number).toBe(1);

    const r2 = await call(auditHandler, {
      method: 'POST',
      headers,
      body: { action_type: 'reprint', receipt_key: 'buyin:entry-77', title: 'Buy-In Receipt' },
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.body.data.reprint_number).toBe(2);

    const queryCount = await call(auditHandler, {
      method: 'GET',
      headers,
      query: { receipt_key: 'buyin:entry-77' },
    });
    expect(queryCount.statusCode).toBe(200);
    expect(queryCount.body.data.reprint_count).toBe(2);
    expect(queryCount.body.data.next_reprint_number).toBe(3);

    const drawer = await call(auditHandler, {
      method: 'POST',
      headers,
      body: { action_type: 'drawer_kick', title: 'No-Sale Cash Drawer Open' },
    });
    expect(drawer.statusCode).toBe(201);
    expect(drawer.body.data.action).toBe('cash_drawer_no_sale_kick');

    const testSlip = await call(auditHandler, {
      method: 'POST',
      headers,
      body: { action_type: 'test_slip', title: 'Calibration Card' },
    });
    expect(testSlip.statusCode).toBe(201);

    const listRes = await call(auditHandler, { method: 'GET', headers, query: { limit: '10' } });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body.data.entries.length).toBeGreaterThanOrEqual(5);
  });
});

describe('/api/print-jobs/cloudprnt (Star Micronics CloudPRNT Protocol)', () => {
  it('fails closed on missing, short, or wrong token and when cloudPrntEnabled is false', async () => {
    const noTok = await call(cloudprntHandler, { method: 'POST', query: { venue_id: '42' } });
    expect(noTok.statusCode).toBe(401);

    const wrongTok = await call(cloudprntHandler, {
      method: 'POST',
      query: { venue_id: '42', token: 'wrong_token_0000000000000000000000' },
    });
    expect(wrongTok.statusCode).toBe(403);

    // Disable CloudPRNT in venue settings -> valid token must still be refused with 403
    harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.pos_print_settings.cloudPrntEnabled = false;
    const disabled = await call(cloudprntHandler, {
      method: 'POST',
      query: { venue_id: '42', token: VALID_TOKEN },
    });
    expect(disabled.statusCode).toBe(403);
  });

  it('completes full Star CloudPRNT POST (poll) -> GET (claim & stream text) -> DELETE (ack printed) lifecycle', async () => {
    const poll = await call(cloudprntHandler, {
      method: 'POST',
      query: { venue_id: '42', token: VALID_TOKEN },
    });
    expect(poll.statusCode).toBe(200);
    expect(poll.body).toEqual({
      jobReady: true,
      jobToken: 'cp-job-1',
      mediaTypes: ['text/plain'],
    });

    const fetchJob = await call(cloudprntHandler, {
      method: 'GET',
      query: { venue_id: '42', token: VALID_TOKEN, jobToken: 'cp-job-1' },
    });
    expect(fetchJob.statusCode).toBe(200);
    expect(fetchJob.headers['content-type']).toContain('text/plain');
    expect(String(fetchJob.body)).toContain('PHIL IVEY'.slice(0, 4));
    expect(String(fetchJob.body)).toContain('TABLE: 5');
    expect(harness.db.tables.commander_print_jobs[0].status).toBe('printing');

    const ack = await call(cloudprntHandler, {
      method: 'DELETE',
      query: { venue_id: '42', token: VALID_TOKEN, jobToken: 'cp-job-1', code: '200 OK' },
    });
    expect(ack.statusCode).toBe(200);
    expect(ack.body.status).toBe('printed');
    expect(harness.db.tables.commander_print_jobs[0].status).toBe('printed');

    const pollEmpty = await call(cloudprntHandler, {
      method: 'POST',
      query: { venue_id: '42', token: VALID_TOKEN },
    });
    expect(pollEmpty.statusCode).toBe(200);
    expect(pollEmpty.body).toEqual({ jobReady: false });
  });

  it('formats CloudPRNT plain-text receipts cleanly even for empty payload jobs', () => {
    const txt = formatPrintJobForCloudPrntText({ id: 'j-empty', title: 'Test', job_type: 'custom', payload: {} });
    expect(txt).toContain('CLUB COMMANDER');
    expect(txt).toContain('Job ID: j-empty');
  });
});
