/**
 * Cash Transaction Receipt API
 * GET /api/commander/cashier/receipt?transaction_id=X
 * Returns type-aware receipt data for thermal printer (80mm)
 * Also supports: ?session_id=X (full session summary receipt)
 * Auth: guardStaff (supports both Owner JWT and PIN-only floor/cage terminals)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readCashierStaffAttribution, readCashierTenderDetails, readCashierVoidReference } from '../../../src/lib/commander/cashierReceiptDetails.server';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/receipt');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function resolveTxType(tx) {
  if (!tx) return 'buy_in';
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return tx.type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  return tx.type || 'buy_in';
}

const RECEIPT_LABELS = {
  buy_in: { upper: 'BUY-IN', title: 'Buy-In' },
  add_on: { upper: 'ADD-ON', title: 'Add-On' },
  cash_out: { upper: 'CASH-OUT', title: 'Cash-Out' },
  time_purchase: { upper: 'TIME PURCHASE', title: 'Time Purchase' },
  membership: { upper: 'MEMBERSHIP', title: 'Membership' },
  chip_fill: { upper: 'CHIP FILL', title: 'Chip Fill' },
  table_credit: { upper: 'TABLE CREDIT', title: 'Table Credit' },
  void: { upper: 'VOID / REFUND', title: 'Void / Refund' },
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Cashier Receipts')) return;

    const { transaction_id, session_id } = req.query || {};

    if (transaction_id) {
      const { data: tx, error: txErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('id, venue_id, type, player_name, table_number, seat_number, amount, payment_method, notes, voided_at, voided_by, void_reason, created_at, processed_by, idempotency_key, receipt_previous_dealer')
        .eq('id', transaction_id)
        .maybeSingle();

      if (txErr) throw txErr;
      if (!tx) return res.status(404).json({ success: false, error: 'Transaction Not Found' });

      if (denyCrossVenue(res, staff, tx, 'Transaction')) return;

      let venueName = 'Poker Room';
      const { data: venue, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('name')
        .eq('id', tx.venue_id)
        .maybeSingle();
      if (venueErr) console.error('[cashier/receipt] venue lookup failed:', venueErr.message || venueErr);
      if (venue?.name) venueName = venue.name;

      const effectiveType = resolveTxType(tx);
      const tender = effectiveType === 'membership'
        ? (await readCashierTenderDetails(getSupabase(), tx.venue_id, [tx])).get(tx.id)
        : undefined;
      // Void audit rows are linked by their server-defined room-scoped ledger key.
      const reversalPrefix = `cashier:${tx.venue_id}:void_audit_`;
      const originalId = effectiveType === 'void' && tx.idempotency_key?.startsWith(reversalPrefix)
        ? tx.idempotency_key.slice(reversalPrefix.length) : '';
      let original = null;
      if (originalId) {
        const { data, error } = await getSupabase().from('commander_cash_transactions')
          .select('id, venue_id, processed_by, voided_at, voided_by, void_reason')
          .eq('venue_id', tx.venue_id).eq('id', originalId).maybeSingle();
        if (error) throw error;
        original = data;
      }
      const attribution = await readCashierStaffAttribution(getSupabase(), original || tx);
      const reversalReference = tx.voided_at ? await readCashierVoidReference(getSupabase(), tx) : null;
      const labelInfo = RECEIPT_LABELS[effectiveType] || { upper: 'TRANSACTION', title: 'Transaction' };

      return res.status(200).json({
        success: true,
        data: {
          type: 'single',
          venue_name: venueName,
          transaction: {
            id: tx.id,
            type: effectiveType,
            type_label: tx.voided_at ? `${labelInfo.upper} (VOIDED)` : labelInfo.upper,
            player_name: tx.player_name,
            table_number: tx.table_number,
            seat_number: tx.seat_number,
            amount: parseFloat(tx.amount) || 0,
            payment_method: tx.payment_method || 'cash',
            ...tender,
            ...attribution,
            ...(original ? { original_transaction_id: original.id } : {}),
            ...(reversalReference ? { void_transaction_id: reversalReference } : {}),
            notes: tx.notes || null,
            voided_at: tx.voided_at || null,
            void_reason: original?.void_reason || tx.void_reason || null,
            timestamp: tx.created_at,
          },
        },
      });
    }

    if (session_id) {
      const { data: session, error: sessErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('id, venue_id, player_name, table_number, seat_number, started_at, ended_at')
        .eq('id', session_id)
        .maybeSingle();

      if (sessErr) throw sessErr;
      if (!session) return res.status(404).json({ success: false, error: 'Session Not Found' });

      if (denyCrossVenue(res, staff, session, 'Session')) return;

      const { data: txns, error: txnsErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('id, type, amount, payment_method, notes, created_at, voided_at')
        .eq('session_id', session_id)
        .eq('venue_id', session.venue_id)
        .order('created_at', { ascending: true });

      if (txnsErr) throw txnsErr;

      let venueName = 'Poker Room';
      const { data: venue, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('name')
        .eq('id', session.venue_id)
        .maybeSingle();
      if (venueErr) console.error('[cashier/receipt] session venue lookup failed:', venueErr.message || venueErr);
      if (venue?.name) venueName = venue.name;

      const transactions = (txns || [])
        .map(t => ({ ...t, type: resolveTxType(t) }))
        .filter(t => !t.voided_at && t.type !== 'void');

      const totalBought = transactions
        .filter(t => t.type === 'buy_in' || t.type === 'add_on')
        .reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
      const totalCashed = transactions
        .filter(t => t.type === 'cash_out')
        .reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
      const timeCharge = transactions
        .filter(t => t.type === 'time_purchase')
        .reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);

      const duration = session.ended_at
        ? Math.round((new Date(session.ended_at) - new Date(session.started_at)) / 60000)
        : Math.round((Date.now() - new Date(session.started_at)) / 60000);

      return res.status(200).json({
        success: true,
        data: {
          type: 'session_summary',
          venue_name: venueName,
          player_name: session.player_name,
          table_number: session.table_number,
          seat_number: session.seat_number,
          session_start: session.started_at,
          session_end: session.ended_at || new Date().toISOString(),
          duration_minutes: duration,
          total_bought: totalBought,
          total_cashed: totalCashed,
          net_result: totalCashed - totalBought,
          time_charge: timeCharge,
          transactions: transactions.map(t => ({
            type: t.type,
            type_label: (RECEIPT_LABELS[t.type] || { title: 'Transaction' }).title,
            amount: parseFloat(t.amount) || 0,
            payment_method: t.payment_method || 'cash',
            time: t.created_at,
          })),
        },
      });
    }

    return res.status(400).json({ success: false, error: 'Transaction ID Or Session ID Required' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Receipt error:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
