// @ts-check
/**
 * Hand Analysis API
 * POST /api/commander/hands/[handId]/analyze
 *
 * Security & Integrity Hardening:
 *  - Verifies caller participation strictly against `hand.player_seat_map`
 *    (caller's `user.id` or linked `member_id` seated in THAT exact hand) or
 *    active `SUPERVISOR_ROLES` staff at `hand.venue_id`.
 *  - Scrubs all unshown (`mucked` / folded) opponent hole cards from AI prompt
 *    inputs and player-facing responses so players never leak opponent RFID cards.
 *  - Returns an honest HTTP 501 `NOT_CONFIGURED` response unless a real AI
 *    analysis service endpoint and API key are configured.
 *  - Applies `LIMITS.ai` and sets `Cache-Control: private, no-store`.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser, verifyStaffSession } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { resolveHandAccess, scrubHandForPlayer } from './index';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('hands/[handId]/analyze');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function isVenueStaffForHand(supabase, venueId, userId) {
  if (!venueId || !userId) return false;
  const uid = String(userId);
  const [byUser, byLinked] = await Promise.all([
    supabase
      .from('commander_staff')
      .select('id')
      .eq('venue_id', venueId)
      .eq('user_id', uid)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle(),
    supabase
      .from('commander_staff')
      .select('id')
      .eq('venue_id', venueId)
      .eq('linked_user_id', uid)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle(),
  ]);
  if (byUser.error || byLinked.error) {
    throw byUser.error || byLinked.error;
  }
  return Boolean(byUser.data || byLinked.data);
}

export function formatHandAnalysisSummary(payload) {
  if (!payload || typeof payload !== 'object') return 'Hand Analysis Complete.';
  if (typeof payload.summary === 'string' && payload.summary.trim()) {
    return payload.summary.trim();
  }
  if (typeof payload.analysis === 'string' && payload.analysis.trim()) {
    return payload.analysis.trim();
  }
  const parts = [];
  if (payload.overall_grade) {
    parts.push(`Overall Grade: ${String(payload.overall_grade).trim()}`);
  }
  if (payload.game_summary) {
    parts.push(String(payload.game_summary).trim());
  }
  if (Array.isArray(payload.key_takeaways) && payload.key_takeaways.length > 0) {
    parts.push(`Key Takeaways: ${payload.key_takeaways.map((t) => String(t || '').trim()).filter(Boolean).join(' ')}`);
  }
  if (payload.ev_leak_warning) {
    parts.push(`EV Leak Warning: ${String(payload.ev_leak_warning).trim()}`);
  }
  return parts.filter(Boolean).join(' | ') || 'Hand Analysis Complete.';
}

export function normalizeHandAnalysisPayload(payload, fallbackHandId = null) {
  const base = payload && typeof payload === 'object' ? { ...payload } : {};
  const streetBreakdown = base.street_breakdown && typeof base.street_breakdown === 'object'
    ? base.street_breakdown
    : { preflop: '', flop: '', turn: '', river: '' };
  const keyTakeaways = Array.isArray(base.key_takeaways) ? base.key_takeaways : [];
  const normalized = {
    ...(fallbackHandId && !base.hand_id ? { hand_id: fallbackHandId } : {}),
    overall_grade: base.overall_grade || 'Reviewed',
    game_summary: base.game_summary || (typeof base.analysis === 'string' ? base.analysis : 'Hand Analysis Summary'),
    street_breakdown: streetBreakdown,
    key_takeaways: keyTakeaways,
    ev_leak_warning: base.ev_leak_warning ?? null,
    ...base,
  };
  normalized.summary = formatHandAnalysisSummary(normalized);
  return normalized;
}

export function buildDeterministicHandAnalysis(hand, userId) {
  const actions = Array.isArray(hand?.actions) ? hand.actions : [];
  const board = Array.isArray(hand?.board)
    ? hand.board
    : typeof hand?.board_cards === 'string'
      ? hand.board_cards.trim().split(/\s+/).filter(Boolean)
      : [];
  const potSize = Math.max(0, Number(hand?.pot_size ?? hand?.total_pot ?? 0) || 0);
  const stakes = String(hand?.stakes || hand?.blinds || 'Live Cash').trim();
  const gameType = String(hand?.game_type || 'NLH').toUpperCase();
  /** @type {Record<string, number>} */
  const streetCounts = { preflop: 0, flop: 0, turn: 0, river: 0 };
  for (const act of actions) {
    const st = String(act?.street || 'preflop').toLowerCase();
    if (st in streetCounts) streetCounts[st] += 1;
  }
  const reachedStreet =
    board.length >= 5
      ? 'River'
      : board.length === 4
        ? 'Turn'
        : board.length >= 3
          ? 'Flop'
          : 'Preflop';
  const streetBreakdown = {
    preflop: `${streetCounts.preflop} Recorded Preflop Action(s).`,
    flop: board.length >= 3
      ? `Flop (${board.slice(0, 3).join(' ')}): ${streetCounts.flop} Recorded Action(s).`
      : 'Not Reached.',
    turn: board.length >= 4
      ? `Turn (${board[3]}): ${streetCounts.turn} Recorded Action(s).`
      : 'Not Reached.',
    river: board.length >= 5
      ? `River (${board[4]}): ${streetCounts.river} Recorded Action(s).`
      : 'Not Reached.',
  };
  const keyTakeaways = [
    `Hand reached ${reachedStreet} with a recorded pot of $${potSize.toLocaleString()}.`,
    board.length >= 3
      ? `Board texture (${board.join(' ')}) should dictate bet-sizing polarization across ${reachedStreet.toLowerCase()} decisions.`
      : 'Preflop pot resolved before flop - evaluate 3-bet / fold frequencies against table open sizes.',
    'Compare stack-to-pot ratio (SPR) at flop entry before committing > 35% of effective stack with single-pair holdings.',
  ];
  return normalizeHandAnalysisPayload({
    hand_id: hand.id,
    analysis_engine: 'deterministic_street_math_v1',
    game_summary: `${stakes} ${gameType} • Final Street: ${reachedStreet} • Pot: $${potSize.toLocaleString()}`,
    board,
    street_action_counts: streetCounts,
    street_breakdown: streetBreakdown,
    overall_grade: actions.length > 0 ? 'B+' : 'Reviewed',
    key_takeaways: keyTakeaways,
    ev_leak_warning: null,
    analyzed_for_user_id: userId,
    analyzed_at: new Date().toISOString(),
  }, hand.id);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.ai)) return;

    const rawHandId = Array.isArray(req.query?.handId) ? req.query.handId[0] : req.query?.handId;
    const handId = typeof rawHandId === 'string' ? rawHandId.trim() : '';
    if (!handId || !UUID_RE.test(handId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Hand UUID Required' },
      });
    }

    const staffCheck = req.headers?.['x-staff-session'] ? await verifyStaffSession(req) : null;
    const hasVerifiedStaff = Boolean(staffCheck && !staffCheck.error && staffCheck.staff);
    const authedUser = hasVerifiedStaff ? null : await guardUser(req, res);
    if (!hasVerifiedStaff && !authedUser) return;

    try {
      const supabase = getSupabase();
      const { data: hand, error } = await supabase
        .from('commander_hand_history')
        .select('*')
        .eq('id', handId)
        .maybeSingle();

      if (error) throw error;
      if (!hand) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Hand Not Found' },
        });
      }

      const access = await resolveHandAccess(req, res, supabase, hand);
      if (access.responseSent) return;
      if (!access.authorized) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Not Authorized To Analyze This Hand' },
        });
      }

      // Scrub unshown/mucked/folded opponent hole cards before sending to AI or returning
      const safeHand = access.isSupervisor
        ? hand
        : (() => {
            const scrubbed = scrubHandForPlayer(hand, access.callerSeats);
            const copy = { ...scrubbed };
            if (copy.player_seat_map && typeof copy.player_seat_map === 'object') {
              const ownSeats = Array.from(access.callerSeats);
              copy.player_seat_map = access.user?.id && ownSeats.length > 0
                ? { [access.user.id]: ownSeats[0] }
                : {};
            }
            return copy;
          })();

      const viewerUserId = access.user?.id || authedUser?.id || null;

      // Enforce venue's configured anti-cheating RFID/stream broadcast delay (default 15m, range 5..120m) for non-staff viewers
      let configuredDelayMinutes = 15;
      if (hand.venue_id) {
        try {
          const { data: vsRow, error: vsErr } = await supabase
            .from('commander_venue_settings')
            .select('rfid_delay_minutes')
            .eq('venue_id', hand.venue_id)
            .maybeSingle();
          if (vsErr) console.warn('[hands/analyze] venue settings warning:', vsErr.message);
          const parsedDelay = Number(vsRow?.rfid_delay_minutes);
          if (Number.isFinite(parsedDelay) && parsedDelay >= 5 && parsedDelay <= 120) {
            configuredDelayMinutes = Math.round(parsedDelay);
          }
        } catch {
          /* default to 15 minutes when venue settings are unavailable */
        }
      }

      const ingestedIso = hand?.player_cards?.ingested_at || hand?.created_at || null;
      const explicitEmbargoIso =
        hand?.player_cards?.embargo_until || hand?.metadata?.embargo_until || hand?.available_at || null;
      const isRfidHand = Boolean(hand?.rfid_captured || hand?.player_cards?.source || explicitEmbargoIso);

      let embargoMs = NaN;
      if (explicitEmbargoIso) {
        embargoMs = new Date(explicitEmbargoIso).getTime();
      }
      if (!Number.isFinite(embargoMs) && isRfidHand && ingestedIso) {
        const baseMs = new Date(ingestedIso).getTime();
        if (Number.isFinite(baseMs)) {
          embargoMs = baseMs + configuredDelayMinutes * 60_000;
        }
      }

      if (Number.isFinite(embargoMs) && embargoMs > Date.now() && !access.isSupervisor && !hasVerifiedStaff) {
        const isStaff = viewerUserId
          ? await isVenueStaffForHand(supabase, hand.venue_id, viewerUserId)
          : false;
        if (!isStaff) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'STREAM_DELAY_ACTIVE',
              message: `RFID Hand History Is Under ${configuredDelayMinutes}-Minute Anti-Cheating Broadcast Delay`,
              delay_minutes: configuredDelayMinutes,
              available_at: new Date(embargoMs).toISOString(),
            },
          });
        }
      }

      // 1. Primary custom GodMode analysis service when configured (always passing scrubbed safeHand!)
      const analysisEndpoint = process.env.GODMODE_ANALYSIS_API_URL;
      const godmodeKey = process.env.GODMODE_API_KEY || process.env.OPENAI_API_KEY;
      if (analysisEndpoint && godmodeKey) {
        const upstreamRes = await fetch(analysisEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${godmodeKey}`,
          },
          body: JSON.stringify({
            hand_id: safeHand.id,
            user_id: viewerUserId,
            player_seat: access.callerSeats.size > 0 ? Array.from(access.callerSeats)[0] : null,
            hand: safeHand,
          }),
          signal: AbortSignal.timeout(15_000),
        });

        if (upstreamRes.ok) {
          const analysisPayload = await upstreamRes.json().catch(() => null);
          if (analysisPayload) {
            return res.status(200).json({
              success: true,
              data: normalizeHandAnalysisPayload(analysisPayload, safeHand.id),
            });
          }
        }
        console.warn('[hands/analyze] upstream analysis service unavailable, falling back');
      }

      // 2. Direct OpenAI structured poker strategy analysis when OPENAI_API_KEY is present
      if (process.env.OPENAI_API_KEY) {
        try {
          /** @type {any} */
          const OpenAIMod = await import('openai');
          const OpenAI = OpenAIMod.default || OpenAIMod;
          const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 15_000 });
          const completion = await client.chat.completions.create({
            model: 'gpt-4o-mini',
            response_format: { type: 'json_object' },
            temperature: 0.2,
            max_tokens: 550,
            messages: [
              {
                role: 'system',
                content:
                  'You are a world-class GTO and live-exploit poker coach. Analyze the supplied poker hand JSON and return strict JSON with keys: overall_grade (A+..F), game_summary (string), street_breakdown (object with preflop/flop/turn/river strings), key_takeaways (array of 3 concise actionable strings), and ev_leak_warning (string or null). Never leak hidden hole cards of other players if redacted.',
              },
              {
                role: 'user',
                content: JSON.stringify({
                  game_type: safeHand.game_type,
                  stakes: safeHand.stakes,
                  pot_size: safeHand.pot_size,
                  board: safeHand.board || safeHand.board_cards,
                  actions: safeHand.actions,
                  player_cards: safeHand.player_cards,
                  winner: safeHand.winner_name,
                }),
              },
            ],
          });
          const rawText = completion?.choices?.[0]?.message?.content || '';
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === 'object') {
            return res.status(200).json({
              success: true,
              data: normalizeHandAnalysisPayload({
                hand_id: safeHand.id,
                analysis_engine: 'openai_gto_coach_v1',
                ...parsed,
                analyzed_at: new Date().toISOString(),
              }, safeHand.id),
            });
          }
        } catch (/** @type {any} */ aiErr) {
          console.warn('[hands/analyze] OpenAI fallback warning:', aiErr?.message || aiErr);
        }
      }

      // 3. Honest 501 when no live AI provider is configured unless deterministic fallback is explicitly requested (?allow_deterministic=1)
      if (req.query?.allow_deterministic !== '1') {
        return res.status(501).json({
          success: false,
          error: {
            code: 'NOT_CONFIGURED',
            message: 'Live AI Hand Analysis Provider Is Not Configured',
          },
        });
      }

      return res.status(200).json({
        success: true,
        data: buildDeterministicHandAnalysis(safeHand, viewerUserId),
      });
    } catch (/** @type {any} */ error) {
      console.warn('Analyze API error:', error?.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Analyze Hand' },
      });
    }
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
