/**
 * Club Member Smarter.Poker Invite & Account-Connected SMS Delivery
 *
 * Sends concise, TCPA-compliant Smarter.Poker onboarding / club-connection SMS
 * links through the maintained local Prelude adapter.
 *
 * Security & Compliance invariants:
 *   - Fails closed on carrier suppression check errors (`fn_sms_number_is_suppressed`).
 *   - Honors player SMS opt-out preferences (`commander_player_preferences`).
 *   - Validates destination country & line type (`checkSmsDestination`) and
 *     enforces platform + durable per-phone (5/hr) + per-venue (60/hr) ceilings.
 *   - Persists per-attempt callback ownership before requesting provider delivery.
 *   - Never logs raw phone numbers, invite URLs, or raw invite tokens.
 */
import crypto from 'crypto';
import { sendSMS, isSmsConfigured } from './sms';
import { isSmsNumberSuppressed } from './smsSafety';
import { checkSmsDestination, globalSendAllowed } from './smsSendGuard';

const PHONE_LIMIT = { endpoint: 'commander/member-invite-sms:phone', max: 5, windowMinutes: 60, lockoutMinutes: 60 };
const VENUE_LIMIT = { endpoint: 'commander/member-invite-sms:venue', max: 60, windowMinutes: 60, lockoutMinutes: 60 };

/**
 * Format raw phone input into canonical E.164 (`+<digits>`).
 * Supports 10-digit US/CA numbers (`+1...`), 11-digit `1...` numbers (`+...`),
 * and explicit `+<digits>` international E.164 inputs.
 */
export function formatInviteSmsPhoneE164(rawPhone) {
  if (typeof rawPhone !== 'string' && typeof rawPhone !== 'number') return null;
  const trimmed = String(rawPhone).trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('+')) {
    const digits = trimmed.slice(1).replace(/\D/g, '');
    if (/^[1-9]\d{6,14}$/.test(digits)) return `+${digits}`;
    return null;
  }

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10 && /^[2-9]/.test(digits)) {
    return `+1${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+${digits}`;
  }
  return null;
}

/** Readiness is configuration presence; actual template/link approval is qualified separately. */
export function smsInviteTransport(env = process.env) {
  return isSmsConfigured(env || {}) ? 'prelude' : null;
}

/**
 * Build concise, <= 320-char TCPA-compliant SMS body preserving link & STOP opt-out.
 */
export function buildMemberInviteSmsBody({
  venueName,
  mode = 'invite',
  inviteUrl = '',
  clubUrl = '',
} = {}) {
  const safeMode = mode === 'connected' ? 'connected' : 'invite';
  const targetUrl = safeMode === 'invite'
    ? String(inviteUrl || 'https://smarter.poker/auth/signup').trim()
    : String(clubUrl || 'https://smarter.poker/hub/social-pages?tab=following').trim();
  const cleanClub = String(venueName || 'Your Poker Club').replace(/\s+/g, ' ').trim() || 'Your Poker Club';
  const suffix = 'Reply STOP To Opt Out.';

  const compose = (clubLabel) => (
    safeMode === 'invite'
      ? `${clubLabel}: Finish Your Smarter.Poker Account & Profile Photo: ${targetUrl} ${suffix}`
      : `${clubLabel} Added To Your Smarter.Poker Account. View Club & Photo: ${targetUrl} ${suffix}`
  );

  let body = compose(cleanClub.slice(0, 64));
  if (body.length <= 320) return body;

  const overhead = compose('').length;
  const maxClubLen = Math.max(6, 320 - overhead);
  body = compose(cleanClub.slice(0, maxClubLen).trim() || 'Club');
  if (body.length <= 320) return body;

  return `${targetUrl} ${suffix}`.slice(0, 320);
}

function noticeUuid(key) {
  const hash=crypto.createHash('sha256').update(key).digest('hex');
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-a${hash.slice(17,20)}-${hash.slice(20,32)}`;
}
async function claimInviteNotice({supabase,venueId,phone,userId,mode,key,retryCompleted=false}) {
  const id=noticeUuid(key),attempt=crypto.randomUUID();
  let metadata={source:'member_invite',mode,phone,attempt,sms_unknown:true,sms_outcome:'pending',sms_provider:'prelude'};
  const inserted=await supabase.from('commander_notifications').insert({id,venue_id:Number(venueId),player_id:userId || null,
    channel:'sms',notification_type:'custom',status:'pending',title:'Club Account Invitation',
    message:'Smarter.Poker Account Invitation. The Private Signup Link Is Sent Only To The Recipient.',metadata}).select('*').maybeSingle();
  if (!inserted.error && inserted.data) return {ok:true,id,attempt,metadata};
  if (inserted.error?.code !== '23505') return {ok:false,reason:'sms_notice_unconfirmed'};
  const current=await supabase.from('commander_notifications').select('*').eq('id',id).maybeSingle();
  const previous=current.data;
  if (current.error || !previous) return {ok:false,reason:'sms_notice_unconfirmed'};
  if (previous.metadata?.sms_unknown || previous.metadata?.prelude_next_retry_at || !['sent','delivered','failed'].includes(previous.status)) return {ok:false,reason:'sms_outcome_unknown'};
  if (!retryCompleted && ['sent','delivered'].includes(previous.status)) return {ok:false,sent:true,id:previous.metadata?.message_sid || null};
  metadata={...previous.metadata,...metadata};
  for(const field of ['message_sid','prelude_event_id','prelude_event_at','prelude_status','prelude_reason','prelude_next_retry_at','error']) delete metadata[field];
  const claimed=await supabase.from('commander_notifications').update({status:'pending',metadata,sent_at:null,delivered_at:null})
    .eq('id',id).eq('status',previous.status).eq('metadata',JSON.stringify(previous.metadata)).select('*').maybeSingle();
  return claimed.data && !claimed.error ? {ok:true,id,attempt,metadata} : {ok:false,reason:'sms_attempt_not_claimed'};
}
/** Reserve before minting/revoking a signup token on an explicit resend. */
export async function reserveMemberInviteSms({supabase,venueId,memberId,phone,userId=null,mode='invite'}) {
  try {
    return await claimInviteNotice({supabase,venueId,phone:formatInviteSmsPhoneE164(phone),userId,mode,
      key:JSON.stringify(['member-invite',Number(venueId),String(memberId),mode]),retryCompleted:true});
  } catch {return {ok:false,reason:'sms_notice_unconfirmed'};}
}
export async function failMemberInviteSmsPreparation(supabase,reservation,reason) {
  if (!reservation?.ok) return {confirmed:true};
  try {
    const result=await supabase.from('commander_notifications').update({status:'failed',metadata:{...reservation.metadata,sms_unknown:false,sms_outcome:'failed',error:reason}})
      .eq('id',reservation.id).eq('status','pending').eq('metadata->>attempt',reservation.attempt).is('metadata->>prelude_event_id',null).select('id').maybeSingle();
    return {confirmed:!result.error && Boolean(result.data)};
  } catch {return {confirmed:false};}
}

/**
 * Send a Smarter.Poker onboarding or club-connected SMS link with full safety,
 * suppression, preference, and durable rate-limit enforcement. Never throws.
 */
export async function sendMemberInviteSms({
  supabase,
  venueId,
  phone,
  userId = null,
  venueName,
  mode = 'invite',
  inviteUrl = '',
  clubUrl = '',
  env = process.env,
  fetchImpl = fetch,
  memberId = null,
  reservation = null,
} = {}) {
  let providerStarted=false;
  let outcome;
  try {
    outcome=await (async()=>{
  const e164 = formatInviteSmsPhoneE164(phone);
  if (!e164) {
    return { sent: false, reason: 'invalid_phone' };
  }

  const dest = checkSmsDestination(e164);
  if (!dest.ok) {
    return { sent: false, reason: 'destination_blocked' };
  }

  if (!supabase || typeof supabase.rpc !== 'function') {
    return { sent: false, reason: 'suppression_check_failed' };
  }

  // Fail closed if fn_sms_number_is_suppressed RPC errors or throws
  let suppressionRpcErrored = false;
  const trackedSuppressionClient = {
    rpc: async (fn, args) => {
      try {
        const res = await supabase.rpc(fn, args);
        if (res?.error) suppressionRpcErrored = true;
        return res;
      } catch (err) {
        suppressionRpcErrored = true;
        throw err;
      }
    },
  };
  const suppressed = await isSmsNumberSuppressed(trackedSuppressionClient, e164);
  if (suppressionRpcErrored) {
    return { sent: false, reason: 'suppression_check_failed' };
  }
  if (suppressed) {
    return { sent: false, suppressed: true, reason: 'sms_suppressed' };
  }

  // Respect linked member's venue notification opt-out preferences
  if (userId) {
    if (typeof supabase.from !== 'function') {
      return { sent: false, reason: 'preferences_check_failed' };
    }
    try {
      const { data: prefsRow, error: prefsErr } = await supabase
        .from('commander_player_preferences')
        .select('notification_preferences')
        .eq('venue_id', Number(venueId))
        .eq('player_id', userId)
        .maybeSingle();

      if (prefsErr) {
        return { sent: false, reason: 'preferences_check_failed' };
      }

      const np = prefsRow?.notification_preferences && typeof prefsRow.notification_preferences === 'object'
        ? prefsRow.notification_preferences
        : null;
      const smsOptedOut = np
        ? (typeof np.sms === 'boolean' ? np.sms === false : np.sms_enabled === false)
        : (prefsRow?.sms === false || prefsRow?.sms_enabled === false);

      if (smsOptedOut) {
        return { sent: false, reason: 'sms_opted_out' };
      }
    } catch {
      return { sent: false, reason: 'preferences_check_failed' };
    }
  }

  const globalStatus = await globalSendAllowed(supabase);
  if (globalStatus === 'limited') {
    return { sent: false, reason: 'sms_rate_limited' };
  }
  if (globalStatus !== 'ok') {
    return { sent: false, reason: 'rate_limit_unavailable' };
  }

  const phoneHash = crypto.createHash('sha256').update(e164).digest('hex');
  const limitChecks = [
    [`member-invite-sms|${phoneHash}`, PHONE_LIMIT],
    [`member-invite-sms:venue:${venueId}`, VENUE_LIMIT],
  ];

  for (const [identifier, rule] of limitChecks) {
    try {
      const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
        p_identifier: identifier,
        p_endpoint: rule.endpoint,
        p_max_requests: rule.max,
        p_window_minutes: rule.windowMinutes,
        p_lockout_minutes: rule.lockoutMinutes,
      });
      if (error || !data || typeof data.allowed !== 'boolean') {
        return { sent: false, reason: 'rate_limit_unavailable' };
      }
      if (data.allowed === false) {
        return { sent: false, reason: 'sms_rate_limited' };
      }
    } catch {
      return { sent: false, reason: 'rate_limit_unavailable' };
    }
  }

  const transport = smsInviteTransport(env);
  if (!transport) {
    return { sent: false, reason: 'sms_unconfigured' };
  }

  const safeMode = mode === 'connected' ? 'connected' : 'invite';
  const body = buildMemberInviteSmsBody({ venueName, mode: safeMode, inviteUrl, clubUrl });

  const owned=reservation || (memberId ? await reserveMemberInviteSms({supabase,venueId,memberId,phone:e164,userId,mode:safeMode})
    : await claimInviteNotice({supabase,venueId,phone:e164,userId,mode:safeMode,key:JSON.stringify([Number(venueId),e164,safeMode,body])}));
  if (!owned.ok) return {sent:Boolean(owned.sent),...(owned.id ? {id:owned.id} : {}),reason:owned.reason,transport};
  reservation=owned;
  const {id:noticeId,attempt,metadata}=owned;
  providerStarted=true;
    const result = await sendSMS(e164,body,{sb:supabase,env,fetchImpl,correlationId:attempt});
    const unknown = result.status === 'unknown';
    const nextStatus = result.success ? 'sent' : unknown ? 'pending' : 'failed';
    const settled = await supabase.from('commander_notifications').update({status:nextStatus,
      ...(result.success ? {sent_at:new Date().toISOString()} : {}),
      metadata:{...metadata,sms_unknown:unknown,sms_outcome:result.status,
        ...(result.messageId ? {message_sid:result.messageId} : {}),...(!result.success ? {error:result.reason} : {})}})
      .eq('id',noticeId).eq('metadata->>attempt',attempt).is('metadata->>prelude_event_id',null).select('*').maybeSingle();
    let saved = settled.data;
    if (!saved) {
      const current = await supabase.from('commander_notifications').select('*').eq('id',noticeId).maybeSingle();
      saved = current.data;
    }
    if (!saved || settled.error) return {sent:false,reason:'sms_outcome_unknown',transport};
    if (['sent','delivered'].includes(saved.status)) return {sent:true,id:saved.metadata?.message_sid || result.messageId || null,transport};
    return {sent:false,...(result.suppressed ? {suppressed:true} : {}),
      reason:saved.metadata?.sms_unknown ? 'sms_outcome_unknown' : result.suppressed ? 'sms_suppressed' : saved.metadata?.error || 'sms_send_failed',transport};
    })();
  } catch {
    outcome={sent:false,reason:reservation?.ok ? 'sms_outcome_unknown' : 'sms_notice_unconfirmed',transport:'prelude'};
  }
  if (!providerStarted && reservation?.ok) {
    const prepared=await failMemberInviteSmsPreparation(supabase,reservation,'SMS Was Not Dispatched');
    if (!prepared.confirmed) return {sent:false,reason:'sms_notice_unconfirmed',transport:'prelude'};
  }
  return outcome;
}
