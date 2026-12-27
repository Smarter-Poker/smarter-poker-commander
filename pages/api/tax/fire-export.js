/**
 * Dual-Custody Decrypted IRS Publication 1220 FIRE Batch Export API (P2-25)
 * POST /api/commander/tax/fire-export
 *
 * Security Gates:
 *   1. `guardStaff` + `MANAGER_ROLES` (`owner` / `manager` / `admin`) + venue scoping.
 *   2. Mandatory Two-Person `refuseWithoutDualCustody` (`forceDualCustody: true`) before
 *      decrypting any `tin_ciphertext_v1` envelope.
 *   3. Fail-closed `503 TIN_KEY_MISSING` when `ACCOUNTING_TOKEN_KEY` is absent.
 *   4. Never logs, caches, or returns raw TINs in JSON responses — only emits
 *      exact 750-character IRS Pub 1220 FIRE records for direct IRS FIRE upload.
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
import { generateIrsFireW2gBatch } from '../../../src/lib/commander/irsFireGenerator';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { logAudit } from '../../../src/lib/commander/audit';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tax/fire-export');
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
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed For Dual-Custody FIRE Export' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'IRS FIRE Batch Export')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'IRS FIRE Batch Export')) return;

    const taxYear = parseInt(body.year ?? body.tax_year, 10) || new Date().getFullYear();
    if (taxYear < 2020 || taxYear > 2100) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Tax Year' },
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
      what: 'Exporting Decrypted IRS FIRE W-2G Tax Records',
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
        .select('id, name, address, city, state, zip, phone')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    if (venueRes.error) throw venueRes.error;
    if (settingsRes.error) throw settingsRes.error;

    const rawEvents = Array.isArray(eventsPages?.rows) ? eventsPages.rows : [];
    const playerIds = [...new Set(rawEvents.map((e) => e.player_id).filter(Boolean))];
    const memberIds = [...new Set(rawEvents.map((e) => e.member_id).filter(Boolean))];
    const nameByPlayerId = new Map();
    const memberById = new Map();

    if (playerIds.length > 0) {
      const { data: profs, error: pErr } = await supabase
        .from('profiles')
        .select('id, full_name, display_name')
        .in('id', playerIds.slice(0, 500));
      if (!pErr && Array.isArray(profs)) {
        for (const p of profs) {
          nameByPlayerId.set(String(p.id), p.full_name || p.display_name || '');
        }
      }
    }
    if (memberIds.length > 0) {
      const { data: mems, error: mErr } = await supabase
        .from('commander_members')
        .select('id, first_name, last_name, address')
        .eq('venue_id', venueId)
        .in('id', memberIds.slice(0, 500));
      if (!mErr && Array.isArray(mems)) {
        for (const m of mems) {
          memberById.set(String(m.id), m);
        }
      }
    }

    const decryptedEvents = [];
    let decryptedTinCount = 0;

    for (const evt of rawEvents) {
      let recipientTin = null;
      if (evt.tin_ciphertext_v1) {
        recipientTin = decryptTinV1(evt.tin_ciphertext_v1, { venueId });
        decryptedTinCount += 1;
      }
      const mem = evt.member_id ? memberById.get(String(evt.member_id)) : null;
      const memName = mem ? `${mem.first_name || ''} ${mem.last_name || ''}`.trim() : '';
      const resolvedName =
        (evt.player_id && nameByPlayerId.get(String(evt.player_id)))
        || memName
        || extractNotePlayerName(evt.notes)
        || 'UNKNOWN WINNER';

      const memAddr = mem?.address && typeof mem.address === 'object' ? mem.address : {};
      decryptedEvents.push({
        ...evt,
        player_name: resolvedName,
        recipient_tin: recipientTin,
        winner_address: memAddr.street || memAddr.line1 || '',
        winner_city: memAddr.city || '',
        winner_state: memAddr.state || '',
        winner_zip: memAddr.zip || memAddr.postal_code || '',
      });
    }

    const savedTaxPayer = settingsRes.data?.desk_customization?.tax_payer || {};
    const venue = venueRes.data || {};
    const fireBatch = generateIrsFireW2gBatch({
      events: decryptedEvents,
      payer: {
        name: savedTaxPayer.payer_name || venue.name || 'CLUB COMMANDER VENUE',
        ein: savedTaxPayer.payer_ein || '000000000',
        address: savedTaxPayer.payer_address || venue.address || '',
        city: venue.city || '',
        state: venue.state || '',
        zip: venue.zip || '',
        phone: venue.phone || '',
        tcc: body.tcc || savedTaxPayer.tcc || '00000',
      },
      taxYear,
      testFile: Boolean(body.test_file),
    });

    await logAudit({
      venueId,
      staffId: actorStaff?.id || null,
      userId: actorStaff?.user_id || actorStaff?.linked_user_id || null,
      actorType: 'staff',
      action: 'export_irs_fire_w2g_decrypted',
      actionCategory: 'security',
      targetType: 'commander_tax_events',
      targetId: String(taxYear),
      changes: {
        tax_year: taxYear,
        payee_count: fireBatch.payeeCount,
        decrypted_tin_count: decryptedTinCount,
        dual_custody_approver_id: approvalMeta.approver_id || null,
      },
      req,
    });

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="irs-fire-w2g-${venueId}-${taxYear}.txt"`);
    return res.status(200).send(fireBatch.content);
  } catch (err) {
    if (err instanceof TinCryptoError) {
      const status = err.code === 'TIN_KEY_MISSING' ? 503 : 422;
      return res.status(status).json({
        success: false,
        code: err.code,
        error: { code: err.code, message: err.message },
      });
    }
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.warn('[tax/fire-export] error:', err?.code || 'INTERNAL');
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Generate IRS FIRE Batch File' },
      });
    }
  }
}
