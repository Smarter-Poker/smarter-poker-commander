/**
 * Live Operations & Compliance Health Evaluators (R4 Item #12)
 *
 * Pure, deterministic, zero-I/O evaluators for:
 *  - Scheduled job heartbeats (cron_execution_log + nightly audit chain anchors)
 *  - Audit hash-chain checkpoint & anchor health
 *  - Title 31 CTR 15-day filing deadline health (Day-12 warning, Day-15 overdue)
 *  - Private export storage & expired-object purge health
 *  - QuickBooks Online / Xero accounting sync health
 *
 * Used by GET /api/reports/system-health-ops and by Needs Attention
 * (src/lib/commander/floorAttentionServer.js) to surface missed-heartbeat
 * critical alerts for managers and owners.
 */

import { addDaysToKey, businessDateKey, DEFAULT_TIME_ZONE, isDateKey } from './businessDate';

export const PURGE_EXPORTS_JOB_NAME = '/commander/db/purge-expired-exports';
export const STORAGE_PURGE_JOB_NAME = '/commander/internal/purge-expired-export-files';
export const AUDIT_CHAIN_NIGHTLY_JOB_NAME = 'commander-audit-chain-nightly';

// Monitored cron_execution_log jobs queried explicitly with .in('job_name', ...)
// so high-frequency crons can never push compliance jobs out of the query window.
export const MONITORED_CRON_JOBS = Object.freeze([
  PURGE_EXPORTS_JOB_NAME,
  STORAGE_PURGE_JOB_NAME,
]);

// Keep the normal shared query. If hourly receipts fill the entire window,
// look up the missing job independently before treating it as never configured.
export async function readMonitoredCronLogs(client, limit) {
  const recent = (names, count) => client
    .from('cron_execution_log')
    .select('id, job_name, status, started_at, completed_at, duration_ms, error')
    .in('job_name', names)
    .order('started_at', { ascending: false })
    .limit(count);
  const batch = await recent(MONITORED_CRON_JOBS, limit);
  if (batch.error || !Array.isArray(batch.data) || batch.data.length < limit) return batch;
  const missing = MONITORED_CRON_JOBS.filter(name => !batch.data.some(row => row.job_name === name));
  if (!missing.length) return batch;
  const older = await recent(missing, 1);
  if (older.error) return older;
  return { ...batch, data: batch.data.concat(older.data || []) };
}

export const PURGE_WARN_MINUTES = 90;
export const PURGE_CRITICAL_MINUTES = 150;
// Hub daily-digest invokes the storage relay once on its claimed morning run
// (07:00 America/Chicago). Allow daily scheduling/DST grace, as for audit anchors.
export const STORAGE_PURGE_INTERVAL_MINUTES = 24 * 60;
export const STORAGE_PURGE_WARN_MINUTES = 26 * 60;
export const STORAGE_PURGE_CRITICAL_MINUTES = 50 * 60;
export const AUDIT_ANCHOR_WARN_HOURS = 26;
export const AUDIT_ANCHOR_CRITICAL_HOURS = 50;

export const CTR_DUE_DAYS = 15;
export const CTR_WARNING_ELAPSED_DAYS = 12;

const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toNowMs(now) {
  if (now instanceof Date) {
    const t = now.getTime();
    return Number.isFinite(t) ? t : Date.now();
  }
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  if (typeof now === 'string' && now.trim()) {
    const t = Date.parse(now);
    if (Number.isFinite(t)) return t;
  }
  return Date.now();
}

function parseMs(raw) {
  if (!raw) return NaN;
  if (raw instanceof Date) return raw.getTime();
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : NaN;
}

function parseDateKeyUtcMs(raw) {
  const text = String(raw || '').slice(0, 10);
  const m = DATE_KEY_RE.exec(text);
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function dateKeyFromMs(ms, timeZone = DEFAULT_TIME_ZONE, rolloverHour = 0) {
  return businessDateKey(new Date(ms), timeZone, rolloverHour);
}

function roundOne(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function isFailedCronStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  return s === 'error' || s === 'failed' || s === 'failure';
}

function isSuccessCronStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  return s === 'success' || s === 'ok' || s === 'completed';
}

function worstStatus(statuses) {
  let worst = 'healthy';
  for (const s of statuses) {
    if (s === 'critical') return 'critical';
    if (s === 'degraded' || s === 'warning') worst = 'degraded';
  }
  return worst;
}

function sortAlerts(alerts) {
  const order = { critical: 0, high: 1, warning: 2, info: 3 };
  return [...alerts].sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
}

function evaluateScheduledJob(jobName, label, rows, nowMs, {
  required = true,
  expectedIntervalMinutes = 60,
  warnMinutes = PURGE_WARN_MINUTES,
  criticalMinutes = PURGE_CRITICAL_MINUTES,
} = {}) {
  const sorted = [...rows]
    .map((r) => ({
      ...r,
      _ts: parseMs(r.completed_at || r.started_at),
    }))
    .filter((r) => Number.isFinite(r._ts))
    .sort((a, b) => b._ts - a._ts);

  const latest = sorted[0] || null;
  const latestSuccess = sorted.find((r) => isSuccessCronStatus(r.status)) || null;
  const failedRows = sorted.filter((r) => isFailedCronStatus(r.status));
  const alerts = [];

  if (!latest) {
    if (!required) return null;
    alerts.push({
      id: `heartbeat:${jobName}`,
      code: 'MISSED_HEARTBEAT',
      category: 'heartbeat',
      job_name: jobName,
      severity: 'critical',
      title: `Missed Heartbeat: ${label}`,
      detail: 'No Scheduled Execution Has Been Recorded Yet.',
      age_minutes: null,
      detected_at: new Date(nowMs).toISOString(),
    });
    return {
      job: {
        job_name: jobName,
        label,
        expected_interval_minutes: expectedIntervalMinutes,
        status: 'critical',
        missed_heartbeat: true,
        last_run_at: null,
        last_success_at: null,
        last_status: null,
        age_minutes: null,
        failed_count: 0,
        last_error: null,
      },
      alerts,
    };
  }

  const refMs = latestSuccess ? latestSuccess._ts : latest._ts;
  const ageMinutes = Math.max(0, roundOne((nowMs - refMs) / MIN_MS));
  const latestFailed = isFailedCronStatus(latest.status);

  let status = 'healthy';
  let missedHeartbeat = false;

  if (!latestSuccess) {
    status = 'critical';
    missedHeartbeat = true;
    alerts.push({
      id: `heartbeat:${jobName}`,
      code: 'MISSED_HEARTBEAT',
      category: 'heartbeat',
      job_name: jobName,
      severity: 'critical',
      title: `Missed Heartbeat: ${label}`,
      detail: `No Successful Run Recorded; Latest Run Failed${latest.error ? ` (${String(latest.error).slice(0, 120)})` : ''}.`,
      age_minutes: ageMinutes,
      detected_at: new Date(latest._ts).toISOString(),
    });
  } else if (ageMinutes > criticalMinutes) {
    status = 'critical';
    missedHeartbeat = true;
    alerts.push({
      id: `heartbeat:${jobName}`,
      code: 'MISSED_HEARTBEAT',
      category: 'heartbeat',
      job_name: jobName,
      severity: 'critical',
      title: `Missed Heartbeat: ${label}`,
      detail: `Last Successful Run Was ${Math.round(ageMinutes)} Min Ago (Critical Threshold ${criticalMinutes} Min).`,
      age_minutes: ageMinutes,
      detected_at: new Date(latestSuccess._ts).toISOString(),
    });
  } else if (ageMinutes > warnMinutes) {
    status = 'warning';
    missedHeartbeat = true;
    alerts.push({
      id: `heartbeat:${jobName}`,
      code: 'MISSED_HEARTBEAT',
      category: 'heartbeat',
      job_name: jobName,
      severity: 'warning',
      title: `Delayed Heartbeat: ${label}`,
      detail: `Last Successful Run Was ${Math.round(ageMinutes)} Min Ago (Warning Threshold ${warnMinutes} Min).`,
      age_minutes: ageMinutes,
      detected_at: new Date(latestSuccess._ts).toISOString(),
    });
  }

  if (latestFailed && latestSuccess) {
    if (status === 'healthy') status = 'warning';
    alerts.push({
      id: `cron_failed:${jobName}`,
      code: 'CRON_JOB_FAILED',
      category: 'cron',
      job_name: jobName,
      severity: failedRows.length >= 3 ? 'critical' : 'warning',
      title: `Scheduled Job Error: ${label}`,
      detail: `Latest Run Failed${latest.error ? `: ${String(latest.error).slice(0, 120)}` : '.'}`,
      age_minutes: ageMinutes,
      detected_at: new Date(latest._ts).toISOString(),
    });
  }

  return {
    job: {
      job_name: jobName,
      label,
      expected_interval_minutes: expectedIntervalMinutes,
      status,
      missed_heartbeat: missedHeartbeat,
      last_run_at: new Date(latest._ts).toISOString(),
      last_success_at: latestSuccess ? new Date(latestSuccess._ts).toISOString() : null,
      last_status: latest.status || null,
      age_minutes: ageMinutes,
      failed_count: failedRows.length,
      last_error: latestFailed ? (latest.error || 'Execution Error') : null,
    },
    alerts,
  };
}

/**
 * Evaluate scheduled job heartbeats across `cron_execution_log` and (optionally)
 * nightly `commander_audit_chain_anchors`.
 *
 * Checks:
 *  - `/commander/db/purge-expired-exports` (expected hourly; warn >90m, critical >150m)
 *  - `/commander/internal/purge-expired-export-files` (daily when present; warn >26h, critical >50h)
 *  - Nightly audit chain verification (`commander_audit_chain_anchors` age >26h warn, >50h critical)
 *  - Any failed status rows in `cron_execution_log`
 */
export function evaluateCronHeartbeats(logs = [], now = Date.now(), extra = {}) {
  const nowMs = toNowMs(now);
  const safeLogs = Array.isArray(logs) ? logs.filter(Boolean) : [];
  const anchors = Array.isArray(extra)
    ? extra.filter(Boolean)
    : (Array.isArray(extra?.anchors) ? extra.anchors.filter(Boolean) : null);

  const byJob = new Map();
  const failedRuns = [];
  for (const row of safeLogs) {
    const name = String(row.job_name || '').trim() || 'unknown_job';
    if (!byJob.has(name)) byJob.set(name, []);
    byJob.get(name).push(row);
    if (isFailedCronStatus(row.status)) {
      failedRuns.push({
        id: row.id ?? null,
        job_name: name,
        status: row.status,
        started_at: row.started_at || null,
        completed_at: row.completed_at || null,
        duration_ms: row.duration_ms ?? null,
        error: row.error || null,
      });
    }
  }

  failedRuns.sort((a, b) => (parseMs(b.completed_at || b.started_at) || 0) - (parseMs(a.completed_at || a.started_at) || 0));

  const jobs = [];
  const alerts = [];

  // 1. Required hourly DB expired-export purge heartbeat
  const purgeEval = evaluateScheduledJob(
    PURGE_EXPORTS_JOB_NAME,
    'Expired Export Purge (Hourly)',
    byJob.get(PURGE_EXPORTS_JOB_NAME) || [],
    nowMs,
    { required: true }
  );
  jobs.push(purgeEval.job);
  alerts.push(...purgeEval.alerts);

  // 2. Daily Storage object purge relay heartbeat (evaluated when present)
  const storageRows = byJob.get(STORAGE_PURGE_JOB_NAME) || [];
  if (storageRows.length > 0) {
    const storageEval = evaluateScheduledJob(
      STORAGE_PURGE_JOB_NAME,
      'Export Storage Purge Relay',
      storageRows,
      nowMs,
      {
        required: false,
        expectedIntervalMinutes: STORAGE_PURGE_INTERVAL_MINUTES,
        warnMinutes: STORAGE_PURGE_WARN_MINUTES,
        criticalMinutes: STORAGE_PURGE_CRITICAL_MINUTES,
      }
    );
    if (storageEval) {
      jobs.push(storageEval.job);
      alerts.push(...storageEval.alerts);
    }
  }

  // 3. Nightly audit chain verification anchor heartbeat (when anchors provided)
  if (anchors !== null) {
    const sortedAnchors = [...anchors]
      .map((a) => ({
        ...a,
        _ts: parseMs(a.anchored_at || (a.anchor_date ? `${String(a.anchor_date).slice(0, 10)}T04:35:00Z` : null)),
      }))
      .filter((a) => Number.isFinite(a._ts))
      .sort((a, b) => b._ts - a._ts);

    const latestAnchor = sortedAnchors[0] || null;
    if (!latestAnchor) {
      jobs.push({
        job_name: AUDIT_CHAIN_NIGHTLY_JOB_NAME,
        label: 'Nightly Audit Chain Verification',
        expected_interval_minutes: 24 * 60,
        status: 'critical',
        missed_heartbeat: true,
        last_run_at: null,
        last_success_at: null,
        last_status: null,
        age_hours: null,
        failed_count: 0,
        last_error: null,
      });
      alerts.push({
        id: `heartbeat:${AUDIT_CHAIN_NIGHTLY_JOB_NAME}`,
        code: 'MISSED_HEARTBEAT',
        category: 'heartbeat',
        job_name: AUDIT_CHAIN_NIGHTLY_JOB_NAME,
        severity: 'critical',
        title: 'Missed Heartbeat: Nightly Audit Chain Verification',
        detail: 'No Nightly Audit Chain Anchor Has Been Recorded Yet.',
        age_hours: null,
        detected_at: new Date(nowMs).toISOString(),
      });
    } else {
      const ageHours = Math.max(0, roundOne((nowMs - latestAnchor._ts) / HOUR_MS));
      const latestVerified = sortedAnchors.find((a) => a.verified === true) || null;
      const isBroken = latestAnchor.verified === false;
      let status = 'healthy';
      let missed = false;

      if (ageHours > AUDIT_ANCHOR_CRITICAL_HOURS) {
        status = 'critical';
        missed = true;
        alerts.push({
          id: `heartbeat:${AUDIT_CHAIN_NIGHTLY_JOB_NAME}`,
          code: 'MISSED_HEARTBEAT',
          category: 'heartbeat',
          job_name: AUDIT_CHAIN_NIGHTLY_JOB_NAME,
          severity: 'critical',
          title: 'Missed Heartbeat: Nightly Audit Chain Verification',
          detail: `Last Audit Anchor Was ${roundOne(ageHours)} Hr Ago (Critical Threshold ${AUDIT_ANCHOR_CRITICAL_HOURS} Hr).`,
          age_hours: ageHours,
          detected_at: new Date(latestAnchor._ts).toISOString(),
        });
      } else if (ageHours > AUDIT_ANCHOR_WARN_HOURS) {
        status = 'warning';
        missed = true;
        alerts.push({
          id: `heartbeat:${AUDIT_CHAIN_NIGHTLY_JOB_NAME}`,
          code: 'MISSED_HEARTBEAT',
          category: 'heartbeat',
          job_name: AUDIT_CHAIN_NIGHTLY_JOB_NAME,
          severity: 'warning',
          title: 'Delayed Heartbeat: Nightly Audit Chain Verification',
          detail: `Last Audit Anchor Was ${roundOne(ageHours)} Hr Ago (Warning Threshold ${AUDIT_ANCHOR_WARN_HOURS} Hr).`,
          age_hours: ageHours,
          detected_at: new Date(latestAnchor._ts).toISOString(),
        });
      }

      if (isBroken) {
        status = 'critical';
        alerts.push({
          id: 'audit_chain:broken',
          code: 'AUDIT_CHAIN_BROKEN',
          category: 'audit_chain',
          job_name: AUDIT_CHAIN_NIGHTLY_JOB_NAME,
          severity: 'critical',
          title: 'Audit Chain Verification Failed',
          detail: latestAnchor.reason || 'Nightly Audit Chain Anchor Reported Unverified Chain State.',
          age_hours: ageHours,
          detected_at: new Date(latestAnchor._ts).toISOString(),
        });
      }

      jobs.push({
        job_name: AUDIT_CHAIN_NIGHTLY_JOB_NAME,
        label: 'Nightly Audit Chain Verification',
        expected_interval_minutes: 24 * 60,
        status,
        missed_heartbeat: missed,
        last_run_at: new Date(latestAnchor._ts).toISOString(),
        last_success_at: latestVerified ? new Date(latestVerified._ts).toISOString() : null,
        last_status: isBroken ? 'error' : 'success',
        age_hours: ageHours,
        failed_count: sortedAnchors.filter((a) => a.verified === false).length,
        last_error: isBroken ? (latestAnchor.reason || 'Verification Failed') : null,
      });
    }
  }

  // 4. Failed status rows on any other scheduled job
  const alertedJobNames = new Set(alerts.filter((a) => a.code === 'CRON_JOB_FAILED').map((a) => a.job_name));
  const otherFailuresByJob = new Map();
  for (const run of failedRuns) {
    if (alertedJobNames.has(run.job_name)) continue;
    if (run.job_name === PURGE_EXPORTS_JOB_NAME || run.job_name === STORAGE_PURGE_JOB_NAME) {
      // Only add separate failure alert if not already emitted for latest failure
      if (!alerts.some((a) => a.job_name === run.job_name && (a.code === 'CRON_JOB_FAILED' || a.code === 'MISSED_HEARTBEAT'))) {
        if (!otherFailuresByJob.has(run.job_name)) otherFailuresByJob.set(run.job_name, []);
        otherFailuresByJob.get(run.job_name).push(run);
      }
      continue;
    }
    if (!otherFailuresByJob.has(run.job_name)) otherFailuresByJob.set(run.job_name, []);
    otherFailuresByJob.get(run.job_name).push(run);
  }

  for (const [jobName, runs] of otherFailuresByJob.entries()) {
    const latestFail = runs[0];
    const severity = runs.length >= 3 ? 'critical' : 'warning';
    alerts.push({
      id: `cron_failed:${jobName}`,
      code: 'CRON_JOB_FAILED',
      category: 'cron',
      job_name: jobName,
      severity,
      title: `Scheduled Job Failures Detected (${runs.length})`,
      detail: `${jobName} Recorded ${runs.length} Failed Execution${runs.length === 1 ? '' : 's'}${latestFail?.error ? ` — ${String(latestFail.error).slice(0, 120)}` : '.'}`,
      detected_at: latestFail?.completed_at || latestFail?.started_at || new Date(nowMs).toISOString(),
    });
  }

  const sortedAlerts = sortAlerts(alerts);
  const status = worstStatus([
    ...jobs.map((j) => j.status),
    ...sortedAlerts.map((a) => (a.severity === 'critical' ? 'critical' : 'degraded')),
  ]);

  return {
    status,
    jobs,
    failed_count: failedRuns.length,
    failed_runs: failedRuns.slice(0, 10),
    missed_heartbeats: sortedAlerts.filter((a) => a.code === 'MISSED_HEARTBEAT'),
    alerts: sortedAlerts,
  };
}

/**
 * Summarize per-venue audit hash-chain health from checkpoints and nightly anchors.
 */
export function summarizeAuditChainHealth(checkpoints = [], anchors = [], now = Date.now()) {
  const nowMs = toNowMs(now);
  const safeCheckpoints = Array.isArray(checkpoints) ? checkpoints.filter(Boolean) : [];
  const safeAnchors = Array.isArray(anchors) ? anchors.filter(Boolean) : [];

  const venueKeys = new Set();
  for (const cp of safeCheckpoints) {
    const key = cp.venue_key ?? cp.venue_id ?? 0;
    venueKeys.add(Number(key));
  }
  for (const an of safeAnchors) {
    const key = an.venue_key ?? an.venue_id ?? 0;
    venueKeys.add(Number(key));
  }

  const perVenue = [];
  const alerts = [];

  for (const venueKey of [...venueKeys].sort((a, b) => a - b)) {
    const venueCps = safeCheckpoints
      .filter((c) => Number(c.venue_key ?? c.venue_id ?? 0) === venueKey)
      .sort((a, b) => Number(b.chain_seq || 0) - Number(a.chain_seq || 0));
    const venueAnchors = safeAnchors
      .filter((a) => Number(a.venue_key ?? a.venue_id ?? 0) === venueKey)
      .map((a) => ({
        ...a,
        _ts: parseMs(a.anchored_at || (a.anchor_date ? `${String(a.anchor_date).slice(0, 10)}T04:35:00Z` : null)),
      }))
      .sort((a, b) => (b._ts || 0) - (a._ts || 0));

    const latestCp = venueCps[0] || null;
    const latestAnchor = venueAnchors[0] || null;
    const latestVerifiedAnchor = venueAnchors.find((a) => a.verified === true) || null;

    const latestSeq = Math.max(
      Number(latestCp?.chain_seq || 0),
      Number(latestAnchor?.head_seq || 0)
    ) || null;
    const latestHash = latestAnchor?.head_hash || latestCp?.entry_hash || null;
    const lastVerifiedAt = latestVerifiedAnchor?.anchored_at
      || latestCp?.checked_at
      || null;
    const anchorAgeHours = latestAnchor && Number.isFinite(latestAnchor._ts)
      ? Math.max(0, roundOne((nowMs - latestAnchor._ts) / HOUR_MS))
      : null;

    const broken = Boolean(latestAnchor && latestAnchor.verified === false);
    const staleWarning = anchorAgeHours !== null && anchorAgeHours > AUDIT_ANCHOR_WARN_HOURS;
    const staleCritical = anchorAgeHours !== null && anchorAgeHours > AUDIT_ANCHOR_CRITICAL_HOURS;
    const unverified = broken || !latestVerifiedAnchor || staleWarning;

    let status = 'healthy';
    if (broken || staleCritical || (!latestAnchor && venueCps.length > 0)) {
      status = 'critical';
    } else if (unverified) {
      status = 'degraded';
    }

    if (broken) {
      alerts.push({
        id: `audit_chain:broken:${venueKey}`,
        code: 'AUDIT_CHAIN_BROKEN',
        category: 'audit_chain',
        severity: 'critical',
        title: 'Audit Hash-Chain Break Detected',
        detail: latestAnchor.reason || `Venue ${venueKey} Audit Chain Failed Nightly Verification.`,
        venue_key: venueKey,
        detected_at: latestAnchor.anchored_at || new Date(nowMs).toISOString(),
      });
    } else if (staleCritical) {
      alerts.push({
        id: `heartbeat:audit_chain:${venueKey}`,
        code: 'MISSED_HEARTBEAT',
        category: 'heartbeat',
        severity: 'critical',
        title: 'Audit Chain Anchor Critically Stale',
        detail: `Last Audit Anchor Was ${roundOne(anchorAgeHours)} Hr Ago (Critical Threshold ${AUDIT_ANCHOR_CRITICAL_HOURS} Hr).`,
        venue_key: venueKey,
        detected_at: latestAnchor.anchored_at || new Date(nowMs).toISOString(),
      });
    } else if (staleWarning) {
      alerts.push({
        id: `heartbeat:audit_chain:${venueKey}`,
        code: 'MISSED_HEARTBEAT',
        category: 'heartbeat',
        severity: 'warning',
        title: 'Audit Chain Anchor Delayed',
        detail: `Last Audit Anchor Was ${roundOne(anchorAgeHours)} Hr Ago (Warning Threshold ${AUDIT_ANCHOR_WARN_HOURS} Hr).`,
        venue_key: venueKey,
        detected_at: latestAnchor.anchored_at || new Date(nowMs).toISOString(),
      });
    } else if (!latestAnchor && venueCps.length > 0) {
      alerts.push({
        id: `heartbeat:audit_chain:${venueKey}`,
        code: 'MISSED_HEARTBEAT',
        category: 'heartbeat',
        severity: 'critical',
        title: 'Audit Chain Missing Nightly Anchor',
        detail: `Audit Chain Reached Sequence #${latestSeq} With No Nightly Anchor Recorded.`,
        venue_key: venueKey,
        detected_at: latestCp?.checked_at || new Date(nowMs).toISOString(),
      });
    }

    perVenue.push({
      venue_key: venueKey,
      latest_chain_seq: latestSeq,
      latest_entry_hash: latestHash,
      last_checkpoint_at: latestCp?.checked_at || null,
      last_verified_at: lastVerifiedAt,
      latest_anchor_date: latestAnchor?.anchor_date || null,
      latest_anchor_verified: latestAnchor ? Boolean(latestAnchor.verified) : null,
      anchor_age_hours: anchorAgeHours,
      broken,
      unverified,
      reason: latestAnchor?.reason || null,
      status,
    });
  }

  if (perVenue.length === 0) {
    return {
      status: 'degraded',
      latest_chain_seq: null,
      latest_entry_hash: null,
      last_verified_at: null,
      latest_anchor_date: null,
      anchor_age_hours: null,
      broken: false,
      unverified: true,
      reason: null,
      checkpoint_count: 0,
      anchor_count: 0,
      per_venue: [],
      alerts: [
        {
          id: 'audit_chain:uninitialized',
          code: 'AUDIT_CHAIN_UNVERIFIED',
          category: 'audit_chain',
          severity: 'warning',
          title: 'Audit Chain Awaiting First Nightly Verification',
          detail: 'No Audit Chain Checkpoints Or Anchors Recorded For This Venue Yet.',
          detected_at: new Date(nowMs).toISOString(),
        },
      ],
    };
  }

  const primary = perVenue[0];
  const anyBroken = perVenue.some((v) => v.broken);
  const anyUnverified = perVenue.some((v) => v.unverified);
  const overallStatus = worstStatus(perVenue.map((v) => v.status));

  return {
    status: overallStatus,
    latest_chain_seq: primary.latest_chain_seq,
    latest_entry_hash: primary.latest_entry_hash,
    last_verified_at: primary.last_verified_at,
    latest_anchor_date: primary.latest_anchor_date,
    anchor_age_hours: primary.anchor_age_hours,
    broken: anyBroken,
    unverified: anyUnverified,
    reason: perVenue.find((v) => v.broken)?.reason || primary.reason,
    checkpoint_count: safeCheckpoints.length,
    anchor_count: safeAnchors.length,
    per_venue: perVenue,
    alerts: sortAlerts(alerts),
  };
}

/**
 * Summarize open, Day-12 warning, and Day-15 overdue Title 31 CTR filings.
 */
export function summarizeCtrHealth(filings = [], now = Date.now(), todayKey = null) {
  const nowMs = toNowMs(now);
  const safeFilings = Array.isArray(filings) ? filings.filter(Boolean) : [];
  const effectiveTodayKey = (typeof todayKey === 'string' && DATE_KEY_RE.test(todayKey))
    ? todayKey
    : dateKeyFromMs(nowMs);
  const todayUtcMs = parseDateKeyUtcMs(effectiveTodayKey);

  let openCount = 0;
  let filedCount = 0;
  let warningCount = 0;
  let overdueCount = 0;
  let dueTodayCount = 0;
  const openItems = [];

  for (const row of safeFilings) {
    if (row.filed_at) {
      filedCount += 1;
      continue;
    }
    openCount += 1;

    const bizKey = isDateKey(String(row.business_date || '').slice(0, 10))
      ? String(row.business_date).slice(0, 10)
      : null;
    const resolvedDueKey = isDateKey(String(row.due_date || '').slice(0, 10))
      ? String(row.due_date).slice(0, 10)
      : (bizKey ? addDaysToKey(bizKey, CTR_DUE_DAYS) : null);
    const dueUtcMs = parseDateKeyUtcMs(resolvedDueKey);

    let daysRemaining = null;
    let daysElapsed = null;
    let state = 'open';
    if (Number.isFinite(dueUtcMs) && Number.isFinite(todayUtcMs)) {
      daysRemaining = Math.floor((dueUtcMs - todayUtcMs) / DAY_MS);
      daysElapsed = CTR_DUE_DAYS - daysRemaining;
      if (daysRemaining < 0) {
        overdueCount += 1;
        state = 'overdue';
      } else if (daysElapsed >= CTR_WARNING_ELAPSED_DAYS) {
        warningCount += 1;
        if (daysRemaining === 0) dueTodayCount += 1;
        state = 'warning';
      }
    }

    openItems.push({
      id: row.id ?? null,
      business_date: bizKey,
      due_date: resolvedDueKey,
      player_name: row.player_name || 'Walk-In',
      total_cash_in: Number(row.total_cash_in) || 0,
      total_cash_out: Number(row.total_cash_out) || 0,
      days_remaining: daysRemaining,
      days_elapsed: daysElapsed,
      state,
    });
  }

  openItems.sort((a, b) => {
    const ar = a.days_remaining ?? 999;
    const br = b.days_remaining ?? 999;
    return ar - br;
  });

  const alerts = [];
  if (overdueCount > 0) {
    alerts.push({
      id: 'ctr:overdue',
      code: 'CTR_OVERDUE',
      category: 'compliance',
      severity: 'critical',
      title: `${overdueCount} Overdue Title 31 CTR Filing${overdueCount === 1 ? '' : 's'}`,
      detail: `${overdueCount} Unfiled CTR Record${overdueCount === 1 ? ' Has' : 's Have'} Passed The FinCEN 15-Day Filing Deadline.`,
      detected_at: new Date(nowMs).toISOString(),
    });
  }
  if (warningCount > 0) {
    alerts.push({
      id: 'ctr:day12_warning',
      code: 'CTR_DUE_SOON',
      category: 'compliance',
      severity: 'warning',
      title: `${warningCount} CTR Filing${warningCount === 1 ? '' : 's'} Approaching Day-15 Deadline`,
      detail: `${warningCount} Open CTR Record${warningCount === 1 ? ' Is' : 's Are'} At Or Past Day 12 Of The 15-Day FinCEN Window.`,
      detected_at: new Date(nowMs).toISOString(),
    });
  }

  const status = overdueCount > 0 ? 'critical' : warningCount > 0 ? 'degraded' : 'healthy';

  return {
    status,
    business_today: effectiveTodayKey,
    open_count: openCount,
    filed_count: filedCount,
    warning_count: warningCount,
    overdue_count: overdueCount,
    due_today_count: dueTodayCount,
    next_due_date: openItems[0]?.due_date || null,
    open_filings: openItems.slice(0, 10),
    alerts: sortAlerts(alerts),
  };
}

/**
 * Summarize export storage usage, failed jobs, and unpurged expired artifacts.
 */
export function summarizeExportStorage(jobs = [], now = Date.now()) {
  const nowMs = toNowMs(now);
  const safeJobs = Array.isArray(jobs) ? jobs.filter(Boolean) : [];

  let activeJobs = 0;
  let processingJobs = 0;
  let completedJobs = 0;
  let failedJobs = 0;
  let totalStoredBytes = 0;
  const unpurgedExpired = [];

  for (const job of safeJobs) {
    const st = String(job.status || 'pending').toLowerCase();
    const expiresMs = parseMs(job.expires_at);
    const isExpired = Number.isFinite(expiresMs) && expiresMs < nowMs;
    const isPurged = Boolean(job.storage_purged_at);
    const sizeBytes = Math.max(0, Number(job.file_size) || 0);
    const hasArtifact = Boolean(job.storage_path)
      || Boolean(job.file_url)
      || Boolean(job.has_file_url)
      || (st === 'completed' && job.storage_path === undefined && job.file_url === undefined && job.has_file_url === undefined && sizeBytes > 0);

    if (st === 'failed') {
      failedJobs += 1;
    } else if (st === 'pending' || st === 'processing') {
      processingJobs += 1;
      activeJobs += 1;
    } else if (st === 'completed') {
      completedJobs += 1;
      if (!isPurged && hasArtifact) {
        totalStoredBytes += sizeBytes;
      }
      if (!isExpired && !isPurged) {
        activeJobs += 1;
      }
    }

    if (isExpired && !isPurged && hasArtifact) {
      unpurgedExpired.push({
        id: job.id ?? null,
        export_type: job.export_type || 'export',
        expires_at: job.expires_at,
        file_size: sizeBytes,
        expired_hours: roundOne((nowMs - expiresMs) / HOUR_MS),
        _expiresMs: expiresMs,
      });
    }
  }

  unpurgedExpired.sort((a, b) => a._expiresMs - b._expiresMs);
  const oldest = unpurgedExpired[0]
    ? {
        id: unpurgedExpired[0].id,
        export_type: unpurgedExpired[0].export_type,
        expires_at: unpurgedExpired[0].expires_at,
        file_size: unpurgedExpired[0].file_size,
        expired_hours: unpurgedExpired[0].expired_hours,
      }
    : null;

  const alerts = [];
  if (oldest && oldest.expired_hours > 24) {
    alerts.push({
      id: 'exports:unpurged_expired_critical',
      code: 'EXPORTS_UNPURGED_EXPIRED',
      category: 'exports',
      severity: 'critical',
      title: `${unpurgedExpired.length} Expired Export File${unpurgedExpired.length === 1 ? '' : 's'} Unpurged Over 24 Hr`,
      detail: `Oldest Expired Artifact (${oldest.export_type}) Expired ${oldest.expired_hours} Hr Ago Without Purge.`,
      detected_at: new Date(nowMs).toISOString(),
    });
  } else if (oldest) {
    alerts.push({
      id: 'exports:unpurged_expired_warn',
      code: 'EXPORTS_UNPURGED_EXPIRED',
      category: 'exports',
      severity: 'warning',
      title: `${unpurgedExpired.length} Expired Export File${unpurgedExpired.length === 1 ? '' : 's'} Pending Purge`,
      detail: `Oldest Expired Artifact (${oldest.export_type}) Expired ${oldest.expired_hours} Hr Ago.`,
      detected_at: new Date(nowMs).toISOString(),
    });
  }

  if (failedJobs > 0) {
    alerts.push({
      id: 'exports:failed_jobs',
      code: 'EXPORTS_FAILED',
      category: 'exports',
      severity: failedJobs >= 5 ? 'critical' : 'warning',
      title: `${failedJobs} Failed Export Job${failedJobs === 1 ? '' : 's'}`,
      detail: `${failedJobs} Export Job${failedJobs === 1 ? ' Ended' : 's Ended'} In A Failed State.`,
      detected_at: new Date(nowMs).toISOString(),
    });
  }

  const status = (oldest && oldest.expired_hours > 24) || failedJobs >= 5
    ? 'critical'
    : (unpurgedExpired.length > 0 || failedJobs > 0 ? 'degraded' : 'healthy');

  return {
    status,
    total_jobs: safeJobs.length,
    active_jobs: activeJobs,
    processing_jobs: processingJobs,
    completed_jobs: completedJobs,
    failed_jobs: failedJobs,
    total_stored_bytes: totalStoredBytes,
    unpurged_expired_count: unpurgedExpired.length,
    oldest_unpurged_expired_job: oldest,
    alerts: sortAlerts(alerts),
  };
}

/**
 * Summarize QuickBooks Online / Xero accounting connections and recent journal posts.
 */
export function summarizeAccountingHealth(connections = [], posts = [], now = Date.now()) {
  const nowMs = toNowMs(now);
  const safeConns = Array.isArray(connections) ? connections.filter(Boolean) : [];
  const safePosts = Array.isArray(posts) ? posts.filter(Boolean) : [];

  const connectedProviders = [];
  for (const conn of safeConns) {
    if (!conn.connected_at || conn.disconnected_at) continue;
    const tokenExpMs = parseMs(conn.token_expires_at);
    const tokenExpired = Number.isFinite(tokenExpMs) && tokenExpMs < nowMs;
    connectedProviders.push({
      provider: conn.provider,
      org_name: conn.org_name || null,
      connected_at: conn.connected_at,
      token_expires_at: conn.token_expires_at || null,
      token_expired: tokenExpired,
    });
  }

  const postedKeys = new Set();
  let postedCount = 0;
  let pendingCount = 0;
  let failedPostsCount = 0;
  let ambiguousPostsCount = 0;
  let lastPostedAt = null;
  let lastPostedMs = -Infinity;

  for (const post of safePosts) {
    const st = String(post.status || '').toLowerCase();
    if (st === 'posted') {
      postedCount += 1;
      postedKeys.add(`${post.provider}:${post.business_date}`);
      const pMs = parseMs(post.posted_at || post.created_at);
      if (Number.isFinite(pMs) && pMs > lastPostedMs) {
        lastPostedMs = pMs;
        lastPostedAt = post.posted_at || post.created_at;
      }
    } else if (st === 'pending') {
      pendingCount += 1;
    } else if (st === 'failed') {
      failedPostsCount += 1;
    }
    if (post.ambiguous === true) ambiguousPostsCount += 1;
  }

  const unresolvedFailures = safePosts
    .filter((p) => {
      const st = String(p.status || '').toLowerCase();
      if (p.ambiguous === true) return true;
      return st === 'failed' && !postedKeys.has(`${p.provider}:${p.business_date}`);
    })
    .sort((a, b) => (parseMs(b.created_at) || 0) - (parseMs(a.created_at) || 0));

  const recentFailures = unresolvedFailures.slice(0, 5).map((p) => ({
    id: p.id ?? null,
    provider: p.provider || 'accounting',
    business_date: p.business_date || null,
    status: p.status || 'failed',
    ambiguous: Boolean(p.ambiguous),
    error: p.error || null,
    created_at: p.created_at || null,
  }));

  const expiredProviders = connectedProviders.filter((c) => c.token_expired);
  const alerts = [];

  if (ambiguousPostsCount > 0) {
    alerts.push({
      id: 'accounting:ambiguous_posts',
      code: 'ACCOUNTING_AMBIGUOUS_POST',
      category: 'accounting',
      severity: 'critical',
      title: `${ambiguousPostsCount} Ambiguous Accounting Post${ambiguousPostsCount === 1 ? '' : 's'}`,
      detail: 'Check Connected Books Before Retrying To Avoid Duplicate Journals.',
      detected_at: new Date(nowMs).toISOString(),
    });
  }
  if (unresolvedFailures.length > 0) {
    alerts.push({
      id: 'accounting:post_failures',
      code: 'ACCOUNTING_POST_FAILED',
      category: 'accounting',
      severity: unresolvedFailures.length >= 3 ? 'critical' : 'warning',
      title: `${unresolvedFailures.length} Failed Accounting Journal Post${unresolvedFailures.length === 1 ? '' : 's'}`,
      detail: `${recentFailures[0]?.provider || 'Accounting'} Sync Failed For ${recentFailures[0]?.business_date || 'Recent Day'}.`,
      detected_at: recentFailures[0]?.created_at || new Date(nowMs).toISOString(),
    });
  }
  if (expiredProviders.length > 0) {
    alerts.push({
      id: 'accounting:token_expired',
      code: 'ACCOUNTING_TOKEN_EXPIRED',
      category: 'accounting',
      severity: 'warning',
      title: 'Accounting Provider Token Expired',
      detail: `Reconnect ${expiredProviders.map((p) => p.provider).join(', ')} To Resume Automated Posting.`,
      detected_at: new Date(nowMs).toISOString(),
    });
  }

  const status = ambiguousPostsCount > 0 || unresolvedFailures.length >= 3
    ? 'critical'
    : (unresolvedFailures.length > 0 || expiredProviders.length > 0 ? 'degraded' : 'healthy');

  return {
    status,
    connected_providers: connectedProviders,
    connected_count: connectedProviders.length,
    total_posts: safePosts.length,
    posted_count: postedCount,
    pending_count: pendingCount,
    failed_posts_count: failedPostsCount,
    unresolved_failed_count: unresolvedFailures.length,
    ambiguous_posts_count: ambiguousPostsCount,
    last_posted_at: lastPostedAt,
    recent_failures: recentFailures,
    alerts: sortAlerts(alerts),
  };
}

/**
 * Evaluate the complete live operations & compliance health report.
 */
export function evaluateSystemHealthOps({
  cronLogs = [],
  checkpoints = [],
  anchors = [],
  ctrFilings = [],
  exportJobs = [],
  accountingConnections = [],
  accountingPosts = [],
  now = Date.now(),
  todayKey = null,
  sourcesUnavailable = [],
} = {}) {
  const nowMs = toNowMs(now);
  const cronHeartbeats = evaluateCronHeartbeats(cronLogs, nowMs, { anchors });
  const auditChain = summarizeAuditChainHealth(checkpoints, anchors, nowMs);
  const ctrHealth = summarizeCtrHealth(ctrFilings, nowMs, todayKey);
  const exportStorage = summarizeExportStorage(exportJobs, nowMs);
  const accountingSync = summarizeAccountingHealth(accountingConnections, accountingPosts, nowMs);

  const dedup = new Map();
  const allRawAlerts = [
    ...cronHeartbeats.alerts,
    ...auditChain.alerts,
    ...ctrHealth.alerts,
    ...exportStorage.alerts,
    ...accountingSync.alerts,
  ];

  // Collapse duplicate nightly audit-chain alerts emitted by both cronHeartbeats and auditChain
  for (const alert of allRawAlerts) {
    const key = alert.code === 'AUDIT_CHAIN_BROKEN'
      ? 'audit_chain:broken'
      : (alert.code === 'MISSED_HEARTBEAT' && /audit[_-]chain/i.test(String(alert.id || '')))
        ? 'heartbeat:audit_chain'
        : alert.id;
    const prev = dedup.get(key);
    if (!prev || (prev.severity !== 'critical' && alert.severity === 'critical')) {
      dedup.set(key, alert);
    }
  }

  const unavailable = Array.isArray(sourcesUnavailable) ? sourcesUnavailable.filter(Boolean) : [];
  if (unavailable.length > 0) {
    dedup.set('ops:sources_unavailable', {
      id: 'ops:sources_unavailable',
      code: 'SOURCE_UNAVAILABLE',
      category: 'system',
      severity: 'warning',
      title: 'Partial Telemetry Unavailable',
      detail: `Could Not Read: ${unavailable.join(', ')}.`,
      detected_at: new Date(nowMs).toISOString(),
    });
  }

  const alerts = sortAlerts([...dedup.values()]);
  const missedHeartbeatAlerts = alerts.filter(
    (a) => a.code === 'MISSED_HEARTBEAT' || a.code === 'AUDIT_CHAIN_BROKEN'
  );

  const overallStatus = worstStatus([
    cronHeartbeats.status,
    auditChain.status,
    ctrHealth.status,
    exportStorage.status,
    accountingSync.status,
    unavailable.length > 0 ? 'degraded' : 'healthy',
    ...alerts.map((a) => (a.severity === 'critical' ? 'critical' : 'degraded')),
  ]);

  return {
    overall_status: overallStatus,
    evaluated_at: new Date(nowMs).toISOString(),
    sources_unavailable: unavailable,
    missed_heartbeat_alerts: missedHeartbeatAlerts,
    alerts,
    audit_chain: auditChain,
    cron_heartbeats: cronHeartbeats,
    ctr_filings: ctrHealth,
    export_storage: exportStorage,
    accounting_sync: accountingSync,
  };
}
