// @ts-check
/**
 * Dual-Custody IRS IRIS XML E-Filing Export API (P5-14 / P8-01)
 * POST /api/commander/tax/iris-export
 *
 * Security Gates:
 *   1. `guardStaff` + `MANAGER_ROLES` + `denyCrossVenue` + `applyRateLimit(LIMITS.write)`.
 *   2. Fail-closed `503 TIN_KEY_MISSING` when `ACCOUNTING_TOKEN_KEY` is absent.
 *   3. Mandatory Two-Person `refuseWithoutDualCustody` (`forceDualCustody: true`).
 *   4. Decrypts `tin_ciphertext_v1` via `decryptTinV1` - NEVER logs raw TINs.
 *   5. `Cache-Control: private, no-store`.
 *   6. Supports `form_type: 'W-2G'` and `form_type: '1099-MISC'` using
 *      `aggregateVenuePromo1099Misc` cumulative calendar-year aggregation across
 *      promotion awards, high hands, `[PROMO PAYOUT]` cage rows, mystery chest
 *      draws, zero-buy-in freerolls, and standalone `commander_tax_events` (>= $600).
 *   7. Fail-closed `500 AUDIT_LOG_FAILED` if `logAudit` throws or returns failure
 *      so decrypted TINs are never exported without an immutable audit record.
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
import { aggregateVenuePromo1099Misc } from '../../../src/lib/commander/promo1099MiscAggregator';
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
  'w9_1099_misc',
]);

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
  const key = requireServiceRoleKey('tax/iris-export');
  return createClient(url, key);
}

/**
 * @param {unknown} notes
 * @returns {string}
 */
function extractNotePlayerName(notes) {
  const m = String(notes || '').match(/\[Player:\s*([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

/**
 * @param {Record<string, any>} ev
 * @returns {number}
 */
function scoreTinEnvelopeRow(ev) {
  const et = String(ev?.event_type || '').trim().toLowerCase();
  const notes = String(ev?.notes || '');
  const isW9Row = et === 'w9_1099_misc' || notes.includes('[W9_TIN_ATTESTATION]') ? 1 : 0;
  const ts = Date.parse(String(ev?.tin_status_at || ev?.created_at || ev?.event_date || '')) || 0;
  return isW9Row * 1e15 + ts;
}

/**
 * Select the most authoritative encrypted TIN envelope (`tin_ciphertext_v1`)
 * from `commander_tax_events` for a recipient, preferring `w9_1099_misc` /
 * `[W9_TIN_ATTESTATION]` and otherwise the most recent non-refused envelope.
 *
 * @param {Array<Record<string, any>>} allTaxEvents
 * @param {{ memberId?: string | null, playerId?: string | null, playerName?: string | null }} target
 * @returns {string}
 */
function selectBestTinCiphertext(allTaxEvents, target) {
  const targetMid = target.memberId ? String(target.memberId).trim().toLowerCase() : '';
  const targetPid = target.playerId ? String(target.playerId).trim().toLowerCase() : '';
  const targetName = target.playerName ? String(target.playerName).trim().toLowerCase() : '';

  /** @type {Record<string, any> | null} */
  let best = null;
  let bestScore = -Infinity;

  for (const ev of allTaxEvents) {
    if (!ev || !ev.tin_ciphertext_v1) continue;
    if (String(ev.tin_status || '').trim().toLowerCase() === 'refused') continue;

    const evMid = ev.member_id ? String(ev.member_id).trim().toLowerCase() : '';
    const evPid = ev.player_id ? String(ev.player_id).trim().toLowerCase() : '';
    const evName = extractNotePlayerName(ev.notes).toLowerCase();

    const matchedById = Boolean(
      (targetMid && evMid && targetMid === evMid)
      || (targetPid && evPid && targetPid === evPid)
      || (targetMid && evPid && targetMid === evPid)
      || (targetPid && evMid && targetPid === evMid),
    );
    const matchedByName = Boolean(
      !matchedById
      && targetName
      && evName
      && targetName === evName
      && (!targetMid || !evMid)
      && (!targetPid || !evPid),
    );

    if (!matchedById && !matchedByName) continue;

    const score = scoreTinEnvelopeRow(ev) + (matchedById ? 1e16 : 0);
    if (!best || score >= bestScore) {
      best = ev;
      bestScore = score;
    }
  }

  return best?.tin_ciphertext_v1 ? String(best.tin_ciphertext_v1) : '';
}

/**
 * @param {any} req
 * @param {any} res
 */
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

    const taxYear = parseInt(String(body.year ?? body.tax_year ?? ''), 10) || new Date().getFullYear();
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
    /** @type {Record<string, any>} */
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

    const yearStart = `${taxYear}-01-01`;
    const yearEnd = `${taxYear}-12-31`;

    const [eventsPages, venueRes, settingsRes, promoAgg] = await Promise.all([
      readAllPages(
        () => {
          const base = supabase
            .from('commander_tax_events')
            .select('id, venue_id, player_id, member_id, event_type, event_date, gross_amount, buy_in, net_amount, withholding_required, withholding_amount, tin_status, tin_status_at, tin_last4, tin_ciphertext_v1, w2g_generated, notes, created_at')
            .eq('venue_id', venueId);
          return formType === 'W-2G'
            ? base.gte('event_date', yearStart).lte('event_date', yearEnd)
            : base;
        },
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
      formType === '1099-MISC'
        ? aggregateVenuePromo1099Misc(supabase, { venueId, year: taxYear })
        : Promise.resolve(null),
    ]);

    const allEvents = Array.isArray(eventsPages?.rows)
      ? eventsPages.rows
      : (Array.isArray(eventsPages) ? eventsPages : []);
    const yearEvents = allEvents.filter((ev) => {
      const d = String(ev?.event_date || '').slice(0, 10);
      if (!d) return true;
      return d >= yearStart && d <= yearEnd;
    });

    /** @type {Array<Record<string, any>>} */
    const records = [];
    let decryptedTinCount = 0;

    /**
     * @param {string} ciphertext
     * @returns {{ ok: true, tin: string } | { ok: false }}
     */
    const decryptEnvelopeOrFail = (ciphertext) => {
      if (!ciphertext) return { ok: true, tin: '' };
      try {
        const tin = decryptTinV1(ciphertext, { venueId: String(venueId) });
        decryptedTinCount += 1;
        return { ok: true, tin };
      } catch (decErr) {
        if (decErr instanceof TinCryptoError) {
          res.status(503).json({
            success: false,
            code: 'TIN_DECRYPT_FAILED',
            error: { code: 'TIN_DECRYPT_FAILED', message: 'Failed To Decrypt Stored TIN Envelope' },
          });
          return { ok: false };
        }
        throw decErr;
      }
    };

    if (formType === '1099-MISC') {
      const aggRecipients = Array.isArray(promoAgg?.recipients) ? promoAgg.recipients : [];
      const coveredMemberIds = new Set();
      const coveredPlayerIds = new Set();
      const coveredNames = new Set();

      for (const rec of aggRecipients) {
        if (!rec) continue;
        if (rec.member_id) coveredMemberIds.add(String(rec.member_id).trim().toLowerCase());
        if (rec.player_id) coveredPlayerIds.add(String(rec.player_id).trim().toLowerCase());
        if (rec.player_name) coveredNames.add(String(rec.player_name).trim().toLowerCase());

        const recAny = /** @type {Record<string, any>} */ (rec);
        const totalCents = Number(recAny.ytd_cents ?? recAny.total_promo_cents) || 0;
        const isReportable = Boolean(
          rec.requires_1099_misc
          || recAny.reportable_1099_misc === true
          || totalCents >= FORM_1099_MISC_THRESHOLD_USD * 100,
        );
        if (!isReportable) continue;

        const cipher = selectBestTinCiphertext(allEvents, {
          memberId: rec.member_id,
          playerId: rec.player_id,
          playerName: rec.player_name,
        });
        const dec = decryptEnvelopeOrFail(cipher);
        if (!dec.ok) return;

        const grossUsd = Number(rec.ytd_usd) > 0
          ? Number(rec.ytd_usd)
          : Math.round(totalCents) / 100;

        // Sum any explicit backup withholding recorded on promo tax events for this recipient in taxYear
        const recMid = rec.member_id ? String(rec.member_id).trim().toLowerCase() : '';
        const recPid = rec.player_id ? String(rec.player_id).trim().toLowerCase() : '';
        const recName = rec.player_name ? String(rec.player_name).trim().toLowerCase() : '';
        const withheldUsd = yearEvents.reduce((sum, ev) => {
          const et = String(ev?.event_type || '').toLowerCase();
          if (!PROMO_1099_EVENT_TYPES.has(et)) return sum;
          const evMid = ev?.member_id ? String(ev.member_id).trim().toLowerCase() : '';
          const evPid = ev?.player_id ? String(ev.player_id).trim().toLowerCase() : '';
          const evName = extractNotePlayerName(ev?.notes).toLowerCase();
          const match = (recMid && evMid === recMid)
            || (recPid && evPid === recPid)
            || (!recMid && !recPid && recName && evName === recName);
          return match ? sum + (Number(ev?.withholding_amount) || 0) : sum;
        }, 0);

        const recId = String(rec.recipient_key || rec.member_id || rec.player_id || `1099MISC-${records.length + 1}`);
        records.push({
          id: recId,
          transactionId: recId,
          recipientTin: dec.tin,
          recipientName: rec.player_name || 'Unknown Recipient',
          eventDate: yearEnd,
          eventType: '1099_misc',
          prizeCategory: 'Promotional / High-Hand / Freeroll Prize',
          grossAmount: grossUsd,
          netAmount: grossUsd,
          federalWithholding: Math.round(withheldUsd * 100) / 100,
        });
      }

      // Include standalone commander_tax_events promo rows not already linked to an aggregated recipient
      // (cumulatively grouped per recipient across taxYear so split rows in synthetic mocks also aggregate).
      /** @type {Map<string, { key: string, memberId: string | null, playerId: string | null, recipientName: string, grossCents: number, withholdingCents: number, eventDate: string, eventType: string, rows: Array<Record<string, any>> }>} */
      const standaloneByKey = new Map();

      for (const ev of yearEvents) {
        const et = String(ev?.event_type || '').toLowerCase();
        if (!PROMO_1099_EVENT_TYPES.has(et)) continue;
        const grossCents = Math.round((Number(ev?.gross_amount) || 0) * 100);
        if (!(grossCents > 0)) continue;

        const evMid = ev?.member_id ? String(ev.member_id).trim().toLowerCase() : '';
        const evPid = ev?.player_id ? String(ev.player_id).trim().toLowerCase() : '';
        const noteName = extractNotePlayerName(ev?.notes);
        const evNameLower = noteName.toLowerCase();

        if (
          (evMid && coveredMemberIds.has(evMid))
          || (evPid && coveredPlayerIds.has(evPid))
          || (!evMid && !evPid && evNameLower && coveredNames.has(evNameLower))
        ) {
          continue;
        }

        const key = evMid
          ? `member:${evMid}`
          : (evPid ? `player:${evPid}` : (evNameLower ? `name:${evNameLower}` : `event:${ev.id || standaloneByKey.size + 1}`));
        let grp = standaloneByKey.get(key);
        if (!grp) {
          grp = {
            key,
            memberId: evMid || null,
            playerId: evPid || null,
            recipientName: noteName || 'Unknown Recipient',
            grossCents: 0,
            withholdingCents: 0,
            eventDate: ev.event_date || yearEnd,
            eventType: ev.event_type || '1099_misc',
            rows: [],
          };
          standaloneByKey.set(key, grp);
        }
        grp.grossCents += grossCents;
        grp.withholdingCents += Math.round((Number(ev?.withholding_amount) || 0) * 100);
        if (ev.event_date && String(ev.event_date) > grp.eventDate) {
          grp.eventDate = ev.event_date;
        }
        grp.rows.push(ev);
      }

      for (const grp of standaloneByKey.values()) {
        if (grp.grossCents < FORM_1099_MISC_THRESHOLD_USD * 100) continue;
        let cipher = selectBestTinCiphertext(allEvents, {
          memberId: grp.memberId,
          playerId: grp.playerId,
          playerName: grp.recipientName !== 'Unknown Recipient' ? grp.recipientName : null,
        });
        if (!cipher) {
          const fallbackEv = [...grp.rows]
            .filter((r) => r?.tin_ciphertext_v1 && String(r?.tin_status || '').toLowerCase() !== 'refused')
            .sort((a, b) => scoreTinEnvelopeRow(b) - scoreTinEnvelopeRow(a))[0];
          cipher = fallbackEv?.tin_ciphertext_v1 ? String(fallbackEv.tin_ciphertext_v1) : '';
        }
        const dec = decryptEnvelopeOrFail(cipher);
        if (!dec.ok) return;

        const recordId = grp.rows.length === 1 && grp.rows[0]?.id ? String(grp.rows[0].id) : grp.key;
        const grossUsd = Math.round(grp.grossCents) / 100;
        records.push({
          id: recordId,
          transactionId: recordId,
          recipientTin: dec.tin,
          recipientName: grp.recipientName,
          eventDate: grp.eventDate,
          eventType: grp.eventType,
          grossAmount: grossUsd,
          netAmount: grossUsd,
          federalWithholding: Math.round(grp.withholdingCents) / 100,
        });
      }
    } else {
      const w2gEvents = yearEvents.filter((ev) => {
        const et = String(ev?.event_type || '').toLowerCase();
        if (PROMO_1099_EVENT_TYPES.has(et)) return false;
        if (String(ev?.notes || '').includes('[W9_TIN_ATTESTATION]')) return false;
        return true;
      });

      for (const ev of w2gEvents) {
        const dec = decryptEnvelopeOrFail(ev.tin_ciphertext_v1 ? String(ev.tin_ciphertext_v1) : '');
        if (!dec.ok) return;

        records.push({
          id: ev.id,
          transactionId: ev.id,
          recipientTin: dec.tin,
          recipientName: extractNotePlayerName(ev.notes) || 'Unknown Recipient',
          eventDate: ev.event_date,
          eventType: ev.event_type,
          grossAmount: Number(ev.gross_amount) || 0,
          netAmount: Number(ev.net_amount ?? ev.gross_amount) || 0,
          federalWithholding: Number(ev.withholding_amount) || 0,
        });
      }
    }

    const venue = venueRes?.data || {};
    const settings = settingsRes?.data || {};
    const taxMeta = settings.desk_customization && typeof settings.desk_customization === 'object'
      ? /** @type {Record<string, any>} */ (settings.desk_customization)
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

    // Fail-closed compliance audit write before releasing decrypted TIN XML
    let auditOk = true;
    /** @type {any} */
    let auditFailureErr = null;
    try {
      const auditRes = await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'irs_iris_xml_exported',
        actionCategory: 'compliance',
        targetType: 'tax_export',
        targetId: `${venueId}-${taxYear}-${formType}`,
        metadata: {
          tax_year: taxYear,
          form_type: formType,
          record_count: generated.recordCount,
          decrypted_tin_count: decryptedTinCount,
          dual_custody_approver_id: approvalMeta.approver_id || approvalMeta.approverId || approvalMeta.staff_id || null,
        },
        req,
      });
      if (
        auditRes === false
        || (auditRes && typeof auditRes === 'object' && (auditRes.ok === false || Boolean(auditRes.error)))
      ) {
        auditOk = false;
        auditFailureErr = (auditRes && typeof auditRes === 'object' && auditRes.error)
          ? auditRes.error
          : new Error('Compliance Audit Write Returned Failure');
      }
    } catch (auditErr) {
      auditOk = false;
      auditFailureErr = auditErr;
    }

    if (!auditOk) {
      reportApiError(auditFailureErr || new Error('Compliance Audit Write Failed; IRIS XML Export Aborted'), req);
      return res.status(500).json({
        success: false,
        code: 'AUDIT_LOG_FAILED',
        error: {
          code: 'AUDIT_LOG_FAILED',
          message: 'Compliance Audit Write Failed; IRIS XML Export Aborted',
        },
      });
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
