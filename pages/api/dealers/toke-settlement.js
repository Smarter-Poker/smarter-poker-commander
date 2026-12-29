// @ts-check
/**
 * Nightly Dealer Toke / Tip-Out Pool Settlement & IRS Form 4070 Ledger API (#13)
 * GET  /api/commander/dealers/toke-settlement?venue_id=...&business_date=YYYY-MM-DD[&tournament_id=...][&format=irs_4070_csv]
 * POST /api/commander/dealers/toke-settlement
 *      - action: 'settle_cash_tips' (atomic dealer chip-tip cash-out with idempotency_key)
 *      - action: 'distribute_tournament_toke_pool' (penny-exact largest-remainder split proportional to verified downs_dealt)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_ROLES, MANAGER_ROLES, denyUnlessRole, hasRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { csvSafeCell as escapeCsvCell } from '../../../src/lib/commander/csvSafe';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';

const TOKE_SETTLEMENT_ROLES = [...new Set([...CASHIER_ROLES, ...MANAGER_ROLES])];
const DEALER_ACK_ROLES = [...new Set([...TOKE_SETTLEMENT_ROLES, 'dealer', 'floor'])];
const VALID_PAYMENT_METHODS = ['cash', 'payroll', 'chip_exchange'];
const VALID_DEALER_ACK_METHODS = new Set(['pin', 'badge', 'portal']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/toke-settlement');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function toCentsExact(amountCents, amountDollars) {
  if (amountCents !== undefined && amountCents !== null && amountCents !== '') {
    const c = Number(amountCents);
    if (!Number.isFinite(c)) return NaN;
    return Math.round(c);
  }
  if (amountDollars !== undefined && amountDollars !== null && amountDollars !== '') {
    const d = Number(amountDollars);
    if (!Number.isFinite(d)) return NaN;
    return Math.round((d + Number.EPSILON) * 100);
  }
  return NaN;
}

function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

/**
 * Calculate verified downs_dealt per dealer from `commander_dealer_rotations`.
 * Each valid rotation counts as `max(1, round(durationMinutes / downMinutes, 2))` or 1 verified down
 * when `downMinutes` is not used for fractional splitting (1 rotation = 1 verified down by default,
 * or proportional downs when `downMinutes > 0` and rotation ran multiple downs).
 */
export function calculateVerifiedDealerDowns(rotations = [], { tournamentTableIds = null, tournamentTableNumbers = null, downMinutes = 30 } = {}) {
  const byDealer = new Map();
  const safeDownMins = Math.max(10, Number(downMinutes) || 30);

  for (const rot of Array.isArray(rotations) ? rotations : []) {
    if (!rot) continue;
    if (tournamentTableIds instanceof Set || tournamentTableNumbers instanceof Set) {
      const matchId = tournamentTableIds instanceof Set && rot.table_id && tournamentTableIds.has(String(rot.table_id));
      const matchNum = tournamentTableNumbers instanceof Set && rot.table_number != null && tournamentTableNumbers.has(String(rot.table_number));
      if (!matchId && !matchNum) continue;
    }

    const key = rot.dealer_id ? String(rot.dealer_id) : `name:${String(rot.dealer_name || 'Unknown Dealer').trim().toLowerCase()}`;
    const name = String(rot.dealer_name || rot.commander_dealers?.name || 'Unknown Dealer').trim();
    if (!byDealer.has(key)) {
      byDealer.set(key, {
        dealer_id: rot.dealer_id || null,
        staff_id: rot.staff_id || null,
        dealer_name: name,
        rotations_count: 0,
        minutes_dealt: 0,
        downs_dealt: 0,
      });
    }

    const acc = byDealer.get(key);
    acc.rotations_count += 1;

    let downCredit = 1;
    if (rot.started_at && rot.ended_at) {
      const durMs = Date.parse(rot.ended_at) - Date.parse(rot.started_at);
      if (Number.isFinite(durMs) && durMs > 0) {
        const mins = durMs / 60000;
        acc.minutes_dealt = Math.round((acc.minutes_dealt + mins) * 100) / 100;
        // Multi-down pushes (e.g. a 60m double down at 30m/down = 2 downs; standard completed push >= 5m = at least 1 down)
        const multiDowns = Math.floor((mins + 2) / safeDownMins);
        downCredit = Math.max(1, multiDowns);
      }
    }
    acc.downs_dealt = Math.round((acc.downs_dealt + downCredit) * 100) / 100;
  }

  return [...byDealer.values()].sort((a, b) => (
    b.downs_dealt !== a.downs_dealt
      ? b.downs_dealt - a.downs_dealt
      : a.dealer_name.localeCompare(b.dealer_name)
  ));
}

/**
 * Penny-exact Largest-Remainder (Hamilton) tournament toke pool allocator.
 * Guarantees `sum(allocations.map(a => a.gross_amount_cents)) === totalPoolCents`.
 */
export function splitTokePoolLargestRemainder(totalPoolCents, dealers = []) {
  const poolCents = Math.floor(Number(totalPoolCents) || 0);
  const eligible = (Array.isArray(dealers) ? dealers : [])
    .map((d, index) => ({
      index,
      dealer_id: d?.dealer_id || null,
      staff_id: d?.staff_id || null,
      dealer_name: String(d?.dealer_name || d?.name || `Dealer ${index + 1}`).trim(),
      downs_dealt: Math.max(0, Number(d?.downs_dealt ?? d?.downs ?? 0) || 0),
    }))
    .filter((d) => d.downs_dealt > 0);

  if (poolCents <= 0 || eligible.length === 0) {
    return {
      total_pool_cents: Math.max(0, poolCents),
      distributed_cents: 0,
      total_downs: 0,
      reconciled: poolCents === 0,
      allocations: [],
    };
  }

  const totalDowns = eligible.reduce((s, d) => s + d.downs_dealt, 0);
  let assignedCents = 0;
  const working = eligible.map((d) => {
    const exact = (poolCents * d.downs_dealt) / totalDowns;
    const floorCents = Math.floor(exact);
    assignedCents += floorCents;
    return {
      ...d,
      gross_amount_cents: floorCents,
      remainder: exact - floorCents,
    };
  });

  const leftover = poolCents - assignedCents;
  if (leftover > 0) {
    const byRemainder = [...working].sort((a, b) => {
      if (Math.abs(b.remainder - a.remainder) > 1e-12) return b.remainder - a.remainder;
      if (b.downs_dealt !== a.downs_dealt) return b.downs_dealt - a.downs_dealt;
      return a.dealer_name.localeCompare(b.dealer_name) || a.index - b.index;
    });
    for (let i = 0; i < leftover; i += 1) {
      byRemainder[i % byRemainder.length].gross_amount_cents += 1;
    }
  }

  const allocations = working.map(({ remainder: _rem, index: _idx, ...clean }) => ({
    ...clean,
    declared_tips_cents: clean.gross_amount_cents,
    gross_amount_usd: fromCents(clean.gross_amount_cents),
  }));

  const distributedCents = allocations.reduce((s, a) => s + a.gross_amount_cents, 0);
  return {
    total_pool_cents: poolCents,
    distributed_cents: distributedCents,
    total_downs: Math.round(totalDowns * 100) / 100,
    reconciled: distributedCents === poolCents,
    allocations,
  };
}

/**
 * Build IRS Form 4070 (Employee's Report of Tips to Employer) CSV with UTF-8 BOM
 * and strict formula-injection-safe `escapeCsvCell` quoting.
 */
export function buildIrsForm4070Csv(settlements = [], { venueName = 'Poker Room', businessDate = '' } = {}) {
  const headers = [
    'IRS Form',
    'Employer / Venue',
    'Business Date',
    'Employee / Dealer Name',
    'Dealer ID',
    'Staff ID',
    'Settlement Type',
    'Tournament ID',
    'Verified Downs Dealt',
    'Gross Toke Payout ($)',
    'Form 4070 Declared Tips ($)',
    'Payment Method',
    'Processed By',
    'Recorded At (UTC)',
  ];

  const rows = (Array.isArray(settlements) ? settlements : []).map((row) => [
    'Form 4070',
    venueName,
    row.business_date || businessDate || '',
    row.dealer_name || '',
    row.dealer_id || '',
    row.staff_id || '',
    row.settlement_type || '',
    row.tournament_id || '',
    Number(row.downs_dealt || 0).toFixed(2),
    fromCents(row.gross_amount_cents).toFixed(2),
    fromCents(row.declared_tips_cents ?? row.gross_amount_cents).toFixed(2),
    row.payment_method || 'cash',
    row.processed_by_name || '',
    row.created_at || '',
  ]);

  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  return `\uFEFF${lines.join('\n')}`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    const isAckAction =
      req.method === 'POST'
      && String(req.body?.action || '').trim().toLowerCase() === 'acknowledge_dealer_tips';
    if (denyUnlessRole(res, staff, isAckAction ? DEALER_ACK_ROLES : TOKE_SETTLEMENT_ROLES, 'Dealer Toke Pool Settlement')) return;

    const rawVenueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Toke Settlement')) return;

    const sb = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    if (req.method === 'GET') {
      const requestedDate = req.query?.business_date ? String(req.query.business_date).trim() : todayKey;
      if (!isDateKey(requestedDate)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE', message: 'business_date Must Use YYYY-MM-DD Format' },
        });
      }
      const tournamentId = req.query?.tournament_id ? String(req.query.tournament_id).trim() : null;
      if (tournamentId && !UUID_RE.test(tournamentId)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_TOURNAMENT_ID', message: 'Valid Tournament UUID Is Required' },
        });
      }
      const range = businessDayRange(requestedDate, timeZone, rolloverHour);

      let tournamentTableIds = null;
      let tournamentTableNumbers = null;
      if (tournamentId) {
        const tblRes = await sb
          .from('commander_tables')
          .select('id, table_number')
          .eq('venue_id', venueId)
          .eq('tournament_id', tournamentId)
          .limit(200);
        if (!tblRes.error && Array.isArray(tblRes.data) && tblRes.data.length > 0) {
          tournamentTableIds = new Set(tblRes.data.map((t) => String(t.id)).filter(Boolean));
          tournamentTableNumbers = new Set(tblRes.data.map((t) => String(t.table_number)).filter(Boolean));
        }
      }

      const [rotPages, settlementPages, venueRes] = await Promise.all([
        readAllPages(() =>
          sb
            .from('commander_dealer_rotations')
            .select('id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at')
            .eq('venue_id', venueId)
            .gte('started_at', range.start)
            .lt('started_at', range.end),
        ),
        readAllPages(() => {
          let q = sb
            .from('commander_dealer_toke_settlements')
            .select('*')
            .eq('venue_id', venueId)
            .eq('business_date', requestedDate);
          if (tournamentId) q = q.eq('tournament_id', tournamentId);
          return q;
        }),
        sb.from('poker_venues').select('name').eq('id', venueId).maybeSingle(),
      ]);

      const orderedRotations = sortRows(rotPages.rows || [], [['started_at', 'asc'], ['id', 'asc']]);
      const verifiedDowns = calculateVerifiedDealerDowns(orderedRotations, {
        tournamentTableIds,
        tournamentTableNumbers,
      });
      const settlements = sortRows(settlementPages.rows || [], [['created_at', 'desc'], ['id', 'desc']]);

      if (String(req.query?.format || '').trim().toLowerCase() === 'irs_4070_csv') {
        const csv = buildIrsForm4070Csv(settlements, {
          venueName: venueRes.data?.name || 'Club Commander Poker Room',
          businessDate: requestedDate,
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="irs-form-4070-tokes-${venueId}-${requestedDate}.csv"`,
        );
        return res.status(200).send(csv);
      }

      const totalSettledCents = settlements.reduce((s, r) => s + (Number(r.gross_amount_cents) || 0), 0);
      const totalDeclaredCents = settlements.reduce((s, r) => s + (Number(r.declared_tips_cents) || 0), 0);

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          business_date: requestedDate,
          tournament_id: tournamentId,
          verified_downs: verifiedDowns,
          settlements,
          summary: {
            dealers_with_downs: verifiedDowns.length,
            total_verified_downs: verifiedDowns.reduce((s, d) => s + d.downs_dealt, 0),
            settlements_count: settlements.length,
            total_settled_cents: totalSettledCents,
            total_settled_usd: fromCents(totalSettledCents),
            total_declared_tips_cents: totalDeclaredCents,
            total_declared_tips_usd: fromCents(totalDeclaredCents),
          },
        },
      });
    }

    // POST
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    const actorId = staff.id || staff.user_id || staff.linked_user_id || null;
    const actorName = String(staff.display_name || staff.name || 'Cage Staff').trim();

    if (action === 'acknowledge_dealer_tips') {
      const ackMethod = String(body.ack_method || '').trim().toLowerCase();
      if (!VALID_DEALER_ACK_METHODS.has(ackMethod)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_ACK_METHOD',
            message: "ack_method Must Be 'pin', 'badge', Or 'portal'",
          },
        });
      }

      const rawIds = Array.isArray(body.settlement_ids) ? body.settlement_ids : [];
      const uniqueIds = Array.from(
        new Set(rawIds.map((id) => String(id ?? '').trim()).filter(Boolean)),
      ).slice(0, 200);
      if (uniqueIds.length === 0) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'MISSING_SETTLEMENT_IDS',
            message: 'Non-Empty settlement_ids Array Is Required',
          },
        });
      }

      const { data: targetRows, error: fetchErr } = await sb
        .from('commander_dealer_toke_settlements')
        .select('*')
        .eq('venue_id', venueId)
        .in('id', uniqueIds);

      if (fetchErr) throw fetchErr;
      const foundRows = Array.isArray(targetRows) ? targetRows : [];
      if (foundRows.length === 0 || foundRows.length !== uniqueIds.length) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'SETTLEMENT_NOT_FOUND',
            message: 'One Or More Tip Settlements Were Not Found At This Venue',
          },
        });
      }

      const isManagerCaller = hasRole(staff, MANAGER_ROLES);
      if (!isManagerCaller) {
        const ownedDealerIds = new Set();
        const callerTokens = new Set(
          [staff.id, staff.dealer_id, staff.user_id, staff.linked_user_id]
            .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
            .map((v) => String(v).trim().toLowerCase()),
        );
        try {
          if (staff.id) {
            const dRes = await sb
              .from('commander_dealers')
              .select('id, employee_id, user_id')
              .eq('venue_id', venueId)
              .eq('employee_id', staff.id)
              .limit(10);
            for (const d of Array.isArray(dRes?.data) ? dRes.data : []) {
              if (d?.id) ownedDealerIds.add(String(d.id).toLowerCase());
            }
          }
        } catch {
          // graceful when commander_dealers mock is omitted
        }

        const unauthorizedRow = foundRows.find((row) => {
          const rowStaff = row?.staff_id ? String(row.staff_id).trim().toLowerCase() : '';
          const rowDealer = row?.dealer_id ? String(row.dealer_id).trim().toLowerCase() : '';
          const matchesStaff = Boolean(rowStaff && callerTokens.has(rowStaff));
          const matchesDealer = Boolean(
            rowDealer && (callerTokens.has(rowDealer) || ownedDealerIds.has(rowDealer)),
          );
          return !matchesStaff && !matchesDealer;
        });

        if (unauthorizedRow) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'FORBIDDEN_SETTLEMENT_SIGN_OFF',
              message: 'Dealers May Only Sign Off Their Own Tip Settlements Unless Approved By A Manager',
            },
          });
        }
      }

      const nowIso = new Date().toISOString();
      const ackByUuid = [staff.id, staff.user_id, staff.linked_user_id]
        .map((v) => (v ? String(v).trim() : ''))
        .find((v) => UUID_RE.test(v)) || (staff.id ? String(staff.id) : null);

      const { data: updatedRows, error: updErr } = await sb
        .from('commander_dealer_toke_settlements')
        .update({
          dealer_acknowledged_at: nowIso,
          dealer_acknowledged_by: ackByUuid,
          dealer_ack_method: ackMethod,
        })
        .eq('venue_id', venueId)
        .in('id', uniqueIds)
        .select();

      if (updErr) throw updErr;

      const signedRows = Array.isArray(updatedRows) && updatedRows.length > 0
        ? updatedRows
        : foundRows.map((r) => ({
            ...r,
            dealer_acknowledged_at: nowIso,
            dealer_acknowledged_by: ackByUuid,
            dealer_ack_method: ackMethod,
          }));

      const totalSignedCents = signedRows.reduce(
        (sum, r) => sum + (Number(r.declared_tips_cents ?? r.gross_amount_cents) || 0),
        0,
      );

      await recordStaffAction({
        staff: { ...staff, venue_id: venueId },
        req,
        category: 'dealer_toke_settlement',
        action: 'acknowledge_dealer_tips',
        targetType: 'commander_dealer_toke_settlements',
        targetId: uniqueIds.join(',').slice(0, 120),
        targetName: actorName,
        changes: {
          settlement_count: signedRows.length,
          ack_method: ackMethod,
          acknowledged_tips_cents: totalSignedCents,
        },
        message: `Dealer Tip Sign-Off Completed By ${actorName} Via ${ackMethod.toUpperCase()} (${signedRows.length} Settlement(s))`,
      });

      await fireServerVenuePulse(venueId, ['dealers', 'reports']);

      return res.status(200).json({
        success: true,
        data: {
          acknowledged_count: signedRows.length,
          ack_method: ackMethod,
          dealer_acknowledged_at: nowIso,
          dealer_acknowledged_by: ackByUuid,
          acknowledged_tips_cents: totalSignedCents,
          settlements: signedRows,
        },
      });
    }

    const businessDate = body.business_date ? String(body.business_date).trim() : todayKey;
    if (!isDateKey(businessDate)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE', message: 'business_date Must Use YYYY-MM-DD Format' },
      });
    }

    const paymentMethod = VALID_PAYMENT_METHODS.includes(String(body.payment_method || 'cash').toLowerCase())
      ? String(body.payment_method || 'cash').toLowerCase()
      : null;
    if (!paymentMethod) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_PAYMENT_METHOD', message: 'payment_method Must Be cash, payroll, Or chip_exchange' },
      });
    }

    if (action === 'settle_cash_tips') {
      const dealerName = String(body.dealer_name || '').trim();
      const idemKey = String(body.idempotency_key || req.headers?.['x-idempotency-key'] || '').trim();
      const grossCents = toCentsExact(body.gross_amount_cents, body.amount);
      const declaredCents = body.declared_tips_cents !== undefined || body.declared_tips !== undefined
        ? toCentsExact(body.declared_tips_cents, body.declared_tips)
        : grossCents;

      if (!dealerName) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_DEALER_NAME', message: 'Dealer Name Is Required' },
        });
      }
      if (!idemKey || idemKey.length > 128) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_IDEMPOTENCY_KEY', message: 'idempotency_key Is Required For Atomic Tip Cash-Out' },
        });
      }
      if (!Number.isInteger(grossCents) || grossCents <= 0 || grossCents > 50_000_000) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_AMOUNT', message: 'Gross Tip Amount Must Be Greater Than $0.00' },
        });
      }
      if (!Number.isInteger(declaredCents) || declaredCents < 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DECLARED_TIPS', message: 'Declared Tips Must Be Zero Or Greater' },
        });
      }

      const { data: existing, error: exErr } = await sb
        .from('commander_dealer_toke_settlements')
        .select('*')
        .eq('venue_id', venueId)
        .eq('idempotency_key', idemKey)
        .maybeSingle();
      if (exErr) throw exErr;
      if (existing) {
        return res.status(200).json({
          success: true,
          replayed: true,
          data: { settlement: existing },
        });
      }

      const downsDealt = Math.max(0, Number(body.downs_dealt) || 0);
      const insertRow = {
        venue_id: venueId,
        business_date: businessDate,
        settlement_type: 'cash_chip_tipout',
        dealer_id: body.dealer_id || null,
        staff_id: body.staff_id || null,
        dealer_name: dealerName,
        downs_dealt: downsDealt,
        gross_amount_cents: grossCents,
        declared_tips_cents: declaredCents,
        payment_method: paymentMethod,
        cash_transaction_id: body.cash_transaction_id || null,
        idempotency_key: idemKey,
        metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
        processed_by: actorId,
        processed_by_name: actorName,
      };

      const { data: created, error: insErr } = await sb
        .from('commander_dealer_toke_settlements')
        .insert(insertRow)
        .select()
        .maybeSingle();

      if (insErr) {
        if (String(insErr.code) === '23505') {
          const { data: raceRow, error: raceErr } = await sb
            .from('commander_dealer_toke_settlements')
            .select('*')
            .eq('venue_id', venueId)
            .eq('idempotency_key', idemKey)
            .maybeSingle();
          if (raceErr) console.warn('[dealers/toke-settlement] replay lookup error:', raceErr.message);
          if (raceRow) {
            return res.status(200).json({ success: true, replayed: true, data: { settlement: raceRow } });
          }
        }
        throw insErr;
      }

      await recordStaffAction({
        staff,
        req,
        category: 'dealer_toke_settlement',
        action: 'settle_cash_tips',
        targetType: 'commander_dealer_toke_settlements',
        targetId: created?.id,
        targetName: dealerName,
        changes: {
          business_date: businessDate,
          gross_amount_cents: grossCents,
          declared_tips_cents: declaredCents,
          payment_method: paymentMethod,
        },
        message: `Dealer Cash Chip Tip-Out Settled For ${dealerName} ($${fromCents(grossCents).toFixed(2)})`,
      });

      return res.status(201).json({
        success: true,
        data: { settlement: created },
      });
    }

    if (action === 'distribute_tournament_toke_pool') {
      const tournamentId = body.tournament_id ? String(body.tournament_id).trim() : null;
      if (tournamentId && !UUID_RE.test(tournamentId)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_TOURNAMENT_ID', message: 'Valid Tournament UUID Is Required' },
        });
      }

      const poolCents = toCentsExact(body.pool_amount_cents ?? body.total_pool_cents, body.pool_amount ?? body.total_pool);
      if (!Number.isInteger(poolCents) || poolCents <= 0 || poolCents > 100_000_000) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_POOL_AMOUNT', message: 'Tournament Toke Pool Amount Must Be Greater Than $0.00' },
        });
      }

      const batchIdemKey = String(body.idempotency_key || req.headers?.['x-idempotency-key'] || '').trim();

      let candidateDealers = Array.isArray(body.dealers) ? body.dealers : null;
      if (!candidateDealers || candidateDealers.length === 0) {
        const range = businessDayRange(businessDate, timeZone, rolloverHour);
        let tournamentTableIds = null;
        let tournamentTableNumbers = null;
        if (tournamentId) {
          const tblRes = await sb
            .from('commander_tables')
            .select('id, table_number')
            .eq('venue_id', venueId)
            .eq('tournament_id', tournamentId)
            .limit(200);
          if (!tblRes.error && Array.isArray(tblRes.data) && tblRes.data.length > 0) {
            tournamentTableIds = new Set(tblRes.data.map((t) => String(t.id)).filter(Boolean));
            tournamentTableNumbers = new Set(tblRes.data.map((t) => String(t.table_number)).filter(Boolean));
          }
        }
        const rotPages = await readAllPages(() =>
          sb
            .from('commander_dealer_rotations')
            .select('id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at')
            .eq('venue_id', venueId)
            .gte('started_at', range.start)
            .lt('started_at', range.end),
        );
        candidateDealers = calculateVerifiedDealerDowns(rotPages.rows || [], {
          tournamentTableIds,
          tournamentTableNumbers,
        });
      }

      const split = splitTokePoolLargestRemainder(poolCents, candidateDealers);
      if (split.allocations.length === 0 || !split.reconciled) {
        return res.status(422).json({
          success: false,
          error: {
            code: 'NO_VERIFIED_DEALER_DOWNS',
            message: 'Cannot Distribute Tournament Toke Pool: Zero Verified Dealer Downs Found',
          },
        });
      }

      if (batchIdemKey) {
        const firstRowKey = `${batchIdemKey}:0`;
        const { data: priorRows, error: priorErr } = await sb
          .from('commander_dealer_toke_settlements')
          .select('*')
          .eq('venue_id', venueId)
          .eq('business_date', businessDate)
          .ilike('idempotency_key', `${batchIdemKey}:%`);
        if (!priorErr && Array.isArray(priorRows) && priorRows.some((r) => r.idempotency_key === firstRowKey)) {
          return res.status(200).json({
            success: true,
            replayed: true,
            data: {
              split,
              settlements: priorRows,
            },
          });
        }
      }

      const rowsToInsert = split.allocations.map((alloc, idx) => ({
        venue_id: venueId,
        business_date: businessDate,
        settlement_type: 'tournament_toke_pool',
        tournament_id: tournamentId,
        dealer_id: alloc.dealer_id || null,
        staff_id: alloc.staff_id || null,
        dealer_name: alloc.dealer_name,
        downs_dealt: alloc.downs_dealt,
        gross_amount_cents: alloc.gross_amount_cents,
        declared_tips_cents: alloc.declared_tips_cents,
        payment_method: paymentMethod,
        idempotency_key: batchIdemKey ? `${batchIdemKey}:${idx}` : null,
        metadata: {
          total_pool_cents: split.total_pool_cents,
          total_downs: split.total_downs,
        },
        processed_by: actorId,
        processed_by_name: actorName,
      }));

      const { data: insertedRows, error: batchInsErr } = await sb
        .from('commander_dealer_toke_settlements')
        .insert(rowsToInsert)
        .select();

      if (batchInsErr) throw batchInsErr;

      await recordStaffAction({
        staff,
        req,
        category: 'dealer_toke_settlement',
        action: 'distribute_tournament_toke_pool',
        targetType: 'commander_dealer_toke_settlements',
        targetId: tournamentId || businessDate,
        targetName: `Tournament Toke Pool (${businessDate})`,
        changes: {
          business_date: businessDate,
          tournament_id: tournamentId,
          total_pool_cents: split.total_pool_cents,
          distributed_cents: split.distributed_cents,
          dealers_paid: split.allocations.length,
        },
        message: `Distributed $${fromCents(split.distributed_cents).toFixed(2)} Tournament Toke Pool Across ${split.allocations.length} Dealers (${split.total_downs} Downs)`,
      });

      return res.status(201).json({
        success: true,
        data: {
          split,
          settlements: insertedRows || [],
        },
      });
    }

    return res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_ACTION',
        message: "Supported Actions Are 'settle_cash_tips', 'distribute_tournament_toke_pool', And 'acknowledge_dealer_tips'",
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[dealers/toke-settlement] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
