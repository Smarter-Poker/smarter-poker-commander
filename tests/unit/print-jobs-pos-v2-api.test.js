/**
 * Phase 7 API Regression Tests:
 *  1. POST/GET /api/print-jobs/audit (server-side print/reprint/void/drawer audit & monotonic counter)
 *  2. POST/GET/DELETE /api/print-jobs/cloudprnt (Star Micronics CloudPRNT constant-time token auth & job lifecycle)
 *  3. PUT/POST/GET /api/settings (venue-level pos_print_settings + CloudPRNT token rotation without leaking hash/token)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { getPrintJobRole, PREPARED_PRINT_COPY } from '../../src/lib/commander/printDeliveryReview';
import { buildJobHtml, buildThermalReceiptsForJob } from '../../src/lib/commander/receiptTemplates';
import { buildEscPosReceipt } from '../../src/lib/commander/escposPrinter';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: auditHandler } = await import('../../pages/api/print-jobs/audit.js');
const { default: printJobHandler } = await import('../../pages/api/print-jobs/[id].js');
const { buildTournamentPayoutDueReceipt } = await import('../../src/lib/commander/tournamentPayoutReceipts');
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
        created_at: new Date(Date.now() - 60000).toISOString(),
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
      jobToken: expect.stringMatching(/^cp-job-1\.[a-f\d]{24}$/),
      mediaTypes: ['text/plain'],
    });
    const { jobToken } = poll.body;

    // A bare job id is not a claim.
    const bare = await call(cloudprntHandler, {
      method: 'GET',
      query: { venue_id: '42', token: VALID_TOKEN, jobToken: 'cp-job-1' },
    });
    expect(bare.statusCode).toBe(409);

    const fetchJob = await call(cloudprntHandler, {
      method: 'GET',
      query: { venue_id: '42', token: VALID_TOKEN, jobToken },
    });
    expect(fetchJob.statusCode).toBe(200);
    expect(fetchJob.headers['content-type']).toContain('text/plain');
    expect(String(fetchJob.body)).toContain('PHIL IVEY'.slice(0, 4));
    expect(String(fetchJob.body)).toContain('Table: 5');
    expect(harness.db.tables.commander_print_jobs[0].status).toBe('printing');

    const ack = await call(cloudprntHandler, {
      method: 'DELETE',
      query: { venue_id: '42', token: VALID_TOKEN, jobToken, code: '200 OK' },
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

  // 2026-12-24: only bounty vouchers were protected; everything else could be
  // printed twice, printed after it was voided, or put back in the queue.
  it('two printers cannot print one job, and a voided job neither prints nor comes back', async () => {
    const send = (method, jobToken, code) => call(cloudprntHandler, { method, query: { venue_id: '42', token: VALID_TOKEN, jobToken, code } });
    const job = harness.db.tables.commander_print_jobs[0];
    const tokens = [(await send('POST')).body.jobToken, (await send('POST')).body.jobToken];
    const replies = await Promise.all(tokens.map((t) => send('GET', t)));
    expect(replies.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const loser = tokens[replies.findIndex((r) => r.statusCode === 409)];
    expect((await send('DELETE', loser, '500')).statusCode).toBe(409);
    expect(job.status).toBe('printing');

    Object.assign(job, { status: 'voided' });
    const winner = tokens[replies.findIndex((r) => r.statusCode === 200)];
    expect((await send('GET', winner)).statusCode).toBe(409);
    expect((await send('DELETE', winner, '500')).statusCode).toBe(409);
    expect((await send('DELETE', winner, '200 OK')).statusCode).toBe(409);
    expect(job.status).toBe('voided');
  });

  it('a Payout Due slip that is no longer current is voided, and the next job prints', async () => {
    const jobs = harness.db.tables.commander_print_jobs;
    jobs.unshift({
      id: 'stale-slip', venue_id: 42, tournament_id: 't-9', status: 'queued', source: 'tournament_bust_payout', job_type: 'payout',
      created_at: new Date(Date.now() - 3600000).toISOString(), payload: { receipts: [], tournament_bust_payout: { entry_id: 'gone' } },
    });
    harness.db.tables.commander_tournament_entries = [];
    const poll = await call(cloudprntHandler, { method: 'POST', query: { venue_id: '42', token: VALID_TOKEN } });
    expect(poll.body.jobToken).toMatch(/^cp-job-1\./);
    expect(jobs[0].status).toBe('voided');
  });

  it('prints everything the paper receipt prints, with nothing cut off', () => {
    const at = '2026-12-24T01:00:00.000Z';
    for (const [receipt, wanted] of [
      [buildTournamentPayoutDueReceipt({
        venueName: 'Test Club', tournamentName: 'Nightly', playerName: 'Alex Winner', position: 2, amount: 1250,
        recordedAt: at, reference: 'b66e88d7-6d3b-4191-abd1-be833adcad94', totalInvested: 230,
      }), ['Alex Winner', '1,250']],
      [{ receipt_kind: 'bag_tag', venue_name: 'Test Club', tournament_name: 'Nightly', player_name: 'Alex Bagger', chip_count: 87500, chips: 87500, timestamp: at }, ['Alex Bagger', '87,500']],
      [{ receipt_kind: 'buyin', venue_name: 'Test Club', tournament_name: 'Holiday Deep Stack', player_name: 'Alex Buyer', buyin_amount: 200, buyin_fee: 30, total: 230, timestamp: at }, ['Holiday Deep Stack', 'Alex Buyer', '230']],
    ]) {
      const job = { id: 'x', source: 'reprint', job_type: receipt.receipt_kind === 'buyin' ? 'buyin' : 'custom', payload: { receipts: [receipt] } };
      const text = formatPrintJobForCloudPrntText(job);
      for (const part of wanted) expect(text.toUpperCase(), receipt.receipt_kind).toContain(part.toUpperCase());
      expect(text).toContain('*** REPRINT ***');
      expect(text.split('\n').every((line) => line.length <= 42)).toBe(true);
    }
  });

  it('formats CloudPRNT plain-text receipts cleanly even for empty payload jobs', () => {
    const txt = formatPrintJobForCloudPrntText({ id: 'j-empty', title: 'Test', job_type: 'custom', payload: {} });
    expect(txt).toContain('CLUB COMMANDER');
    expect(txt).toContain('Job ID: j-empty');
  });
});

describe('Mystery bounty player voucher', () => {
  const ref = 'b66e88d7-6d3b-4191-abd1-be833adcad94';
  const job = () => harness.db.tables.commander_print_jobs[0];
  const cloud = (method, jobToken, code) => call(cloudprntHandler, {
    method, query: { venue_id: '42', token: VALID_TOKEN, jobToken, code },
  });
  const poll = async () => (await cloud('POST')).body.jobToken;
  const station = async (action, args = {}) => call(printJobHandler, {
    method: 'POST', headers: await staffHeader(OWNER), query: { id: ref }, body: { action, ...args },
  });

  beforeEach(() => {
    Object.assign(job(), {
      id: ref, job_type: 'payout', source: 'mystery_bounty_voucher', title: 'Mystery Bounty Voucher, Alex',
      tournament_id: 'event', table_number: 4,
      payload: {
        print_role: 'tournament',
        mystery_bounty_voucher: { draw_id: ref, entry_id: 'winner', amount: 250, currency: 'CAD', bounty_winnings: 1000 },
        receipts: [{
          receipt_kind: PREPARED_PRINT_COPY, title: 'MYSTERY BOUNTY VOUCHER', copyLabel: 'PLAYER COPY',
          venueName: 'Test Club', player_name: 'Alex',
          lines: [
            { label: 'Tournament', value: 'Nightly' }, { label: 'Player', value: 'Alex' },
            { label: 'Table', value: '4' }, { label: 'Chest', value: '3' },
            { label: 'Award', value: 'CAD 250.00' }, { label: 'Entry Bounties', value: 'CAD 1,000.00' },
            { label: 'Recorded', value: '2026-12-15 19:25:40 UTC' }, { label: 'Reference', value: ref },
          ],
          footer: ['TABLE AWARD - NO CAGE VALUE', 'Included In Tournament Total Payout'],
        }],
      },
    });
  });

  it('prints a single tournament copy with the chosen award, accumulated bounties and immutable reference', () => {
    expect(getPrintJobRole(job())).toBe('tournament');
    const copies = buildThermalReceiptsForJob(job());
    expect(copies).toHaveLength(1);
    const pos = Buffer.from(buildEscPosReceipt(copies[0])).toString('ascii');
    const cloudText = formatPrintJobForCloudPrntText(job());
    for (const output of [pos, buildJobHtml(job()), cloudText]) {
      for (const field of ['MYSTERY BOUNTY VOUCHER', 'PLAYER COPY', 'Alex', 'Nightly', 'CAD 250.00',
        'CAD 1,000.00', 'TABLE AWARD - NO CAGE VALUE', ref]) expect(output).toContain(field);
      expect(output).not.toContain('REPRINT');
    }
    expect(cloudText.match(/Alex/g)).toHaveLength(1);
    expect(cloudText.split('\n').every((line) => line.length <= 42)).toBe(true);
  });

  it('admits one printer, allows that printer to retry, and rejects competing and stale requests', async () => {
    const tokens = await Promise.all([poll(), poll()]);
    expect(tokens[0]).not.toBe(tokens[1]);
    const replies = await Promise.all(tokens.map((token) => cloud('GET', token)));
    expect(replies.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const winner = replies.findIndex((r) => r.statusCode === 200);
    const current = tokens[winner];
    expect((await cloud('GET', current)).body).toEqual(replies[winner].body);
    expect((await station('claim')).statusCode).toBe(409);
    expect((await cloud('DELETE', tokens[1 - winner], '200 OK')).statusCode).toBe(409);
    expect(job().status).toBe('printing');
    expect((await cloud('DELETE', current, '200 OK')).statusCode).toBe(200);
    expect((await cloud('GET', current)).statusCode).toBe(409);
    expect((await cloud('DELETE', current, '500')).statusCode).toBe(409);
    expect(job().status).toBe('printed');
  });

  it('accepts the native Star token, resumes an interrupted print and handles a lost confirmation', async () => {
    const token = await poll();
    const query = { venue_id: '42', token: [VALID_TOKEN, token] };
    const unsigned = await call(cloudprntHandler, { method: 'GET', query: { venue_id: '42', token } });
    expect(unsigned.statusCode).toBe(403);
    expect(job().status).toBe('queued');
    const sent = await call(cloudprntHandler, { method: 'GET', query });
    expect(sent.statusCode).toBe(200);
    expect(sent.body).toContain(ref);
    const resume = await call(cloudprntHandler, {
      method: 'POST', query: { venue_id: '42', token: VALID_TOKEN },
      body: { statusCode: '200%20OK', printingInProgress: false, jobToken: token },
    });
    expect(resume.body.jobToken).toBe(token);
    const retry = await call(cloudprntHandler, {
      method: 'GET', query: { venue_id: '42', token }, headers: { 'x-cloudprnt-token': VALID_TOKEN },
    });
    expect(retry.body).toBe(sent.body);
    for (const attempt of [0, 1]) {
      const ack = await call(cloudprntHandler, { method: 'DELETE', query: { ...query, code: 'OK', retry: attempt } });
      expect(ack.statusCode).toBe(200);
      expect(ack.body.status).toBe('printed');
    }
    expect(job().status).toBe('printed');
  });

  it('allows a station to take over an explicitly failed job and labels the subsequent reprint', async () => {
    const token = await poll();
    expect((await cloud('GET', token)).statusCode).toBe(200);
    expect((await cloud('DELETE', token, '500')).body.status).toBe('queued');
    expect((await station('claim')).statusCode).toBe(200);
    expect((await cloud('GET', token)).statusCode).toBe(409);
    expect((await cloud('DELETE', token, '500')).statusCode).toBe(409);
    expect(job().status).toBe('printing');
    expect((await station('printed', { claimed_at: job().claimed_at })).statusCode).toBe(200);
    const result = await station('reprint');
    expect(result.statusCode).toBe(201);
    const copy = result.body.data.job;
    expect(copy.payload.cloudprnt_claim).toBeUndefined();
    expect(copy.payload.mystery_bounty_voucher.draw_id).toBe(ref);
    for (const output of [buildJobHtml(copy), formatPrintJobForCloudPrntText(copy)]) {
      expect(output).toContain('*** REPRINT ***');
      expect(output).toContain(ref);
    }
  });

  it('blocks late printer requests during review and preserves the draw on confirmed missing-copy recovery', async () => {
    const token = await poll();
    expect((await cloud('GET', token)).statusCode).toBe(200);
    expect((await station('review', {
      claimed_at: job().claimed_at, sent: 0, copy_count: 1, uncertain: true,
    })).statusCode).toBe(200);
    expect((await cloud('GET', token)).statusCode).toBe(409);
    expect((await cloud('DELETE', token, '200 OK')).statusCode).toBe(409);
    expect((await station('recover_copy', { copy_index: 0 })).statusCode).toBe(409);
    const recovered = await station('recover_copy', { copy_index: 0, confirmed_missing: true });
    expect(recovered.statusCode).toBe(200);
    for (const row of harness.db.tables.commander_print_jobs) row.created_at ||= new Date().toISOString(); // the column's own default
    expect(getPrintJobRole(recovered.body.data.job)).toBe('tournament');
    const copy = await cloud('GET', await poll());
    expect(copy.statusCode).toBe(200);
    expect(copy.body).toContain('*** REPRINT ***');
    expect(copy.body).toContain('Award: CAD 250.00');
    expect(copy.body).toContain(ref);
  });
});

describe('automatic printing on the Print Station', () => {
  it('one job that throws is reported and never stops the jobs behind it', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('pages/commander/print-station.js', 'utf8');
    const auto = src.slice(src.indexOf('  // Auto Print\n'), src.indexOf('const toggleAutoPrint'));
    expect(auto).toMatch(/try \{\s*ok = await printJob\(job, \{ silent: true \}\);\s*\} catch/);
    expect(auto).toContain('Automatic Print Failed For');
    expect(auto).toMatch(/\.finally\(\(\) => \{ autoBusyRef\.current = false; \}\)/);
  });
});
