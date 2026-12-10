/**
 * Escrow Private Table Reservations API
 * GET  /api/commander/tables/private-booking?venue_id=...
 * POST /api/commander/tables/private-booking
 *   - Default / action: 'create'          -> Create private table reservation with refundable escrow deposit
 *   - action: 'release_deposit'           -> Release held escrow deposit & mark booking completed
 *   - action: 'cancel'                    -> Cancel reservation, mark escrow refunded & free reserved table
 *
 * Persists bookings inside `commander_venue_settings.desk_customization.tc_config.private_table_bookings`
 * and writes an immutable audit trail into `commander_audit_logs`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessPermission } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';

const MAX_STORED_BOOKINGS = 100;
const MAX_DEPOSIT_AMOUNT = 1000000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/private-booking');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure helper validating a private table escrow reservation payload.
 */
export function validatePrivateBooking({ tableNumber, hostName, seatCount, depositAmount, startTime } = {}) {
  const errors = [];

  const parsedTable = Number(tableNumber);
  if (!Number.isInteger(parsedTable) || parsedTable < 1 || parsedTable > 500) {
    errors.push('Table Number Must Be A Whole Number Between 1 And 500');
  }

  const cleanHost = String(hostName || '').replace(/\s+/g, ' ').trim();
  if (cleanHost.length < 2 || cleanHost.length > 80) {
    errors.push('Host Name Must Be Between 2 And 80 Characters');
  }

  const parsedSeats = Number(seatCount);
  if (!Number.isInteger(parsedSeats) || parsedSeats < 2 || parsedSeats > 12) {
    errors.push('Seat Count Must Be Between 2 And 12');
  }

  const parsedDeposit = Number(depositAmount);
  if (!Number.isFinite(parsedDeposit) || parsedDeposit <= 0 || parsedDeposit > MAX_DEPOSIT_AMOUNT) {
    errors.push('Escrow Deposit Amount Must Be Greater Than Zero');
  }

  const rawStart = String(startTime || '').trim();
  const parsedStartMs = rawStart ? Date.parse(rawStart) : NaN;
  if (!rawStart || !Number.isFinite(parsedStartMs)) {
    errors.push('Valid Start Time Is Required');
  }

  if (errors.length > 0) {
    return { valid: false, errors, normalized: null };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      tableNumber: parsedTable,
      hostName: cleanHost,
      seatCount: parsedSeats,
      depositAmount: Math.round((parsedDeposit + Number.EPSILON) * 100) / 100,
      startTime: new Date(parsedStartMs).toISOString(),
    },
  };
}

function extractBookings(deskCustomization) {
  const desk = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
  return Array.isArray(tcConfig.private_table_bookings) ? tcConfig.private_table_bookings : [];
}

function summarizeBookings(bookings) {
  const list = Array.isArray(bookings) ? bookings : [];
  let activeCount = 0;
  let totalEscrowHeld = 0;
  let releasedCount = 0;
  let cancelledCount = 0;

  for (const b of list) {
    if (b?.status === 'reserved') {
      activeCount += 1;
      if (b?.escrow_status === 'held') {
        totalEscrowHeld += Number(b.deposit_amount) || 0;
      }
    } else if (b?.status === 'completed' || b?.escrow_status === 'released') {
      releasedCount += 1;
    } else if (b?.status === 'cancelled') {
      cancelledCount += 1;
    }
  }

  return {
    total_bookings: list.length,
    active_count: activeCount,
    total_escrow_held: Math.round((totalEscrowHeld + Number.EPSILON) * 100) / 100,
    released_count: releasedCount,
    cancelled_count: cancelledCount,
  };
}

async function writePrivateBookingAudit(supabase, { venueId, staff, action, bookingId, metadata }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || staff?.linked_user_id || null;
    if (staff?.id) {
      const { data: staffRow, error: staffErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffErr) {
        console.warn('[PrivateBooking] Staff lookup warning:', staffErr.message || staffErr);
      }
      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      action,
      action_category: 'table',
      target_type: 'private_table_booking',
      target_id: String(bookingId),
      metadata: {
        ...metadata,
        staff_role: staff?.role || 'staff',
      },
    });
    if (auditErr) {
      console.warn('[PrivateBooking] Audit insert warning:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.warn('[PrivateBooking] Audit insert exception:', err?.message || err);
  }
}

// Auth: STAFF (GET via guardStaff, POST via guardWriteStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardWriteStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : (req.body?.venue_id ?? req.query?.venue_id);
    const venueId = rawVenueId || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Private Table Booking')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const [settingsRes, tablesRes, auditRes] = await Promise.all([
        supabase
          .from('commander_venue_settings')
          .select(DESK_VERSION_COLUMNS)
          .eq('venue_id', venueId)
          .maybeSingle(),
        supabase
          .from('commander_tables')
          .select('id, table_number, table_name, max_seats, status')
          .eq('venue_id', venueId)
          .order('table_number', { ascending: true })
          .limit(200),
        supabase
          .from('commander_audit_logs')
          .select('id, action, target_id, metadata, created_at')
          .eq('venue_id', venueId)
          .eq('target_type', 'private_table_booking')
          .order('created_at', { ascending: false })
          .limit(30),
      ]);

      if (settingsRes.error) {
        console.warn('[PrivateBooking] Settings fetch error:', settingsRes.error.message || settingsRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Private Table Bookings' });
      }
      if (tablesRes.error) {
        console.warn('[PrivateBooking] Tables fetch error:', tablesRes.error.message || tablesRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Tables' });
      }
      if (auditRes.error) {
        console.warn('[PrivateBooking] Audit fetch warning:', auditRes.error.message || auditRes.error);
      }

      const bookings = extractBookings(settingsRes.data?.desk_customization);
      const activeBookings = bookings.filter((b) => b?.status === 'reserved');

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          bookings,
          active_bookings: activeBookings,
          summary: summarizeBookings(bookings),
          tables: tablesRes.data || [],
          recent_audit: auditRes.data || [],
        },
      });
    }

    // POST - create | release_deposit | cancel
    // 2026-12-10 route audit (CMD-F): booking a private table (it reserves the
    // table and records a deposit as held), releasing the deposit and
    // cancelling stopped at a staff session. The booking sheet is on the
    // Tables page, a Manage Games page, the rule PATCH /api/tables/[id] uses
    // for the same change of table status.
    if (denyUnlessPermission(res, staff, 'manage_games', 'Private Table Bookings')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'create').trim().toLowerCase();
    const nowIso = new Date().toISOString();

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[PrivateBooking] Settings read error:', settingsErr.message || settingsErr);
      return res.status(500).json({ success: false, error: 'Failed To Read Venue Settings' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};
    const bookings = extractBookings(currentDesk);

    const persistBookings = async (nextBookings) => {
      // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
      // version read (the new value was computed from it; 409 when another save
      // landed in between). The rest of desk_customization is not rewritten.
      const deskSave = await patchDeskKeyIfUnchanged(supabase, {
        venueId: venueId,
        readRow: settingsRow || null,
        path: ['tc_config', 'private_table_bookings'],
        value: nextBookings.slice(0, MAX_STORED_BOOKINGS),
        updatedBy: staff.id || null,
      });
      if (deskSave.conflict) return { conflict: true };
      return deskSave.error || null;
    };

    if (action === 'release_deposit' || action === 'cancel') {
      const bookingId = String(body.booking_id || '').trim();
      if (!bookingId) {
        return res.status(400).json({ success: false, error: 'Booking ID Is Required' });
      }

      const idx = bookings.findIndex((b) => String(b?.id) === bookingId);
      if (idx === -1) {
        return res.status(404).json({ success: false, error: 'Private Table Booking Not Found' });
      }

      const target = bookings[idx];
      if (target.status !== 'reserved') {
        return res.status(409).json({ success: false, error: 'Booking Is No Longer Active' });
      }

      const isRelease = action === 'release_deposit';
      const updatedBooking = {
        ...target,
        status: isRelease ? 'completed' : 'cancelled',
        escrow_status: isRelease ? 'released' : 'refunded',
        updated_at: nowIso,
        ...(isRelease
          ? { released_at: nowIso, released_by_staff_id: staff.id || null }
          : {
              cancelled_at: nowIso,
              cancelled_by_staff_id: staff.id || null,
              cancel_reason: String(body.cancel_reason || '').trim().slice(0, 160) || null,
            }),
      };

      const nextBookings = bookings.map((b, i) => (i === idx ? updatedBooking : b));
      const saveErr = await persistBookings(nextBookings);
      if (saveErr && saveErr.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      if (saveErr) {
        console.warn('[PrivateBooking] Update persist error:', saveErr.message || saveErr);
        return res.status(500).json({ success: false, error: 'Failed To Update Private Table Booking' });
      }

      // Free table back to available if currently reserved
      if (target.table_number != null) {
        const { error: tblErr } = await supabase
          .from('commander_tables')
          .update({ status: 'available' })
          .eq('venue_id', venueId)
          .eq('table_number', target.table_number)
          .eq('status', 'reserved');
        if (tblErr) {
          console.warn('[PrivateBooking] Table release warning:', tblErr.message || tblErr);
        }
      }

      await writePrivateBookingAudit(supabase, {
        venueId,
        staff,
        action: isRelease ? 'private_booking_deposit_released' : 'private_booking_cancelled',
        bookingId,
        metadata: {
          table_number: updatedBooking.table_number,
          deposit_amount: updatedBooking.deposit_amount,
          escrow_id: updatedBooking.escrow_id || null,
          escrow_status: updatedBooking.escrow_status,
        },
      });

      return res.status(200).json({
        success: true,
        data: {
          booking: updatedBooking,
          bookings: nextBookings,
          summary: summarizeBookings(nextBookings),
        },
      });
    }

    if (action !== 'create') {
      return res.status(400).json({ success: false, error: 'Unsupported Booking Action' });
    }

    // Create private table reservation with refundable escrow deposit
    const validation = validatePrivateBooking({
      tableNumber: body.tableNumber ?? body.table_number,
      hostName: body.hostName ?? body.host_name,
      seatCount: body.seatCount ?? body.seat_count,
      depositAmount: body.depositAmount ?? body.deposit_amount,
      startTime: body.startTime ?? body.start_time,
    });

    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        error: validation.errors[0] || 'Invalid Private Table Booking',
        errors: validation.errors,
      });
    }

    const { tableNumber, hostName, seatCount, depositAmount, startTime } = validation.normalized;

    // Prevent duplicate active reservation on the same table
    const conflict = bookings.find(
      (b) => b?.status === 'reserved' && Number(b?.table_number) === tableNumber
    );
    if (conflict) {
      return res.status(409).json({
        success: false,
        error: `Table ${tableNumber} Already Has An Active Private Booking`,
      });
    }

    // Validate optional escrow_id against commander_escrow_transactions
    const escrowId = body.escrow_id ? String(body.escrow_id).trim() : null;
    if (escrowId) {
      const { data: escrowRow, error: escrowErr } = await supabase
        .from('commander_escrow_transactions')
        .select('id, venue_id, amount, status')
        .eq('id', escrowId)
        .maybeSingle();

      if (escrowErr) {
        console.warn('[PrivateBooking] Escrow lookup error:', escrowErr.message || escrowErr);
        return res.status(500).json({ success: false, error: 'Failed To Verify Escrow Reference' });
      }
      if (!escrowRow) {
        return res.status(404).json({ success: false, error: 'Escrow Transaction Not Found' });
      }
      if (escrowRow.venue_id != null && denyCrossVenue(res, staff, escrowRow, 'Escrow Transaction')) {
        return;
      }
    }

    // Match table row if present
    const { data: tableRow, error: tableLookupErr } = await supabase
      .from('commander_tables')
      .select('id, table_number, table_name, status')
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber)
      .maybeSingle();

    if (tableLookupErr) {
      console.warn('[PrivateBooking] Table lookup warning:', tableLookupErr.message || tableLookupErr);
    }

    const bookingId = `pvt-${crypto.randomBytes(6).toString('hex')}`;
    const booking = {
      id: bookingId,
      venue_id: venueId,
      table_id: tableRow?.id || null,
      table_number: tableNumber,
      table_name: tableRow?.table_name || `Table ${tableNumber}`,
      host_name: hostName,
      seat_count: seatCount,
      deposit_amount: depositAmount,
      escrow_id: escrowId,
      escrow_status: 'held',
      status: 'reserved',
      game_type: String(body.game_type || 'NLH').trim().toUpperCase().slice(0, 20),
      stakes: String(body.stakes || '$5/$10').trim().slice(0, 30),
      start_time: startTime,
      notes: String(body.notes || '').trim().slice(0, 240),
      created_at: nowIso,
      updated_at: nowIso,
      created_by_staff_id: staff.id || null,
    };

    const nextBookings = [booking, ...bookings];
    const saveErr = await persistBookings(nextBookings);
    if (saveErr && saveErr.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    if (saveErr) {
      console.warn('[PrivateBooking] Create persist error:', saveErr.message || saveErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Private Table Booking' });
    }

    // Mark matching available table as reserved
    if (tableRow?.id && tableRow.status === 'available') {
      const { error: markErr } = await supabase
        .from('commander_tables')
        .update({ status: 'reserved' })
        .eq('id', tableRow.id)
        .eq('venue_id', venueId);
      if (markErr) {
        console.warn('[PrivateBooking] Reserve table status warning:', markErr.message || markErr);
      }
    }

    await writePrivateBookingAudit(supabase, {
      venueId,
      staff,
      action: 'private_booking_created',
      bookingId,
      metadata: {
        table_number: tableNumber,
        seat_count: seatCount,
        deposit_amount: depositAmount,
        escrow_id: escrowId,
        start_time: startTime,
      },
    });

    return res.status(201).json({
      success: true,
      data: {
        booking,
        bookings: nextBookings,
        summary: summarizeBookings(nextBookings),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[pages/api/tables/private-booking.js]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
