/**
 * POST /api/commander/accounting/post   { provider, venue_id, date }
 * Owner or manager. Posts one business day's balanced journal to QuickBooks
 * Online (JournalEntry) or Xero (ManualJournal).
 *
 * The figures are computed here from the database (the same code as Close
 * Day); the request names only the provider, venue and date.
 *
 * Refuses, before anything is sent:
 *   - a provider without app keys (503 NOT_CONFIGURED) or not connected (409)
 *   - a day that is not over: today, until Close Day is recorded (409 DAY_NOT_CLOSED)
 *   - a day with no money lines (422 EMPTY_DAY)
 *   - debits that do not equal credits to the cent (422 UNBALANCED)
 *   - a Commander account with no provider account mapped (422 UNMAPPED_ACCOUNTS)
 *   - a day already posted, or being posted, to that provider (409)
 *
 * Order of work: the pending post row is inserted FIRST (a partial unique
 * index allows one pending-or-posted row per venue, provider and day, so two
 * presses cannot both post), then an expired token is refreshed, then the
 * journal is sent, then the row records the provider's reference or the error.
 * A failed post stays retryable. When the provider may have acted (no answer,
 * 5xx, 429) the retry reuses the same idempotency key, so the provider sees
 * the retry as the same request rather than a second journal.
 */
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { DEFAULT_ACCOUNTS } from '../../../src/lib/commander/accountingExport';
import {
  accountingProviders, buildDayJournal, businessDayFacts, freshConnection, getAccountingSupabase, isConnected,
  isProviderId, newIdempotencyKey, newPostId, PENDING_STALE_MS, POSTS_TABLE, readConnection, sendError,
  unmappedKeys, validDateKey, venueIdFrom,
} from '../../../src/lib/commander/accountingServer';

function money(cents) {
  return Number((cents / 100).toFixed(2));
}

async function markFailed(supabase, postId, message, ambiguous) {
  const { error } = await supabase
    .from(POSTS_TABLE)
    .update({ status: 'failed', error: String(message || 'Post Failed').slice(0, 500), ambiguous: Boolean(ambiguous) })
    .eq('id', postId)
    .eq('status', 'pending');
  if (error) console.warn('[accounting/post] could not record the failure:', error.code || 'error');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
  }
  if (!applyRateLimit(req, res, LIMITS.financial)) return;
  const staff = await guardManager(req, res);
  if (!staff) return;
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const provider = String(body.provider || '');
  if (!isProviderId(provider)) return sendError(res, 400, 'UNKNOWN_PROVIDER', 'Unknown Accounting Provider');
  const venueId = venueIdFrom(body.venue_id, staff);
  if (!venueId) return sendError(res, 400, 'MISSING_FIELDS', 'Venue ID Required');
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;
  const dateKey = String(body.date || '');
  if (!validDateKey(dateKey)) return sendError(res, 400, 'BAD_DATE', 'Business Date Required (YYYY-MM-DD)');

  const impl = accountingProviders()[provider];
  if (!impl.isConfigured()) return sendError(res, 503, 'NOT_CONFIGURED', `${impl.label} Needs App Keys`, { missing_env: impl.missingEnv() });

  let postId = null;
  try {
    const supabase = getAccountingSupabase();
    const row = await readConnection(supabase, venueId, provider);
    if (!isConnected(row)) return sendError(res, 409, 'NOT_CONNECTED', `Connect ${impl.label} First`);

    const facts = await businessDayFacts(supabase, venueId, dateKey);
    if (dateKey > facts.todayKey) return sendError(res, 400, 'FUTURE_DATE', 'That Business Day Has Not Happened Yet');
    if (!facts.over) return sendError(res, 409, 'DAY_NOT_CLOSED', 'Close Day Before Posting Today\'s Journal');

    const journal = await buildDayJournal(supabase, venueId, dateKey, {
      facts,
      includePromotions: true,
    });
    if (journal.lines.length === 0) return sendError(res, 422, 'EMPTY_DAY', 'No Money Activity To Post For That Day');
    if (journal.debitCents !== journal.creditCents) {
      return sendError(res, 422, 'UNBALANCED', 'Debits Do Not Equal Credits. Nothing Was Posted.');
    }
    const map = row.account_map && typeof row.account_map === 'object' ? row.account_map : {};
    const missing = unmappedKeys(journal.lines, map, impl.accountRefField);
    if (missing.length > 0) {
      return sendError(res, 422, 'UNMAPPED_ACCOUNTS', 'Map Every Account Before Posting', {
        missing: missing.map((k) => DEFAULT_ACCOUNTS[k]?.name || k),
      });
    }

    // One pending-or-posted row per venue, provider and day.
    const { data: open, error: openErr } = await supabase
      .from(POSTS_TABLE)
      .select('id, status, created_at, idempotency_key')
      .eq('venue_id', venueId)
      .eq('provider', provider)
      .eq('business_date', dateKey)
      .in('status', ['pending', 'posted'])
      .limit(5);
    if (openErr) throw openErr;
    const openRows = Array.isArray(open) ? open : [];
    if (openRows.some((p) => p.status === 'posted')) {
      return sendError(res, 409, 'ALREADY_POSTED', `That Day Is Already Posted To ${impl.label}`);
    }
    const pending = openRows.find((p) => p.status === 'pending');
    if (pending) {
      const age = Date.now() - new Date(pending.created_at).getTime();
      if (!(age > PENDING_STALE_MS)) return sendError(res, 409, 'POST_IN_PROGRESS', 'That Day Is Being Posted Now');
      // The request that made it died mid-post: the provider may have acted.
      await markFailed(supabase, pending.id, 'Interrupted Before The Provider Answered', true);
    }

    // A retry after an uncertain failure reuses that attempt's key.
    const { data: lastFailed, error: failedErr } = await supabase
      .from(POSTS_TABLE)
      .select('idempotency_key, ambiguous, created_at')
      .eq('venue_id', venueId)
      .eq('provider', provider)
      .eq('business_date', dateKey)
      .eq('status', 'failed')
      .order('created_at', { ascending: false })
      .limit(1);
    if (failedErr) throw failedErr;
    const prior = Array.isArray(lastFailed) ? lastFailed[0] : null;
    const idempotencyKey = prior?.ambiguous && prior.idempotency_key
      ? prior.idempotency_key
      : newIdempotencyKey(provider, venueId, dateKey);

    postId = newPostId();
    const { error: insErr } = await supabase
      .from(POSTS_TABLE)
      .insert({
        id: postId,
        venue_id: venueId,
        provider,
        business_date: dateKey,
        status: 'pending',
        idempotency_key: idempotencyKey,
        line_count: journal.lines.length,
        total_debits: money(journal.debitCents),
        posted_by: staff.id,
      });
    if (insErr) {
      postId = null;
      if (insErr.code === '23505') return sendError(res, 409, 'POST_IN_PROGRESS', 'That Day Is Being Posted Now');
      throw insErr;
    }

    let conn;
    try {
      conn = await freshConnection(supabase, impl, row);
    } catch (err) {
      if (err?.code === 'TOKEN_REVOKED' || err?.code === 'TOKEN_UNREADABLE') {
        await markFailed(supabase, postId, `${impl.label} Connection Expired. Connect Again.`, false);
        return sendError(res, 409, 'RECONNECT_REQUIRED', `${impl.label} Connection Expired. Connect Again.`, { retryable: true });
      }
      await markFailed(supabase, postId, err?.message || 'Token Refresh Failed', false);
      return sendError(res, 502, 'PROVIDER_FAILED', err?.message || `${impl.label} Did Not Answer`, { retryable: true });
    }

    const lines = journal.lines.map((line) => ({ ...line, provider_account: map[line.account_key] }));
    let result;
    try {
      result = await impl.postJournal(conn, lines, {
        dateKey,
        venueName: journal.venueName,
        docNumber: `CD-${dateKey.replace(/-/g, '')}`,
        idempotencyKey,
      });
    } catch (err) {
      const message = err?.message || `${impl.label} Did Not Accept The Journal`;
      await markFailed(supabase, postId, message, Boolean(err?.ambiguous));
      try {
        await logAction({ action: 'accounting_post_failed', category: 'export' }, {
          venueId, staffId: staff.id, targetType: POSTS_TABLE, targetId: postId,
          targetName: `${impl.label} ${dateKey}`,
          metadata: { provider, business_date: dateKey, error: message.slice(0, 200) },
          req,
        });
      } catch { /* audit is best effort */ }
      return sendError(res, 502, 'PROVIDER_FAILED', message, { retryable: true, post_id: postId });
    }

    const postedAt = new Date().toISOString();
    const { error: doneErr } = await supabase
      .from(POSTS_TABLE)
      .update({ status: 'posted', provider_ref: result.provider_ref, posted_at: postedAt, error: null })
      .eq('id', postId)
      .eq('status', 'pending');
    if (doneErr) {
      // Posted at the provider but not recorded: say so plainly, keep the row pending (blocks a double post).
      console.warn('[accounting/post] posted but not recorded:', provider, doneErr.code || 'error');
      return sendError(res, 500, 'POSTED_NOT_RECORDED', `Posted To ${impl.label} (Ref ${result.provider_ref}) But Not Recorded Here. Do Not Post Again.`);
    }
    const jackpotDrops = Number(journal.summary?.jackpot_drops ?? journal.promotions?.jackpot_drops_total ?? 0) || 0;
    const promoPayouts = Number(journal.summary?.promo_payouts ?? journal.promotions?.total_promo_payouts ?? 0) || 0;
    try {
      await logAction({ action: 'accounting_post', category: 'export' }, {
        venueId, staffId: staff.id, targetType: POSTS_TABLE, targetId: postId,
        targetName: `${impl.label} ${dateKey}`,
        metadata: {
          provider,
          business_date: dateKey,
          provider_ref: result.provider_ref,
          line_count: journal.lines.length,
          total_debits: money(journal.debitCents),
          jackpot_drops: jackpotDrops,
          promo_payouts: promoPayouts,
        },
        req,
      });
    } catch { /* audit is best effort */ }
    return res.status(200).json({
      success: true,
      data: {
        post_id: postId,
        provider,
        business_date: dateKey,
        status: 'posted',
        provider_ref: result.provider_ref,
        line_count: journal.lines.length,
        total_debits: money(journal.debitCents),
        jackpot_drops: jackpotDrops,
        promo_payouts: promoPayouts,
        posted_at: postedAt,
      },
    });
  } catch (err) {
    if (postId) await markFailed(getAccountingSupabase(), postId, 'Server Error While Posting', true);
    try { reportApiError(err, req); } catch { /* reporting is best effort */ }
    console.warn('[accounting/post] failed:', provider, err?.code || 'error');
    return sendError(res, 500, 'SERVER_ERROR', 'Could Not Post The Journal');
  }
}
