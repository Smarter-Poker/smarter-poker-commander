/**
 * 2-Scan Table Fill / Credit / Drop-Box Custody Signing & Verification API
 * POST /api/commander/custody/sign-ticket
 *
 * Actions:
 *  - action: 'sign' -> Mints a tamper-evident `CUST1.<payload>.<sig>` QR token + inline SVG
 *    for a table fill, table credit, chip runner slip, or drop-box seal.
 *  - action: 'verify_handoff' -> Verifies a scanned `CUST1.` custody token + runner/dealer/escort
 *    `STAFF-`/`DLR-` badge, checks venue ownership, and records an immutable `custody_scan_handoff`
 *    audit entry in `commander_activity_log`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  signCustodyTicketToken,
  verifyCustodyTicketToken,
  buildReceiptQrSvgDataUrl,
  CUSTODY_TICKET_TYPES,
} from '../../../src/lib/commander/receiptVerification';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('custody/sign-ticket');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'sign').trim().toLowerCase();
    const venueId = staff?.venue_id ?? body.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    // A request that names a room is for that room, whatever it wrote there: 0, an empty
    // string or 'practice' is not this session's venue either. Left out, the session's is used.
    if (body.venue_id != null && denyCrossVenue(res, staff, { venue_id: body.venue_id }, 'Venue')) return;

    if (action === 'sign') {
      const ticketId = String(body.ticket_id || body.fill_id || body.seal_id || '').trim();
      const ticketType = String(body.ticket_type || body.type || '').trim().toLowerCase();
      if (!ticketId) {
        return res.status(400).json({ success: false, error: 'Ticket ID Is Required' });
      }
      if (!CUSTODY_TICKET_TYPES.includes(ticketType)) {
        return res.status(400).json({ success: false, error: 'Valid Custody Ticket Type Is Required' });
      }
      const token = signCustodyTicketToken({
        id: ticketId,
        type: ticketType,
        venueId,
        tableNumber: Number(body.table_number || 0),
        amount: Number(body.amount || 0),
      });
      const qr_data_url = buildReceiptQrSvgDataUrl(token);
      return res.status(200).json({
        success: true,
        data: {
          token,
          qr_data_url,
          ticket_id: ticketId,
          ticket_type: ticketType,
          venue_id: venueId,
        },
      });
    }

    if (action === 'verify_handoff') {
      const rawToken = String(body.token || '').trim();
      const badgeCode = String(body.badge_code || '').trim();
      const stage = String(body.stage || 'handoff').trim().slice(0, 40);
      if (!rawToken) {
        return res.status(400).json({ success: false, error: 'Custody Ticket Token Is Required' });
      }
      if (!badgeCode || !/^(?:(?:STAFF|DLR|EMP)-[A-Za-z0-9-]{2,64}|GUEST-DEALER\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.test(badgeCode)) {
        return res.status(400).json({ success: false, error: 'Valid Staff Or Dealer Badge QR Is Required For Custody Handoff' });
      }

      const verified = verifyCustodyTicketToken(rawToken);
      if (!verified.valid) {
        return res.status(400).json({
          success: false,
          code: verified.reason,
          error: 'Invalid Or Tampered Custody Ticket QR',
        });
      }
      if (String(verified.payload.v) !== String(venueId)) {
        return res.status(403).json({
          success: false,
          code: 'CUSTODY_OTHER_VENUE',
          error: 'Custody Ticket Belongs To A Different Venue',
        });
      }

      const sb = getSupabase();
      const handoffMessage = `2-Scan Custody ${stage}: ${verified.payload.t} #${verified.payload.id} (Table ${verified.payload.tb}) confirmed by ${badgeCode}`;
      const { error: logErr } = await sb
        .from('commander_activity_log')
        .insert({
          venue_id: venueId,
          event_type: 'custody_scan_handoff',
          message: handoffMessage,
          detail: handoffMessage,
          actor_name: staff?.display_name || staff?.name || badgeCode,
          table_number: verified.payload.tb || null,
          metadata: {
            ticket_id: verified.payload.id,
            ticket_type: verified.payload.t,
            amount_cents: verified.payload.a,
            badge_code: badgeCode,
            stage,
            kid: verified.kid,
          },
        });
      if (logErr) {
        console.warn('[custody/sign-ticket] activity log warning:', logErr.message || logErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          verified: true,
          kid: verified.kid,
          ticket: verified.payload,
          badge_code: badgeCode,
          stage,
          logged_at: new Date().toISOString(),
        },
      });
    }

    return res.status(400).json({ success: false, error: 'Unsupported Custody Action' });
  } catch (err) {
    return reportApiError(err, req, res);
  }
}
