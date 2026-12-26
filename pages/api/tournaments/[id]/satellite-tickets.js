/**
 * Satellite Seat Ticket / Voucher Issuance API
 * GET  /api/commander/tournaments/[id]/satellite-tickets - List issued satellite vouchers
 * POST /api/commander/tournaments/[id]/satellite-tickets - Issue tracked SAT-XXXXXX voucher (+ optional auto-register)
 */
import crypto from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, hasRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { TOURNAMENT_DIRECTOR_ROLES } from '../../../../src/lib/commander/tournamentRoles';
import {
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../../src/lib/commander/selfExclusionGuard';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import {
  readDedicatedRows,
  insertDedicatedRow,
  toCents,
  fromCents,
  toUuidOrNull,
  toVenueIdInt,
} from '../../../../src/lib/commander/dedicatedLedgerAdapter';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import {
  buildReceiptQrSvgDataUrl,
  signSatelliteVoucherToken,
} from '../../../../src/lib/commander/receiptVerification';
import { registrationRefusal } from '../../../../src/lib/commander/registrationWindow';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/satellite-tickets');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VOUCHER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateUniqueVoucherCode(existingCodes) {
  for (let attempt = 0; attempt < 25; attempt++) {
    let suffix = '';
    for (let i = 0; i < 6; i++) {
      suffix += VOUCHER_ALPHABET[crypto.randomInt(0, VOUCHER_ALPHABET.length)];
    }
    const code = `SAT-${suffix}`;
    if (!existingCodes.has(code)) return code;
  }
  return `SAT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function mergeDedicatedSatelliteTickets(dedicatedRows, jsonbTickets, tournamentId) {
  const byId = new Map();
  for (const item of jsonbTickets) {
    if (item?.id) byId.set(String(item.id), item);
  }

  const seenIds = new Set();
  const merged = [];

  for (const row of dedicatedRows) {
    if (row.source_tournament_id && String(row.source_tournament_id) !== String(tournamentId)) {
      continue;
    }
    const idStr = String(row.id);
    const mirror = byId.get(idStr) || null;
    seenIds.add(idStr);
    merged.push({
      ...(mirror || {}),
      id: idStr,
      voucher_code:
        mirror?.voucher_code ||
        `SAT-${idStr.replace(/-/g, '').slice(0, 6).toUpperCase()}`,
      player_name: row.holder_name || mirror?.player_name || '',
      player_id: row.member_id || mirror?.player_id || null,
      target_tournament_id: row.target_tournament_id || mirror?.target_tournament_id || null,
      target_tournament_name: mirror?.target_tournament_name || 'Main Event',
      buyin_value: fromCents(row.ticket_value_cents),
      issued_at: row.issued_at || mirror?.issued_at || null,
      issued_by: mirror?.issued_by || 'Manager',
      status: row.status || mirror?.status || 'issued',
      ...(row.redeemed_at ? { redeemed_at: row.redeemed_at } : {}),
    });
  }

  for (const item of jsonbTickets) {
    if (item?.id && seenIds.has(String(item.id))) continue;
    merged.push(item);
  }

  return merged;
}

const SATELLITE_TICKET_VIEW_ROLES = Array.from(
  new Set([...CASHIER_VIEW_ROLES, ...TOURNAMENT_DIRECTOR_ROLES])
);
const SATELLITE_TOKEN_PRINT_ROLES = ['owner', 'manager', 'admin', 'gm', 'dualrate', 'cashier'];

function redactSatelliteBearerToken(ticket) {
  if (!ticket || typeof ticket !== 'object') return ticket;
  const {
    voucher_token: _vt,
    signed_token: _st,
    voucher_qr_data_url: _qr,
    ...safeTicket
  } = ticket;
  return {
    ...safeTicket,
    token_redacted: true,
  };
}

function attachSignedSatelliteQr(ticket, venueId, sourceTournamentId) {
  if (!ticket || typeof ticket !== 'object' || !ticket.id || !ticket.voucher_code) return ticket;
  try {
    const signedToken = signSatelliteVoucherToken({
      ticketId: ticket.id,
      voucherCode: ticket.voucher_code,
      venueId,
      sourceTournamentId,
      targetTournamentId: ticket.target_tournament_id || null,
      buyinValue: Number(ticket.buyin_value) || 0,
    });
    const qrDataUrl = buildReceiptQrSvgDataUrl(signedToken);
    return {
      ...ticket,
      voucher_token: signedToken,
      signed_token: signedToken,
      ...(qrDataUrl ? { voucher_qr_data_url: qrDataUrl } : {}),
    };
  } catch {
    return ticket;
  }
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

    const staff = req.method === 'POST'
      ? await guardManager(req, res)
      : await guardStaff(req, res);
    if (!staff) return;

    if (
      req.method === 'GET'
      && staff !== true
      && denyUnlessRole(res, staff, SATELLITE_TICKET_VIEW_ROLES, 'Viewing Satellite Vouchers')
    ) {
      return;
    }

    const { id: tournamentId } = req.query;
    if (!tournamentId || typeof tournamentId !== 'string') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required' },
      });
    }

    const supabase = getSupabase();

    // Load satellite tournament and verify venue scope
    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, buyin_amount, buyin_fee, settings')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.error('[satellite-tickets] tournament read failed', {
        tournamentId,
        code: tErr.code,
        message: tErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' },
      });
    }

    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const existingSettings =
      tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings)
        ? tournament.settings
        : {};
    const jsonbTickets = Array.isArray(existingSettings.satellite_tickets)
      ? existingSettings.satellite_tickets
      : [];

    const dedicatedRead = await readDedicatedRows(supabase, 'satellite_tickets', tournament.venue_id, {
      filters: toUuidOrNull(tournamentId) ? { source_tournament_id: tournamentId } : {},
    });
    const existingTickets =
      dedicatedRead.available && dedicatedRead.rows.length > 0
        ? mergeDedicatedSatelliteTickets(dedicatedRead.rows, jsonbTickets, tournamentId)
        : jsonbTickets;

    if (req.method === 'GET') {
      const requestedTicketId = typeof req.query?.ticket_id === 'string' && req.query.ticket_id.trim()
        ? req.query.ticket_id.trim()
        : null;
      const wantsBearerToken = (
        req.query?.include_tokens === '1'
        || req.query?.include_tokens === 'true'
        || req.query?.for_print === '1'
        || req.query?.for_print === 'true'
        || req.query?.reissue === '1'
        || req.query?.reissue === 'true'
        || Boolean(requestedTicketId)
      );

      if (wantsBearerToken && !hasRole(staff, SATELLITE_TOKEN_PRINT_ROLES)) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Printing Or Reissuing Signed Satellite Bearer Tokens Requires Cashier, Manager, Or Owner Access',
          },
        });
      }

      const filteredTickets = requestedTicketId
        ? existingTickets.filter((t) => String(t?.id || '') === requestedTicketId)
        : existingTickets;

      return res.status(200).json({
        success: true,
        data: {
          tickets: filteredTickets.map((t) => (
            wantsBearerToken
              ? attachSignedSatelliteQr(t, tournament.venue_id, tournamentId)
              : redactSatelliteBearerToken(t)
          )),
        },
      });
    }

    // POST: Issue a new satellite voucher
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const playerName = typeof body.player_name === 'string' ? body.player_name.trim() : '';
    if (!playerName) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Player Name Is Required' },
      });
    }

    const playerId = typeof body.player_id === 'string' && body.player_id.trim()
      ? body.player_id.trim()
      : null;
    const targetTournamentId =
      typeof body.target_tournament_id === 'string' && body.target_tournament_id.trim()
        ? body.target_tournament_id.trim()
        : null;
    const autoRegister = body.auto_register === true;

    let targetTournament = null;
    if (targetTournamentId) {
      const { data: targetRow, error: targetErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, buyin_amount, buyin_fee, starting_chips, status, current_entries, max_entries, late_registration_levels, late_reg_open, blind_structure, current_level, settings')
        .eq('id', targetTournamentId)
        .maybeSingle();

      if (targetErr) {
        console.error('[satellite-tickets] target tournament read failed', {
          tournamentId,
          targetTournamentId,
          code: targetErr.code,
          message: targetErr.message,
        });
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Load Target Tournament' },
        });
      }

      if (!targetRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'TARGET_NOT_FOUND', message: 'Target Tournament Not Found' },
        });
      }

      if (denyCrossVenue(res, staff, targetRow, 'Target Tournament')) return;
      if (String(targetRow.venue_id) !== String(tournament.venue_id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_VENUE', message: 'Target Tournament Belongs To A Different Venue' },
        });
      }

      targetTournament = targetRow;
    }

    const targetTournamentName =
      targetTournament?.name ||
      (typeof body.target_tournament_name === 'string' && body.target_tournament_name.trim()) ||
      'Main Event';

    const rawValue = body.buyin_value;
    const parsedValue = rawValue !== undefined && rawValue !== null && rawValue !== '' ? Number(rawValue) : NaN;
    const buyinValue = Number.isFinite(parsedValue) && parsedValue >= 0
      ? parsedValue
      : Number(targetTournament?.buyin_amount) || Number(existingSettings.seat_value) || Number(tournament.buyin_amount) || 0;

    const existingCodes = new Set(existingTickets.map((t) => t?.voucher_code).filter(Boolean));
    const voucherCode = generateUniqueVoucherCode(existingCodes);
    const nowIso = new Date().toISOString();
    const issuedBy = staff.display_name || staff.email || staff.id || 'Manager';

    let autoRegistered = false;
    let targetEntryId = null;

    if (playerId) {
      const rgVerdict = await checkPlayerSelfExclusion(supabase, {
        venueId: tournament.venue_id,
        playerId,
      });
      if (rgVerdict?.unavailable) {
        return res.status(503).json({
          success: false,
          error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
        });
      }
      if (rgVerdict?.excluded) {
        return res.status(403).json({
          success: false,
          error: { code: 'SELF_EXCLUDED', message: 'Player Has An Active Self-Exclusion And Cannot Receive A Satellite Voucher' },
        });
      }
    }

    if (autoRegister && targetTournament) {
      const refusal = registrationRefusal(targetTournament);
      if (refusal) {
        return res.status(409).json({
          success: false,
          error: { code: refusal.code || 'TOURNAMENT_CLOSED', message: refusal.message || 'Target Tournament Registration Is Closed' },
        });
      }

      const memberId = typeof body.member_id === 'string' && body.member_id.trim() ? body.member_id.trim() : null;
      const playerPhone = typeof body.player_phone === 'string' ? body.player_phone.trim() : '';
      if (memberId || playerId) {
        let memQuery = supabase
          .from('commander_members')
          .select('id, user_id, membership_status, notes')
          .eq('venue_id', targetTournament.venue_id);
        memQuery = memberId ? memQuery.eq('id', memberId) : memQuery.eq('user_id', playerId);
        const { data: memRow, error: memErr } = await memQuery.maybeSingle();
        if (!memErr && memRow) {
          const st = String(memRow.membership_status || '').toLowerCase();
          if (['banned', 'suspended', 'self_excluded', 'erased', 'inactive'].includes(st)
            || String(memRow.notes || '').includes('[GDPR_ERASED]')) {
            return res.status(403).json({
              success: false,
              error: { code: 'MEMBER_RESTRICTED', message: 'Member Account Is Not Active Or Eligible For Tournament Registration' },
            });
          }
        }
      }

      const excl = await checkPlayerSelfExclusion(supabase, {
        venueId: targetTournament.venue_id,
        playerId: playerId || null,
        memberId,
        playerPhone: playerPhone || null,
      });
      if (!excl || excl.unavailable) {
        return res.status(503).json({
          success: false,
          error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
        });
      }
      if (excl.excluded) {
        return res.status(403).json({
          success: false,
          error: { code: 'SELF_EXCLUDED', message: excl.reason || 'Player Is Currently Self-Excluded' },
        });
      }

      // Idempotently check if player is already registered in target tournament
      let targetEntries;
      try {
        ({ rows: targetEntries } = await readAllPages(
          () => supabase
            .from('commander_tournament_entries')
            .select('id, player_id, player_name, status, metadata')
            .eq('tournament_id', targetTournament.id)
            .neq('status', 'cancelled'),
          { maxRows: 50000 }
        ));
      } catch (targetEntriesErr) {
        console.error('[satellite-tickets] target entries read failed', {
          tournamentId,
          targetTournamentId: targetTournament.id,
          code: targetEntriesErr.code,
          message: targetEntriesErr.message,
        });
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Check Target Tournament Entries' },
        });
      }

      const targetBuyin = (Number(targetTournament.buyin_amount) || 0) + (Number(targetTournament.buyin_fee) || 0);
      const voucherSettlement = {
        source: 'satellite_voucher',
        cash_collected: 0,
        voucher_covered: targetBuyin,
        due: 0,
        dealer_bonus: 0,
        legs: [],
      };

      const existingMatch = (Array.isArray(targetEntries) ? targetEntries : []).find((e) => {
        if (playerId && e.player_id && String(e.player_id) === String(playerId)) return true;
        return String(e.player_name || '').trim().toLowerCase() === playerName.toLowerCase();
      });

      if (existingMatch) {
        let stamp = supabase
          .from('commander_tournament_entries')
          .update({
            metadata: {
              ...(existingMatch.metadata || {}),
              voucher_code: voucherCode,
              satellite_voucher_code: voucherCode,
              satellite_source_tournament_id: tournamentId,
              satellite_source_tournament_name: tournament.name || 'Satellite',
              payment_pending_at_cage: false,
              buyin_settlement: voucherSettlement,
            },
          })
          .eq('id', existingMatch.id)
          .eq('tournament_id', targetTournament.id)
          .neq('status', 'cancelled');
        stamp = existingMatch.metadata == null ? stamp.is('metadata', null) : stamp.eq('metadata', JSON.stringify(existingMatch.metadata));
        const { data: stamped, error: stampErr } = await stamp.select('id').maybeSingle();
        if (stampErr) {
          console.error('[satellite-tickets] could not mark the existing entry with the voucher', {
            tournamentId, targetTournamentId: targetTournament.id, entryId: existingMatch.id, code: stampErr.code, message: stampErr.message,
          });
          return res.status(500).json({
            success: false,
            error: { code: 'DB_ERROR', message: 'Failed To Attach The Voucher To The Existing Entry' },
          });
        }
        if (!stamped) {
          return res.status(409).json({
            success: false,
            error: { code: 'ENTRY_CHANGED', message: 'The Target Registration Changed. Refresh Before Issuing This Voucher' },
          });
        }
        autoRegistered = true;
        targetEntryId = existingMatch.id || null;
      } else {
        const maxCap = Number(targetTournament.max_entries) || 0;
        const liveCount = (Array.isArray(targetEntries) ? targetEntries : []).length;
        if (maxCap > 0 && Math.max(liveCount, Number(targetTournament.current_entries) || 0) >= maxCap) {
          return res.status(409).json({
            success: false,
            error: { code: 'TOURNAMENT_FULL', message: 'Target Tournament Is At Full Capacity' },
          });
        }

        const { data: createdEntry, error: regErr } = await supabase
          .from('commander_tournament_entries')
          .insert({
            tournament_id: targetTournament.id,
            player_id: playerId,
            player_name: playerName,
            registration_method: 'app',
            status: 'registered',
            current_chips: Number(targetTournament.starting_chips) || 0,
            metadata: {
              voucher_code: voucherCode,
              satellite_voucher_code: voucherCode,
              satellite_source_tournament_id: tournamentId,
              satellite_source_tournament_name: tournament.name || 'Satellite',
              buyin_settlement: voucherSettlement,
              issued_at: nowIso,
              issued_by: staff.id || null,
            },
          })
          .select('id')
          .maybeSingle();

        if (regErr) {
          console.error('[satellite-tickets] target auto-register insert failed', {
            tournamentId,
            targetTournamentId: targetTournament.id,
            code: regErr.code,
            message: regErr.message,
          });
          return res.status(500).json({
            success: false,
            error: { code: 'DB_ERROR', message: 'Failed To Auto-Register Player In Target Event' },
          });
        }

        autoRegistered = true;
        targetEntryId = createdEntry?.id || null;
      }
    }

    const ticket = {
      id: crypto.randomUUID(),
      voucher_code: voucherCode,
      player_name: playerName,
      player_id: playerId,
      target_tournament_id: targetTournament?.id || targetTournamentId || null,
      target_tournament_name: targetTournamentName,
      buyin_value: buyinValue,
      issued_at: nowIso,
      issued_by: issuedBy,
      status: autoRegistered ? 'redeemed' : 'issued',
      ...(targetEntryId ? { target_entry_id: targetEntryId } : {}),
    };

    // Dual-write issued voucher (with explicit voucher_code, player_id & metadata) to dedicated SQL satellite tickets table
    const dedicatedPayload = {
      id: ticket.id,
      venue_id: toVenueIdInt(tournament.venue_id),
      source_tournament_id: toUuidOrNull(tournamentId),
      target_tournament_id: toUuidOrNull(ticket.target_tournament_id),
      member_id: toUuidOrNull(body.member_id || null),
      player_id: toUuidOrNull(playerId),
      voucher_code: voucherCode,
      holder_name: playerName,
      ticket_value_cents: toCents(buyinValue),
      status: ticket.status,
      issued_at: nowIso,
      redeemed_at: autoRegistered ? nowIso : null,
      metadata: {
        voucher_code: voucherCode,
        target_tournament_name: targetTournamentName,
        issued_by: issuedBy,
        ...(targetEntryId ? { target_entry_id: targetEntryId } : {}),
      },
    };
    const { error: directDedErr } = await supabase
      .from('commander_satellite_tickets')
      .upsert(dedicatedPayload, { onConflict: 'id' });
    if (directDedErr) {
      await insertDedicatedRow(supabase, 'satellite_tickets', dedicatedPayload);
    }

    const nextTickets = [...existingTickets, ticket];
    const nextSettings = {
      ...existingSettings,
      satellite_tickets: nextTickets,
    };

    let casUpdate = supabase
      .from('commander_tournaments')
      .update({ settings: nextSettings })
      .eq('id', tournamentId)
      .eq('venue_id', tournament.venue_id);
    casUpdate = tournament.settings == null
      ? casUpdate.is('settings', null)
      : casUpdate.eq('settings', JSON.stringify(tournament.settings));

    const { data: casUpdatedRow, error: updateErr } = await casUpdate.select('id').maybeSingle();

    if (updateErr) {
      console.error('[satellite-tickets] tournament settings update failed', {
        tournamentId,
        code: updateErr.code,
        message: updateErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Save Satellite Voucher' },
      });
    }
    if (!casUpdatedRow) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'SATELLITE_CONCURRENT_MODIFICATION',
          message: 'Satellite Voucher List Changed Concurrently. Please Retry Issuance',
        },
      });
    }

    // Best-effort audit entry in commander_activity_log
    try {
      const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
        venue_id: tournament.venue_id,
        event_type: 'satellite_ticket_issued',
        message: `Satellite Voucher ${voucherCode} Issued To ${playerName} For ${targetTournamentName}`,
        detail: `Value: $${buyinValue.toLocaleString()} | Status: ${ticket.status === 'redeemed' ? 'Redeemed (Auto-Registered)' : 'Issued'}`,
        actor_id: staff.id || null,
        actor_name: issuedBy,
        metadata: {
          source_tournament_id: tournamentId,
          ticket_id: ticket.id,
          voucher_code: voucherCode,
          player_id: playerId,
          player_name: playerName,
          target_tournament_id: ticket.target_tournament_id,
          target_tournament_name: targetTournamentName,
          buyin_value: buyinValue,
          auto_registered: autoRegistered,
          target_entry_id: targetEntryId,
        },
      });
      if (logInsertErr) {
        console.warn('[satellite-tickets] activity log insert warning:', logInsertErr?.message || logInsertErr);
      }
    } catch (logErr) {
      console.warn('[satellite-tickets] activity log warning:', logErr?.message || logErr);
    }

    return res.status(201).json({
      success: true,
      data: {
        ticket: attachSignedSatelliteQr(ticket, tournament.venue_id, tournamentId),
        auto_registered: autoRegistered,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[satellite-tickets] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
