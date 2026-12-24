/**
 * Closed-Loop Commander -> Social Feed Auto-Publisher
 *
 * Publishes idempotent, PII-redacted live room updates to the venue's linked
 * `social_pages` feed (`social_page_posts`) without ever blocking floor ops.
 *
 * Supported event types:
 *  - `table_opened` / `interest_launched`
 *  - `high_hand_winner`
 *  - `tournament_milestone`
 *  - `fill_table_blast`
 */

import { isAutomationPaused } from './automationPause';

export const SUPPORTED_SOCIAL_EVENTS = Object.freeze([
  'table_opened',
  'interest_launched',
  'high_hand_winner',
  'tournament_milestone',
  'fill_table_blast',
  'weekly_recap',
  'league_recap',
  'promotion_launched',
]);

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/g;

/**
 * Redacts player names to "First L." for public social feeds and strips any
 * accidental phone numbers or email addresses.
 */
export function redactPlayerNameForSocial(rawName) {
  const cleaned = String(rawName || '')
    .replace(EMAIL_RE, '')
    .replace(PHONE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'Player';

  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 24);
  }
  const first = parts[0].slice(0, 24);
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return lastInitial ? `${first} ${lastInitial}.` : first;
}

function sanitizePublicNote(raw, maxLen = 180) {
  return String(raw || '')
    .replace(EMAIL_RE, '[redacted]')
    .replace(PHONE_RE, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function formatGameLabel(stakes, gameType) {
  const s = String(stakes || '').trim();
  const g = String(gameType || 'NLH').trim().toUpperCase();
  return [s, g].filter(Boolean).join(' ');
}

/**
 * Deterministic idempotency key so retries or concurrent triggers never create
 * duplicate posts on the venue's Club Page.
 */
export function buildSocialEventKey(eventType, data = {}) {
  const type = String(eventType || 'event').trim().toLowerCase();
  if (data.event_key) return String(data.event_key).trim().slice(0, 128);
  switch (type) {
    case 'table_opened':
    case 'interest_launched':
      return `${type}:${data.game_id || data.table_number || 'live'}:${String(data.stakes || '').trim()}`;
    case 'high_hand_winner':
      return `high_hand_winner:${data.high_hand_id || `${data.table_number || 't'}-${data.prize_amount || 0}`}`;
    case 'tournament_milestone':
      return `tournament_milestone:${data.tournament_id || 't'}:${String(data.milestone || 'update').toLowerCase()}`;
    case 'fill_table_blast': {
      const bucket = data.dedup_bucket || Math.floor(Date.now() / (5 * 60 * 1000));
      return `fill_table_blast:${data.venue_id || 'v'}:${String(data.stakes || '').trim()}:${String(data.game_type || '').trim().toLowerCase()}:${bucket}`;
    }
    case 'weekly_recap':
      return `weekly_recap:${data.venue_id || 'v'}:${String(data.week_key || 'current').trim()}`;
    case 'league_recap':
      return `league_recap:${data.league_id || 'lg'}:w${Number(data.week || 0)}`;
    case 'promotion_launched':
      return `promotion_launched:${data.promotion_id || 'p'}`;
    default:
      return `${type}:${data.id || Date.now()}`;
  }
}

/**
 * Formats a Commander operational event into a public `social_page_posts` payload.
 */
export function formatSocialEventPost(eventType, data = {}) {
  const type = String(eventType || '').trim().toLowerCase();
  if (!SUPPORTED_SOCIAL_EVENTS.includes(type)) {
    throw new Error(`Unsupported Social Event Type: ${eventType}`);
  }

  const venueName = sanitizePublicNote(data.venue_name || '', 80);
  const eventKey = buildSocialEventKey(type, data);
  const nowIso = new Date().toISOString();

  if (type === 'table_opened' || type === 'interest_launched') {
    const label = formatGameLabel(data.stakes, data.game_type);
    const tablePart = data.table_number ? ` — Table ${data.table_number}` : '';
    const calledCount = Number(data.called_count) || 0;
    const lines = [
      `NEW GAME RUNNING: ${label}${tablePart}`,
      venueName ? `Room: ${venueName}` : null,
      calledCount > 0 ? `${calledCount} Players Called From Interest List — Seats Open Now!` : 'Table Open Now — Join The Waitlist On Smarter.Poker!',
    ].filter(Boolean);

    return {
      content: lines.join('\n'),
      content_type: 'event',
      metadata: {
        commander_event_type: type,
        commander_event_key: eventKey,
        game_id: data.game_id || null,
        game_type: data.game_type || null,
        stakes: data.stakes || null,
        table_number: data.table_number || null,
        called_count: calledCount,
        auto_published: true,
        published_at: nowIso,
      },
    };
  }

  if (type === 'high_hand_winner') {
    const winner = redactPlayerNameForSocial(data.player_name);
    const prize = Number(data.prize_amount) || 0;
    const handDesc = sanitizePublicNote(data.hand_description || data.hand_rank || 'Qualifying High Hand', 100);
    const tablePart = data.table_number ? ` At Table ${data.table_number}` : '';
    const prizePart = prize > 0 ? ` For $${Math.round(prize).toLocaleString()}` : '';
    const lines = [
      `HIGH HAND WINNER: ${winner}${prizePart}!`,
      `Winning Hand: ${handDesc}${tablePart}`,
      venueName ? `Live At ${venueName}` : null,
    ].filter(Boolean);

    return {
      content: lines.join('\n'),
      content_type: 'event',
      metadata: {
        commander_event_type: type,
        commander_event_key: eventKey,
        high_hand_id: data.high_hand_id || null,
        winner_display: winner,
        prize_amount: prize,
        table_number: data.table_number || null,
        auto_published: true,
        published_at: nowIso,
      },
    };
  }

  if (type === 'tournament_milestone') {
    const milestone = String(data.milestone || 'update').trim().toLowerCase();
    const tName = sanitizePublicNote(data.tournament_name || 'Tournament', 100);
    const prizePool = Number(data.prize_pool) || 0;
    const champion = data.champion_name ? redactPlayerNameForSocial(data.champion_name) : null;
    const playersRemaining = Number(data.players_remaining) || 0;

    let headline = `TOURNAMENT UPDATE: ${tName}`;
    if (milestone === 'final_table') {
      headline = `FINAL TABLE SET: ${tName}`;
    } else if (milestone === 'completed' || milestone === 'payouts_finalized') {
      headline = `OFFICIAL TOURNAMENT RESULTS: ${tName}`;
    } else if (milestone === 'started') {
      headline = `CARDS IN THE AIR: ${tName}`;
    }

    const lines = [
      headline,
      champion ? `Champion: ${champion}` : null,
      prizePool > 0 ? `Prize Pool: $${Math.round(prizePool).toLocaleString()}` : null,
      milestone === 'final_table' && playersRemaining > 0 ? `Players Remaining: ${playersRemaining}` : null,
      venueName ? `Venue: ${venueName}` : null,
    ].filter(Boolean);

    return {
      content: lines.join('\n'),
      content_type: 'event',
      metadata: {
        commander_event_type: type,
        commander_event_key: eventKey,
        tournament_id: data.tournament_id || null,
        milestone,
        prize_pool: prizePool || null,
        champion_display: champion,
        auto_published: true,
        published_at: nowIso,
      },
    };
  }

  if (type === 'weekly_recap') {
    const tablesRun = Math.max(0, Number(data.tables_run) || 0);
    const hhPaid = Math.max(0, Math.round(Number(data.high_hand_total_paid) || 0));
    const peakDay = sanitizePublicNote(data.peak_day || '', 40);
    const peakHour = sanitizePublicNote(data.peak_hour || '', 40);
    const topStakes = sanitizePublicNote(data.top_stakes || '', 60);
    const weekKey = sanitizePublicNote(data.week_key || '', 24);
    const lines = [
      venueName ? `WEEKLY ROOM RECAP: ${venueName}` : 'WEEKLY ROOM RECAP',
      `Tables Run: ${tablesRun} | High Hand Prizes Paid: $${hhPaid.toLocaleString()}`,
      peakDay ? `Peak Action: ${peakDay}${peakHour ? ` At ${peakHour}` : ''}` : null,
      topStakes ? `Most Popular Stakes: ${topStakes}` : null,
      'See Live Tables & Join The Waitlist On Smarter.Poker!',
    ].filter(Boolean);

    return {
      content: lines.join('\n'),
      content_type: 'event',
      metadata: {
        commander_event_type: 'weekly_recap',
        commander_event_key: eventKey,
        week_key: weekKey || null,
        tables_run: tablesRun,
        high_hand_total_paid: hhPaid,
        peak_day: peakDay || null,
        peak_hour: peakHour || null,
        top_stakes: topStakes || null,
        auto_published: true,
        published_at: nowIso,
      },
    };
  }

  if (type === 'league_recap') {
    const leagueName = sanitizePublicNote(data.league_name || 'Poker League', 80);
    const seasonLabel = sanitizePublicNote(data.season || '', 40);
    const weekNum = Math.max(0, Number(data.week ?? data.events_held) || 0);
    const prizePool = Math.max(0, Math.round(Number(data.prize_pool) || 0));
    const cutRank = Number(data.cut_line_rank) > 0 ? Number(data.cut_line_rank) : null;
    const sponsorName = sanitizePublicNote(data.sponsor_name || '', 60);
    const rawLeaders = Array.isArray(data.leaders)
      ? data.leaders
      : (Array.isArray(data.standings) ? data.standings : []);
    const leaders = rawLeaders.slice(0, 5);
    const leaderLines = leaders.map((l, idx) => (
      `#${Number(l?.rank) || (idx + 1)} ${redactPlayerNameForSocial(l?.player_name)} - ${Number(l?.points || 0).toLocaleString()} Pts`
    ));
    const lines = [
      `LEAGUE STANDINGS UPDATE: ${leagueName}${seasonLabel ? ` (${seasonLabel})` : ''}`,
      [
        weekNum > 0 ? `Events Scored: ${weekNum}` : null,
        prizePool > 0 ? `Prize Pool: $${prizePool.toLocaleString()}` : null,
        cutRank ? `Cut Line: Top ${cutRank}` : null,
      ].filter(Boolean).join(' | ') || null,
      ...leaderLines,
      sponsorName ? `Presented By ${sponsorName}` : null,
      data.league_id
        ? `Full Standings & Rules: https://smarter.poker/hub/commander/leagues/${encodeURIComponent(String(data.league_id))}`
        : 'View Live League Standings On Smarter.Poker!',
    ].filter(Boolean);

    return {
      content: lines.join('\n'),
      content_type: 'event',
      metadata: {
        commander_event_type: 'league_recap',
        commander_event_key: eventKey,
        league_id: data.league_id || null,
        league_name: leagueName,
        week: weekNum,
        prize_pool: prizePool || null,
        auto_published: true,
        published_at: nowIso,
      },
    };
  }

  if (type === 'promotion_launched') {
    const promoName = sanitizePublicNote(data.name || 'Room Promotion', 100);
    const prizeText = data.prize_value
      ? `$${Number(data.prize_value).toLocaleString()}`
      : sanitizePublicNote(data.prize_description || '', 80);
    const descText = sanitizePublicNote(data.description || '', 160);
    const headline = prizeText
      ? `NEW PROMOTION: ${promoName} (${prizeText})`
      : `NEW PROMOTION: ${promoName}`;
    const lines = [
      headline,
      descText || null,
      venueName ? `Now Running At ${venueName} On Smarter.Poker.` : 'Now Running On Smarter.Poker.',
    ].filter(Boolean);

    return {
      content: lines.join('\n'),
      content_type: 'event',
      metadata: {
        commander_event_type: 'promotion_launched',
        commander_event_key: eventKey,
        promotion_id: data.promotion_id || null,
        promotion_name: promoName,
        promotion_type: data.promotion_type || null,
        prize_value: Number.isFinite(Number(data.prize_value)) ? Number(data.prize_value) : null,
        auto_published: true,
        published_at: nowIso,
      },
    };
  }

  // fill_table_blast
  const playersNeeded = Math.max(1, Math.min(9, Number(data.players_needed) || 1));
  const label = formatGameLabel(data.stakes, data.game_type);
  const playerWord = playersNeeded === 1 ? 'Player' : 'Players';
  const note = sanitizePublicNote(data.note || '', 160);
  const tablePart = data.table_number ? ` (Table ${data.table_number})` : '';
  const lines = [
    `FILL THIS TABLE: Need ${playersNeeded} ${playerWord} To Start ${label}${tablePart}!`,
    note || null,
    venueName ? `Join The Live Waitlist At ${venueName} On Smarter.Poker.` : 'Join The Live Waitlist On Smarter.Poker!',
  ].filter(Boolean);

  return {
    content: lines.join('\n'),
    content_type: 'event',
    metadata: {
      commander_event_type: 'fill_table_blast',
      commander_event_key: eventKey,
      game_type: data.game_type || null,
      stakes: data.stakes || null,
      players_needed: playersNeeded,
      table_number: data.table_number || null,
      auto_published: true,
      published_at: nowIso,
    },
  };
}

/**
 * Non-blocking, idempotent auto-publisher to the venue's linked `social_pages` feed.
 * Never throws; returns structured `{ published, deduplicated?, post_id?, page_slug?, reason? }`.
 */
export async function publishVenueSocialEvent(supabase, {
  venueId,
  eventType,
  eventKey = null,
  data = {},
} = {}) {
  try {
    if (!supabase || !venueId) {
      return { published: false, reason: 'missing_venue_or_client' };
    }
    const type = String(eventType || '').trim().toLowerCase();
    if (!SUPPORTED_SOCIAL_EVENTS.includes(type)) {
      return { published: false, reason: 'unsupported_event_type' };
    }

    const settingsProbe = typeof supabase.from === 'function' ? supabase.from('commander_venue_settings') : null;
    if (settingsProbe && typeof settingsProbe.select === 'function') {
      if (await isAutomationPaused(supabase, venueId)) {
        return { published: false, skipped: 'automation_paused', reason: 'automation_paused' };
      }
    }

    const { data: pages, error: pageErr } = await supabase
      .from('social_pages')
      .select('id, owner_id, slug, name, is_public')
      .eq('linked_venue_id', String(venueId))
      .limit(1);

    if (pageErr) {
      console.warn('[socialAutoPost] social_pages lookup failed:', pageErr.message || pageErr);
      return { published: false, reason: 'social_page_lookup_error' };
    }

    const clubPage = Array.isArray(pages) ? pages[0] : null;
    if (!clubPage?.id) {
      return { published: false, reason: 'no_linked_social_page' };
    }

    const formatted = formatSocialEventPost(type, {
      venue_id: venueId,
      venue_name: data.venue_name || clubPage.name || '',
      ...data,
      ...(eventKey ? { event_key: eventKey } : {}),
    });

    const dedupKey = formatted.metadata.commander_event_key;

    // Idempotency check
    const { data: existingPosts, error: dupErr } = await supabase
      .from('social_page_posts')
      .select('id, metadata')
      .eq('page_id', clubPage.id)
      .filter('metadata->>commander_event_key', 'eq', dedupKey)
      .limit(1);

    if (dupErr) {
      console.warn('[socialAutoPost] idempotency lookup warning:', dupErr.message || dupErr);
    } else if (Array.isArray(existingPosts) && existingPosts.length > 0) {
      return {
        published: true,
        deduplicated: true,
        post_id: existingPosts[0].id,
        page_id: clubPage.id,
        page_slug: clubPage.slug || null,
        event_key: dedupKey,
      };
    }

    const { data: created, error: insertErr } = await supabase
      .from('social_page_posts')
      .insert({
        page_id: clubPage.id,
        author_id: clubPage.owner_id,
        content: formatted.content,
        content_type: formatted.content_type,
        visibility: 'public',
        is_pinned: false,
        is_approved: true,
        metadata: formatted.metadata,
      })
      .select('id')
      .maybeSingle();

    if (insertErr) {
      console.warn('[socialAutoPost] social_page_posts insert failed:', insertErr.message || insertErr);
      return { published: false, reason: 'insert_failed' };
    }

    return {
      published: true,
      deduplicated: false,
      post_id: created?.id || null,
      page_id: clubPage.id,
      page_slug: clubPage.slug || null,
      event_key: dedupKey,
      content: formatted.content,
    };
  } catch (err) {
    console.warn('[socialAutoPost] publishVenueSocialEvent error:', err?.message || err);
    return { published: false, reason: 'unexpected_error' };
  }
}

export default {
  SUPPORTED_SOCIAL_EVENTS,
  redactPlayerNameForSocial,
  buildSocialEventKey,
  formatSocialEventPost,
  publishVenueSocialEvent,
};
