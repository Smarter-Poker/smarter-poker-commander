/**
 * Big wins on the room TVs (2026-12-11, lane 3). Server only.
 *
 * When a Bad Beat Jackpot payout or a high-hand period winner is recorded,
 * the room's TVs show a short takeover ("Bad Beat Jackpot Hit", the winner,
 * the amount). It goes through the existing takeover route
 * (pages/api/displays/takeover.js, POST action 'trigger'), called in-process
 * with the caller's own headers, so its auth (guardManager), its venue check,
 * its storage and its activity log apply exactly as when staff press the
 * button. The route is not changed.
 *
 * Per room, on by default: commander_venue_settings.desk_customization
 * .promotions.tv_big_wins (false turns it off). A takeover that fails never
 * fails the payout; the result says what happened.
 */
import takeoverHandler from '../../../pages/api/displays/takeover';
import { isAutomationPaused } from './automationPause';

export const BIG_WIN_SETTING_PATH = ['promotions', 'tv_big_wins'];

/** The stored value, read from a desk_customization object. Default on. */
export function bigWinsEnabledIn(desk) {
  const v = desk && typeof desk === 'object' && desk.promotions && typeof desk.promotions === 'object'
    ? desk.promotions.tv_big_wins
    : undefined;
  return v !== false;
}

export async function readBigWinsEnabled(supabase, venueId) {
  try {
    const { data, error } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) throw error;
    return bigWinsEnabledIn(data?.desk_customization);
  } catch (err) {
    console.warn('[bigWinTakeover] setting read failed, using the default (on):', err?.message || err);
    return true;
  }
}

/** The takeover body for a big win. Pure. */
export function bigWinTakeoverBody({ venueId, kind, winnerName, amount, detail, targetZone = null, durationSeconds = 20 }) {
  const name = String(winnerName || '').trim();
  const amt = Number(amount);
  const headline = kind === 'bbj' ? 'Bad Beat Jackpot Hit' : 'High Hand Winner';
  const sub = [name, detail ? String(detail).trim() : ''].filter(Boolean).join(' - ').slice(0, 240);
  const dur = Math.min(120, Math.max(5, Math.round(Number(durationSeconds) || 20)));
  return {
    venue_id: venueId,
    action: 'trigger',
    kind: kind === 'bbj' ? 'bbj' : 'high_hand',
    headline,
    subtext: sub,
    amount: Number.isFinite(amt) && amt > 0 ? amt : '',
    duration_seconds: dur,
    ...(targetZone ? { target_zone: targetZone } : {}),
  };
}

function captureResponse() {
  const out = { statusCode: 200, body: null, headers: {}, headersSent: false };
  out.setHeader = (k, v) => { out.headers[String(k).toLowerCase()] = v; };
  out.getHeader = (k) => out.headers[String(k).toLowerCase()];
  out.status = (c) => { out.statusCode = c; return out; };
  out.json = (b) => { out.body = b; out.headersSent = true; return out; };
  out.end = () => { out.headersSent = true; return out; };
  return out;
}

/**
 * Show a big win on the room's TVs when the room has it on.
 * Returns { sent, skipped, error }.
 */
export async function announceBigWin(req, supabase, { venueId, kind, winnerName, amount, detail, targetZone = null, durationSeconds = 20 }) {
  try {
    if (await isAutomationPaused(supabase, venueId)) {
      return { sent: false, skipped: true, skipped_reason: 'automation_paused', error: null };
    }
    if (!(await readBigWinsEnabled(supabase, venueId))) return { sent: false, skipped: true, error: null };
    const inner = {
      method: 'POST',
      url: '/api/displays/takeover',
      headers: { ...(req?.headers || {}) },
      query: {},
      cookies: req?.cookies || {},
      socket: req?.socket,
      connection: req?.connection,
      body: bigWinTakeoverBody({ venueId, kind, winnerName, amount, detail, targetZone, durationSeconds }),
    };
    const res = captureResponse();
    await takeoverHandler(inner, res);
    const ok = res.statusCode < 300 && res.body && res.body.success !== false;
    return { sent: Boolean(ok), skipped: false, error: ok ? null : (res.body?.error?.message || res.body?.error || `HTTP ${res.statusCode}`) };
  } catch (err) {
    console.warn('[bigWinTakeover] takeover failed:', err?.message || err);
    return { sent: false, skipped: false, error: err?.message || 'Takeover Failed' };
  }
}

const bigWinTakeover = { BIG_WIN_SETTING_PATH, bigWinsEnabledIn, readBigWinsEnabled, bigWinTakeoverBody, announceBigWin };
export default bigWinTakeover;
