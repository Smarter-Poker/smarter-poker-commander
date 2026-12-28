/**
 * Dual-Custody IRS IRIS XML E-Filing Export API (P5-14)
 * POST /api/commander/tax/iris-export
 *
 * Security Gates:
 *   1. `guardStaff` + `MANAGER_ROLES` + `denyCrossVenue` + `applyRateLimit(LIMITS.write)`.
 *   2. Fail-closed `503 TIN_KEY_MISSING` when `ACCOUNTING_TOKEN_KEY` is absent.
 *   3. Mandatory Two-Person `refuseWithoutDualCustody` (`forceDualCustody: true`).
 *   4. Decrypts `tin_ciphertext_v1` via `decryptTinV1` — NEVER logs raw TINs.
 *   5. `Cache-Control: private, no-store`.
 *   6. Supports `form_type: 'W-2G'` and `form_type: '1099-MISC'` (promotional /
 *      high-hand / freeroll prizes >= $600).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { refuseWithoutDualCustody, resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import { decryptTinV1, TinCryptoError } from '../../../src/lib/commander/tinCrypto';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { logAudit } from '../../../src/lib/commander/audit';
import {
  generateIrsIrisW2gXml,
  generateIrsIris1099MiscXml,
  FORM_1099_MISC_THRESHOLD_USD,
} from '../../../src/lib/commander/irsIrisGenerator';

const PROMO_1099_EVENT_TYPES = new Set([
  'high_hand',
  'promotion',
  'promotional_prize',
  'freeroll',
  'bad_beat',
  'drawing',
  '1099_misc',
]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tax/iris-export');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function extractNotePlayerName(notes) {
  const m = String(notes || '').match(/\[Player:\s*([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed For Dual-Custody IRIS XML Export' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'IRS IRIS XML Export')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'IRS IRIS XML Export')) return;

    const taxYear = parseInt(body.year ?? body.tax_year, 10) || new Date().getFullYear();
    if (taxYear < 2020 || taxYear > 2100) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Tax Year' },
      });
    }

    const rawFormType = String(body.form_type || 'W-2G').trim().toUpperCase();
    const formType = rawFormType === '1099-MISC' || rawFormType === '1099_MISC' || rawFormType === 'FORM1099MISC'
      ? '1099-MISC'
      : (rawFormType === 'W-2G' || rawFormType === 'W2G' || rawFormType === 'FORMW2G' ? 'W-2G' : null);

    if (!formType) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: "form_type Must Be 'W-2G' Or '1099-MISC'" },
      });
    }

    if (!String(process.env.ACCOUNTING_TOKEN_KEY || '').trim()) {
      return res.status(503).json({
        success: false,
        code: 'TIN_KEY_MISSING',
        error: {
          code: 'TIN_KEY_MISSING',
          message: 'ACCOUNTING_TOKEN_KEY Is Not Configured On This Server',
        },
      });
    }

    const supabase = getSupabase();
    const resolvedActor = await resolveApprovingStaff(req, staff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({
        success: false,
        error: { code: 'INVALID_OVERRIDE', message: resolvedActor.error.message },
      });
    }
    const actorStaff = resolvedActor.staff || staff;
    const approvalMeta = {};

    const refused = await refuseWithoutDualCustody(supabase, res, {
      venueId,
      amount: 0,
      actorStaff,
      terminalStaff: staff,
      req,
      forceDualCustody: true,
      what: `Exporting Decrypted IRS IRIS ${formType} XML Records`,
      approvalOut: approvalMeta,
    });
    if (refused) return;

    const [eventsPages, venueRes, settingsRes] = await Promise.all([
      readAllPages(
        () => supabase
          .from('commander_tax_events')
          .select('id, venue_id, player_id, member_id, event_type, event_date, gross_amount, buy_in, net_amount, withholding_required, withholding_amount, tin_status, tin_last4, tin_ciphertext_v1, w2g_generated, notes')
          .eq('venue_id', venueId)
          .gte('event_date', `${taxYear}-01-01`)
          .lte('event_date', `${taxYear}-12-31`),
        { maxRows: 50000 },
      ),
      supabase
        .from('poker_venues')
        .select('id, name, address, city, state, zip')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    const allEvents = Array.isArray(eventsPages?.rows) ? eventsPages.rows : (Array.isArray(eventsPages) ? eventsPages : []);
    const filteredEvents = allEvents.filter((ev) => {
      const et = String(ev?.event_type || '').toLowerCase();
      if (formType === '1099-MISC') {
        return PROMO_1099_EVENT_TYPES.has(et) && Number(ev?.gross_amount) >= FORM_1099_MISC_THRESHOLD_USD;
      }
      return !PROMO_1099_EVENT_TYPES.has(et);
    });

    const records = [];
    for (const ev of filteredEvents) {
      let recipientTin = '';
      if (ev.tin_ciphertext_v1) {
        try {
          recipientTin = decryptTinV1(ev.tin_ciphertext_v1);
        } catch (decErr) {
          if (decErr instanceof TinCryptoError) {
            return res.status(503).json({
              success: false,
              code: 'TIN_DECRYPT_FAILED',
              error: { code: 'TIN_DECRYPT_FAILED', message: 'Failed To Decrypt Stored TIN Envelope' },
            });
          }
          throw decErr;
        }
      }
      records.push({
        id: ev.id,
        transactionId: ev.id,
        recipientTin,
        recipientName: extractNotePlayerName(ev.notes) || 'Unknown Recipient',
        eventDate: ev.event_date,
        eventType: ev.event_type,
        grossAmount: Number(ev.gross_amount) || 0,
        netAmount: Number(ev.net_amount ?? ev.gross_amount) || 0,
        federalWithholding: Number(ev.withholding_amount) || 0,
      });
    }

    const venue = venueRes?.data || {};
    const settings = settingsRes?.data || {};
    const taxMeta = settings.desk_customization && typeof settings.desk_customization === 'object'
      ? settings.desk_customization
      : {};
    const payer = {
      name: venue.name || 'Poker Room',
      ein: taxMeta.ein || body.payer_ein || '',
      address: venue.address || '',
      city: venue.city || '',
      state: venue.state || '',
      zip: venue.zip || '',
    };
    const transmitter = {
      tcc: taxMeta.tcc || body.tcc || 'DG000',
      submissionId: `IRIS-${formType.replace(/[^A-Z0-9]/g, '')}-${venueId}-${taxYear}-${Date.now()}`,
    };

    const generated = formType === '1099-MISC'
      ? generateIrsIris1099MiscXml({ taxYear, transmitter, payer, records })
      : generateIrsIrisW2gXml({ taxYear, transmitter, payer, records });

    try {
      await logAudit({
        venue_id: venueId,
        staff_id: staff.id || null,
        action: 'irs_iris_xml_exported',
        entity_type: 'tax_export',
        entity_id: `${venueId}-${taxYear}-${formType}`,
        details: {
          tax_year: taxYear,
          form_type: formType,
          record_count: generated.recordCount,
          dual_custody_approver_id: approvalMeta.approverId || approvalMeta.staff_id || null,
        },
      });
    } catch {
      // non-fatal audit log failure
    }

    if (String(body.format || '').toLowerCase() === 'json') {
      return res.status(200).json({
        success: true,
        data: {
          form_type: generated.formType,
          tax_year: generated.taxYear,
          record_count: generated.recordCount,
          xml: generated.xml,
        },
      });
    }

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="irs-iris-${formType.toLowerCase()}-${venueId}-${taxYear}.xml"`);
    return res.status(200).send(generated.xml);
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'IRS IRIS XML Export Failed' },
    });
  }
}
