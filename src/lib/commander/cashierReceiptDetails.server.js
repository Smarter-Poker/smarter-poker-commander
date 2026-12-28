// @ts-check
// Enrollment records tender/change in a best-effort audit event associated with
// the original ledger transaction. Stay within the authorized venue and return
// only these two fields. Cash-game sales do not persist either amount.
export async function readCashierTenderDetails(db, venueId, transactions) {
  const memberships = new Map(transactions
    .filter((tx) => tx?.type === 'membership' && tx.id)
    .map((tx) => [tx.id, tx]));
  const ids = [...memberships.keys()];
  const details = new Map();
  const ambiguous = new Set();
  const batchSize = 100;

  for (let offset = 0; offset < ids.length; offset += batchSize) {
    try {
      const { data, error } = await db.from('commander_audit_logs')
        .select('target_id, metadata')
        .eq('venue_id', venueId)
        .eq('action', 'cashier_membership')
        .eq('target_type', 'commander_cash_transactions')
        .contains('metadata', { enrollment: true })
        .in('target_id', ids.slice(offset, offset + batchSize));
      if (error) throw error;
      for (const row of data || []) {
        const tx = memberships.get(row.target_id);
        const meta = row.metadata;
        if (!tx || meta?.enrollment !== true ||
            typeof meta.amount !== 'number' || meta.amount !== Number(tx.amount) ||
            meta.method !== tx.payment_method ||
            typeof meta.amountCollected !== 'number' || !Number.isFinite(meta.amountCollected) || meta.amountCollected < meta.amount ||
            typeof meta.changeDue !== 'number' || !Number.isFinite(meta.changeDue) || meta.changeDue < 0) continue;
        const recorded = details.get(tx.id);
        if (recorded && (recorded.amount_collected !== meta.amountCollected || recorded.change_due !== meta.changeDue)) {
          ambiguous.add(tx.id);
        }
        details.set(tx.id, { amount_collected: meta.amountCollected, change_due: meta.changeDue });
      }
    } catch (error) {
      console.warn('[cashier receipt] enrollment tender lookup failed:', error?.message || error);
    }
  }
  for (const id of ambiguous) details.delete(id);
  return details;
}

// The immediately preceding completed rotation owns this table-credit snapshot.
// Exclude current assignments and ambiguous overlapping history from attribution.
export async function readPreviousCreditDealer(db, venueId, tableNumber, now = new Date()) {
  const { data, error } = await db.from('commander_dealer_rotations')
    .select('id, dealer_id, dealer_name, started_at, ended_at')
    .eq('venue_id', venueId)
    .eq('table_number', tableNumber)
    .lte('ended_at', now.toISOString())
    .order('ended_at', { ascending: false })
    .order('started_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  const previous = data?.[0];
  const displayName = previous?.dealer_name?.trim();
  const startedAt = Date.parse(previous?.started_at);
  const endedAt = Date.parse(previous?.ended_at);
  if (!previous?.id || !previous.dealer_id || !displayName || !(startedAt <= endedAt)) return null;
  const { data: conflicts, error: conflictError } = await db.from('commander_dealer_rotations')
    .select('id')
    .eq('venue_id', venueId)
    .eq('table_number', tableNumber)
    .neq('dealer_id', previous.dealer_id)
    .gt('ended_at', previous.started_at)
    .lte('ended_at', now.toISOString())
    .limit(1);
  if (conflictError) throw conflictError;
  if (conflicts?.length) return null;
  return { rotation_id: previous.id, dealer_id: previous.dealer_id, dealer_name: displayName };
}

export async function readCashierStaffAttribution(db, tx, verifiedActor) {
  const knownNames = new Map();
  if (verifiedActor?.id && verifiedActor.display_name) {
    knownNames.set(String(verifiedActor.id), verifiedActor.display_name);
  }
  const employee = tx?.processed_by;
  const approver = tx?.voided_at ? tx.voided_by : employee;
  const ids = [...new Set([employee, approver].filter(Boolean).map(String))]
    .filter(id => !knownNames.has(id));
  if (ids.length > 0) {
    try {
      const { data, error } = await db.from('commander_staff').select('id, display_name')
        .eq('venue_id', tx.venue_id).in('id', ids);
      if (error) throw error;
      for (const row of data || []) {
        if (row.display_name) knownNames.set(String(row.id), row.display_name);
      }
    } catch (error) {
      console.warn('[cashier receipt] staff attribution lookup failed:', error?.message || error);
    }
  }
  const name = id => id ? knownNames.get(String(id)) || `Staff ID ${id}` : '';
  return {
    staff_name: name(employee),
    authorized_by: name(approver),
    previous_dealer_name: tx?.receipt_previous_dealer?.dealer_name || null,
  };
}

export async function readCashierVoidReference(db, tx) {
  if (!tx?.voided_at || !tx.id || !tx.venue_id) return null;
  const { data, error } = await db.from('commander_cash_transactions').select('id')
    .eq('venue_id', tx.venue_id)
    .eq('type', 'void')
    .eq('idempotency_key', `cashier:${tx.venue_id}:void_audit_${tx.id}`)
    .maybeSingle();
  if (error) throw error;
  return data?.id || null;
}
