/**
 * Public Tamper-Evident Receipt Verification API
 * GET /api/public/verify-receipt?t=<token>
 * (Also reachable via /api/commander/public/verify-receipt?t=<token>)
 *
 * Verifies the HMAC-SHA256 verification token via constant-time comparison,
 * queries the authoritative live database record (commander_high_hands,
 * commander_promotion_awards, commander_member_comp_log, commander_promotions,
 * or commander_jackpot_ledger) and hash-chained commander_audit_logs, and returns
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

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);
const VOIDED_STATUSES = new Set(['void', 'voided', 'rejected', 'cancelled', 'expired', 'denied']);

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
    const authentic = Boolean(record.found && !record.voided && !amountMismatch);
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
