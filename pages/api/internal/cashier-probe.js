/**
 * GET /api/internal/cashier-probe
 *
 * The cashier probe as an HTTP job for the Open Claw dispatcher (hourly), the
 * same contract as /api/internal/login-bridge-probe (CLAUDE.md section 4):
 * reached as https://smarter.poker/api/commander/internal/cashier-probe through
 * a hub relay that adds `X-Probe-Ticket`, or directly with the CRON_SECRET
 * bearer. Each run is written to cron_execution_log as
 * /commander/internal/cashier-probe. 200 when every step passed; 500 with the
 * failing steps otherwise, so two consecutive failures page through the
 * dispatcher's CRITICAL_JOBS path.
 *
 * What it does (src/lib/probe/cashierProbe.mjs): in the sandbox venue named by
 * CASHIER_PROBE_VENUE_ID (refused unless poker_venues.is_sandbox is true),
 * scans the member CASHIER_PROBE_MEMBER_ID, registers them into
 * CASHIER_PROBE_TOURNAMENT_ID, confirms the entry and its tagged buy-in row,
 * calls commander_adopt_live_entry on it (seeding must adopt it, not add a
 * second entry) and takes the marker back off, pays that entry a prize and
 * voids the payment, takes a paid rebuy and add-on each sent twice with one
 * key (the second must be the replay) and voids them, then voids the buy-in through
 * the cashier void and cancels the entry through the staff unregister. Once per
 * business day it opens, works, counts and closes a cash drawer. Then one of
 * each cage operation (cash buy-in sent twice and looked up by its key,
 * cash-out, chip fill, table credit, Add Time, membership, chip runner ticket),
 * each undone and confirmed before the next. What was not checked (the drawer
 * when today's is done, an operation the sandbox room is not provisioned for)
 * is listed under `skipped`, by name.
 *
 * How the real routes are called: each production handler is invoked
 * in-process with a request carrying a staff session for the probe's own
 * staff row (CASHIER_PROBE_STAFF_ID, verified active, cage role, in the
 * sandbox venue). The session is signed here with signStaffSession, the
 * server signer /api/staff/verify-pin uses, and never leaves this function:
 * it is not returned, logged or stored. So every route runs its own auth,
 * venue scope, role, dual-custody and second-factor checks exactly as for a
 * cashier at the window. (The route-level unregister and member scan have no
 * exported function, so calling the handlers is the only way to run them
 * without a copy.)
 *
 * Runbook: docs/runbooks/cashier.md
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { signStaffSession } from '../../../src/lib/commander/auth';
import { authorizeInternalProbe, recordCronRun } from '../../../src/lib/probe/internalJobAuth';
import { runCashierProbe, RUNBOOK_PATH } from '../../../src/lib/probe/cashierProbe.mjs';
import title31Handler, { memberTagFor } from '../cashier/title31';
import scanHandler from '../members/scan';
import registerHandler from '../tournaments/[id]/register';
import entriesHandler from '../tournaments/[id]/entries';
import payoutHandler from '../tournaments/[id]/payout';
import payHandler from '../tournaments/[id]/entries/[entryId]/pay';
import rebuyHandler from '../tournaments/[id]/entries/[entryId]/rebuy';
import addonHandler from '../tournaments/[id]/entries/[entryId]/addon';
import cashierHandler, { classifyCashTxType, summarizeCashierDay } from '../cashier';
import prepaidHandler from '../cashier/prepaid';
import membershipHandler from '../cashier/membership';
import drawersHandler from '../cashier/drawers';
import fillsHandler from '../cashier/fills';
import signCashierReceiptHandler from '../receipts/sign-cashier';
import verifyReceiptHandler from '../public/verify-receipt';

export const CRON_JOB_NAME = '/commander/internal/cashier-probe';
export const config = { maxDuration: 60 };

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/**
 * Call a route handler in-process and capture its answer. json() does not end
 * the response, so no venue push is sent for the sandbox's probe writes.
 */
export async function callRoute(handler, { method, url, query = {}, body = {}, session, requestId }) {
  const captured = { status: 200, body: null };
  const headers = {};
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    status(code) { this.statusCode = code; captured.status = code; return this; },
    json(payload) { captured.body = payload; captured.status = this.statusCode; this.headersSent = true; return this; },
    end() { this.headersSent = true; return this; },
  };
  const req = {
    method,
    url,
    query,
    body,
    headers: {
      'content-type': 'application/json',
      'x-staff-session': JSON.stringify(session),
      'x-request-id': requestId,
      'user-agent': 'commander-cashier-probe',
    },
  };
  await handler(req, res);
  return captured;
}

export function buildInvokers(requestId) {
  const cage = (handler, method, path) => (s, body) => callRoute(handler, {
    method, url: `/api/commander/${path}`, body, session: s, requestId,
  });
  const read = (handler, path) => (s, query) => callRoute(handler, {
    method: 'GET', url: `/api/commander/${path}`, query, session: s, requestId,
  });
  const pay = (action) => (s, { tournament_id: id, entry_id: entryId, ...body }) => callRoute(payHandler, {
    method: 'POST', url: `/api/commander/tournaments/${id}/entries/${entryId}/pay`, query: { id, entryId }, body: { ...body, action }, session: s, requestId,
  });
  const entryCharge = (handler, path) => (s, { tournament_id: id, entry_id: entryId, ...body }) => callRoute(handler, {
    method: 'POST', url: `/api/commander/tournaments/${id}/entries/${entryId}/${path}`, query: { id, entryId }, body, session: s, requestId,
  });
  return {
    lookupAttempt: read(cashierHandler, 'cashier'),
    rebuy: entryCharge(rebuyHandler, 'rebuy'),
    addon: entryCharge(addonHandler, 'addon'),
    signReceipt: cage(signCashierReceiptHandler, 'POST', 'receipts/sign-cashier'),
    verifyReceipt: (s, query) => callRoute(verifyReceiptHandler, {
      method: 'GET', url: '/api/public/verify-receipt', query, session: s, requestId,
    }),
    title31: read(title31Handler, 'cashier/title31'),
    listDrawers: read(drawersHandler, 'cashier/drawers'),
    drawer: cage(drawersHandler, 'POST', 'cashier/drawers'),
    listTickets: read(fillsHandler, 'cashier/fills'),
    fillTicket: cage(fillsHandler, 'POST', 'cashier/fills'),
    recordPayout: (s, { tournament_id: id, ...body }) => callRoute(payoutHandler, {
      method: 'PUT', url: `/api/commander/tournaments/${id}/payout`, query: { id }, body, session: s, requestId,
    }),
    payPayout: pay('pay'),
    voidPayout: pay('void'),
    postCash: cage(cashierHandler, 'POST', 'cashier'),
    sellTime: cage(prepaidHandler, 'POST', 'cashier/prepaid'),
    voidTime: cage(prepaidHandler, 'PATCH', 'cashier/prepaid'),
    sellMembership: cage(membershipHandler, 'POST', 'cashier/membership'),
    voidMembership: cage(membershipHandler, 'PATCH', 'cashier/membership'),
    scan: (s, body) => callRoute(scanHandler, { method: 'POST', url: '/api/commander/members/scan', body, session: s, requestId }),
    register: (s, { tournament_id: id, ...body }) => callRoute(registerHandler, {
      method: 'POST', url: `/api/commander/tournaments/${id}/register`, query: { id }, body, session: s, requestId,
    }),
    voidCash: (s, body) => callRoute(cashierHandler, { method: 'PATCH', url: '/api/commander/cashier', body, session: s, requestId }),
    cancel: (s, { tournament_id: id, ...body }) => callRoute(entriesHandler, {
      method: 'DELETE', url: `/api/commander/tournaments/${id}/entries`, query: { id }, body, session: s, requestId,
    }),
  };
}

export default async function handler(req, res) {
  const version = process.env.VERCEL_GIT_COMMIT_SHA?.substring(0, 8) ?? 'local';
  const requestId = req.headers?.['x-request-id'] ? String(req.headers['x-request-id']).slice(0, 128) : crypto.randomUUID();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('x-request-id', requestId);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  const auth = authorizeInternalProbe(req);
  if (!auth.ok) return res.status(auth.status).json({ ...auth.body, request_id: requestId });

  const startedAt = Date.now();
  const db = admin();
  if (!db) return res.status(503).json({ ok: false, error: 'Database Not Configured', request_id: requestId });

  let report;
  try {
    report = await runCashierProbe({
      db,
      rawConfig: {
        venueId: process.env.CASHIER_PROBE_VENUE_ID,
        memberId: process.env.CASHIER_PROBE_MEMBER_ID,
        tournamentId: process.env.CASHIER_PROBE_TOURNAMENT_ID,
        staffId: process.env.CASHIER_PROBE_STAFF_ID,
      },
      memberTagFor,
      classify: classifyCashTxType,
      summarize: summarizeCashierDay,
      runId: requestId,
      invoke: buildInvokers(requestId),
      // The probe's staff row, verified by the sandbox guard, as a signed PIN
      // session. In-process only.
      prepareStaff: async (staffRow) => signStaffSession({
        id: staffRow.id,
        role: staffRow.role,
        venue_id: staffRow.venue_id,
        user_id: null,
        display_name: staffRow.display_name || 'Cashier Probe',
        auth_type: 'pin',
        venue_name: 'Cashier Probe Sandbox',
      }),
    });
  } catch (err) {
    // Anything the core did not turn into a failed step (for example no
    // staff-session secret to sign with) is still a failed run, never a pass.
    const error = `Cashier Probe Could Not Run: ${String(err?.message || err).slice(0, 200)} (runbook ${RUNBOOK_PATH})`;
    console.error('[cashier-probe] could not run', requestId, err?.message || err);
    await recordCronRun(db, { jobName: CRON_JOB_NAME, startedAt, ok: false, result: { request_id: requestId }, error, tag: '[cashier-probe]' });
    return res.status(500).json({ ok: false, failure_code: 'PROBE_UNAVAILABLE', error, request_id: requestId, runbook: RUNBOOK_PATH });
  }

  const summary = {
    ok: report.ok,
    refused: report.refused,
    passed: report.steps.filter((s) => s.ok && !s.skipped).length,
    failed: report.failures.length,
    skipped: report.steps.filter((s) => s.skipped).map((s) => `${s.name}: ${s.detail}`),
    steps: report.steps,
    elapsed_ms: report.elapsed_ms,
    at: new Date().toISOString(),
    version,
    request_id: requestId,
    auth: auth.via,
    runbook: RUNBOOK_PATH,
  };

  if (!report.ok) {
    const failedSteps = report.failures.slice(0, 3).map((s) => `${s.name}${s.code ? ` ${s.code}` : ''}`);
    const error = `${report.failures.map((s) => `${s.name}: ${s.detail}`).join('; ')} (runbook ${RUNBOOK_PATH})`;
    console.error('[cashier-probe] FAILED', JSON.stringify({ request_id: requestId, failures: report.failures }));
    await recordCronRun(db, { jobName: CRON_JOB_NAME, startedAt, ok: false, result: summary, error, tag: '[cashier-probe]' });
    // failure_code and failed_steps first so the dispatcher's short alert
    // snippet names the step.
    return res.status(500).json({
      ok: false,
      failed: summary.failed,
      failure_code: report.failures[0]?.code || 'PROBE_FAILED',
      failed_steps: failedSteps,
      message: `Cashier Probe Failed. See ${RUNBOOK_PATH}`,
      ...summary,
    });
  }

  console.log(`[cashier-probe] ok steps=${summary.passed} skipped=${summary.skipped.length} ${summary.elapsed_ms}ms req=${requestId}`);
  await recordCronRun(db, { jobName: CRON_JOB_NAME, startedAt, ok: true, result: summary, tag: '[cashier-probe]' });
  return res.status(200).json(summary);
}
