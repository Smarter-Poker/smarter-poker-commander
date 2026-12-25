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
import { OLD_PRINT_JOB_MS } from '../../../src/lib/commander/roomPrinter';
import { recordPrintStation } from '../../../src/lib/commander/roomPrinterStatus';
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { buildThermalReceiptsForJob } from '../../../src/lib/commander/receiptTemplates';
import { canPrintRecordedBustPayout } from '../../../src/lib/commander/tournamentPayoutReceipt.server';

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

// <print job id>.<the claim this printer was offered>
const claimPattern = /^([\w-]{1,64})\.([a-f\d]{24})$/i;

function printerTokens(req) {
  // Star appends token=<job> to the configured URL, which can already
  // contain token=<venue>. The printer must still authenticate separately.
  const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || '').trim());
  const query = Array.isArray(req.query.token) ? [...req.query.token] : [req.query.token];
  const token = String(bearer?.[1] || req.headers['x-cloudprnt-token'] || query.shift() || '').trim();
  const jobToken = String(req.query.jobToken || req.query.token_job || query.pop() || '').trim();
  return { token, jobToken };
}

const WIDTH = 42;
const RULE = '-'.repeat(WIDTH);
const clean = (value) => String(value ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim();

/** Text broken to the paper width, on spaces where it can be. Nothing is cut off. */
function wrap(text, width = WIDTH) {
  const out = [];
  let line = '';
  for (let word of clean(text).split(' ')) {
    while (Array.from(word).length > width) {
      const chars = Array.from(word);
      if (line) { out.push(line); line = ''; }
      out.push(chars.slice(0, width).join(''));
      word = chars.slice(width).join('');
    }
    if (!word) continue;
    if (line && Array.from(line).length + 1 + Array.from(word).length > width) { out.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out;
}

const center = (text) => wrap(text).map((line) => ' '.repeat(Math.max(0, Math.floor((WIDTH - Array.from(line).length) / 2))) + line);

function labelled(label, value) {
  const left = clean(label) ? `${clean(label)}:` : '';
  const right = clean(value);
  if (!right) return left ? wrap(left) : [];
  if (Array.from(left).length + Array.from(right).length + 1 <= WIDTH) return [`${left} ${right}`.trim()];
  // A reference with no spaces is broken at the paper width, never shortened.
  return [...wrap(left), ...wrap(right)];
}

/**
 * One receipt, as buildThermalReceiptsForJob gives it to the paper and browser
 * printers, in plain text. This printer used to read a few raw fields of its
 * own, so a Payout Due slip came out with no player and no amount, a bag tag
 * with no chip count, and a buy-in without its event, fee or total
 * (2026-12-24). Anything a template prints now prints here too.
 */
function receiptText(receipt, reprint) {
  const lines = [];
  const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);
  if (reprint || receipt.isReprint) lines.push(...center('*** REPRINT ***'));
  lines.push(...center(clean(receipt.venueName).toUpperCase()));
  if (receipt.subtitle) lines.push(...center(receipt.subtitle));
  lines.push(...center(receipt.title));
  if (receipt.eventName) lines.push(...center(receipt.eventName));
  if (receipt.centeredName) lines.push(...center(receipt.centeredName));
  lines.push(RULE);
  for (const box of list(receipt.highlightBoxes)) lines.push(...labelled(box?.label, box?.value));
  for (const field of list(receipt.lines)) {
    lines.push(...(field && typeof field === 'object' ? labelled(field.label, field.value) : wrap(field)));
  }
  if (clean(receipt.total)) lines.push(...labelled(receipt.totalLabel || 'TOTAL', receipt.total));
  for (const note of list(receipt.receivedLines)) lines.push(...wrap(note));
  if (receipt.disclaimer) lines.push(...wrap(receipt.disclaimer));
  // Plain text has no QR code: print where it leads, or the code under it.
  if (receipt.verification_url) lines.push(...labelled('Verify', receipt.verification_url));
  else if (receipt.qrCaption) lines.push(...center(receipt.qrCaption));
  const signers = [...list(receipt.dualSignatures), ...(receipt.signatureLine ? [receipt.signatureCaption || 'Signature'] : [])];
  for (const signer of signers) lines.push('', '_'.repeat(WIDTH), ...center(signer));
  lines.push(RULE);
  if (receipt.copyLabel) lines.push(...center(receipt.copyLabel));
  for (const note of list(receipt.footer)) lines.push(...center(note));
  return lines.join('\n');
}

export function formatPrintJobForCloudPrntText(job) {
  const receipts = buildThermalReceiptsForJob(job);
  const blocks = receipts.length > 0
    ? receipts.map((receipt) => receiptText(receipt, job.source === 'reprint'))
    : [[
      ...center('CLUB COMMANDER'),
      ...center(job?.title || 'PRINT JOB'),
      RULE,
      `Job ID: ${job?.id || ''}`,
      `Type: ${String(job?.job_type || 'receipt').toUpperCase()}`,
      RULE,
    ].join('\n')];
  return `${blocks.join('\n\n')}\n\n\n`;
}

const nothingToPrint = (res) => res.status(200).json({ jobReady: false });

async function voidStalePayoutSlip(supabase, jobId, venueId) {
  const { error } = await supabase.from('commander_print_jobs')
    .update({ status: 'voided', error: 'This Payout Due Slip Is No Longer Current.' })
    .eq('id', jobId).eq('venue_id', venueId).eq('status', 'queued');
  if (error) throw error;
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
    const { token, jobToken } = printerTokens(req);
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
      await recordPrintStation(supabase, { venueId, key: 'cloudprnt', name: 'CloudPRNT Printer', autoPrint: true });
      // A paper-out interruption may be followed by a poll carrying the
      // previous job token, without a DELETE. Resume only its active claim.
      const resume = claimPattern.exec(req.body?.jobToken || '');
      if (resume && !req.body.printingInProgress && /^2/.test(req.body.statusCode)) {
        const { data: active, error } = await supabase.from('commander_print_jobs')
          .select('id').eq('id', resume[1]).eq('venue_id', venueId).eq('status', 'printing')
          .eq('payload->>cloudprnt_claim', resume[2]).is('payload->>print_delivery_review', null)
          .maybeSingle();
        if (error) throw error;
        if (active) return res.status(200).json({ jobReady: true, jobToken: resume[0], mediaTypes: ['text/plain'] });
      }
      // The oldest job that may still print. A Payout Due slip whose payout has
      // since been paid or changed is voided here, as the print station does.
      for (let look = 0; look < 5; look += 1) {
        const { data: queuedJobs, error: qErr } = await supabase
          .from('commander_print_jobs')
          .select('id, venue_id, tournament_id, source, created_at, payload')
          .eq('venue_id', venueId)
          .eq('status', 'queued')
          .gte('created_at', new Date(Date.now() - OLD_PRINT_JOB_MS).toISOString())
          .order('created_at', { ascending: true })
          .limit(1);
        if (qErr) throw qErr;
        const nextJob = Array.isArray(queuedJobs) ? queuedJobs[0] : null;
        if (!nextJob) return nothingToPrint(res);
        if (!await canPrintRecordedBustPayout(supabase, nextJob)) {
          await voidStalePayoutSlip(supabase, nextJob.id, venueId);
          continue;
        }
        // Two printers can poll before either fetches, so every offer carries
        // its own claim and only the first to fetch wins the job.
        return res.status(200).json({
          jobReady: true,
          jobToken: `${nextJob.id}.${crypto.randomBytes(12).toString('hex')}`,
          mediaTypes: ['text/plain'],
        });
      }
      return nothingToPrint(res);
    }

    if (!jobToken) {
      return res.status(400).json({ success: false, error: 'Job Token Required' });
    }
    const offered = claimPattern.exec(jobToken);
    const conflict = () => res.status(409).json({ success: false, error: 'Print Job Unavailable For This Claim' });
    // A bare job id is not a claim: it let a second printer print the same job.
    if (!offered) return conflict();
    const [, jobId, claim] = offered;

    if (req.method === 'GET') {
      const { data: job, error: jErr } = await supabase
        .from('commander_print_jobs')
        .select('*')
        .eq('id', jobId)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (jErr || !job) {
        return res.status(404).json({ success: false, error: 'Print Job Not Found' });
      }

      if (job.payload?.print_delivery_review) return conflict();
      if (job.status === 'queued' && job.payload?.cloudprnt_claim !== claim) {
        if (!await canPrintRecordedBustPayout(supabase, job)) {
          await voidStalePayoutSlip(supabase, job.id, venueId);
          return conflict();
        }
        const { data: claimed, error } = await supabase.from('commander_print_jobs')
          .update({
            status: 'printing', claimed_at: new Date().toISOString(), error: null,
            payload: { ...(job.payload || {}), cloudprnt_claim: claim },
          })
          .eq('id', job.id).eq('venue_id', venueId).eq('status', 'queued')
          .select('id').maybeSingle();
        if (error) throw error;
        if (!claimed) return conflict();
      } else if (job.status !== 'printing' || job.payload?.cloudprnt_claim !== claim) {
        return conflict();
      }

      const textBody = formatPrintJobForCloudPrntText(job);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(200).send(textBody);
    }

    // DELETE (Star CloudPRNT completion ack)
    const code = String(req.query.code || '200').trim();
    const ok = /^2\d\d/.test(code) || code.toUpperCase() === 'OK';
    const updatePatch = ok
      ? { status: 'printed', printed_at: new Date().toISOString(), error: null }
      : { status: 'queued', error: `CloudPRNT Status ${code.slice(0, 40)}` };

    const { data: completed, error } = await supabase
      .from('commander_print_jobs')
      .update(updatePatch)
      .eq('id', jobId)
      .eq('venue_id', venueId)
      .eq('status', 'printing')
      .eq('payload->>cloudprnt_claim', claim)
      .is('payload->>print_delivery_review', null)
      .select('id').maybeSingle();
    if (error) throw error;
    let acknowledged = Boolean(completed);
    if (!acknowledged && ok) {
      // A lost response to a successful DELETE must not create a new job.
      const { data: printed, error: readError } = await supabase.from('commander_print_jobs')
        .select('id').eq('id', jobId).eq('venue_id', venueId).eq('status', 'printed')
        .eq('payload->>cloudprnt_claim', claim).maybeSingle();
      if (readError) throw readError;
      acknowledged = Boolean(printed);
    }
    if (!acknowledged) return conflict();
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
