/**
 * Commander Print Queue
 *
 * Server-side receipt enqueueing. Every receipt-producing action (table break,
 * seat change, buy-in, rebuy, add-on, payout, chip race) writes a job here
 * instead of relying on whichever device performed the action to successfully
 * open a popup window.
 *
 * WHY THIS EXISTS
 * ---------------
 * Receipts used to be printed only by window.open() + window.print() on the
 * acting device, guarded by `if (!pw) return;`. When the popup was blocked, or
 * when the action came from a table tablet (which discards the auto_break
 * payload entirely), the seat moves were already committed and the players got
 * relocated with no card at all. There was also no reprint and no audit trail.
 *
 * With the queue: the server records what is owed, the floor print station
 * claims and prints it, and nothing is lost.
 */

/**
 * Enqueue a print job. Never throws: a printing failure must not roll back the
 * tournament action that produced it. Returns the job row or null.
 *
 * @param {any} supabase  service-role client
 * @param {object} job
 * @param {number | string} job.venueId
 * @param {string} [job.tournamentId]
 * @param {string} job.jobType      seat_change | table_break | buyin | rebuy | addon | payout | chip_race | custom
 * @param {Array<any>}  job.receipts     array of card payloads
 * @param {string} [job.title]
 * @param {string} [job.source]     which surface triggered it (td_console, table_tablet, auto_break, ...)
 * @param {number | null} [job.tableNumber]
 * @param {string | number | null} [job.createdBy]  staff id
 * @param {Record<string, any>} [job.meta]       extra payload fields
 */
export async function enqueuePrintJob(supabase, job) {
  try {
    const receipts = Array.isArray(job?.receipts) ? job.receipts : [];
    if (!job?.venueId || !job?.jobType || receipts.length === 0) return null;

    const row = {
      venue_id: Number(job.venueId),
      tournament_id: job.tournamentId || null,
      job_type: job.jobType,
      status: 'queued',
      title: job.title || null,
      payload: { receipts, ...(job.meta || {}) },
      receipt_count: receipts.length,
      source: job.source || null,
      table_number: job.tableNumber != null && Number.isFinite(Number(job.tableNumber)) ? Number(job.tableNumber) : null,
      created_by: job.createdBy || null
    };

    const { data, error } = await supabase
      .from('commander_print_jobs')
      .insert(row)
      .select()
      .maybeSingle();

    if (error) {
      console.error('[printQueue] enqueue failed', {
        job_type: row.job_type, venue_id: row.venue_id,
        code: error.code, message: error.message, details: error.details
      });
      return null;
    }
    return data || null;
  } catch (err) {
    console.warn('[printQueue] enqueue exception:', /** @type {any} */ (err)?.message || err);
    return null;
  }
}

/**
 * Convenience wrapper for the seat-change cards produced by a table break.
 * Accepts the `receipts` array the break endpoints already build.
 * @param {any} supabase
 * @param {Record<string, any>} params
 */
export async function enqueueSeatChangeReceipts(supabase, {
  venueId, tournamentId, receipts, brokenTable, source, createdBy
}) {
  return enqueuePrintJob(supabase, {
    venueId,
    tournamentId,
    jobType: brokenTable ? 'table_break' : 'seat_change',
    receipts,
    title: brokenTable
      ? `Table ${brokenTable} Broken, ${receipts?.length || 0} Seat Change Cards`
      : `${receipts?.length || 0} Seat Change Cards`,
    source: source || 'auto_break',
    tableNumber: brokenTable || null,
    createdBy: createdBy || null,
    meta: { broken_table: brokenTable || null }
  });
}

/**
 * The receipt of an add-on the dealer took at the table, for the room printer
 * (owner, 2026-12-24). One per sale: sent again it answers
 * with the slip already queued, so a retry after a lost answer prints nothing
 * twice and a slip that never got queued is queued then. Null when it could not
 * be queued, which the tablet tells the dealer.
 * @param {any} supabase
 * @param {Record<string, any>} params
 */
export async function enqueueAddonReceipt(supabase, { tournament, entry, chips, amount, paymentMethod, staff, saleId = '' }) {
  try {
    const { data, error } = await supabase.from('commander_print_jobs').select('id, status')
      .eq('venue_id', tournament.venue_id).eq('tournament_id', tournament.id).eq('job_type', 'addon')
      .eq('payload->>entry_id', String(entry.id)).eq('payload->>transaction_id', String(saleId)).limit(1).maybeSingle();
    if (error) console.error('[printQueue] add-on receipt lookup failed:', error.message || error);
    else if (data) return data;
  } catch (err) {
    console.warn('[printQueue] add-on receipt lookup exception:', /** @type {any} */ (err)?.message || err);
  }
  return enqueuePrintJob(supabase, {
    venueId: tournament.venue_id,
    tournamentId: tournament.id,
    jobType: 'addon',
    title: `Add-On, ${entry.player_name || 'Player'}`,
    source: 'table_addon',
    tableNumber: entry.table_number ?? null,
    createdBy: staff?.id || null,
    meta: { entry_id: String(entry.id), transaction_id: String(saleId) },
    receipts: [{
      tournament_name: tournament.name || 'Tournament',
      player_name: entry.player_name || 'Player',
      table_number: entry.table_number ?? '',
      seat_number: entry.seat_number ?? '',
      cost: Number(amount) || 0,
      chips: Number(chips) || 0,
      lines: [{ label: 'Paid With', value: paymentMethod === 'chips' ? 'Chips' : 'Cash' }],
      staff_name: staff?.display_name || '',
      timestamp: new Date().toISOString(),
    }],
  });
}
