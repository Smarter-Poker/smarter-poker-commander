/**
 * Live Tournament Media Blog, Public Chip-Count Leaderboard & Branded Winner Social Cards (Phase 3 - Item #7)
 *
 * Enforces:
 *   1. Public PII redaction: strips phone numbers, emails, SSN/TIN tokens, and raw
 *      member metadata from all public media posts and chip leaderboards.
 *   2. 15-Minute RFID Broadcast Security Embargo: holds back `rfid_feature_hand`
 *      posts until `nowMs - createdAtMs >= 15 * 60 * 1000` so live hole-card action
 *      can never leak in real time.
 *   3. Responsible Gaming & GDPR Erasure protection: anonymizes self-excluded or
 *      tombstoned entrants on public chip-count leaderboards.
 *   4. Deterministic Branded Winner & Final Table Share Cards (structured metadata +
 *      Cobalt/Satin SVG & `data:image/svg+xml` URI).
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */
import { isEntryPrivacyOptOut } from './entryPrivacy';

export const VALID_MEDIA_UPDATE_TYPES = Object.freeze([
  'hand_update',
  'chip_leader',
  'elimination',
  'level_change',
  'final_table',
  'winner',
  'rfid_feature_hand',
]);

export const DEFAULT_RFID_EMBARGO_MINUTES = 15;

// Public feeds may embed only this event's canonical, re-encoded image.
export function publicTournamentPhotoUrl(rawUrl, tournament) {
  if (typeof rawUrl !== 'string' || !tournament?.venue_id || !tournament?.id) return null;
  const origin = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
  const prefix = origin.replace(/\/$/, '') + '/storage/v1/object/public/social-media/tournaments/'
    + tournament.venue_id + '/' + tournament.id + '/';
  return rawUrl.startsWith(prefix) && /^[a-f0-9]{64}\.webp$/.test(rawUrl.slice(prefix.length))
    ? rawUrl : null;
}

const PHONE_PII_RE = /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g;
const RAW_10DIGIT_PHONE_RE = /\b\d{10}\b/g;
const EMAIL_PII_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const SSN_PII_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const SCRIPT_TAG_RE = /<\s*\/?\s*(?:script|iframe|object|embed|svg|math)[^>]*>/gi;
const TOMBSTONE_RE = /\[LAWFUL-ERASURE-TOMBSTONE:|\[SELF_EXCLUSION:/i;

function scrubEmDashes(text) {
  return String(text ?? '').replace(/\u2014/g, '-');
}

export function redactMediaPiiText(rawText) {
  if (rawText === null || rawText === undefined) return '';
  return scrubEmDashes(String(rawText))
    .replace(SCRIPT_TAG_RE, '')
    .replace(EMAIL_PII_RE, '[REDACTED-EMAIL]')
    .replace(SSN_PII_RE, '[REDACTED-ID]')
    .replace(PHONE_PII_RE, '[REDACTED-PHONE]')
    .replace(RAW_10DIGIT_PHONE_RE, '[REDACTED-PHONE]')
    .trim();
}

function escapeXml(val) {
  return scrubEmDashes(String(val ?? ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isEntrantRedacted(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (isEntryPrivacyOptOut(entry) || entry.is_self_excluded === true || entry.is_tombstoned === true) return true;
  const notes = String(entry.notes || entry.member_notes || '');
  if (TOMBSTONE_RE.test(notes)) return true;
  const status = String(entry.membership_status || '').toLowerCase();
  if (status === 'self_excluded') return true;
  return false;
}

export function resolvePublicEntrantName(entry) {
  if (isEntrantRedacted(entry)) return 'Anonymous Player';
  const raw =
    entry?.profiles?.display_name
    || entry?.display_name
    || entry?.player_name
    || entry?.alias
    || 'Player';
  const cleaned = redactMediaPiiText(raw).slice(0, 80);
  return cleaned || 'Player';
}

/**
 * Validate and sanitize an incoming TD/Media blog update before DB persistence.
 */
export function validateAndSanitizeMediaPostInput(input = {}) {
  const rawType = String(input.update_type || 'hand_update').trim().toLowerCase();
  if (!VALID_MEDIA_UPDATE_TYPES.includes(rawType)) {
    return {
      ok: false,
      error: `Invalid update_type. Must Be One Of: ${VALID_MEDIA_UPDATE_TYPES.join(', ')}`,
    };
  }

  const headline = redactMediaPiiText(input.headline || '').slice(0, 180);
  if (!headline || headline.length < 3) {
    return {
      ok: false,
      error: 'Headline Must Be At Least 3 Characters',
    };
  }

  const bodyMarkdown = redactMediaPiiText(input.body_markdown ?? input.body ?? '').slice(0, 4000);
  const authorName = redactMediaPiiText(input.author_name || 'Tournament Media').slice(0, 80) || 'Tournament Media';
  const tableNumRaw = input.table_number;
  const tableNumber = tableNumRaw !== null && tableNumRaw !== undefined && tableNumRaw !== ''
    ? Math.max(1, Math.trunc(Number(tableNumRaw) || 1))
    : null;

  const rawChips = Array.isArray(input.chip_counts) ? input.chip_counts : [];
  const chipCounts = rawChips.slice(0, 50).map((item) => ({
    player_name: resolvePublicEntrantName(item),
    chips: Math.max(0, Math.trunc(Number(item?.chips ?? item?.current_chips) || 0)),
    table_number: item?.table_number != null ? Math.max(1, Math.trunc(Number(item.table_number) || 1)) : null,
    seat_number: item?.seat_number != null ? Math.max(1, Math.trunc(Number(item.seat_number) || 1)) : null,
  }));

  const isPublished = input.is_published !== false;

  return {
    ok: true,
    record: {
      update_type: rawType,
      headline,
      body_markdown: bodyMarkdown,
      table_number: tableNumber,
      chip_counts: chipCounts,
      is_published: isPublished,
      author_name: authorName,
    },
  };
}

/**
 * Determine whether an `rfid_feature_hand` post has cleared the 15-minute delay embargo.
 */
export function isRfidEmbargoCleared(updateRow, {
  nowMs = Date.now(),
  embargoMinutes = DEFAULT_RFID_EMBARGO_MINUTES,
} = {}) {
  if (!updateRow || typeof updateRow !== 'object') return false;
  const updateType = String(updateRow.update_type || '').toLowerCase();
  if (updateType !== 'rfid_feature_hand') return true;
  const createdMs = updateRow.created_at ? Date.parse(updateRow.created_at) : NaN;
  if (!Number.isFinite(createdMs)) return false;
  const requiredDelayMs = Math.max(1, Number(embargoMinutes) || DEFAULT_RFID_EMBARGO_MINUTES) * 60 * 1000;
  return (nowMs - createdMs) >= requiredDelayMs;
}

/**
 * Filter & sanitize media feed updates for public consumption.
 */
export function filterAndSanitizePublicMediaUpdates(rows = [], {
  nowMs = Date.now(),
  embargoMinutes = DEFAULT_RFID_EMBARGO_MINUTES,
} = {}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const published = [];
  let embargoedRfidCount = 0;

  for (const row of safeRows) {
    if (!row || row.is_published === false) continue;
    if (!isRfidEmbargoCleared(row, { nowMs, embargoMinutes })) {
      embargoedRfidCount += 1;
      continue;
    }

    const rawChips = Array.isArray(row.chip_counts) ? row.chip_counts : [];
    published.push({
      id: row.id || null,
      tournament_id: row.tournament_id || null,
      update_type: String(row.update_type || 'hand_update'),
      headline: redactMediaPiiText(row.headline || ''),
      body_markdown: redactMediaPiiText(row.body_markdown || ''),
      table_number: row.table_number ?? null,
      chip_counts: rawChips.map((c) => ({
        player_name: resolvePublicEntrantName(c),
        chips: Math.max(0, Math.trunc(Number(c?.chips ?? c?.current_chips) || 0)),
        table_number: c?.table_number ?? null,
        seat_number: c?.seat_number ?? null,
      })),
      share_card_meta: row.share_card_meta && typeof row.share_card_meta === 'object'
        ? row.share_card_meta
        : {},
      author_name: redactMediaPiiText(row.author_name || 'Tournament Media'),
      created_at: row.created_at || null,
    });
  }

  published.sort((a, b) => {
    const tA = a.created_at ? Date.parse(a.created_at) : 0;
    const tB = b.created_at ? Date.parse(b.created_at) : 0;
    return tB - tA;
  });

  return {
    updates: published,
    embargoed_rfid_count: embargoedRfidCount,
  };
}

/**
 * Rank top verified chip stacks from `commander_tournament_entries`, stripping all PII.
 */
export function rankPublicChipLeaders(entries = [], {
  limit = 25,
  bigBlind = 0,
} = {}) {
  const safeEntries = Array.isArray(entries) ? entries : [];
  const cap = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 25)));
  const bb = Number(bigBlind) > 0 ? Number(bigBlind) : 0;

  const eligible = safeEntries.filter((e) => {
    if (!e || typeof e !== 'object') return false;
    const st = String(e.status || 'active').toLowerCase();
    if (st === 'cancelled' || st === 'voided' || st === 'refunded' || st === 'eliminated' || st === 'busted') {
      return false;
    }
    return (Number(e.current_chips) || 0) > 0;
  });

  eligible.sort((a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0));

  return eligible.slice(0, cap).map((entry, idx) => {
    const chips = Math.max(0, Math.trunc(Number(entry.current_chips) || 0));
    return {
      rank: idx + 1,
      entry_id: entry.id || null,
      player_name: resolvePublicEntrantName(entry),
      table_number: entry.table_number ?? null,
      seat_number: entry.seat_number ?? null,
      current_chips: chips,
      big_blinds: bb > 0 ? Math.round((chips / bb) * 10) / 10 : null,
      status: String(entry.status || 'active').toLowerCase(),
    };
  });
}

function formatOrdinal(n) {
  const pos = Math.max(1, Math.trunc(Number(n) || 1));
  const rem100 = pos % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${pos}th`;
  const rem10 = pos % 10;
  if (rem10 === 1) return `${pos}st`;
  if (rem10 === 2) return `${pos}nd`;
  if (rem10 === 3) return `${pos}rd`;
  return `${pos}th`;
}

/**
 * Generate deterministic SVG + structured card metadata for Final Table & Trophy Winners.
 * Strictly adheres to #SMARTERDESIGN Cobalt/Satin palette (#040D18, #0D192E, #0C55C0, #F2F7FF).
 */
export function buildTournamentWinnerShareCard({
  tournament = {},
  venue = {},
  entry = {},
  finishPosition = null,
  payoutAmount = null,
  totalEntries = null,
} = {}) {
  const place = Math.max(1, Math.trunc(Number(finishPosition ?? entry?.finish_position) || 1));
  const winnerName = resolvePublicEntrantName(entry);
  const eventName = redactMediaPiiText(tournament?.name || 'Championship Event') || 'Championship Event';
  const venueName = redactMediaPiiText(venue?.name || tournament?.venue_name || 'Club Commander') || 'Club Commander';
  const payoutUsd = Math.max(0, Number(payoutAmount ?? entry?.payout_amount) || 0);
  const entriesCount = Math.max(place, Math.trunc(Number(totalEntries ?? tournament?.current_entries) || place));
  const badgeTitle = place === 1 ? 'OFFICIAL CHAMPION' : (place <= 9 ? 'FINAL TABLE FINISHER' : 'IN THE MONEY');
  const placeOrdinal = formatOrdinal(place);
  const payoutFormatted = `$${payoutUsd.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

  const nodeCrypto = typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function'
    ? process.getBuiltinModule('node:crypto')
    : null;
  const shareSeed = `${tournament?.id || eventName}|${winnerName}|${place}|${payoutUsd.toFixed(2)}`;
  let digest;
  if (nodeCrypto && typeof nodeCrypto.createHash === 'function') {
    digest = nodeCrypto.createHash('sha256').update(shareSeed, 'utf8').digest('hex').slice(0, 10).toUpperCase();
  } else {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < shareSeed.length; i += 1) {
      const c = shareSeed.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    }
    digest = (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 10).toUpperCase();
  }
  const verificationCode = `CMD-WIN-${digest}`;

  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">',
    '  <rect width="1200" height="630" fill="#040D18" />',
    '  <rect x="32" y="32" width="1136" height="566" rx="28" fill="#0D192E" stroke="#0C55C0" stroke-width="4" />',
    '  <rect x="72" y="72" width="320" height="44" rx="22" fill="#0C55C0" />',
    `  <text x="232" y="101" fill="#F2F7FF" font-family="Arial, sans-serif" font-size="18" font-weight="800" text-anchor="middle">${escapeXml(badgeTitle)}</text>`,
    `  <text x="72" y="182" fill="#BDD0E2" font-family="Arial, sans-serif" font-size="24" font-weight="700">${escapeXml(venueName)}</text>`,
    `  <text x="72" y="236" fill="#F2F7FF" font-family="Arial, sans-serif" font-size="42" font-weight="900">${escapeXml(eventName.slice(0, 46))}</text>`,
    `  <text x="72" y="346" fill="#F2F7FF" font-family="Arial, sans-serif" font-size="62" font-weight="900">${escapeXml(winnerName.slice(0, 32))}</text>`,
    `  <text x="72" y="424" fill="#BDD0E2" font-family="Arial, sans-serif" font-size="30" font-weight="700">${escapeXml(`${placeOrdinal} Place Out Of ${entriesCount} Entries`)}</text>`,
    `  <text x="72" y="512" fill="#F2F7FF" font-family="Arial, sans-serif" font-size="56" font-weight="900">${escapeXml(payoutFormatted)}</text>`,
    `  <text x="1120" y="556" fill="#BDD0E2" font-family="Courier New, monospace" font-size="18" font-weight="700" text-anchor="end">${escapeXml(`Verified: ${verificationCode} | Smarter.Poker`)}</text>`,
    '</svg>',
  ].join('\n');

  const base64Svg = typeof Buffer !== 'undefined'
    ? Buffer.from(svg, 'utf8').toString('base64')
    : btoa(unescape(encodeURIComponent(svg)));
  const svgDataUri = `data:image/svg+xml;base64,${base64Svg}`;

  return {
    badge_title: badgeTitle,
    player_name: winnerName,
    event_name: eventName,
    venue_name: venueName,
    finish_position: place,
    place_ordinal: placeOrdinal,
    total_entries: entriesCount,
    payout_usd: payoutUsd,
    payout_formatted: payoutFormatted,
    verification_code: verificationCode,
    share_caption: `${winnerName} Finished ${placeOrdinal} Of ${entriesCount} In ${eventName} At ${venueName} For ${payoutFormatted}! (${verificationCode})`,
    svg,
    svg_data_uri: svgDataUri,
  };
}

export default {
  VALID_MEDIA_UPDATE_TYPES,
  DEFAULT_RFID_EMBARGO_MINUTES,
  redactMediaPiiText,
  isEntrantRedacted,
  resolvePublicEntrantName,
  validateAndSanitizeMediaPostInput,
  isRfidEmbargoCleared,
  filterAndSanitizePublicMediaUpdates,
  rankPublicChipLeaders,
  buildTournamentWinnerShareCard,
};
