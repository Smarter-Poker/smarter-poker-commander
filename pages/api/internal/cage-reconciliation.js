/**
 * GET /api/internal/cage-reconciliation
 *
 * The nightly cage reconciliation as an HTTP job for the Open Claw dispatcher
 * (daily 05:10 America/Chicago), with the same auth and run record as
 * /api/internal/login-bridge-probe (CLAUDE.md section 4): `X-Probe-Ticket`
 * from a hub relay, or the CRON_SECRET bearer. Each run is written to
 * cron_execution_log as /commander/internal/cage-reconciliation.
 *
 * For every venue with cage activity in its previous business day it compares
 * the expected drawer cash from the Cashier summary, Close Day, the Shift
 * Handoff Z report and a raw ledger sum (src/lib/commander/cageReconciliationCheck.js),
 * and every member's Title 31 cash in and out from the cashier's Title 31 code
 * against a raw sum of the rows tagged to that member (2026-12-22).
 * 200 when they all agree to the cent; 500 with the findings otherwise, so the
 * dispatcher alerts. No money figure is ever corrected here. The same run
 * records the last closed days' CTR players and logs the day 12 and day 15
 * filing alerts (src/lib/commander/ctrTracking.js, 2026-12-24); a venue whose
 * cash could not be read for that fails the run too.
 *
 * It also stores each venue's finished business days in
 * commander_analytics_daily (src/lib/commander/dailyAnalyticsRollup.js,
 * 2026-12-25), the table the Daily, venue and league reports and the exports
 * read. A venue whose day could not be stored fails the run.
 *
 * Runbook: docs/runbooks/cashier.md
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { authorizeInternalProbe, recordCronRun } from '../../../src/lib/probe/internalJobAuth';
import { runCageReconciliation, RUNBOOK_PATH } from '../../../src/lib/commander/cageReconciliationCheck';
import { drawerRecordFindings } from '../../../src/lib/commander/cashierDrawersRead';
import { runNightlyCtrTracking } from '../../../src/lib/commander/ctrTracking';
import { cageExceptionFlagsForLog } from '../../../src/lib/commander/cageExceptionWatchRead';
import { runNightlyAnalyticsRollup } from '../../../src/lib/commander/dailyAnalyticsRollup';
import { rollUpVenueDay } from '../analytics/daily';
import { classifyCashTxType, summarizeCashierDay } from '../cashier';
import {
  TITLE31_ROW_COLUMNS, MEMBER_HISTORY_LIMIT, aggregateAsOnePlayer, resolveLinkedMembers, title31OwnerOf,
} from '../cashier/title31';

/** The cashier's own Title 31 member code, for the by-member comparison. */
export const TITLE31_READER = Object.freeze({
  columns: TITLE31_ROW_COLUMNS,
  resolveLinkedMembers,
  ownerOf: title31OwnerOf,
  aggregate: aggregateAsOnePlayer,
  historyLimit: MEMBER_HISTORY_LIMIT,
});

export const CRON_JOB_NAME = '/commander/internal/cage-reconciliation';
export const config = { maxDuration: 60 };

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export default async function handler(req, res) {
  const requestId = req.headers?.['x-request-id'] ? String(req.headers['x-request-id']).slice(0, 128) : crypto.randomUUID();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('x-request-id', requestId);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  const auth = authorizeInternalProbe(req);
  if (!auth.ok) return res.status(auth.status).json({ ...auth.body, request_id: requestId });

  const startedAt = Date.now();
  const db = admin();
  if (!db) return res.status(503).json({ ok: false, error: 'Database Not Configured', request_id: requestId });

  // First, so that a reconciliation that cannot run never costs a CTR its record.
  const ctr = await runNightlyCtrTracking(db, { now: new Date(startedAt) });
  const analytics = await runNightlyAnalyticsRollup(db, { now: new Date(startedAt), rollUpDay: rollUpVenueDay });

  let report;
  try {
    report = await runCageReconciliation(db, {
      classify: classifyCashTxType, cashierSummary: summarizeCashierDay, drawerRecords: drawerRecordFindings, title31: TITLE31_READER,
    });
  } catch (err) {
    const error = `Reconciliation Could Not Run: ${String(err?.message || err).slice(0, 200)} (runbook ${RUNBOOK_PATH})`;
    console.error('[cage-reconciliation] could not run', requestId, err?.message || err);
    await recordCronRun(db, { jobName: CRON_JOB_NAME, startedAt, ok: false, result: { request_id: requestId, ctr_tracking: ctr, analytics_rollup: analytics }, error, tag: '[cage-reconciliation]' });
    return res.status(500).json({ ok: false, failure_code: 'RECONCILIATION_UNAVAILABLE', error, request_id: requestId, runbook: RUNBOOK_PATH });
  }

  report = { ...report, ok: report.ok && ctr.ok && analytics.ok, errors: [...(report.errors || []), ...ctr.errors, ...analytics.errors] };

  // Yesterday's void, refund and quick-void flags per live venue (excluding
  // poker_venues.is_sandbox = true such as Venue 3712 "Cashier Probe"), kept
  // on the run record so the morning reader sees them with the reconciliation.
  // They are for review and never decide the outcome; the reader never throws
  // and keeps to its own time budget (LOG_BUDGET_MS) inside this route's 60 s.
  const cageExceptions = await cageExceptionFlagsForLog(db, { now: Date.now() });
  const summary = {
    ...report, cage_exceptions: cageExceptions, ctr_tracking: ctr, analytics_rollup: analytics,
    elapsed_ms: Date.now() - startedAt, at: new Date().toISOString(), request_id: requestId, auth: auth.via,
  };
  if (!report.ok) {
    const first = report.findings[0];
    const error = [
      ...report.findings.map((f) => `venue ${f.venue_id} ${f.business_date}${f.member_id ? ` member ${f.member_id}` : ''}: ${f.disagreeing.join(', ')} disagree (${Object.entries(f.figures).map(([k, v]) => `${k} ${v}`).join(', ')})`),
      ...report.errors.map((e) => `venue ${e.venue_id}: ${e.error}`),
    ].join('; ') + ` (runbook ${RUNBOOK_PATH})`;
    console.error('[cage-reconciliation] FAILED', JSON.stringify({ request_id: requestId, findings: report.findings, errors: report.errors }));
    await recordCronRun(db, { jobName: CRON_JOB_NAME, startedAt, ok: false, result: summary, error, tag: '[cage-reconciliation]' });
    return res.status(500).json({
      ok: false,
      failure_code: !first ? 'VENUE_UNREADABLE' : first.check === 'title31_by_member' ? 'TITLE31_BY_MEMBER_DISAGREE' : 'DRAWER_FIGURES_DISAGREE',
      failed: report.findings.length + report.errors.length,
      message: `Cage Reconciliation Found Differences. See ${RUNBOOK_PATH}`,
      ...summary,
    });
  }
  console.log(`[cage-reconciliation] ok checked=${report.checked} cage_exception_flags=${cageExceptions.flags.length} sandbox_excluded=${cageExceptions.sandbox_venues_excluded?.length || 0} ctrs=${ctr.ctrs_recorded} ctr_alerts=${ctr.alerts_logged} analytics_days=${analytics.days_stored} req=${requestId}`);
  await recordCronRun(db, { jobName: CRON_JOB_NAME, startedAt, ok: true, result: summary, tag: '[cage-reconciliation]' });
  return res.status(200).json(summary);
}
