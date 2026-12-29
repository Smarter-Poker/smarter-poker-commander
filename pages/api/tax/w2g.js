// @ts-check
/**
 * W-2G Tax Compliance API
 * GET /api/commander/tax/w2g - List tax events for venue, YTD player summary & venue payer details
 * POST /api/commander/tax/w2g - Generate W-2G for a tax event OR create manual reportable jackpot/promo event
 * PATCH /api/commander/tax/w2g - Update tax event (acknowledge, notes, withholding status)
 *
 * IRS W-2G: Required for poker tournament winnings > $5,000 (net of buy-in) and reportable jackpots.
 * Backup Federal Withholding: 24% when winner does not furnish a TIN.
 */
import crypto from 'node:crypto';
import { getTournamentInvestment } from '../../../src/lib/commander/tournamentInvestment.server';
import {
  TinCryptoError,
  encryptTinV1,
  computeTinHmacSha256,
  extractTinLast4,
  sanitizeTaxEventRecord,
} from '../../../src/lib/commander/tinCrypto';
import { verifyDualCustody } from '../../../src/lib/commander/dualCustody';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, isDateKey, yearOfKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { CASHIER_VIEW_ROLES, denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { logAudit } from '../../../src/lib/commander/audit';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';
import { enforceRealtimeOfacPayoutGate } from '../../../src/lib/commander/fincenSarAndOfac';
import {
  W2G_DELIVERY_METHODS,
  extractW2gDeliveryTag,
  stripW2gDeliveryTags,
  stripW2gInternalTags,
  parseW2gDeliveryReceipt,
  stampW2gDeliveryNotes,
  buildIrsIrisW2gCsv,
  buildIrsFireW2gText,
} from '../../../src/lib/commander/irsEfileExport';
import {
  aggregateVenuePromo1099Misc,
  buildVenue1099MiscCsv,
} from '../../../src/lib/commander/promo1099MiscAggregator';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';

export { csvSafeCell };

const W2G_WRITE_ROLES = Object.freeze(['owner', 'manager', 'admin', 'gm']);
const W2G_READ_ROLES = Object.freeze([...MANAGER_ROLES, 'gm', 'cashier']);

function hasW2gWriteRole(staff) {
  return W2G_WRITE_ROLES.includes(String(staff?.role || '').trim().toLowerCase());
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tax/w2g');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

import { BACKUP_WITHHOLDING_RATE, backupWithholdingAmount, backupWithholdingRequired, normalizeTinStatus } from '../../../src/lib/commander/w2gRules';

// 24% backup withholding (no TIN furnished): on the full winnings for a poker
// tournament, net of any wager otherwise (src/lib/commander/w2gRules.js).
const FEDERAL_WITHHOLDING_RATE = BACKUP_WITHHOLDING_RATE;
// The most events one tax year reads (r3 sweep 2026-12-11). The year used to
// be one request with .limit(5000), which PostgREST cuts to 1,000 rows
// without saying, so the 1096 totals of a busy room silently dropped events
// and `year_truncated` could never be true. It is now read 1,000 a page.
export const YEAR_EVENT_CAP = 50000;
const PROFILE_CHUNK = 100;
const ALLOWED_EVENT_TYPES = [
  'tournament_win',
  'high_hand',
  'bad_beat_jackpot',
  'promotion',
  'cash_jackpot',
  'other',
];

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatVenueAddress(venue) {
  if (!venue) return '';
  const parts = [
    venue.address,
    venue.city,
    [venue.state, venue.zip].filter(Boolean).join(' '),
  ].filter(Boolean);
  return parts.join(', ').trim();
}

function extractNotePlayerName(notes) {
  if (!notes) return '';
  const m = String(notes).match(/\[Player:\s*([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

function wagerTypeLabel(eventType) {
  switch (eventType) {
    case 'high_hand': return 'High Hand Promotion';
    case 'bad_beat_jackpot': return 'Bad Beat Jackpot';
    case 'promotion': return 'Poker Room Promotion';
    case 'cash_jackpot': return 'Cash Game Jackpot';
    case 'other': return 'Gambling Winnings';
    case 'tournament_win':
    default:
      return 'Poker Tournament';
  }
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Tax Records')) return;
    // H-14: Restrict W-2G winner tax records strictly to MANAGER_ROLES / gm / cashier (never floor/dualrate/dealer/brush)
    if (denyUnlessRole(res, staff, W2G_READ_ROLES, 'Tax Records')) return;

    if (req.method === 'GET') return listTaxEvents(req, res, staff);
    if (req.method === 'POST') {
      if (req.body?.action === 'create_event') return createManualTaxEvent(req, res, staff);
      if (req.body?.action === 'save_payer') return savePayerDetails(req, res, staff);
      if (req.body?.action === 'record_delivery') return recordW2gDelivery(req, res, staff);
      if (req.body?.action === 'read_print_worksheet') return generateW2G(req, res, staff, { reprint: true });
      return generateW2G(req, res, staff);
    }
    if (req.method === 'PATCH') return updateTaxEvent(req, res, staff);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] tax/w2g:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
  }
}

async function listTaxEvents(req, res, staff) {
  const { year, w2g_generated, limit, format } = req.query;
  const venueId = req.query.venue_id || staff.venue_id;
  const exportFormat = typeof format === 'string' && format.trim() ? format.trim().toLowerCase() : 'json';

  if (!['json', 'iris-csv', 'fire-txt', '1099-misc-csv'].includes(exportFormat)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_FORMAT', message: 'Format Must Be JSON, IRIS-CSV, FIRE-TXT, Or 1099-MISC-CSV' },
    });
  }
  if (exportFormat !== 'json') {
    if (denyExportPermission(res, staff, 'w2g', 'IRS W-2G Batch E-File Export')) return;
  }

  if (!venueId) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' } });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Tax Events')) return;

  try {
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const currentYear = yearOfKey(businessDateKey(new Date(), timeZone, rolloverHour)) || new Date().getFullYear();
    const targetYear = parseInt(year, 10) || currentYear;

    const yearRead = readAllPages(() => getSupabase()
      .from('commander_tax_events')
      .select(`
        id, venue_id, player_id, member_id, event_type, event_date,
        gross_amount, buy_in, net_amount,
        withholding_required, withholding_amount, withholding_rate,
        tin_status, tin_status_at, tin_last4,
        signature_sha256, signed_at, dual_custody_staff_id,
        w2g_generated, w2g_document_url,
        player_acknowledged, acknowledged_at,
        notes, created_at
      `)
      .eq('venue_id', venueId)
      .gte('event_date', `${targetYear}-01-01`)
      .lte('event_date', `${targetYear}-12-31`), { maxRows: YEAR_EVENT_CAP })
      .then((r) => ({ data: sortRows(r.rows, [['event_date', 'desc'], ['created_at', 'desc']]), truncated: r.truncated, error: null }))
      .catch((error) => ({ data: null, truncated: false, error }));

    // The whole tax year is always read. The Pending / Generated filter and the
    // caller's limit shape only the returned list: the summary and the
    // per-player totals used to be computed from the filtered, 200-row page, so
    // choosing "Pending" made the annual 1096 figures drop every generated form.

    const [eventsRes, venueRes, settingsRes, promo1099Report] = await Promise.all([
      yearRead,
      getSupabase()
        .from('poker_venues')
        .select('id, name, address, city, state, zip')
        .eq('id', venueId)
        .maybeSingle(),
      getSupabase()
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
      aggregateVenuePromo1099Misc(getSupabase(), { venueId, year: targetYear }),
    ]);

    if (eventsRes.error) throw eventsRes.error;
    if (venueRes.error) throw venueRes.error;
    if (settingsRes.error) throw settingsRes.error;

    const yearEvents = eventsRes.data || [];
    const venue = venueRes.data || null;
    const savedTaxConfig = settingsRes.data?.desk_customization?.tax_payer || {};

    // Enrich with player names
    const playerIds = [...new Set(yearEvents.map((e) => e.player_id).filter(Boolean))];
    const playerMap = {};
    for (let i = 0; i < playerIds.length; i += PROFILE_CHUNK) {
      const chunk = playerIds.slice(i, i + PROFILE_CHUNK);
      const { data: profiles, error: profilesErr } = await getSupabase()
        .from('profiles')
        .select('id, display_name, full_name')
        .in('id', chunk);
      if (profilesErr) throw profilesErr;
      (profiles || []).forEach((p) => {
        playerMap[p.id] = p.full_name || p.display_name || 'Unknown Player';
      });
    }

    const enriched = yearEvents.map((rawEvt) => {
      const e = sanitizeTaxEventRecord(rawEvt);
      const receipt = parseW2gDeliveryReceipt(e);
      return {
        ...e,
        player_name: playerMap[e.player_id] || extractNotePlayerName(e.notes) || 'Unknown Player',
        delivery_method: receipt.delivery_method,
        delivered_by: receipt.delivered_by,
        delivered_by_name: receipt.delivered_by_name,
        delivery_receipt: receipt,
      };
    });
    const listLimit = Math.min(Math.max(parseInt(limit, 10) || YEAR_EVENT_CAP, 1), YEAR_EVENT_CAP);
    const listed = enriched
      .filter((e) => (w2g_generated === 'true' ? e.w2g_generated : w2g_generated === 'false' ? !e.w2g_generated : true))
      .slice(0, listLimit);

    const venueDetails = {
      id: venueId,
      name: savedTaxConfig.payer_name || venue?.name || '',
      address: savedTaxConfig.payer_address || formatVenueAddress(venue),
      city: venue?.city || '',
      state: venue?.state || '',
      zip: venue?.zip || '',
      payer_ein: savedTaxConfig.payer_ein || '',
    };

    if (exportFormat === '1099-misc-csv') {
      const reportableRecipients = promo1099Report.recipients.filter((r) => r.requires_1099_misc);
      await logExportAudit(getSupabase(), {
        venueId,
        staff,
        exportType: 'w2g',
        format: '1099-misc-csv',
        dateFrom: `${targetYear}-01-01`,
        dateTo: `${targetYear}-12-31`,
        rowCount: reportableRecipients.length,
        action: 'export_1099_misc_csv',
        targetType: 'commander_promotion_awards',
        targetId: String(targetYear),
        req,
      });
      const csv1099 = buildVenue1099MiscCsv({
        year: targetYear,
        payerName: venueDetails.name,
        payerEin: venueDetails.payer_ein,
        recipients: promo1099Report.recipients,
      });
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="irs-1099-misc-promos-${targetYear}.csv"`);
      return res.status(200).send(csv1099);
    }

    if (exportFormat === 'iris-csv' || exportFormat === 'fire-txt') {
      await logExportAudit(getSupabase(), {
        venueId,
        staff,
        exportType: 'w2g',
        format: exportFormat,
        dateFrom: `${targetYear}-01-01`,
        dateTo: `${targetYear}-12-31`,
        rowCount: listed.length,
        action: exportFormat === 'iris-csv' ? 'export_w2g_iris_csv' : 'export_w2g_fire_txt',
        targetType: 'commander_tax_events',
        targetId: String(targetYear),
        req,
      });

      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (exportFormat === 'iris-csv') {
        const csv = buildIrsIrisW2gCsv(listed, venueDetails);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="irs-iris-w2g-${targetYear}.csv"`);
        return res.status(200).send(csv);
      }
      const fire = buildIrsFireW2gText(listed, venueDetails, { year: targetYear });
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="irs-fire-w2g-${targetYear}.txt"`);
      return res.status(200).send(fire);
    }

    // P0-45 FIX: Every reportable event not yet generated is W-2G pending,
    // regardless of whether 24% backup withholding was triggered.
    const summary = {
      total_events: enriched.length,
      total_gross: roundMoney(enriched.reduce((s, e) => s + (parseFloat(e.gross_amount) || 0), 0)),
      total_net: roundMoney(enriched.reduce((s, e) => s + (parseFloat(e.net_amount) || 0), 0)),
      total_withholding: roundMoney(enriched.reduce((s, e) => s + (parseFloat(e.withholding_amount) || 0), 0)),
      w2g_generated_count: enriched.filter((e) => e.w2g_generated).length,
      w2g_pending_count: enriched.filter((e) => !e.w2g_generated).length,
      acknowledged_count: enriched.filter((e) => e.player_acknowledged).length,
      year_truncated: Boolean(eventsRes.truncated),
    };

    // P1-18: YTD per-player totals for 1096 / CPA summary
    const ytdMap = new Map();
    enriched.forEach((e) => {
      const key = e.player_id ? `id:${e.player_id}` : `name:${String(e.player_name).toLowerCase()}`;
      if (!ytdMap.has(key)) {
        ytdMap.set(key, {
          player_id: e.player_id || null,
          player_name: e.player_name,
          events_count: 0,
          total_gross: 0,
          total_buyin: 0,
          total_net: 0,
          total_withholding: 0,
          filed_count: 0,
          pending_count: 0,
        });
      }
      const row = ytdMap.get(key);
      row.events_count++;
      row.total_gross = roundMoney(row.total_gross + (parseFloat(e.gross_amount) || 0));
      row.total_buyin = roundMoney(row.total_buyin + (parseFloat(e.buy_in) || 0));
      row.total_net = roundMoney(row.total_net + (parseFloat(e.net_amount) || 0));
      row.total_withholding = roundMoney(row.total_withholding + (parseFloat(e.withholding_amount) || 0));
      if (e.w2g_generated) row.filed_count++;
      else row.pending_count++;
    });

    const ytdByPlayer = [...ytdMap.values()].sort((a, b) => b.total_net - a.total_net);

    return res.status(200).json({
      success: true,
      data: {
        events: listed,
        summary,
        ytd_by_player: ytdByPlayer,
        promo_1099_misc: promo1099Report,
        venue: {
          id: venueId,
          name: savedTaxConfig.payer_name || venue?.name || '',
          address: savedTaxConfig.payer_address || formatVenueAddress(venue),
          payer_ein: savedTaxConfig.payer_ein || '',
        },
        year: targetYear,
      },
    });
  } catch (error) {
    console.warn('List tax events error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Load Tax Events' } });
  }
}

/**
 * Save the payer's legal name, EIN and address on their own. They used to be
 * stored only as a side effect of generating a form, so a room that set them up
 * before its first reportable win lost the name and address on reload.
 */
async function savePayerDetails(req, res, staff) {
  if (!hasW2gWriteRole(staff)) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Manager Role Required' } });
  }
  const { venue_id, payer_name, payer_ein, payer_address } = req.body || {};
  const resolvedVenueId = venue_id || staff.venue_id;
  if (!resolvedVenueId) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' } });
  }
  if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Tax Payer Details')) return;

  const name = String(payer_name || '').trim().slice(0, 200);
  const ein = String(payer_ein || '').trim();
  const address = String(payer_address || '').trim().slice(0, 300);
  if (ein && !/^\d{2}-?\d{7}$/.test(ein)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Enter The EIN As 12-3456789' } });
  }
  const normalizedEin = ein ? `${ein.replace('-', '').slice(0, 2)}-${ein.replace('-', '').slice(2)}` : '';

  try {
    const { error } = await setDeskKey(getSupabase(), {
      venueId: resolvedVenueId,
      path: ['tax_payer'],
      value: { payer_name: name, payer_ein: normalizedEin, payer_address: address },
      updatedBy: null,
    });
    if (error) throw error;
    return res.status(200).json({
      success: true,
      data: {
        venue: { id: resolvedVenueId, name, payer_ein: normalizedEin, address },
        message: 'Payer Details Saved',
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Save payer details error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Save Payer Details' } });
  }
}

async function createManualTaxEvent(req, res, staff) {
  if (!hasW2gWriteRole(staff)) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Manager Role Required' } });
  }

  const {
    venue_id,
    player_id,
    member_id,
    player_name,
    event_type = 'high_hand',
    event_date,
    gross_amount,
    buy_in = 0,
    withholding_required = false,
    tin_status,
    tin,
    raw_tin,
    signature_data,
    signature_svg,
    signature_sha256: explicitSigSha,
    dual_custody_staff_id: rawDualStaffId,
    notes = '',
  } = req.body || {};

  const resolvedVenueId = venue_id || staff.venue_id;
  if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Tax Event')) return;

  const gross = roundMoney(gross_amount);
  const wager = Math.max(0, roundMoney(buy_in));
  if (!(gross > 0)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Gross Winnings Must Be Greater Than Zero' } });
  }
  const safePlayerName = player_name
    ? stripW2gInternalTags(player_name).replace(/[\[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  if (!player_id && !safePlayerName) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Winner Name Is Required' } });
  }

  let resolvedOfacName = safePlayerName;
  if (gross >= 10000 && !resolvedOfacName && player_id) {
    const { data: profRow, error: profErr } = await getSupabase()
      .from('profiles')
      .select('display_name, full_name')
      .eq('id', player_id)
      .maybeSingle();
    if (profErr) console.warn('[tax/w2g] OFAC profile lookup warning:', profErr.message || profErr);
    resolvedOfacName = profRow?.full_name || profRow?.display_name || '';
  }

  if (gross >= 10000) {
    const ofacGate = await enforceRealtimeOfacPayoutGate(getSupabase(), {
      venueId: resolvedVenueId,
      fullName: resolvedOfacName,
      amountDollars: gross,
      playerId: player_id || null,
      actorStaff: staff,
      reqBody: req.body,
      sourceContext: 'w2g_create_event',
    });
    if (!ofacGate.allowed) {
      return res.status(ofacGate.status).json(ofacGate.body);
    }
  }

  const safeType = ALLOWED_EVENT_TYPES.includes(event_type) ? event_type : 'other';
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), resolvedVenueId);
  const safeDate = isDateKey(String(event_date || ''))
    ? String(event_date)
    : businessDateKey(new Date(), timeZone, rolloverHour);
  const net = roundMoney(Math.max(0, gross - wager));
  let encryptedTinFields = {};
  const suppliedTin = tin ?? raw_tin ?? null;
  if (suppliedTin !== null && suppliedTin !== undefined && String(suppliedTin).trim() !== '') {
    try {
      encryptedTinFields = {
        tin_last4: extractTinLast4(suppliedTin),
        tin_hmac_sha256: computeTinHmacSha256(suppliedTin, { venueId: resolvedVenueId }),
        tin_ciphertext_v1: encryptTinV1(suppliedTin, { venueId: resolvedVenueId }),
      };
    } catch (tinErr) {
      if (tinErr instanceof TinCryptoError) {
        const status = tinErr.code === 'TIN_KEY_MISSING' ? 503 : 422;
        return res.status(status).json({
          success: false,
          code: tinErr.code,
          error: { code: tinErr.code, message: tinErr.message },
        });
      }
      throw tinErr;
    }
  }

  const effectiveTinStatus = encryptedTinFields.tin_ciphertext_v1
    ? 'on_file'
    : (tin_status === undefined ? null : normalizeTinStatus(tin_status));
  if (!encryptedTinFields.tin_ciphertext_v1 && tin_status !== undefined && tin_status !== null && !effectiveTinStatus) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Taxpayer ID Status Must Be On File Or Refused' } });
  }
  const withhold = effectiveTinStatus ? backupWithholdingRequired(effectiveTinStatus) : Boolean(withholding_required);
  const withholdAmt = withhold ? backupWithholdingAmount(safeType, gross, net) : 0;

  let resolvedSigSha = null;
  let resolvedSignedAt = null;
  const rawSigPayload = signature_svg || signature_data || null;
  if (rawSigPayload && typeof rawSigPayload === 'string' && rawSigPayload.trim()) {
    resolvedSigSha = crypto.createHash('sha256').update(rawSigPayload.trim(), 'utf8').digest('hex');
    resolvedSignedAt = new Date().toISOString();
  } else if (typeof explicitSigSha === 'string' && /^[0-9a-f]{64}$/i.test(explicitSigSha.trim())) {
    resolvedSigSha = explicitSigSha.trim().toLowerCase();
    resolvedSignedAt = new Date().toISOString();
  }

  let verifiedDualStaffId = null;
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (req.body?.dual_custody_pin || req.body?.second_manager_pin || req.headers?.['x-approver-pin']) {
    const dualCheck = await verifyDualCustody(getSupabase(), {
      venueId: resolvedVenueId,
      actorStaff: staff,
      terminalStaff: staff,
      req,
      forceDualCustody: true,
      what: 'W-2G TIN Verification',
    });
    if (!dualCheck.verified) {
      return res.status(dualCheck.status || 403).json(dualCheck.body || {
        success: false,
        error: { code: 'DUAL_CUSTODY_REQUIRED', message: 'Valid Second Supervisor PIN Required' },
      });
    }
    if (dualCheck.approval?.approver_id && uuidRe.test(String(dualCheck.approval.approver_id))) {
      verifiedDualStaffId = String(dualCheck.approval.approver_id);
    }
  } else if (rawDualStaffId && uuidRe.test(String(rawDualStaffId).trim())) {
    verifiedDualStaffId = String(rawDualStaffId).trim();
  }

  const safeMemberId = member_id && uuidRe.test(String(member_id).trim()) ? String(member_id).trim() : null;

  const trimmedNotes = stripW2gInternalTags(notes);
  const taggedNotes = !player_id && safePlayerName
    ? `[Player: ${safePlayerName}]${trimmedNotes ? ` ${trimmedNotes}` : ''}`
    : (trimmedNotes || null);

  try {
    const { data: created, error } = await getSupabase()
      .from('commander_tax_events')
      .insert({
        venue_id: resolvedVenueId,
        player_id: player_id || null,
        ...(safeMemberId ? { member_id: safeMemberId } : {}),
        event_type: safeType,
        event_date: safeDate,
        gross_amount: gross,
        buy_in: wager,
        net_amount: net,
        withholding_required: withhold,
        withholding_rate: withhold ? FEDERAL_WITHHOLDING_RATE : null,
        withholding_amount: withhold ? withholdAmt : 0,
        tin_status: effectiveTinStatus,
        tin_status_at: effectiveTinStatus ? new Date().toISOString() : null,
        tin_status_by: effectiveTinStatus ? (staff.id || null) : null,
        ...encryptedTinFields,
        ...(resolvedSigSha ? { signature_sha256: resolvedSigSha, signed_at: resolvedSignedAt } : {}),
        ...(verifiedDualStaffId ? { dual_custody_staff_id: verifiedDualStaffId } : {}),
        w2g_generated: false,
        notes: taggedNotes,
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    return res.status(201).json({
      success: true,
      data: {
        event: {
          ...sanitizeTaxEventRecord(created),
          player_name: safePlayerName || 'Unknown Player',
        },
        message: 'Taxable Event Recorded',
      },
    });
  } catch (error) {
    console.warn('Create manual tax event error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Create Tax Event' } });
  }
}

async function generateW2G(req, res, staff, { reprint = false } = {}) {
  const { tax_event_id, payer_name, payer_ein, payer_address, save_payer_info } = req.body || {};

  if (!tax_event_id) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Tax Event ID Is Required' } });
  }

  if (!hasW2gWriteRole(staff)) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Manager Role Required' } });
  }

  try {
    const { data: event, error: fetchErr } = await getSupabase()
      .from('commander_tax_events')
      .select('*')
      .eq('id', tax_event_id)
      .maybeSingle();

    if (fetchErr || !event) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tax Event Not Found' } });
    }
    if (denyCrossVenue(res, staff, event, 'Tax Event')) return;

    if (reprint && !event.w2g_generated) {
      return res.status(409).json({
        success: false,
        error: { code: 'W2G_NOT_GENERATED', message: 'Generate This Tax Worksheet Before Reprinting' },
      });
    }

    // A W-2G needs the winner's TIN, or backup withholding when it was refused.
    // Until the window records which, the form is not generated (2026-12-11).
    if (!normalizeTinStatus(event.tin_status)) {
      return res.status(409).json({
        success: false,
        error: { code: 'TIN_STATUS_REQUIRED', message: 'Record Whether The Winner Furnished A Taxpayer ID Before Generating The W-2G' },
      });
    }

    let playerName = extractNotePlayerName(event.notes) || 'Unknown Player';
    if (event.player_id) {
      const { data: profile, error: profileErr } = await getSupabase()
        .from('profiles')
        .select('display_name, full_name')
        .eq('id', event.player_id)
        .maybeSingle();
      if (profileErr) console.error('[tax/w2g] profile lookup failed:', profileErr.message || profileErr);
      if (profile?.full_name || profile?.display_name) {
        playerName = profile.full_name || profile.display_name;
      }
    }

    const [venueRes, settingsRes] = await Promise.all([
      getSupabase()
        .from('poker_venues')
        .select('name, address, city, state, zip')
        .eq('id', event.venue_id)
        .maybeSingle(),
      getSupabase()
        .from('commander_venue_settings')
        .select('desk_customization, club_logo_url')
        .eq('venue_id', event.venue_id)
        .maybeSingle(),
    ]);

    const venue = venueRes.data || null;
    const savedTaxConfig = settingsRes.data?.desk_customization?.tax_payer || {};
    const venueAddress = formatVenueAddress(venue);

    const resolvedPayerName = String(payer_name || savedTaxConfig.payer_name || venue?.name || 'Venue').trim();
    const resolvedPayerEin = String(payer_ein || savedTaxConfig.payer_ein || '').trim();
    const resolvedPayerAddress = String(payer_address || savedTaxConfig.payer_address || venueAddress).trim();

    // Persist payer EIN / legal business name into venue settings JSONB if requested
    if (!reprint && save_payer_info && (resolvedPayerEin || resolvedPayerName || resolvedPayerAddress)) {
      // 2026-12-10 (lane CMD-RPC): only tax_payer is set, under the row lock
      // (fn_commander_desk_patch); the rest of desk_customization is not
      // rewritten from the copy read above.
      const { error: savePayerErr } = await setDeskKey(getSupabase(), {
        venueId: event.venue_id,
        path: ['tax_payer'],
        value: {
          payer_name: resolvedPayerName,
          payer_ein: resolvedPayerEin,
          payer_address: resolvedPayerAddress,
        },
        updatedBy: null,
      });
      if (savePayerErr) throw savePayerErr;
    }

    const grossAmount = parseFloat(event.gross_amount) || 0;
    if (!reprint && grossAmount >= 10000) {
      const ofacGate = await enforceRealtimeOfacPayoutGate(getSupabase(), {
        venueId: event.venue_id,
        fullName: playerName,
        amountDollars: grossAmount,
        playerId: event.player_id || null,
        actorStaff: staff,
        reqBody: req.body,
        sourceContext: 'w2g_generate',
      });
      if (!ofacGate.allowed) {
        return res.status(ofacGate.status).json(ofacGate.body);
      }
    }
    const buyIn = parseFloat(event.buy_in || 0) || 0;
    const storedNet = event.net_amount === null || event.net_amount === undefined
      ? null
      : parseFloat(event.net_amount);
    const netWinnings = Number.isFinite(storedNet) ? storedNet : roundMoney(grossAmount - buyIn);

    // Box 4 follows the recorded taxpayer-ID answer (r3 sweep 2026-12-11).
    // It used to follow the stored withholding_required flag, which the old
    // manual switch could leave saying the opposite of tin_status (on file
    // and withheld, or refused and not withheld).
    const withholdingRequired = backupWithholdingRequired(event.tin_status);
    const withholdingRate = withholdingRequired ? FEDERAL_WITHHOLDING_RATE : 0;
    const withholdingAmount = withholdingRequired
      ? backupWithholdingAmount(event.event_type || 'tournament_win', grossAmount, netWinnings)
      : 0;

    let tournamentName = null;
    let totalInvested = null;
    if (event.tournament_id) {
      const { data: tournament, error: tournamentError } = await getSupabase()
        .from('commander_tournaments').select('id, venue_id, name, settings, parent_tournament_id')
        .eq('id', event.tournament_id).eq('venue_id', event.venue_id).maybeSingle();
      if (tournamentError) throw tournamentError;
      tournamentName = tournament?.name || null;
      if (tournament && event.entry_id) {
        const { data: entry, error: entryError } = await getSupabase()
          .from('commander_tournament_entries').select('id, tournament_id, player_id, status, total_invested, metadata')
          .eq('id', event.entry_id).eq('tournament_id', tournament.id).maybeSingle();
        if (entryError) throw entryError;
        if (entry && (!event.player_id || event.player_id === entry.player_id)) {
          totalInvested = await getTournamentInvestment(getSupabase(), tournament, entry);
        }
      }
    }

    const wagerLabel = wagerTypeLabel(event.event_type);

    const w2gData = {
      box1_gross_winnings: netWinnings,
      box1_reportable_winnings: netWinnings,
      box2_date_won: event.event_date,
      box3_wager_type: wagerLabel,
      box4_federal_withheld: withholdingAmount,
      box5_transaction: tournamentName
        ? `${tournamentName} / ${resolvedPayerName}`
        : `${wagerLabel} - Proceeds: $${grossAmount.toFixed(2)}, Wager: $${buyIn.toFixed(2)}`,
      box6_race: '',
      box7_identical_winnings: 0,
      box8_cashier: '',
      gross_proceeds: grossAmount,
      wager: buyIn,
      ...(event.event_type === 'tournament_win' ? { total_invested: totalInvested } : {}),
      withholding_required: withholdingRequired,
      payer_name: resolvedPayerName,
      payer_ein: resolvedPayerEin,
      payer_address: resolvedPayerAddress,
      winner_name: playerName,
      tin_status: event.tin_status,
      club_name: venue?.name || resolvedPayerName,
      club_logo_url: settingsRes.data?.club_logo_url || null,
      prepared_by: staff.display_name || (staff.id ? `Staff ID ${staff.id}` : ''),
      tax_event_id: event.id,
      tax_year: yearOfKey(event.event_date),
      generated_at: new Date().toISOString(),
    };

    if (reprint) {
      const response = { success: true, data: { w2g: w2gData } };
      return res.status(200).json(response);
    }

    const { data: updated, error: updateErr } = await getSupabase()
      .from('commander_tax_events')
      .update({
        w2g_generated: true,
        withholding_required: withholdingRequired,
        withholding_amount: withholdingAmount,
        withholding_rate: withholdingRequired ? withholdingRate : null,
        net_amount: netWinnings,
        w2g_document_url: `w2g://${tax_event_id}`,
      })
      .eq('id', tax_event_id)
      .select()
      .maybeSingle();

    if (updateErr) throw updateErr;

    return res.status(200).json({
      success: true,
      data: {
        w2g: w2gData,
        tax_event: sanitizeTaxEventRecord(updated),
        message: `W-2G Generated For ${playerName}. Reportable Net $${netWinnings.toFixed(2)} (Proceeds $${grossAmount.toFixed(2)} Less Wager $${buyIn.toFixed(2)}), $${withholdingAmount.toFixed(2)} Withheld.`,
      },
    });
  } catch (error) {
    console.warn('Generate W2G error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Generate W-2G' } });
  }
}

async function recordW2gDelivery(req, res, staff) {
  const { tax_event_id, delivery_method = 'handed', notes } = req.body || {};
  if (!tax_event_id) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Tax Event ID Is Required' } });
  }
  if (!hasW2gWriteRole(staff)) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Manager Role Required' } });
  }
  const normalizedMethod = String(delivery_method || '').trim().toLowerCase();
  if (!W2G_DELIVERY_METHODS.includes(normalizedMethod)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Delivery Method Must Be Printed, Handed, Or Emailed' },
    });
  }

  try {
    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_tax_events')
      .select('id, venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount, notes, w2g_generated, player_acknowledged, acknowledged_at')
      .eq('id', tax_event_id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tax Event Not Found' } });
    }
    if (denyCrossVenue(res, staff, existing, 'Tax Event')) return;

    if (!existing.w2g_generated) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'W2G_NOT_GENERATED',
          message: 'Generate Form W-2G Before Recording Player Delivery Receipt',
        },
      });
    }

    const nowIso = new Date().toISOString();
    const deliveredById = staff.id != null ? String(staff.id) : null;
    const deliveredByName = staff.display_name || staff.name || 'Manager';
    const baseNotes = notes !== undefined ? stripW2gInternalTags(notes) : stripW2gInternalTags(existing.notes);
    const rawExistingPlayer = !existing.player_id ? extractNotePlayerName(existing.notes) : '';
    const existingPlayerTag = rawExistingPlayer
      ? stripW2gInternalTags(rawExistingPlayer).replace(/[\[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim()
      : '';
    let preservedNotes = baseNotes || '';
    if (existingPlayerTag) {
      preservedNotes = preservedNotes ? `[Player: ${existingPlayerTag}] ${preservedNotes}` : `[Player: ${existingPlayerTag}]`;
    }
    const stampedNotes = stampW2gDeliveryNotes(preservedNotes, {
      deliveryMethod: normalizedMethod,
      deliveredById,
      deliveredByName,
      deliveredAt: nowIso,
    });

    const { data: updated, error: updateErr } = await getSupabase()
      .from('commander_tax_events')
      .update({
        player_acknowledged: true,
        acknowledged_at: nowIso,
        notes: stampedNotes,
      })
      .eq('id', tax_event_id)
      .select()
      .maybeSingle();

    if (updateErr) throw updateErr;

    const receipt = parseW2gDeliveryReceipt(updated || {
      player_acknowledged: true,
      acknowledged_at: nowIso,
      notes: stampedNotes,
    });

    await logAudit({
      venueId: existing.venue_id,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'w2g_delivery_recorded',
      actionCategory: 'admin',
      targetType: 'tax_event',
      targetId: String(tax_event_id),
      changes: {
        player_acknowledged: true,
        acknowledged_at: nowIso,
        delivery_method: normalizedMethod,
        delivered_by: deliveredById,
        delivered_by_name: deliveredByName,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        event: {
          ...sanitizeTaxEventRecord(updated || existing),
          delivery_method: receipt.delivery_method,
          delivered_by: receipt.delivered_by,
          delivered_by_name: receipt.delivered_by_name,
          delivery_receipt: receipt,
        },
        delivery_receipt: receipt,
        message: 'W-2G Delivery Receipt Recorded',
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Record W2G delivery error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Record W-2G Delivery' } });
  }
}

async function updateTaxEvent(req, res, staff) {
  const {
    tax_event_id,
    notes,
    player_acknowledged,
    delivery_method,
    withholding_required,
    tin_status,
    tin,
    raw_tin,
    signature_data,
    signature_svg,
    signature_sha256: explicitSigSha,
    member_id,
    dual_custody_staff_id: rawDualStaffId,
  } = req.body || {};

  if (!tax_event_id) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Tax Event ID Is Required' } });
  }

  if (!hasW2gWriteRole(staff)) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Manager Role Required' } });
  }

  if (delivery_method !== undefined && delivery_method !== null && delivery_method !== '') {
    const normalizedMethod = String(delivery_method).trim().toLowerCase();
    if (!W2G_DELIVERY_METHODS.includes(normalizedMethod)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Delivery Method Must Be Printed, Handed, Or Emailed' },
      });
    }
  }

  try {
    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_tax_events')
      .select('id, venue_id, player_id, event_type, gross_amount, buy_in, net_amount, notes, w2g_generated, tin_status')
      .eq('id', tax_event_id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tax Event Not Found' } });
    }
    if (denyCrossVenue(res, staff, existing, 'Tax Event')) return;

    const updates = {};
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (member_id !== undefined) {
      updates.member_id = member_id && uuidRe.test(String(member_id).trim()) ? String(member_id).trim() : null;
    }

    const suppliedTin = tin ?? raw_tin ?? null;
    if (suppliedTin !== null && suppliedTin !== undefined && String(suppliedTin).trim() !== '') {
      if (existing.w2g_generated) {
        return res.status(409).json({
          success: false,
          error: { code: 'W2G_ALREADY_GENERATED', message: 'The W-2G Was Already Generated. Record A Correction Instead.' },
        });
      }
      try {
        updates.tin_last4 = extractTinLast4(suppliedTin);
        updates.tin_hmac_sha256 = computeTinHmacSha256(suppliedTin, { venueId: existing.venue_id });
        updates.tin_ciphertext_v1 = encryptTinV1(suppliedTin, { venueId: existing.venue_id });
        updates.tin_status = 'on_file';
        updates.tin_status_at = new Date().toISOString();
        updates.tin_status_by = staff.id || null;
        updates.withholding_required = false;
        updates.withholding_rate = null;
        updates.withholding_amount = 0;
      } catch (tinErr) {
        if (tinErr instanceof TinCryptoError) {
          const status = tinErr.code === 'TIN_KEY_MISSING' ? 503 : 422;
          return res.status(status).json({
            success: false,
            code: tinErr.code,
            error: { code: tinErr.code, message: tinErr.message },
          });
        }
        throw tinErr;
      }
    }

    const rawSigPayload = signature_svg || signature_data || null;
    if (rawSigPayload && typeof rawSigPayload === 'string' && rawSigPayload.trim()) {
      updates.signature_sha256 = crypto.createHash('sha256').update(rawSigPayload.trim(), 'utf8').digest('hex');
      updates.signed_at = new Date().toISOString();
    } else if (typeof explicitSigSha === 'string' && /^[0-9a-f]{64}$/i.test(explicitSigSha.trim())) {
      updates.signature_sha256 = explicitSigSha.trim().toLowerCase();
      updates.signed_at = new Date().toISOString();
    }

    if (req.body?.dual_custody_pin || req.body?.second_manager_pin || req.headers?.['x-approver-pin']) {
      const dualCheck = await verifyDualCustody(getSupabase(), {
        venueId: existing.venue_id,
        actorStaff: staff,
        terminalStaff: staff,
        req,
        forceDualCustody: true,
        what: 'W-2G TIN Verification',
      });
      if (!dualCheck.verified) {
        return res.status(dualCheck.status || 403).json(dualCheck.body || {
          success: false,
          error: { code: 'DUAL_CUSTODY_REQUIRED', message: 'Valid Second Supervisor PIN Required' },
        });
      }
      if (dualCheck.approval?.approver_id && uuidRe.test(String(dualCheck.approval.approver_id))) {
        updates.dual_custody_staff_id = String(dualCheck.approval.approver_id);
      }
    } else if (rawDualStaffId && uuidRe.test(String(rawDualStaffId).trim())) {
      updates.dual_custody_staff_id = String(rawDualStaffId).trim();
    }
    if (notes !== undefined) {
      // Preserve BOTH [Player: ...] and [W2G-DELIVERY: ...] tags so editing compliance
      // notes never clobbers player identity or delivery receipt metadata.
      const cleanIncoming = stripW2gInternalTags(notes);
      const rawExistingPlayer = !existing.player_id ? extractNotePlayerName(existing.notes) : '';
      const existingPlayerTag = rawExistingPlayer
        ? stripW2gInternalTags(rawExistingPlayer).replace(/[\[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim()
        : '';
      const existingDeliveryTag = extractW2gDeliveryTag(existing.notes);
      const segments = [];
      if (existingPlayerTag) segments.push(`[Player: ${existingPlayerTag}]`);
      if (cleanIncoming) segments.push(cleanIncoming);
      if (existingDeliveryTag) segments.push(existingDeliveryTag);
      updates.notes = segments.length > 0 ? segments.join(' ') : null;
    }
    const normalizedDelivery = delivery_method !== undefined && delivery_method !== null && delivery_method !== ''
      ? String(delivery_method).trim().toLowerCase()
      : null;
    let deliveryRecordedAt = null;
    if (player_acknowledged !== undefined || normalizedDelivery) {
      const ack = normalizedDelivery ? true : Boolean(player_acknowledged);
      if (ack && !existing.w2g_generated) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'W2G_NOT_GENERATED',
            message: 'Generate Form W-2G Before Recording Player Delivery Receipt',
          },
        });
      }
      deliveryRecordedAt = ack ? new Date().toISOString() : null;
      updates.player_acknowledged = ack;
      updates.acknowledged_at = deliveryRecordedAt;
      if (normalizedDelivery) {
        const baseNotes = updates.notes !== undefined ? updates.notes : existing.notes;
        updates.notes = stampW2gDeliveryNotes(baseNotes, {
          deliveryMethod: normalizedDelivery,
          deliveredById: staff.id != null ? String(staff.id) : null,
          deliveredByName: staff.display_name || staff.name || 'Manager',
          deliveredAt: deliveryRecordedAt,
        });
      } else if (!ack) {
        const baseNotes = updates.notes !== undefined ? updates.notes : existing.notes;
        updates.notes = stripW2gDeliveryTags(baseNotes) || null;
      }
    }
    if (tin_status !== undefined && !updates.tin_ciphertext_v1) {
      const nextStatus = tin_status === null ? null : normalizeTinStatus(tin_status);
      if (tin_status !== null && !nextStatus) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Taxpayer ID Status Must Be On File Or Refused' } });
      }
      if (existing.w2g_generated) {
        return res.status(409).json({ success: false, error: { code: 'W2G_ALREADY_GENERATED', message: 'The W-2G Was Already Generated. Record A Correction Instead.' } });
      }
      const net = Number.isFinite(parseFloat(existing.net_amount))
        ? parseFloat(existing.net_amount)
        : roundMoney((parseFloat(existing.gross_amount) || 0) - (parseFloat(existing.buy_in) || 0));
      const withhold = backupWithholdingRequired(nextStatus);
      updates.tin_status = nextStatus;
      updates.tin_status_at = nextStatus ? new Date().toISOString() : null;
      updates.tin_status_by = nextStatus ? (staff.id || null) : null;
      updates.withholding_required = withhold;
      updates.withholding_rate = withhold ? FEDERAL_WITHHOLDING_RATE : null;
      updates.withholding_amount = withhold
        ? backupWithholdingAmount(existing.event_type, parseFloat(existing.gross_amount) || 0, net)
        : 0;
    } else if (withholding_required !== undefined) {
      // The manual switch is for events with no recorded TIN answer. Once one
      // is recorded it decides withholding; change the answer instead.
      if (normalizeTinStatus(existing.tin_status)) {
        return res.status(409).json({ success: false, error: { code: 'TIN_STATUS_DECIDES', message: 'Withholding Follows The Taxpayer ID Answer. Change That Instead.' } });
      }
      if (existing.w2g_generated) {
        return res.status(409).json({ success: false, error: { code: 'W2G_ALREADY_GENERATED', message: 'The W-2G Was Already Generated. Record A Correction Instead.' } });
      }
      const withhold = Boolean(withholding_required);
      const net = Number.isFinite(parseFloat(existing.net_amount))
        ? parseFloat(existing.net_amount)
        : roundMoney((parseFloat(existing.gross_amount) || 0) - (parseFloat(existing.buy_in) || 0));
      updates.withholding_required = withhold;
      updates.withholding_rate = withhold ? FEDERAL_WITHHOLDING_RATE : null;
      updates.withholding_amount = withhold
        ? backupWithholdingAmount(existing.event_type, parseFloat(existing.gross_amount) || 0, net)
        : 0;
    }

    const { data: event, error } = await getSupabase()
      .from('commander_tax_events')
      .update(updates)
      .eq('id', tax_event_id)
      .select()
      .maybeSingle();

    if (error) throw error;

    const receipt = parseW2gDeliveryReceipt(event || { ...existing, ...updates });
    if (normalizedDelivery || updates.player_acknowledged === true) {
      await logAudit({
        venueId: existing.venue_id,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'w2g_delivery_recorded',
        actionCategory: 'admin',
        targetType: 'tax_event',
        targetId: String(tax_event_id),
        changes: {
          player_acknowledged: Boolean(updates.player_acknowledged),
          acknowledged_at: deliveryRecordedAt,
          delivery_method: normalizedDelivery,
          delivered_by: staff.id != null ? String(staff.id) : null,
          delivered_by_name: staff.display_name || staff.name || 'Manager',
        },
        req,
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        event: {
          ...sanitizeTaxEventRecord(event || {}),
          delivery_method: receipt.delivery_method,
          delivered_by: receipt.delivered_by,
          delivered_by_name: receipt.delivered_by_name,
          delivery_receipt: receipt,
        },
        delivery_receipt: receipt,
        message: 'Tax Event Updated',
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update tax event error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Update Tax Event' } });
  }
}
