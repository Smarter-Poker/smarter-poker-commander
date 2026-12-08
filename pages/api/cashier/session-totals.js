/**
 * Session Cash Totals API
 * GET /api/commander/cashier/session-totals?session_id=X
 * Returns buy-in and cash-out totals for a specific time session (voids excluded)
 * Also supports: ?table_number=N&venue_id=X (all active sessions at table)
 * Auth: guardStaff (supports both Owner JWT and PIN-only floor/cage terminals)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/session-totals');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isTableChipOp(tx) {
  if (!tx) return false;
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return true;
  const notes = String(tx.notes || '');
  return notes.startsWith('[CHIP FILL]') || notes.startsWith('[TABLE CREDIT]');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Cashier Records')) return;

    const { session_id, table_number, venue_id: rawVenueId } = req.query || {};
    if (!session_id && !table_number) {
      return res.status(400).json({ success: false, error: 'Session ID Or Table Number Required' });
    }

    if (session_id) {
      // Verify session exists and belongs to the authenticated staff member's venue
      const { data: session, error: sessErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('id, venue_id')
        .eq('id', session_id)
        .maybeSingle();

      if (sessErr) throw sessErr;
      if (!session) return res.status(404).json({ success: false, error: 'Session Not Found' });
      if (denyCrossVenue(res, staff, session, 'Session')) return;

      const { data: txns, error: txErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('type, amount, created_at, payment_method, voided_at, notes')
        .eq('session_id', session_id)
        .eq('venue_id', session.venue_id)
        .order('created_at', { ascending: true })
        .limit(200);

      if (txErr) throw txErr;

      const transactions = (txns || []).filter(t => !t.voided_at && t.type !== 'void' && !isTableChipOp(t));
      const buyIns = transactions.filter(t => t.type === 'buy_in' || t.type === 'add_on');
      const cashOuts = transactions.filter(t => t.type === 'cash_out');

      return res.status(200).json({
        success: true,
        data: {
          session_id,
          total_bought: buyIns.reduce((s, t) => s + (parseFloat(t.amount) || 0), 0),
          total_cashed: cashOuts.reduce((s, t) => s + (parseFloat(t.amount) || 0), 0),
          buy_in_count: buyIns.length,
          transactions,
        },
      });
    }

    if (table_number) {
      const targetVenueId = rawVenueId || staff.venue_id;
      if (!targetVenueId) {
        return res.status(400).json({ success: false, error: 'Venue ID Required' });
      }
      if (denyCrossVenue(res, staff, { venue_id: targetVenueId }, 'Table Sessions')) return;

      const parsedTable = parseInt(table_number, 10);
      if (!Number.isInteger(parsedTable) || parsedTable <= 0) {
        return res.status(400).json({ success: false, error: 'Valid Table Number Required' });
      }

      const { data: sessions, error: sessionsErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('id, player_name, seat_number, started_at')
        .eq('venue_id', targetVenueId)
        .eq('table_number', parsedTable)
        .eq('status', 'active')
        .limit(100);

      if (sessionsErr) throw sessionsErr;

      if (!sessions || sessions.length === 0) {
        return res.status(200).json({ success: true, data: [] });
      }

      const sessionIds = sessions.map(s => s.id);
      const { data: allTxns, error: allTxnsErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('session_id, type, amount, voided_at, notes')
        .eq('venue_id', targetVenueId)
        .in('session_id', sessionIds)
        .limit(500);

      if (allTxnsErr) throw allTxnsErr;

      const txnMap = {};
      (allTxns || [])
        .filter(t => !t.voided_at && t.type !== 'void' && !isTableChipOp(t))
        .forEach(t => {
          if (!txnMap[t.session_id]) txnMap[t.session_id] = [];
          txnMap[t.session_id].push(t);
        });

      const result = sessions.map(s => {
        const txns = txnMap[s.id] || [];
        const bought = txns
          .filter(t => t.type === 'buy_in' || t.type === 'add_on')
          .reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);
        const cashed = txns
          .filter(t => t.type === 'cash_out')
          .reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);
        return {
          session_id: s.id,
          player_name: s.player_name,
          seat_number: s.seat_number,
          total_bought: bought,
          total_cashed: cashed,
          net: cashed - bought,
          transaction_count: txns.length,
        };
      });

      return res.status(200).json({ success: true, data: result });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Session totals error:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
