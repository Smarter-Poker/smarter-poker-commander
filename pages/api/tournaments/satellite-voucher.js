/**
 * Satellite Seat Voucher QR Lookup & 1-Scan Atomic Redemption API
 *
 * GET  /api/commander/tournaments/satellite-voucher?token=<SAT1...|SAT-XXXXXX>&venue_id=<venueId>
 *      Resolves a signed (`SAT1.<payload>.<sig>`) or tracked (`SAT-XXXXXX`) satellite voucher
 *      within the staff member's venue and lists open target tournaments eligible for redemption.
 *
 * POST /api/commander/tournaments/satellite-voucher
 *      Atomically redeems an issued satellite voucher into the target tournament using
 *      compare-and-swap (CAS) on the source tournament's `settings.satellite_tickets` ledger
 *      (and dual-updates `commander_satellite_tickets` when installed), registering or stamping
 *      the player's `commander_tournament_entries` row so the cage never double-charges cash.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  fromCents,
  readDedicatedRows,
  toUuidOrNull,
  updateDedicatedRow,
} from '../../../src/lib/commander/dedicatedLedgerAdapter';
import { extractSatelliteVoucherToken } from '../../../src/lib/commander/hardwareWedge';
import {
  buildReceiptQrSvgDataUrl,
  signSatelliteVoucherToken,
  verifySatelliteVoucherToken,
} from '../../../src/lib/commander/receiptVerification';
import { registrationRefusal } from '../../../src/lib/commander/registrationWindow';
import {
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { verifySharedVenueOperator } from '../../../src/lib/commander/crossVenueVouchers';

const OPEN_TOURNAMENT_STATUSES = new Set(['scheduled', 'registration', 'registering', 'running']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/satellite-voucher');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function enrichTicket(ticket, venueId, sourceTournament) {
  if (!ticket || typeof ticket !== 'object') return null;
  let signedToken = ticket.signed_token || '';
  let qrDataUrl = ticket.voucher_qr_data_url || '';
  if (!signedToken && ticket.id && ticket.voucher_code && sourceTournament?.id) {
    try {
      signedToken = signSatelliteVoucherToken({
        ticketId: ticket.id,
        voucherCode: ticket.voucher_code,
        venueId,
        sourceTournamentId: sourceTournament.id,
        targetTournamentId: ticket.target_tournament_id || null,
        buyinValue: Number(ticket.buyin_value) || 0,
      });
      qrDataUrl = buildReceiptQrSvgDataUrl(signedToken);
    } catch {
      signedToken = '';
    }
  }
  return {
    ...ticket,
    source_tournament_id: sourceTournament?.id || ticket.source_tournament_id || null,
    source_tournament_name: sourceTournament?.name || ticket.source_tournament_name || 'Satellite',
    ...(signedToken ? { signed_token: signedToken } : {}),
    ...(qrDataUrl ? { voucher_qr_data_url: qrDataUrl } : {}),
  };
}

async function locateVenueSatelliteVoucher(supabase, {
  venueId,
  voucherCode,
  ticketId = null,
  sourceTournamentId = null,
}) {
  let query = supabase
    .from('commander_tournaments')
    .select('id, venue_id, name, buyin_amount, buyin_fee, starting_chips, status, settings')
    .eq('venue_id', venueId)
    .order('created_at', { ascending: false })
    .limit(250);
  if (sourceTournamentId) {
    query = query.eq('id', sourceTournamentId);
  }
  const { data: tournaments, error: tErr } = await query;
  if (tErr) {
    return { error: tErr, sourceTournament: null, ticket: null, ticketIndex: -1 };
  }

  const upperCode = String(voucherCode || '').trim().toUpperCase();
  for (const t of Array.isArray(tournaments) ? tournaments : []) {
    const settings = t?.settings && typeof t.settings === 'object' && !Array.isArray(t.settings)
      ? t.settings
      : {};
    const list = Array.isArray(settings.satellite_tickets) ? settings.satellite_tickets : [];
    const idx = list.findIndex((item) => {
      if (ticketId && item?.id && String(item.id) === String(ticketId)) return true;
      return upperCode && String(item?.voucher_code || '').trim().toUpperCase() === upperCode;
    });
    if (idx >= 0) {
      return {
        error: null,
        sourceTournament: t,
        ticket: list[idx],
        ticketIndex: idx,
      };
    }
  }

  // Fallback check against dedicated commander_satellite_tickets ledger (including explicit voucher_code, player_id & metadata columns)
  let dedicatedRows = [];
  try {
    let directQuery = supabase
      .from('commander_satellite_tickets')
      .select('id, venue_id, source_tournament_id, target_tournament_id, member_id, player_id, voucher_code, holder_name, ticket_value_cents, status, issued_at, redeemed_at, metadata')
      .eq('venue_id', venueId)
      .order('issued_at', { ascending: false })
      .limit(500);
    if (ticketId && toUuidOrNull(ticketId)) {
      directQuery = directQuery.eq('id', ticketId);
    }
    const { data: directData, error: directErr } = await directQuery;
    if (!directErr && Array.isArray(directData)) {
      dedicatedRows = directData;
    } else {
      const dedicated = await readDedicatedRows(supabase, 'satellite_tickets', venueId, {
        ...(ticketId && toUuidOrNull(ticketId) ? { filters: { id: ticketId } } : {}),
      });
      if (dedicated.available && Array.isArray(dedicated.rows)) {
        dedicatedRows = dedicated.rows;
      }
    }
  } catch {
    const dedicated = await readDedicatedRows(supabase, 'satellite_tickets', venueId, {
      ...(ticketId && toUuidOrNull(ticketId) ? { filters: { id: ticketId } } : {}),
    });
    if (dedicated.available && Array.isArray(dedicated.rows)) {
      dedicatedRows = dedicated.rows;
    }
  }

  if (dedicatedRows.length > 0) {
    const matchRow = dedicatedRows.find((row) => {
      if (ticketId && String(row.id) === String(ticketId)) return true;
      const storedVoucher = String(row.voucher_code || row.metadata?.voucher_code || '').trim().toUpperCase();
      if (upperCode && storedVoucher && storedVoucher === upperCode) return true;
      const derivedCode = `SAT-${String(row.id || '').replace(/-/g, '').slice(0, 6).toUpperCase()}`;
      return upperCode && derivedCode === upperCode;
    });
    if (matchRow) {
      let srcTournament = null;
      if (matchRow.source_tournament_id) {
        const { data: srcRow, error: srcErr } = await supabase
          .from('commander_tournaments')
          .select('id, venue_id, name, buyin_amount, buyin_fee, starting_chips, status, settings')
          .eq('id', matchRow.source_tournament_id)
          .eq('venue_id', venueId)
          .maybeSingle();
        if (!srcErr && srcRow) srcTournament = srcRow;
      }
      const rowMeta = (matchRow.metadata && typeof matchRow.metadata === 'object' && !Array.isArray(matchRow.metadata))
        ? matchRow.metadata
        : {};
      return {
        error: null,
        sourceTournament: srcTournament,
        ticketIndex: -1,
        dedicatedOnly: true,
        ticket: {
          ...rowMeta,
          id: String(matchRow.id),
          voucher_code: String(matchRow.voucher_code || rowMeta.voucher_code || upperCode || `SAT-${String(matchRow.id).replace(/-/g, '').slice(0, 6).toUpperCase()}`).trim().toUpperCase(),
          player_name: matchRow.holder_name || rowMeta.player_name || '',
          player_id: matchRow.player_id || matchRow.member_id || rowMeta.player_id || null,
          source_tournament_id: matchRow.source_tournament_id || rowMeta.source_tournament_id || null,
          target_tournament_id: matchRow.target_tournament_id || rowMeta.target_tournament_id || null,
          target_tournament_name: rowMeta.target_tournament_name || 'Main Event',
          buyin_value: fromCents(matchRow.ticket_value_cents),
          issued_at: matchRow.issued_at || null,
          status: matchRow.status || 'issued',
          ...(matchRow.redeemed_at ? { redeemed_at: matchRow.redeemed_at } : {}),
        },
      };
    }
  }

  return { error: null, sourceTournament: null, ticket: null, ticketIndex: -1 };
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

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (staff !== true && denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Satellite Voucher Operations')) {
      return;
    }

    const rawVenue = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    const effectiveVenueId = rawVenue ?? staff.venue_id;
    if (!effectiveVenueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Satellite Voucher')) return;

    const rawInput = req.method === 'GET'
      ? (req.query?.token || req.query?.voucher_code || req.query?.code || '')
      : (req.body?.token || req.body?.voucher_code || req.body?.code || '');
    const extracted = extractSatelliteVoucherToken(rawInput);
    if (!extracted) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_VOUCHER', message: 'Valid Satellite Voucher QR Or Code Is Required' },
      });
    }

    const supabase = getSupabase();
    let verifiedPayload = null;
    let lookupVenueId = effectiveVenueId;
    if (extracted.startsWith('SAT1.')) {
      const verified = verifySatelliteVoucherToken(extracted);
      if (!verified.valid) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_VOUCHER_SIGNATURE',
            message: 'Satellite Voucher Signature Is Invalid Or Tampered',
          },
        });
      }
      if (String(verified.payload.v) !== String(effectiveVenueId)) {
        const opVerdict = await verifySharedVenueOperator(supabase, verified.payload.v, effectiveVenueId);
        if (!opVerdict.ok) {
          return res.status(opVerdict.status === 503 ? 503 : 403).json({
            success: false,
            error: {
              code: opVerdict.status === 503 ? opVerdict.code : 'VOUCHER_OTHER_VENUE',
              message: opVerdict.status === 503
                ? opVerdict.message
                : 'Satellite Voucher Belongs To An Unrelated Club',
            },
          });
        }
        lookupVenueId = verified.payload.v;
      }
      verifiedPayload = verified.payload;
    }

    const located = await locateVenueSatelliteVoucher(supabase, {
      venueId: lookupVenueId,
      voucherCode: verifiedPayload ? verifiedPayload.c : extracted,
      ticketId: verifiedPayload ? verifiedPayload.id : null,
      sourceTournamentId: verifiedPayload ? verifiedPayload.st : null,
    });

    if (located.error) {
      console.error('[satellite-voucher] tournament lookup failed:', located.error.message || located.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Look Up Satellite Voucher' },
      });
    }

    if (!located.ticket) {
      return res.status(404).json({
        success: false,
        error: { code: 'VOUCHER_NOT_FOUND', message: 'Satellite Voucher Not Found At This Club' },
      });
    }

    const voucherBuyinValue = Math.round(((Number(located.ticket.buyin_value) || 0) + Number.EPSILON) * 100) / 100;
    const enrichedTicket = enrichTicket(located.ticket, lookupVenueId, located.sourceTournament);

    // Load open target tournaments at this venue whose buy-in + fee fit within the voucher value
    const { data: openRows, error: openErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, buyin_amount, buyin_fee, starting_chips, status, scheduled_start')
      .eq('venue_id', effectiveVenueId)
      .in('status', Array.from(OPEN_TOURNAMENT_STATUSES))
      .order('scheduled_start', { ascending: true })
      .limit(40);
    if (openErr) {
      console.warn('[satellite-voucher] open tournaments query warning:', openErr.message || openErr);
    }
    const eligibleTournaments = (Array.isArray(openRows) ? openRows : []).filter((t) => {
      const totalCost = Math.round(((Number(t?.buyin_amount || 0) + Number(t?.buyin_fee || 0)) + Number.EPSILON) * 100) / 100;
      return voucherBuyinValue >= totalCost;
    });

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          ticket: enrichedTicket,
          signature_verified: Boolean(verifiedPayload),
          eligible_tournaments: eligibleTournaments,
        },
      });
    }

    // POST: Atomic 1-scan redemption into target tournament
    if (String(located.ticket.status || '').toLowerCase() === 'redeemed') {
      return res.status(409).json({
        success: false,
        error: {
          code: 'VOUCHER_ALREADY_REDEEMED',
          message: `Satellite Voucher ${located.ticket.voucher_code} Has Already Been Redeemed`,
        },
        data: { ticket: enrichedTicket },
      });
    }

    const requestedTargetId = String(
      req.body?.target_tournament_id || located.ticket.target_tournament_id || ''
    ).trim();
    if (!requestedTargetId) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'TARGET_TOURNAMENT_REQUIRED',
          message: 'Select A Target Tournament To Redeem This Satellite Voucher',
        },
        data: { ticket: enrichedTicket, eligible_tournaments: eligibleTournaments },
      });
    }

    if (
      located.ticket.target_tournament_id
      && String(located.ticket.target_tournament_id) !== requestedTargetId
      && req.body?.allow_retarget !== true
    ) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'TARGET_TOURNAMENT_MISMATCH',
          message: `Voucher Is Designated For ${located.ticket.target_tournament_name || 'Another Event'}`,
        },
        data: { ticket: enrichedTicket },
      });
    }

    const { data: targetTournament, error: targetErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, buyin_amount, buyin_fee, starting_chips, status, current_entries, max_entries, late_registration_levels, late_reg_open, blind_structure, current_level, settings')
      .eq('id', requestedTargetId)
      .maybeSingle();

    if (targetErr) {
      console.error('[satellite-voucher] target tournament read failed:', targetErr.message || targetErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Target Tournament' },
      });
    }
    if (!targetTournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'TARGET_NOT_FOUND', message: 'Target Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, targetTournament, 'Target Tournament')) return;

    const regRefusal = registrationRefusal(targetTournament);
    if (regRefusal || !OPEN_TOURNAMENT_STATUSES.has(String(targetTournament.status || '').toLowerCase())) {
      return res.status(409).json({
        success: false,
        error: {
          code: regRefusal?.code || 'TOURNAMENT_CLOSED',
          message: regRefusal?.message || 'Target Tournament Is Not Open For Registration',
        },
      });
    }

    const requiredBuyinTotal = Math.round(
      ((Number(targetTournament.buyin_amount || 0) + Number(targetTournament.buyin_fee || 0)) + Number.EPSILON) * 100
    ) / 100;
    if (!(voucherBuyinValue >= requiredBuyinTotal)) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'VOUCHER_VALUE_INSUFFICIENT',
          message: `Satellite Voucher Value ($${voucherBuyinValue.toLocaleString()}) Cannot Cover Target Buy-In Plus Fee ($${requiredBuyinTotal.toLocaleString()})`,
        },
        data: {
          ticket: enrichedTicket,
          voucher_value: voucherBuyinValue,
          required_buyin_total: requiredBuyinTotal,
        },
      });
    }

    const playerName = String(req.body?.player_name || located.ticket.player_name || '').trim();
    if (!playerName) {
      return res.status(400).json({
        success: false,
        error: { code: 'PLAYER_REQUIRED', message: 'Player Name Is Required To Redeem Voucher' },
      });
    }
    const playerId = typeof req.body?.player_id === 'string' && req.body.player_id.trim()
      ? req.body.player_id.trim()
      : (toUuidOrNull(located.ticket.player_id) || null);
    const memberId = typeof req.body?.member_id === 'string' && req.body.member_id.trim()
      ? req.body.member_id.trim()
      : (toUuidOrNull(located.ticket.member_id) || (located.ticket.member_id ? String(located.ticket.member_id) : null));
    const playerPhone = typeof req.body?.player_phone === 'string' && req.body.player_phone.trim()
      ? req.body.player_phone.trim()
      : null;

    // Enforce active member status + fail-closed responsible-gaming self-exclusion BEFORE claiming voucher
    if (memberId || playerId) {
      let memQuery = supabase
        .from('commander_members')
        .select('id, user_id, phone, membership_status, notes')
        .eq('venue_id', targetTournament.venue_id);
      memQuery = memberId ? memQuery.eq('id', memberId) : memQuery.eq('user_id', playerId);
      const { data: memRow, error: memErr } = await memQuery.maybeSingle();
      if (!memErr && memRow) {
        const memStatus = String(memRow.membership_status || '').toLowerCase();
        if (['banned', 'suspended', 'self_excluded', 'erased', 'inactive'].includes(memStatus)
          || String(memRow.notes || '').includes('[GDPR_ERASED]')
          || String(memRow.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:')) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'MEMBER_RESTRICTED',
              message: 'Member Account Is Not Active Or Eligible For Tournament Registration',
            },
          });
        }
      }
    }

    const rgVerdict = await checkPlayerSelfExclusion(supabase, {
      venueId: targetTournament.venue_id || effectiveVenueId,
      playerId,
      memberId,
      playerPhone,
    });
    if (!rgVerdict || rgVerdict.unavailable) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        },
      });
    }
    if (rgVerdict.excluded) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SELF_EXCLUDED',
          message: rgVerdict.reason || 'Player Has An Active Self-Exclusion And Cannot Redeem A Satellite Voucher',
          exclusion_type: rgVerdict.exclusion_type || null,
          expires_at: rgVerdict.expires_at || null,
        },
      });
    }

    const nowIso = new Date().toISOString();
    const actorName = staff?.display_name || staff?.name || staff?.email || staff?.id || 'Staff';

    // Step 1: Claim voucher atomically BEFORE creating entry so concurrent scans cannot double-redeem
    let redeemedTicket = {
      ...located.ticket,
      status: 'redeemed',
      redeemed_at: nowIso,
      redeemed_by: actorName,
      target_tournament_id: targetTournament.id,
      target_tournament_name: targetTournament.name || located.ticket.target_tournament_name || 'Main Event',
    };

    let claimedSettings = null;
    if (located.sourceTournament && located.ticketIndex >= 0) {
      const prevSettings = located.sourceTournament.settings && typeof located.sourceTournament.settings === 'object'
        ? located.sourceTournament.settings
        : {};
      const prevList = Array.isArray(prevSettings.satellite_tickets) ? prevSettings.satellite_tickets : [];
      const nextList = prevList.map((item, idx) => (idx === located.ticketIndex ? redeemedTicket : item));
      const nextSettings = { ...prevSettings, satellite_tickets: nextList };

      let casQuery = supabase
        .from('commander_tournaments')
        .update({ settings: nextSettings })
        .eq('id', located.sourceTournament.id)
        .eq('venue_id', lookupVenueId);
      casQuery = located.sourceTournament.settings == null
        ? casQuery.is('settings', null)
        : casQuery.eq('settings', JSON.stringify(located.sourceTournament.settings));

      const { data: casRow, error: casErr } = await casQuery.select('id').maybeSingle();
      if (casErr) {
        console.error('[satellite-voucher] CAS update failed:', casErr.message || casErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Redeem Satellite Voucher' },
        });
      }
      if (!casRow) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'VOUCHER_CONCURRENT_MODIFICATION',
            message: 'Voucher State Changed Concurrently. Re-Scan To Verify Current Status',
          },
        });
      }
      claimedSettings = nextSettings;
      await updateDedicatedRow(supabase, 'satellite_tickets', located.ticket.id, lookupVenueId, {
        status: 'redeemed',
        redeemed_at: nowIso,
        target_tournament_id: toUuidOrNull(targetTournament.id),
      });
    } else {
      // Dedicated-only voucher: atomic conditional CAS update on commander_satellite_tickets
      const { data: dedCasRow, error: dedCasErr } = await supabase
        .from('commander_satellite_tickets')
        .update({
          status: 'redeemed',
          redeemed_at: nowIso,
          target_tournament_id: toUuidOrNull(targetTournament.id),
        })
        .eq('id', located.ticket.id)
        .eq('venue_id', lookupVenueId)
        .neq('status', 'redeemed')
        .select('id')
        .maybeSingle();
      if (dedCasErr) {
        console.error('[satellite-voucher] dedicated CAS update failed:', dedCasErr.message || dedCasErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Redeem Satellite Voucher' },
        });
      }
      if (!dedCasRow) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'VOUCHER_ALREADY_REDEEMED',
            message: `Satellite Voucher ${located.ticket.voucher_code} Has Already Been Redeemed`,
          },
        });
      }
    }

    const rollbackClaimedVoucher = async () => {
      try {
        if (located.sourceTournament && located.ticketIndex >= 0 && claimedSettings) {
          const { error: rbSettingsErr } = await supabase
            .from('commander_tournaments')
            .update({ settings: located.sourceTournament.settings })
            .eq('id', located.sourceTournament.id)
            .eq('venue_id', lookupVenueId);
          if (rbSettingsErr) console.error('[satellite-voucher] rollback settings failed:', rbSettingsErr.message || rbSettingsErr);
        }
        const { error: rbDedErr } = await supabase
          .from('commander_satellite_tickets')
          .update({ status: 'issued', redeemed_at: null })
          .eq('id', located.ticket.id)
          .eq('venue_id', lookupVenueId);
        if (rbDedErr) console.error('[satellite-voucher] rollback dedicated row failed:', rbDedErr.message || rbDedErr);
      } catch (rbErr) {
        console.error('[satellite-voucher] compensating rollback failed:', rbErr?.message || rbErr);
      }
    };

    // Step 2: Stamp existing active entry or insert new registered entry in target tournament
    const { data: existingEntries, error: entriesErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, status, table_number, seat_number, current_chips, metadata')
      .eq('tournament_id', targetTournament.id)
      .neq('status', 'cancelled')
      .limit(1000);

    if (entriesErr) {
      console.error('[satellite-voucher] target entries read failed:', entriesErr.message || entriesErr);
      await rollbackClaimedVoucher();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Read Target Tournament Entries; Voucher Restored' },
      });
    }

    const activeMatch = (Array.isArray(existingEntries) ? existingEntries : []).find((e) => {
      if (['eliminated', 'cancelled', 'voided'].includes(String(e.status || '').toLowerCase())) return false;
      if (playerId && e.player_id && String(e.player_id) === String(playerId)) return true;
      if (memberId && e.metadata?.member_id && String(e.metadata.member_id) === String(memberId)) return true;
      return String(e.player_name || '').trim().toLowerCase() === playerName.toLowerCase();
    });

    const targetBuyin = (Number(targetTournament.buyin_amount) || 0) + (Number(targetTournament.buyin_fee) || 0);
    const voucherSettlement = {
      source: 'satellite_voucher',
      cash_collected: 0,
      voucher_covered: targetBuyin,
      due: 0,
      dealer_bonus: 0,
      legs: [],
    };

    let targetEntry = null;
    if (activeMatch) {
      const nextMeta = {
        ...(activeMatch.metadata || {}),
        ...(memberId ? { member_id: memberId } : {}),
        voucher_code: located.ticket.voucher_code,
        satellite_voucher_code: located.ticket.voucher_code,
        satellite_ticket_id: located.ticket.id,
        satellite_source_tournament_id: located.sourceTournament?.id || located.ticket.source_tournament_id || null,
        payment_pending_at_cage: false,
        buyin_settlement: voucherSettlement,
        redeemed_at: nowIso,
        redeemed_by: staff?.id || null,
      };
      const { data: updatedEntry, error: stampErr } = await supabase
        .from('commander_tournament_entries')
        .update({ metadata: nextMeta })
        .eq('id', activeMatch.id)
        .eq('tournament_id', targetTournament.id)
        .select('id, player_id, player_name, status, table_number, seat_number, current_chips, metadata')
        .maybeSingle();
      if (stampErr) {
        console.error('[satellite-voucher] stamp existing entry failed:', stampErr.message || stampErr);
        await rollbackClaimedVoucher();
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Attach Voucher To Existing Tournament Entry' },
        });
      }
      targetEntry = updatedEntry || { ...activeMatch, metadata: nextMeta };
    } else {
      const maxCap = Number(targetTournament.max_entries) || 0;
      const liveEntryCount = (Array.isArray(existingEntries) ? existingEntries : []).length;
      if (maxCap > 0 && Math.max(liveEntryCount, Number(targetTournament.current_entries) || 0) >= maxCap) {
        await rollbackClaimedVoucher();
        return res.status(409).json({
          success: false,
          error: {
            code: 'TOURNAMENT_FULL',
            message: 'Target Tournament Is At Full Capacity',
          },
        });
      }
      const { data: createdEntry, error: insErr } = await supabase
        .from('commander_tournament_entries')
        .insert({
          tournament_id: targetTournament.id,
          player_id: playerId,
          player_name: playerName,
          registration_method: 'transfer',
          status: 'registered',
          current_chips: Number(targetTournament.starting_chips) || 0,
          metadata: {
            ...(memberId ? { member_id: memberId } : {}),
            voucher_code: located.ticket.voucher_code,
            satellite_voucher_code: located.ticket.voucher_code,
            satellite_ticket_id: located.ticket.id,
            satellite_source_tournament_id: located.sourceTournament?.id || located.ticket.source_tournament_id || null,
            buyin_value: Number(located.ticket.buyin_value) || targetBuyin,
            buyin_settlement: voucherSettlement,
            redeemed_at: nowIso,
            redeemed_by: staff?.id || null,
          },
        })
        .select('id, player_id, player_name, status, table_number, seat_number, current_chips, metadata')
        .maybeSingle();
      if (insErr) {
        console.error('[satellite-voucher] create target entry failed:', insErr.message || insErr);
        await rollbackClaimedVoucher();
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Register Player From Satellite Voucher' },
        });
      }
      targetEntry = createdEntry;
    }

    redeemedTicket = {
      ...redeemedTicket,
      ...(targetEntry?.id ? { target_entry_id: targetEntry.id } : {}),
    };

    // Persist target_entry_id back into settings JSONB when present
    if (targetEntry?.id && located.sourceTournament && located.ticketIndex >= 0 && claimedSettings) {
      try {
        const stampedList = (claimedSettings.satellite_tickets || []).map((item, idx) => (
          idx === located.ticketIndex ? redeemedTicket : item
        ));
        const { error: linkErr } = await supabase
          .from('commander_tournaments')
          .update({ settings: { ...claimedSettings, satellite_tickets: stampedList } })
          .eq('id', located.sourceTournament.id)
          .eq('venue_id', lookupVenueId);
        if (linkErr) console.warn('[satellite-voucher] target_entry_id linkage warning:', linkErr.message || linkErr);
      } catch { /* best-effort linkage */ }
    }

    try {
      const { error: logErr } = await supabase.from('commander_activity_log').insert({
        venue_id: effectiveVenueId,
        event_type: 'satellite_voucher_qr_redeem',
        message: `Redeemed Satellite Voucher ${located.ticket.voucher_code} For ${playerName} Into ${targetTournament.name}`,
        detail: `Value: $${Number(located.ticket.buyin_value || 0).toLocaleString()}`,
        actor_id: staff?.id || null,
        actor_name: actorName,
        ...(memberId ? { member_id: memberId } : {}),
        metadata: {
          voucher_code: located.ticket.voucher_code,
          ticket_id: located.ticket.id,
          source_tournament_id: located.sourceTournament?.id || located.ticket.source_tournament_id || null,
          target_tournament_id: targetTournament.id,
          target_entry_id: targetEntry?.id || null,
          signature_verified: Boolean(verifiedPayload),
        },
      });
      if (logErr) {
        console.warn('[satellite-voucher] activity log warning:', logErr.message || logErr);
      }
    } catch {
      /* best-effort audit log */
    }

    return res.status(200).json({
      success: true,
      data: {
        ticket: enrichTicket(redeemedTicket, effectiveVenueId, located.sourceTournament),
        target_tournament: targetTournament,
        entry: targetEntry,
        already_entered: Boolean(activeMatch),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[pages/api/tournaments/satellite-voucher.js]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
