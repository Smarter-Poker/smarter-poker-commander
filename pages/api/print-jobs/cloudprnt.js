/**
 * Star Micronics CloudPRNT Polling Endpoint (Zero-Relay Floor iPad / Tablet Printing)
 *
 * Allows a Star TSP100IIIW / TSP143III LAN/Wi-Fi printer configured with the
 * venue's Star CloudPRNT Server URL to pull queued `commander_print_jobs`
 * directly over HTTPS — even when no Print Station browser tab is open.
 *
 * Protocol (Star CloudPRNT Specification):
 *  - POST   /api/commander/print-jobs/cloudprnt?venue_id=<id>&token=<secret>
 *      Printer polls for work; responds { jobReady: true, jobToken, mediaTypes: ['text/plain'] }
 *      or { jobReady: false }.
 *  - GET    /api/commander/print-jobs/cloudprnt?venue_id=<id>&token=<secret>&jobToken=<id>
 *      Claims queued job (`queued` -> `printing`) and streams 80mm plain-text receipt bytes.
 *  - DELETE /api/commander/print-jobs/cloudprnt?venue_id=<id>&token=<secret>&jobToken=<id>&code=200
 *      Marks job `printed` on 2xx completion or requeues with printer error code.
 *
 * Security (fail-closed):
 *  - Venue-scoped token compared via constant-time `crypto.timingSafeEqual` against
 *    SHA-256 `desk_customization.tc_config.cloudprnt_token_hash`.
 *  - Refuses all requests unless `pos_print_settings.cloudPrntEnabled === true`.
 *  - Rate-limited and never exposes sensitive venue settings.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('print-jobs/cloudprnt');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function hashCloudPrntToken(token) {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

function timingSafeHexEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 64 || b.length !== 64) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function extractToken(req) {
  const auth = String(req.headers.authorization || '').trim();
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const hdr = String(req.headers['x-cloudprnt-token'] || '').trim();
  if (hdr) return hdr;
  return String(req.query.token || '').trim();
}

export function formatPrintJobForCloudPrntText(job) {
  const receipts = Array.isArray(job?.payload?.receipts) ? job.payload.receipts : [];
  const width = 42;
  const rule = '-'.repeat(width);
  const center = (text) => {
    const s = String(text || '').trim().slice(0, width);
    const pad = Math.max(0, Math.floor((width - s.length) / 2));
    return ' '.repeat(pad) + s;
  };
  const blocks = [];

  if (receipts.length === 0) {
    blocks.push([
      center('CLUB COMMANDER'),
      center(job?.title || 'PRINT JOB'),
      rule,
      `Job ID: ${job?.id || ''}`,
      `Type: ${String(job?.job_type || 'receipt').toUpperCase()}`,
      rule,
      '',
    ].join('\n'));
  } else {
    for (const r of receipts) {
      const lines = [];
      if (r.venue_name || r.venueName) lines.push(center(String(r.venue_name || r.venueName).toUpperCase()));
      lines.push(center(String(r.title || job?.title || 'RECEIPT').toUpperCase()));
      lines.push(rule);
      if (r.tournament_name) lines.push(center(r.tournament_name));
      if (r.player_name) lines.push(`Player: ${r.player_name}`);
      if (r.member_number) lines.push(`Member #: ${r.member_number}`);
      if (r.entry_number) lines.push(`Entry #: ${r.entry_number}`);
      if (r.to_table !== undefined && r.to_table !== null && r.to_table !== '') {
        lines.push(`TABLE: ${r.to_table}   SEAT: ${r.to_seat ?? ''}`);
      } else if (r.table_number !== undefined && r.table_number !== null && r.table_number !== '') {
        lines.push(`TABLE: ${r.table_number}   SEAT: ${r.seat_number ?? ''}`);
      }
      if (r.from_table !== undefined && r.from_table !== null && r.from_table !== '') {
        lines.push(`Moved From: Table ${r.from_table} Seat ${r.from_seat ?? ''}`);
      }
      if (r.buyin_amount !== undefined && r.buyin_amount !== null) {
        lines.push(`Buy-In: $${Number(r.buyin_amount).toFixed(2)}`);
      }
      if (r.amount !== undefined && r.amount !== null && r.buyin_amount === undefined) {
        lines.push(`Amount: $${Number(r.amount).toFixed(2)}`);
      }
      if (r.chips) lines.push(`Chips: ${Number(r.chips).toLocaleString()}`);
      lines.push(rule);
      lines.push(center(r.copyLabel || r.copy_label || 'CUSTOMER COPY'));
      lines.push('');
      blocks.push(lines.join('\n'));
    }
  }

  return `${blocks.join('\n\n')}\n\n\n`;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (!['POST', 'GET', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', ['POST', 'GET', 'DELETE']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const venueId = Number(req.query.venue_id);
    const token = extractToken(req);
    if (!Number.isInteger(venueId) || venueId <= 0 || !token || token.length < 16) {
      return res.status(401).json({ success: false, error: 'Unauthorized CloudPRNT Request' });
    }

    const supabase = getSupabase();
    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr || !settingsRow) {
      return res.status(401).json({ success: false, error: 'Unauthorized CloudPRNT Request' });
    }

    const tc = settingsRow.desk_customization?.tc_config || {};
    const expectedHash = String(tc.cloudprnt_token_hash || '');
    const enabled = Boolean(tc.pos_print_settings?.cloudPrntEnabled);
    if (!enabled || !timingSafeHexEquals(hashCloudPrntToken(token), expectedHash)) {
      return res.status(403).json({ success: false, error: 'CloudPRNT Disabled Or Invalid Token' });
    }

    if (req.method === 'POST') {
      const { data: queuedJobs, error: qErr } = await supabase
        .from('commander_print_jobs')
        .select('id, created_at')
        .eq('venue_id', venueId)
        .eq('status', 'queued')
        .order('created_at', { ascending: true })
        .limit(1);

      if (qErr) {
        return res.status(500).json({ jobReady: false });
      }

      const nextJob = Array.isArray(queuedJobs) && queuedJobs.length > 0 ? queuedJobs[0] : null;
      if (!nextJob) {
        return res.status(200).json({ jobReady: false });
      }
      return res.status(200).json({
        jobReady: true,
        jobToken: String(nextJob.id),
        mediaTypes: ['text/plain'],
      });
    }

    const jobToken = String(req.query.jobToken || req.query.token_job || '').trim();
    if (!jobToken) {
      return res.status(400).json({ success: false, error: 'Job Token Required' });
    }

    if (req.method === 'GET') {
      const { data: job, error: jErr } = await supabase
        .from('commander_print_jobs')
        .select('*')
        .eq('id', jobToken)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (jErr || !job) {
        return res.status(404).json({ success: false, error: 'Print Job Not Found' });
      }

      if (job.status === 'queued') {
        const { error: claimErr } = await supabase
          .from('commander_print_jobs')
          .update({ status: 'printing', claimed_at: new Date().toISOString() })
          .eq('id', job.id)
          .eq('venue_id', venueId);
        if (claimErr) {
          return res.status(500).json({ success: false, error: 'Failed To Claim Print Job' });
        }
      }

      const textBody = formatPrintJobForCloudPrntText(job);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(200).send(textBody);
    }

    // DELETE (Star CloudPRNT completion ack)
    const code = String(req.query.code || '200').trim();
    const ok = /^2\d\d/.test(code);
    const updatePatch = ok
      ? { status: 'printed', printed_at: new Date().toISOString(), error: null }
      : { status: 'queued', error: `CloudPRNT Status ${code.slice(0, 40)}` };

    const { error: ackErr } = await supabase
      .from('commander_print_jobs')
      .update(updatePatch)
      .eq('id', jobToken)
      .eq('venue_id', venueId);

    if (ackErr) {
      return res.status(500).json({ success: false, error: 'Failed To Update Print Job Status' });
    }

    return res.status(200).json({ success: true, status: updatePatch.status });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_e) { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
