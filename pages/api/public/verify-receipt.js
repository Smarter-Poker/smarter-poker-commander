/**
 * Public Tamper-Evident Receipt Verification API
 * GET /api/public/verify-receipt?t=<token>
 * (Also reachable via /api/commander/public/verify-receipt?t=<token>)
 *
 * Verifies the HMAC-SHA256 verification token via constant-time comparison,
 * queries the authoritative live database record (commander_high_hands,
 * commander_promotion_awards, commander_member_comp_log, commander_promotions,
 * commander_jackpot_ledger or commander_reward_redemptions) and hash-chained commander_audit_logs, and returns
 * authenticity status without exposing sensitive PII (last name masked to
 * initial via publicAlias).
 *
 * Fails closed with HTTP 400 on missing, malformed, or tampered tokens.
 */
// Auth: PUBLIC - tamper-evident HMAC-signed receipt verification (masked PII only).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { verifyReceiptVerificationToken } from '../../../src/lib/commander/receiptVerification';
import { publicAlias } from '../../../src/lib/commander/publicAlias';
import { verifyStaffSession } from '../../../src/lib/commander/auth';
import { CASHIER_VIEW_ROLES, MANAGER_ROLES, hasRole } from '../../../src/lib/commander/roleGuard';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);
const VOIDED_STATUSES = new Set(['void', 'voided', 'rejected', 'cancelled', 'expired', 'denied']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/verify-receipt');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function firstQueryParam(val) {
  if (Array.isArray(val)) return val[0] ? String(val[0]).trim() : '';
  return val ? String(val).trim() : '';
}

function toCents(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((Math.abs(n) + Number.EPSILON) * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

function isMissingTable(error) {
  return Boolean(error && MISSING_TABLE_CODES.has(String(error.code || '')));
}

async function lookupAuthoritativeRecord(supabase, { k, id, v }) {
  if (k === 'hh') {
    const { data, error } = await supabase
      .from('commander_high_hands')
      .select('id, venue_id, player_name, prize_amount, status, hand_rank, table_number, verified_at, updated_at, created_at')
      .eq('id', id)
      .eq('venue_id', v)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const statusLower = String(data.status || 'unknown').trim().toLowerCase();
    return {
      found: true,
      status: statusLower,
      voided: VOIDED_STATUSES.has(statusLower),
      amountCents: toCents(data.prize_amount),
      recipientMasked: data.player_name ? publicAlias(data.player_name) : null,
      receiptLabel: data.hand_rank ? `High Hand (${data.hand_rank})` : 'High Hand Payout',
      issuedAt: data.verified_at || data.updated_at || data.created_at || null,
    };
  }

  if (k === 'award') {
    const { data, error } = await supabase
      .from('commander_promotion_awards')
      .select('id, venue_id, player_name, prize_value, prize_description, award_type, status, paid_at, approved_at, created_at')
      .eq('id', id)
      .eq('venue_id', v)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const statusLower = String(data.status || 'unknown').trim().toLowerCase();
    return {
      found: true,
      status: statusLower,
      voided: VOIDED_STATUSES.has(statusLower),
      amountCents: toCents(data.prize_value),
      recipientMasked: data.player_name ? publicAlias(data.player_name) : null,
      receiptLabel: data.prize_description || 'Promotion Award Payout',
      issuedAt: data.paid_at || data.approved_at || data.created_at || null,
    };
  }

  if (k === 'comp') {
    const { data, error } = await supabase
      .from('commander_member_comp_log')
      .select('id, venue_id, member_id, amount, type, reason, notes, created_at')
      .eq('id', id)
      .eq('venue_id', v)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;

    const typeLower = String(data.type || 'redeem').trim().toLowerCase();
    let voided = VOIDED_STATUSES.has(typeLower);
    if (!voided) {
      const safeId = String(id).replace(/[,()]/g, '');
      let voidQuery = supabase
        .from('commander_member_comp_log')
        .select('id, notes')
        .eq('venue_id', v)
        .eq('type', 'void');
      if (data.member_id) {
        voidQuery = voidQuery.eq('member_id', data.member_id);
      }
      const { data: voidRows, error: voidErr } = await voidQuery
        .or(`notes.eq.VOID-REF:${safeId},notes.like.VOID-REF:${safeId} |%,notes.like.VOID-REF:${safeId} %`)
        .limit(1);
      if (voidErr) throw voidErr;
      const exactVoidRe = new RegExp(`(?:^|[\\s|])VOID-REF:${escapeRegExp(String(id))}(?:$|[\\s|])`);
      if ((voidRows || []).some((row) => exactVoidRe.test(String(row.notes || '')))) {
        voided = true;
      }
    }

    let recipientMasked = null;
    if (data.member_id) {
      const { data: memberRow, error: memberErr } = await supabase
        .from('commander_members')
        .select('first_name, last_name')
        .eq('id', data.member_id)
        .eq('venue_id', v)
        .maybeSingle();
      if (memberErr) {
        console.warn('[public/verify-receipt] member mask lookup warning:', memberErr.message || memberErr);
      } else if (memberRow) {
        const fullName = [memberRow.first_name, memberRow.last_name].filter(Boolean).join(' ').trim();
        if (fullName) recipientMasked = publicAlias(fullName);
      }
    }

    return {
      found: true,
      status: voided ? 'void' : typeLower,
      voided,
      amountCents: toCents(data.amount),
      recipientMasked,
      receiptLabel: 'Comp Redemption Voucher',
      issuedAt: data.created_at || null,
    };
  }

  if (k === 'cashier') {
    const { data, error } = await supabase
      .from('commander_cash_transactions')
      .select('id, venue_id, player_name, type, amount, payment_method, notes, voided_at, created_at')
      .eq('id', id)
      .eq('venue_id', v)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const typeLower = String(data.type || 'completed').trim().toLowerCase();
    const isVoided = Boolean(data.voided_at)
      || VOIDED_STATUSES.has(typeLower)
      || /\bVOIDED\b/i.test(String(data.notes || ''));
    const typeLabel = data.type
      ? String(data.type).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
      : 'Cage Transaction';
    return {
      found: true,
      status: isVoided ? 'voided' : 'completed',
      voided: isVoided,
      amountCents: toCents(data.amount),
      recipientMasked: data.player_name ? publicAlias(data.player_name) : null,
      receiptLabel: `Cashier Receipt (${typeLabel})`,
      issuedAt: data.created_at || null,
    };
  }

  if (k === 'drawing') {
    const { data: promoRow, error: promoErr } = await supabase
      .from('commander_promotions')
      .select('id, venue_id, name, prize_value, prize_description, status, updated_at, created_at')
      .eq('id', id)
      .eq('venue_id', v)
      .maybeSingle();
    if (promoErr) throw promoErr;
    if (promoRow) {
      const statusLower = String(promoRow.status || 'unknown').trim().toLowerCase();
      return {
        found: true,
        status: statusLower,
        voided: VOIDED_STATUSES.has(statusLower),
        amountCents: toCents(promoRow.prize_value),
        recipientMasked: null,
        receiptLabel: promoRow.name || 'Promotional Drawing',
        issuedAt: promoRow.updated_at || promoRow.created_at || null,
      };
    }

    // Fallback: drawing winner payout stored as a promotion award
    const { data: awardRow, error: awardErr } = await supabase
      .from('commander_promotion_awards')
      .select('id, venue_id, player_name, prize_value, prize_description, status, paid_at, created_at')
      .eq('id', id)
      .eq('venue_id', v)
      .maybeSingle();
    if (awardErr) throw awardErr;
    if (!awardRow) return null;
    const statusLower = String(awardRow.status || 'unknown').trim().toLowerCase();
    return {
      found: true,
      status: statusLower,
      voided: VOIDED_STATUSES.has(statusLower),
      amountCents: toCents(awardRow.prize_value),
      recipientMasked: awardRow.player_name ? publicAlias(awardRow.player_name) : null,
      receiptLabel: awardRow.prize_description || 'Promotional Drawing Payout',
      issuedAt: awardRow.paid_at || awardRow.created_at || null,
    };
  }

  if (k === 'perk') {
    // Rewards store voucher (kiosk or desk). `a` carries the points cost.
    // Single use: once the desk honours it (fulfilled_at) it reads as used.
    const { data, error } = await supabase
      .from('commander_reward_redemptions')
      .select('id, venue_id, member_id, item_name, cost_points, voided_at, fulfilled_at, created_at')
      .eq('id', id)
      .eq('venue_id', v)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    let recipientMasked = null;
    if (data.member_id) {
      const { data: memberRow, error: memberErr } = await supabase
        .from('commander_members')
        .select('first_name, last_name')
        .eq('id', data.member_id)
        .eq('venue_id', v)
        .maybeSingle();
      if (!memberErr && memberRow) {
        const fullName = [memberRow.first_name, memberRow.last_name].filter(Boolean).join(' ').trim();
        if (fullName) recipientMasked = publicAlias(fullName);
      }
    }
    const voided = Boolean(data.voided_at);
    const used = !voided && Boolean(data.fulfilled_at);
    return {
      found: true,
      status: voided ? 'voided' : used ? 'used' : 'issued',
      voided,
      used,
      usedAt: data.fulfilled_at || null,
      amountCents: Math.max(0, Math.round(Number(data.cost_points) || 0)),
      points: Math.max(0, Math.round(Number(data.cost_points) || 0)),
      recipientMasked,
      receiptLabel: data.item_name ? `Rewards Store: ${data.item_name}` : 'Rewards Store Voucher',
      issuedAt: data.created_at || null,
    };
  }

  if (k === 'jackpot') {
    const { data, error } = await supabase
      .from('commander_jackpot_ledger')
      .select('id, venue_id, pool_key, entry_type, amount_cents, notes, created_at')
      .eq('id', id)
      .eq('venue_id', v)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;

    const entryTypeLower = String(data.entry_type || 'unknown').trim().toLowerCase();
    const isPayout = entryTypeLower === 'payout';
    const voided = VOIDED_STATUSES.has(entryTypeLower) || !isPayout;
    const JACKPOT_POOL_LABELS = {
      primary_bbj: 'Primary Bad Beat Jackpot Payout',
      backup_bbj: 'Backup Seed Pool Payout',
      high_hand_pool: 'High Hand Pool Payout',
      splash_pot_pool: 'Splash Pot Pool Payout',
    };
    const poolKey = String(data.pool_key || '').trim();
    const playerMatch = String(data.notes || '').match(/\[Player:\s*([^\]]+)\]/i);
    const recipientMasked = playerMatch?.[1] ? publicAlias(playerMatch[1].trim()) : null;

    return {
      found: true,
      status: isPayout ? 'paid' : entryTypeLower,
      voided,
      amountCents: Math.abs(Math.round(Number(data.amount_cents) || 0)),
      recipientMasked,
      receiptLabel: JACKPOT_POOL_LABELS[poolKey] || 'Jackpot Pool Payout',
      issuedAt: data.created_at || null,
    };
  }

  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!applyRateLimit(req, res, LIMITS.read)) return;

  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  }

  if (Object.prototype.hasOwnProperty.call(req.query || {}, 'card_time_receipt_id')) {
    res.setHeader('Cache-Control', 'private, no-store');
    const staffAuth = await verifyStaffSession(req);
    if (!staffAuth?.staff) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'Staff Sign-In Required To Verify Card Time Receipts',
        },
      });
    }
    if (!hasRole(staffAuth.staff, CASHIER_VIEW_ROLES)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Authorized Desk Role Required To Verify Card Time Receipts',
        },
      });
    }

    const receiptId = firstQueryParam(req.query.card_time_receipt_id);
    if (!UUID_RE.test(receiptId)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_RECEIPT_ID',
          message: 'Enter A Valid Card Time Receipt ID',
        },
      });
    }

    try {
      const supabase = getSupabase();
      const venueId = staffAuth.staff.venue_id;
      const { data: receiptRow, error: receiptErr } = await supabase
        .from('commander_card_time_receipts')
        .select('id, venue_id, member_id, member_number, before_minutes, after_minutes, actor_id, actor_name, reason, kind, reverses_id, created_at')
        .eq('id', receiptId)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (receiptErr) {
        console.warn('[public/verify-receipt] card time lookup error:', receiptErr.code || 'error');
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Could Not Verify Card Time Receipt' },
        });
      }

      if (!receiptRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Card Time Receipt Not Found' },
        });
      }

      const [reversalRes, memberRes, venueRes] = await Promise.all([
        supabase
          .from('commander_card_time_receipts')
          .select('id, actor_name, reason, created_at')
          .eq('venue_id', venueId)
          .eq('reverses_id', receiptRow.id)
          .limit(1)
          .maybeSingle(),
        receiptRow.member_id
          ? supabase
              .from('commander_members')
              .select('id, first_name, last_name, member_number, membership_status, notes')
              .eq('id', receiptRow.member_id)
              .eq('venue_id', venueId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        supabase
          .from('poker_venues')
          .select('id, name')
          .eq('id', venueId)
          .maybeSingle(),
      ]);

      if (reversalRes.error) {
        console.warn('[public/verify-receipt] reversal lookup warning:', reversalRes.error.message || reversalRes.error);
      }
      if (memberRes.error) {
        console.warn('[public/verify-receipt] member lookup warning:', memberRes.error.message || memberRes.error);
      }
      if (venueRes.error) {
        console.warn('[public/verify-receipt] venue lookup warning:', venueRes.error.message || venueRes.error);
      }

      const reversalRow = !reversalRes.error ? (reversalRes.data || null) : null;
      const memberRow = !memberRes.error ? (memberRes.data || null) : null;
      const venueName = venueRes.data?.name ? String(venueRes.data.name) : 'Poker Room';
      const reversed = Boolean(reversalRow?.id);
      const beforeMinutes = Number(receiptRow.before_minutes ?? 0);
      const afterMinutes = Number(receiptRow.after_minutes ?? beforeMinutes);
      const deltaMinutes = afterMinutes - beforeMinutes;
      const rawFullName = [memberRow?.first_name, memberRow?.last_name]
        .filter(Boolean)
        .join(' ')
        .trim();
      const memberName = isLawfullyErasedMember(memberRow)
        ? 'Erased Member'
        : hasRole(staffAuth.staff, CASHIER_VIEW_ROLES)
          ? (rawFullName || 'Member')
          : (rawFullName ? publicAlias(rawFullName) : 'Member');
      const cardNumber = receiptRow.member_number || memberRow?.member_number || '--';

      return res.status(200).json({
        success: true,
        data: {
          authentic: true,
          type: 'card_time',
          kind: 'card_time',
          status: reversed ? 'reversed' : 'active',
          reversed,
          voided: reversed,
          venue_name: venueName,
          issued_at: receiptRow.created_at || null,
          verified_at: new Date().toISOString(),
          receipt: {
            id: receiptRow.id,
            member_id: receiptRow.member_id,
            member_name: memberName,
            member_number: cardNumber,
            before_minutes: beforeMinutes,
            after_minutes: afterMinutes,
            delta_minutes: deltaMinutes,
            reason: receiptRow.reason || 'Card Time Adjustment',
            kind: receiptRow.kind || 'manual',
            actor_name: receiptRow.actor_name || 'Staff',
            reverses_id: receiptRow.reverses_id || null,
            reversed_by_id: reversalRow?.id || null,
            reversed_at: reversalRow?.created_at || null,
            reversed_by_actor: reversalRow?.actor_name || null,
            created_at: receiptRow.created_at || null,
          },
        },
      });
    } catch (err) {
      try {
        reportApiError(err, req);
      } catch (_loggingErr) {
        console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
      }
      console.warn('[API Error] public/verify-receipt card_time:', err?.code || 'error');
      if (!res.headersSent) {
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Could Not Verify Card Time Receipt' },
        });
      }
      return;
    }
  }

  const rawToken = firstQueryParam(req.query.t || req.query.token);
  const verified = verifyReceiptVerificationToken(rawToken);
  if (!verified.valid) {
    if (verified.reason === 'SIGNING_KEY_UNAVAILABLE') {
      return res.status(503).json({
        success: false,
        error: {
          code: 'VERIFICATION_UNAVAILABLE',
          message: 'Receipt Verification Is Temporarily Unavailable',
        },
      });
    }
    return res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_TOKEN',
        message: 'Invalid Or Tampered Verification Token',
      },
    });
  }

  const { k, id, v, a } = verified.payload;

  try {
    const supabase = getSupabase();

    const [record, venueRes, auditRes] = await Promise.all([
      lookupAuthoritativeRecord(supabase, { k, id, v }),
      supabase
        .from('poker_venues')
        .select('id, name')
        .eq('id', v)
        .maybeSingle(),
      supabase
        .from('commander_audit_logs')
        .select('id, chain_seq, entry_hash, action, created_at')
        .eq('venue_id', v)
        .eq('target_id', String(id))
        .order('chain_seq', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (venueRes.error) {
      console.warn('[public/verify-receipt] venue lookup warning:', venueRes.error.message || venueRes.error);
    }
    if (auditRes.error && !isMissingTable(auditRes.error)) {
      console.warn('[public/verify-receipt] audit log lookup warning:', auditRes.error.message || auditRes.error);
    }

    const venueName = venueRes.data?.name ? String(venueRes.data.name) : 'Poker Room';
    const auditRow = !auditRes.error ? (auditRes.data || null) : null;
    const auditChainSeq = auditRow?.chain_seq !== undefined && auditRow?.chain_seq !== null
      ? Number(auditRow.chain_seq)
      : null;
    const auditHashPrefix = auditRow?.entry_hash ? String(auditRow.entry_hash).slice(0, 12) : null;
    const verifiedAt = new Date().toISOString();

    if (!record) {
      return res.status(200).json({
        success: true,
        data: {
          authentic: false,
          kind: k,
          status: 'not_found',
          amount: fromCents(a),
          amount_cents: a,
          voided: false,
          amount_mismatch: false,
          recipient_masked: null,
          receipt_label: 'Unmatched Receipt Record',
          venue_name: venueName,
          issued_at: null,
          audit_chain_seq: auditChainSeq,
          audit_chained: Boolean(auditChainSeq !== null || auditHashPrefix),
          audit_hash_prefix: auditHashPrefix,
          verified_at: verifiedAt,
        },
      });
    }

    const amountMismatch = record.amountCents !== a;
    const authentic = Boolean(record.found && !record.voided && !record.used && !amountMismatch);
    // The signed venue ID, rather than the viewer's active club, owns a verified reprint.
    let venueLogoUrl = null;
    if (authentic) {
      const { data: brand, error: brandError } = await supabase
        .from('commander_venue_settings')
        .select('club_logo_url')
        .eq('venue_id', v)
        .maybeSingle();
      if (brandError) {
        console.warn('[public/verify-receipt] venue logo lookup warning:', brandError.message || brandError);
      } else {
        venueLogoUrl = brand?.club_logo_url || null;
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        authentic,
        kind: k,
        status: record.status,
        amount: fromCents(record.amountCents),
        amount_cents: record.amountCents,
        voided: Boolean(record.voided),
        amount_mismatch: amountMismatch,
        recipient_masked: record.recipientMasked,
        receipt_label: record.receiptLabel,
        venue_name: venueName,
        venue_logo_url: venueLogoUrl,
        issued_at: record.issuedAt,
        audit_chain_seq: auditChainSeq,
        audit_chained: Boolean(auditChainSeq !== null || auditHashPrefix),
        audit_hash_prefix: auditHashPrefix,
        verified_at: verifiedAt,
        ...(k === 'perk' ? {
          amount_unit: 'points',
          points: record.points,
          single_use: true,
          used: Boolean(record.used),
          used_at: record.usedAt,
          redemption_id: id,
        } : {}),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] public/verify-receipt:', err?.code || 'error');
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Could Not Verify Receipt' },
      });
    }
  }
}
