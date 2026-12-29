/**
 * Authoritative Shared Freeroll 2-Way SMS RSVP Processor (Phase 8 - P8-07)
 *
 * Shared by:
 *  1. `POST /api/commander/freerolls/sms-reply` (standalone backwards-compatible route)
 *  2. `POST /api/commander/webhooks/twilio/inbound` (unified single-number venue Twilio webhook)
 *
 * Preserves 100% of A2P 10DLC STOP/START compliance and Waitlist command precedence
 * while routing explicit Freeroll RSVP keywords (`RSVP`, `FREEROLL`, `CONFIRM FREEROLL`,
 * `DECLINE FREEROLL`, `CANCEL RSVP`) directly and falling back cleanly from generic
 * `CONFIRM`/`YES`/`Y` or `DECLINE`/`NO`/`N`/`PASS` when the sender has no active waitlist row.
 */
import { normalizePhoneDigits } from './smsReplyParser';
import { normalizeFreerollSettings } from './freerollTemplates';
import {
  createSignedRsvpToken,
  buildRsvpDeepLink,
  deliverFreerollNotifications,
} from './freerollDelivery';
import { getExcludedPlayerIdsForVenue } from './selfExclusionGuard';
import { normalizePlayerLocale } from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';

const EXPLICIT_FREEROLL_CONFIRM = new Set([
  'RSVP',
  'FREEROLL',
  'CONFIRM FREEROLL',
  'CONFIRM RSVP',
  'RSVP YES',
  'RSVP CONFIRM',
  'FREEROLL YES',
  'FREEROLL CONFIRM',
]);

const EXPLICIT_FREEROLL_DECLINE = new Set([
  'DECLINE FREEROLL',
  'CANCEL FREEROLL',
  'CANCEL RSVP',
  'DECLINE RSVP',
  'RSVP NO',
  'RSVP DECLINE',
  'FREEROLL NO',
  'FREEROLL DECLINE',
]);

const EXPLICIT_FREEROLL_DEFER = new Set([
  'DEFER FREEROLL',
  'FREEROLL DEFER',
  'RSVP DEFER',
]);

const GENERIC_CONFIRM_FALLBACK = new Set(['CONFIRM', 'YES', 'Y']);
const GENERIC_DECLINE_FALLBACK = new Set(['DECLINE', 'NO', 'N', 'PASS']);
const GENERIC_DEFER_FALLBACK = new Set(['DEFER']);

/** @param {unknown} rawBody */
function stripClubAndLocalePrefixes(rawBody) {
  let text = String(rawBody ?? '').trim();
  if (!text) return { cleaned: '', explicitLocale: null };

  let explicitLocale = null;
  const leadLoc = text.match(/^(ES|VI|ZH|KO)\s+([\s\S]+)$/i);
  if (leadLoc) {
    explicitLocale = normalizePlayerLocale(leadLoc[1]);
    text = leadLoc[2].trim();
  }

  const bracketClub = text.match(/^\[([A-Za-z0-9_-]{1,32})\]\s*([\s\S]+)$/);
  const symbolClub = !bracketClub ? text.match(/^(?:@|#)([A-Za-z0-9_-]{1,32})\s+([\s\S]+)$/) : null;
  const wordClub = !bracketClub && !symbolClub
    ? text.match(/^CLUB(?::|\s+)([A-Za-z0-9_-]{1,32})\s+([\s\S]+)$/i)
    : null;
  const clubMatch = bracketClub || symbolClub || wordClub;
  if (clubMatch) {
    text = clubMatch[2].trim();
  }

  const postLoc = text.match(/^(ES|VI|ZH|KO)\s+([\s\S]+)$/i);
  if (postLoc) {
    explicitLocale = explicitLocale || normalizePlayerLocale(postLoc[1]);
    text = postLoc[2].trim();
  }

  const cleaned = text.replace(/[!?.]+$/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
  return { cleaned, explicitLocale };
}

/**
 * Classifies whether an inbound SMS body is:
 *  - an explicit Freeroll RSVP keyword (`RSVP`, `FREEROLL`, `CONFIRM FREEROLL`, `DECLINE FREEROLL`, `CANCEL RSVP`), or
 *  - a generic `CONFIRM`/`YES`/`Y` or `DECLINE`/`NO`/`N`/`PASS` command eligible for freeroll fallback
 *    when the sender has NO active waitlist entry.
 * @param {unknown} bodyText
 */
export function classifyInboundFreerollSms(bodyText) {
  const { cleaned, explicitLocale } = stripClubAndLocalePrefixes(bodyText);
  if (!cleaned) {
    return {
      isExplicitFreeroll: false,
      isGenericFallback: false,
      freerollCommand: null,
      token: '',
      explicitLocale,
    };
  }

  if (EXPLICIT_FREEROLL_DECLINE.has(cleaned)) {
    return {
      isExplicitFreeroll: true,
      isGenericFallback: false,
      freerollCommand: 'declined',
      token: cleaned,
      explicitLocale,
    };
  }
  if (EXPLICIT_FREEROLL_DEFER.has(cleaned)) {
    return {
      isExplicitFreeroll: true,
      isGenericFallback: false,
      freerollCommand: 'defer',
      token: cleaned,
      explicitLocale,
    };
  }
  if (EXPLICIT_FREEROLL_CONFIRM.has(cleaned)) {
    return {
      isExplicitFreeroll: true,
      isGenericFallback: false,
      freerollCommand: 'confirmed',
      token: cleaned,
      explicitLocale,
    };
  }

  if (GENERIC_CONFIRM_FALLBACK.has(cleaned)) {
    return {
      isExplicitFreeroll: false,
      isGenericFallback: true,
      freerollCommand: 'confirmed',
      token: cleaned,
      explicitLocale,
    };
  }
  if (GENERIC_DECLINE_FALLBACK.has(cleaned)) {
    return {
      isExplicitFreeroll: false,
      isGenericFallback: true,
      freerollCommand: 'declined',
      token: cleaned,
      explicitLocale,
    };
  }
  if (GENERIC_DEFER_FALLBACK.has(cleaned)) {
    return {
      isExplicitFreeroll: false,
      isGenericFallback: true,
      freerollCommand: 'defer',
      token: cleaned,
      explicitLocale,
    };
  }

  return {
    isExplicitFreeroll: false,
    isGenericFallback: false,
    freerollCommand: null,
    token: cleaned,
    explicitLocale,
  };
}

/** @type {Record<string, { confirmed: (name: string) => string, declined: (name: string) => string, deferred: (from: string, to: string) => string, not_found: () => string }>} */
const LOCALIZED_FREEROLL_LINES = {
  es: {
    confirmed: (name) => `Asiento Confirmado Para ${name}. Su Stack Inicial Esta Reservado.`,
    declined: (name) => `Su Asiento Para ${name} Ha Sido Liberado.`,
    deferred: (from, to) => `Su Asiento De ${from} Fue Diferido A ${to}.`,
    not_found: () => 'No Se Encontro Ninguna Clasificacion Activa De Freeroll Para Su Numero.',
  },
  vi: {
    confirmed: (name) => `Da Xac Nhan Cho Ngoi Cho ${name}.`,
    declined: (name) => `Cho Ngoi Cua Ban Cho ${name} Da Duoc Huy.`,
    deferred: (from, to) => `Cho Ngoi ${from} Da Chuyen Sang ${to}.`,
    not_found: () => 'Khong Tim Thay Suat Freeroll Hoat Dong Cho So Dien Thoai Nay.',
  },
  zh: {
    confirmed: (name) => `已确认 ${name} 免费赛座位。`,
    declined: (name) => `您已取消 ${name} 免费赛座位。`,
    deferred: (from, to) => `您的 ${from} 座位已顺延至 ${to}。`,
    not_found: () => '未找到与您号码关联的有效免费赛资格。',
  },
  ko: {
    confirmed: (name) => `${name} 프리롤 좌석이 확정되었습니다.`,
    declined: (name) => `${name} 프리롤 좌석이 취소되었습니다.`,
    deferred: (from, to) => `${from} 좌석이 ${to} 이벤트로 연기되었습니다.`,
    not_found: () => '해당 번호로 활성화된 프리롤 자격을 찾을 수 없습니다.',
  },
};

/**
 * @param {string} englishReply
 * @param {{ locale?: string, outcome?: string, freerollName?: string, nextFreerollName?: string }} [opts]
 */
export function formatLocalizedFreerollReply(englishReply, {
  locale = 'en',
  outcome = 'not_found',
  freerollName = 'Free Roll',
  nextFreerollName = 'Next Free Roll',
} = {}) {
  const norm = normalizePlayerLocale(locale || 'en');
  if (!norm || norm === 'en') return englishReply;
  const dict = LOCALIZED_FREEROLL_LINES[norm];
  if (!dict) return englishReply;
  let extra = '';
  if (outcome === 'confirmed') extra = dict.confirmed(freerollName);
  else if (outcome === 'declined') extra = dict.declined(freerollName);
  else if (outcome === 'deferred') extra = dict.deferred(freerollName, nextFreerollName);
  else extra = dict.not_found();
  return extra ? `${englishReply}\n${extra}` : englishReply;
}

/**
 * Processes an authenticated/verified inbound Freeroll RSVP reply (`confirmed`, `declined`, `defer`).
 * @param {Record<string, any>} params
 */
export async function processFreerollSmsReply({
  supabase,
  fromPhone,
  command,
  venueId = null,
  prematchedMembers = null,
  locale = 'en',
}) {
  const digits = normalizePhoneDigits(fromPhone);
  if (!digits || digits.length < 7) {
    const reply = 'Valid Sender Phone Number Is Required.';
    return {
      statusCode: 400,
      matched: false,
      reply,
      localizedReply: reply,
      data: { command: 'invalid', matched: false },
    };
  }

  let matchedMembers = Array.isArray(prematchedMembers)
    ? prematchedMembers.filter(
        (m) =>
          m
          && m.user_id
          && (venueId == null || String(m.venue_id) === String(venueId))
          && normalizePhoneDigits(m.phone) === digits,
      )
    : [];

  if (matchedMembers.length === 0) {
    let memberQuery = supabase
      .from('commander_members')
      .select('id, venue_id, user_id, first_name, last_name, phone, preferred_locale')
      .ilike('phone', `%${digits.slice(-4)}%`);
    if (venueId != null) {
      memberQuery = memberQuery.eq('venue_id', venueId);
    }
    const { data: memberCandidates, error: memErr } = await memberQuery.limit(200);
    if (memErr) {
      console.error('[freerollSmsReplyProcessor] Member lookup error:', memErr.message || memErr);
      return {
        statusCode: 500,
        matched: false,
        reply: 'Failed To Look Up Club Member',
        localizedReply: 'Failed To Look Up Club Member',
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Club Member' },
      };
    }
    matchedMembers = (memberCandidates || []).filter(
      (/** @type {any} */ m) => m && m.user_id && normalizePhoneDigits(m.phone) === digits,
    );
  }

  const effectiveLocale =
    locale && locale !== 'en'
      ? locale
      : normalizePlayerLocale(matchedMembers[0]?.preferred_locale || 'en');

  if (matchedMembers.length === 0) {
    const reply = 'No Club Member Account Found For This Phone Number.';
    return {
      statusCode: 200,
      matched: false,
      reply,
      localizedReply: formatLocalizedFreerollReply(reply, { locale: effectiveLocale, outcome: 'not_found' }),
      data: { command, matched: false },
    };
  }

  const playerIds = Array.from(new Set(matchedMembers.map((/** @type {any} */ m) => String(m.user_id))));

  // Look up active/invited freeroll qualifications for this player
  const { data: qualRows, error: qualErr } = await supabase
    .from('commander_freeroll_qualifications')
    .select('id, freeroll_id, player_id, player_name, is_qualified, is_alternate, rsvp_status, double_qual_count, seat_priority')
    .in('player_id', playerIds)
    .eq('is_qualified', true)
    .limit(50);

  if (qualErr) {
    console.error('[freerollSmsReplyProcessor] Qualification lookup error:', qualErr.message || qualErr);
    return {
      statusCode: 500,
      matched: false,
      reply: 'Failed To Look Up Free Roll Qualification',
      localizedReply: 'Failed To Look Up Free Roll Qualification',
      error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Free Roll Qualification' },
    };
  }

  const activeQuals = (qualRows || []).filter((/** @type {any} */ q) => q && q.freeroll_id);
  if (activeQuals.length === 0) {
    const reply = 'No Active Free Roll Qualification Found For Your Account.';
    return {
      statusCode: 200,
      matched: false,
      reply,
      localizedReply: formatLocalizedFreerollReply(reply, { locale: effectiveLocale, outcome: 'not_found' }),
      data: { command, matched: false },
    };
  }

  const freerollIds = Array.from(new Set(activeQuals.map((/** @type {any} */ q) => String(q.freeroll_id))));
  let frQuery = supabase
    .from('commander_freerolls')
    .select('id, venue_id, name, status, scheduled_date, settings')
    .in('id', freerollIds)
    .in('status', ['upcoming', 'qualifying', 'closed']);
  if (venueId != null) {
    frQuery = frQuery.eq('venue_id', venueId);
  }
  const { data: freerollRows, error: frErr } = await frQuery
    .order('scheduled_date', { ascending: true, nullsFirst: false })
    .limit(50);

  if (frErr) {
    console.error('[freerollSmsReplyProcessor] Freeroll lookup error:', frErr.message || frErr);
    return {
      statusCode: 500,
      matched: false,
      reply: 'Failed To Look Up Active Free Roll',
      localizedReply: 'Failed To Look Up Active Free Roll',
      error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Active Free Roll' },
    };
  }

  const freeroll = (freerollRows || [])[0] || null;
  if (!freeroll) {
    const reply = 'No Upcoming Or Qualifying Free Roll Found For Your Account.';
    return {
      statusCode: 200,
      matched: false,
      reply,
      localizedReply: formatLocalizedFreerollReply(reply, { locale: effectiveLocale, outcome: 'not_found' }),
      data: { command, matched: false },
    };
  }

  const qual = activeQuals.find((/** @type {any} */ q) => String(q.freeroll_id) === String(freeroll.id));
  if (!qual) {
    const reply = 'No Active Free Roll Seat Found For This Event.';
    return {
      statusCode: 200,
      matched: false,
      reply,
      localizedReply: formatLocalizedFreerollReply(reply, { locale: effectiveLocale, outcome: 'not_found' }),
      data: { command, matched: false },
    };
  }

  const nowIso = new Date().toISOString();

  if (command === 'confirmed') {
    const { error: updErr } = await supabase
      .from('commander_freeroll_qualifications')
      .update({
        rsvp_status: 'confirmed',
        rsvp_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', qual.id)
      .eq('freeroll_id', freeroll.id);

    if (updErr) {
      console.error('[freerollSmsReplyProcessor] Confirm RSVP update error:', updErr.message || updErr);
      return {
        statusCode: 500,
        matched: false,
        reply: 'Failed To Confirm Free Roll RSVP',
        localizedReply: 'Failed To Confirm Free Roll RSVP',
        error: { code: 'DATABASE_ERROR', message: 'Failed To Confirm Free Roll RSVP' },
      };
    }

    const reply = `Seat Confirmed For ${freeroll.name}! Your Starting Stack Is Locked In.`;
    return {
      statusCode: 200,
      matched: true,
      reply,
      localizedReply: formatLocalizedFreerollReply(reply, {
        locale: effectiveLocale,
        outcome: 'confirmed',
        freerollName: freeroll.name,
      }),
      data: {
        command: 'confirmed',
        matched: true,
        venue_id: freeroll.venue_id,
        freeroll_id: freeroll.id,
        qualification_id: qual.id,
        rsvp_status: 'confirmed',
      },
    };
  }

  if (command === 'declined') {
    const alreadyDeclined = String(qual.rsvp_status || '').toLowerCase() === 'declined';
    let transitionedToDeclined = false;

    if (!alreadyDeclined) {
      const { data: decRows, error: decErr } = await supabase
        .from('commander_freeroll_qualifications')
        .update({
          rsvp_status: 'declined',
          rsvp_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', qual.id)
        .eq('freeroll_id', freeroll.id)
        .neq('rsvp_status', 'declined')
        .select('id, rsvp_status');

      if (decErr) {
        console.error('[freerollSmsReplyProcessor] Decline RSVP update error:', decErr.message || decErr);
        return {
          statusCode: 500,
          matched: false,
          reply: 'Failed To Decline Free Roll RSVP',
          localizedReply: 'Failed To Decline Free Roll RSVP',
          error: { code: 'DATABASE_ERROR', message: 'Failed To Decline Free Roll RSVP' },
        };
      }
      transitionedToDeclined = Array.isArray(decRows) && decRows.length > 0;
    }

    let promotedAlternate = null;
    let excludedSet = null;
    if (transitionedToDeclined && !qual.is_alternate) {
      try {
        const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
        excludedSet = new Set((excludedIds || []).map((id) => String(id)));
      } catch (exErr) {
        console.warn('[freerollSmsReplyProcessor] self-exclusion check unavailable during alternate promotion:', /** @type {any} */ (exErr)?.message || exErr);
      }
    }

    if (transitionedToDeclined && excludedSet && !qual.is_alternate) {
      const { data: altRows, error: altErr } = await supabase
        .from('commander_freeroll_qualifications')
        .select('id, freeroll_id, player_id, player_name, rsvp_status, seat_priority, points_earned, hours_logged')
        .eq('freeroll_id', freeroll.id)
        .eq('is_alternate', true)
        .order('seat_priority', { ascending: true, nullsFirst: false })
        .order('points_earned', { ascending: false, nullsFirst: false })
        .order('hours_logged', { ascending: false, nullsFirst: false })
        .limit(20);

      if (altErr) {
        console.error('[freerollSmsReplyProcessor] Alternate lookup error:', altErr.message || altErr);
      } else {
        const topAlt = (altRows || []).find(
          (/** @type {any} */ a) =>
            a
            && a.id !== qual.id
            && !['declined', 'no_show'].includes(String(a.rsvp_status || '').toLowerCase())
            && !(a.player_id && excludedSet.has(String(a.player_id))),
        );
        if (topAlt) {
          const { error: promErr } = await supabase
            .from('commander_freeroll_qualifications')
            .update({
              is_alternate: false,
              is_qualified: true,
              qualified_at: nowIso,
              updated_at: nowIso,
            })
            .eq('id', topAlt.id)
            .eq('freeroll_id', freeroll.id)
            .eq('is_alternate', true);

          if (promErr) {
            console.error('[freerollSmsReplyProcessor] Alternate promotion error:', promErr.message || promErr);
          } else {
            promotedAlternate = {
              qualification_id: topAlt.id,
              player_id: topAlt.player_id || null,
              player_name: topAlt.player_name || 'Alternate',
            };
            if (topAlt.player_id) {
              try {
                const rsvpToken = createSignedRsvpToken({
                  freerollId: freeroll.id,
                  qualificationId: topAlt.id,
                  playerId: topAlt.player_id,
                  venueId: freeroll.venue_id,
                  status: 'confirmed',
                });
                const actionUrl = buildRsvpDeepLink(rsvpToken);
                await deliverFreerollNotifications(
                  supabase,
                  [
                    {
                      venue_id: freeroll.venue_id,
                      player_id: topAlt.player_id,
                      notification_type: 'promotion',
                      channel: 'in_app',
                      title: `Seat Promoted: ${freeroll.name}`,
                      message: `A Seat Opened Up In ${freeroll.name} - You Have Been Promoted From Alternate To Active Seat!`,
                      status: 'sent',
                      sent_at: nowIso,
                      metadata: {
                        kind: 'freeroll_alternate_promoted',
                        requested_type: 'freeroll_alternate_promoted',
                        freeroll_id: freeroll.id,
                        qualification_id: topAlt.id,
                        action_url: actionUrl,
                      },
                    },
                  ],
                  { pushTag: 'freeroll-promoted' },
                );
              } catch (notifErr) {
                console.warn('[freerollSmsReplyProcessor] Alternate promotion notification warning:', /** @type {any} */ (notifErr)?.message || notifErr);
              }
            }
          }
        }
      }
    }

    const reply = `Your Seat For ${freeroll.name} Has Been Released. Hope To See You At The Next Event!`;
    return {
      statusCode: 200,
      matched: true,
      reply,
      localizedReply: formatLocalizedFreerollReply(reply, {
        locale: effectiveLocale,
        outcome: 'declined',
        freerollName: freeroll.name,
      }),
      data: {
        command: 'declined',
        matched: true,
        venue_id: freeroll.venue_id,
        freeroll_id: freeroll.id,
        qualification_id: qual.id,
        rsvp_status: 'declined',
        promoted_alternate: promotedAlternate,
      },
    };
  }

  // command === 'defer'
  const settings = normalizeFreerollSettings(freeroll.settings);
  const deferPolicyEnabled =
    settings.double_qualifier_policy === 'defer_next'
    || settings.double_qualifier_policy === 'defer_allowed'
    || settings.registration_rules?.no_show_policy === 'defer_allowed';

  if (!deferPolicyEnabled) {
    const reply = `Seat Deferral Is Not Enabled For ${freeroll.name}. Reply YES To Confirm Or NO To Decline.`;
    return {
      statusCode: 200,
      matched: true,
      reply,
      localizedReply: reply,
      data: {
        command: 'defer',
        matched: true,
        freeroll_id: freeroll.id,
        qualification_id: qual.id,
        deferred: false,
        reason: 'DEFERRAL_NOT_ALLOWED',
      },
    };
  }

  const { data: nextEvents, error: nextErr } = await supabase
    .from('commander_freerolls')
    .select('id, name, scheduled_date')
    .eq('venue_id', freeroll.venue_id)
    .neq('id', freeroll.id)
    .in('status', ['upcoming', 'qualifying'])
    .order('scheduled_date', { ascending: true, nullsFirst: false })
    .limit(5);

  if (nextErr) {
    console.error('[freerollSmsReplyProcessor] Next freeroll lookup error:', nextErr.message || nextErr);
    return {
      statusCode: 500,
      matched: false,
      reply: 'Failed To Look Up Next Free Roll',
      localizedReply: 'Failed To Look Up Next Free Roll',
      error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Next Free Roll' },
    };
  }

  const nextFreeroll = (nextEvents || [])[0] || null;
  if (!nextFreeroll) {
    const reply = `No Next Upcoming Free Roll Is Scheduled Yet To Defer Your ${freeroll.name} Seat Into.`;
    return {
      statusCode: 200,
      matched: true,
      reply,
      localizedReply: reply,
      data: {
        command: 'defer',
        matched: true,
        freeroll_id: freeroll.id,
        qualification_id: qual.id,
        deferred: false,
        reason: 'NO_NEXT_EVENT',
      },
    };
  }

  const { data: rpcStatus, error: rpcErr } = await supabase.rpc('commander_freeroll_defer_or_voucher', {
    p_venue_id: freeroll.venue_id,
    p_freeroll_id: freeroll.id,
    p_qualification_id: qual.id,
    p_mode: 'defer',
    p_target_freeroll_id: nextFreeroll.id,
    p_voucher_amount: 0,
  });

  if (rpcErr) {
    console.error('[freerollSmsReplyProcessor] Defer RPC error:', rpcErr.message || rpcErr);
    return {
      statusCode: 500,
      matched: false,
      reply: 'Failed To Defer Free Roll Seat',
      localizedReply: 'Failed To Defer Free Roll Seat',
      error: { code: 'DATABASE_ERROR', message: 'Failed To Defer Free Roll Seat' },
    };
  }

  if (rpcStatus !== 'ok') {
    const reply = `Unable To Defer Your Seat Right Now (${String(rpcStatus || 'unavailable')}). Please Contact The Floor Desk.`;
    return {
      statusCode: 200,
      matched: true,
      reply,
      localizedReply: reply,
      data: {
        command: 'defer',
        matched: true,
        freeroll_id: freeroll.id,
        qualification_id: qual.id,
        deferred: false,
        rpc_status: rpcStatus,
      },
    };
  }

  const reply = `Your ${freeroll.name} Seat Has Been Deferred To ${nextFreeroll.name}!`;
  return {
    statusCode: 200,
    matched: true,
    reply,
    localizedReply: formatLocalizedFreerollReply(reply, {
      locale: effectiveLocale,
      outcome: 'deferred',
      freerollName: freeroll.name,
      nextFreerollName: nextFreeroll.name,
    }),
    data: {
      command: 'defer',
      matched: true,
      freeroll_id: freeroll.id,
      qualification_id: qual.id,
      deferred: true,
      deferred_to_freeroll_id: nextFreeroll.id,
    },
  };
}
