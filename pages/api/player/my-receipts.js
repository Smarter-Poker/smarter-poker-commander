import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { cashierReceiptReference } from '../../../src/lib/commander/cashierReceiptDetails';
import { isCashTxPaymentMethod } from '../../../src/lib/commander/paymentMethods';

const TYPES = new Set(['buy_in', 'add_on', 'cash_out', 'membership', 'time_purchase']);
const INTERNAL_CAGE_OPERATION = /^\s*\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\]/i;
const HISTORY_LIMIT = 100;

let database;
function getDatabase() {
  if (!database) {
    database = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co',
      requireServiceRoleKey('player/my-receipts'),
    );
  }
  return database;
}

async function linkedMembership(db, userId, venueId) {
  return db.from('commander_members')
    .select('id')
    .eq('user_id', userId)
    .eq('venue_id', venueId)
    .maybeSingle();
}

function customerReceipt(row) {
  if (!row || !TYPES.has(row.type) || INTERNAL_CAGE_OPERATION.test(row.notes || '')) return null;
  const amount = Number(row.amount);
  if (row.amount == null || !Number.isFinite(amount) || amount < 0 || !row.id || !row.created_at) return null;

  // Match the receipt number printed at the cage. Expose no internal ledger
  // notes, identities, session keys, tender references, or the raw ledger row.
  return {
    reference: cashierReceiptReference(row),
    type: row.type,
    amount,
    payment_method: isCashTxPaymentMethod(row.payment_method) ? row.payment_method : null,
    issued_at: row.created_at,
    voided: Boolean(row.voided_at),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;

  try {
    const user = await guardUser(req, res);
    if (!user?.id) return;
    const venueParam = req.query?.venue_id;
    const venueId = Number(venueParam);
    if (typeof venueParam !== 'string' || !/^\d+$/.test(venueParam) || !Number.isSafeInteger(venueId) || venueId < 1) {
      return res.status(400).json({ success: false, error: 'Select A Poker Room' });
    }

    const db = getDatabase();
    const membership = await linkedMembership(db, user.id, venueId);
    if (membership.error) throw membership.error;
    if (!membership.data?.id) return res.status(404).json({ success: false, error: 'No Linked Club Membership' });

    const result = await db.rpc('commander_member_cashier_history', {
      p_venue: venueId,
      p_member: membership.data.id,
      p_limit: HISTORY_LIMIT,
    });
    if (result.error) throw result.error;

    // A club can relink a membership while history is loading. Recheck the
    // same durable binding before returning customer data.
    const currentMembership = await linkedMembership(db, user.id, venueId);
    if (currentMembership.error) throw currentMembership.error;
    if (currentMembership.data?.id !== membership.data.id) {
      return res.status(404).json({ success: false, error: 'No Linked Club Membership' });
    }

    return res.status(200).json({
      success: true,
      data: { receipts: (result.data || []).map(customerReceipt).filter(Boolean) },
    });
  } catch (error) {
    console.error('[player/my-receipts] receipt history unavailable', error?.code || 'UNKNOWN');
    return res.status(500).json({ success: false, error: 'Could Not Load Your Receipts' });
  }
}
