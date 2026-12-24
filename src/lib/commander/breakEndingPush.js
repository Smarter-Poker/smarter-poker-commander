/**
 * The two-minute "play resumes" push to phones registered on the public clock
 * (2026-12-24). Phones could register since the page was built and nothing ever
 * sent to them. Server only.
 *
 * Any clock read calls this, like the end of a break itself: a room with a
 * break running has a clock on a screen. Each phone is claimed in the database
 * before it is sent to, so many screens still make one alert per phone.
 */
import { afterResponse } from './afterResponse';
import { readAllPages } from './pagedRead';
import { isWebPushConfigured, pruneExpiredTableSubs, sendWebPushNotification } from './webPushSender';

export const BREAK_ALERT_LEAD_SECONDS = 120;
const SEND_BATCH = 25;
const TEXT = {
  en: { title: 'Play Resumes In About Two Minutes', body: 'Please Return To Your Seat' },
  es: { title: 'El Juego Se Reanuda En Unos Dos Minutos', body: 'Por Favor Regrese A Su Asiento' },
};

/** What the room is waiting on, and when it ends: `{ key, endsAt }`, or null when play is on or no end is known. */
export function heldUntil({ tournament, clockState, blindRow, levelRemainingMs, nowMs = Date.now() }) {
  const at = (iso) => { const ms = Date.parse(iso || ''); return Number.isFinite(ms) ? ms : null; };
  if (clockState?.on_break) {
    const endsAt = at(clockState.break_ends_at);
    return endsAt && { key: `break:${clockState.break_started_at || clockState.break_ends_at}`, endsAt };
  }
  if (tournament?.status === 'paused') {
    const endsAt = at(clockState?.estimated_resume_at);
    return endsAt && { key: `paused:${clockState.pausedAt || clockState.estimated_resume_at}`, endsAt };
  }
  if (['running', 'final_table'].includes(tournament?.status) && clockState?.isRunning && (blindRow?.is_break || blindRow?.isBreak)) {
    return { key: `level:${tournament.current_level}:${clockState.levelStartedAt}`, endsAt: nowMs + levelRemainingMs };
  }
  return null;
}

const looked = new Map(); // this process has already handled this break
function firstLook(key) {
  if (looked.has(key)) return false;
  if (looked.size > 500) looked.clear();
  looked.set(key, true);
  return true;
}

async function sendAll(supabase, tournament, held, secondsLeft, send) {
  const { rows } = await readAllPages(() => supabase
    .from('commander_push_subscriptions')
    .select('id, endpoint, subscription_data')
    .eq('is_active', true)
    .eq('subscription_data->>tournament_id', tournament.id));
  const expired = [];
  let sent = 0;
  const one = async (row) => {
    const data = row.subscription_data || {};
    if (data.last_break_key === held.key) return;
    // Two servers may be here at once: only the one whose write changes the row sends.
    const { data: claimed, error } = await supabase
      .from('commander_push_subscriptions')
      .update({ subscription_data: { ...data, last_break_key: held.key }, last_used: new Date().toISOString() })
      .eq('id', row.id)
      .or(`subscription_data->>last_break_key.is.null,subscription_data->>last_break_key.neq."${held.key}"`)
      .select('id');
    if (error) throw error;
    if (!claimed?.length) return;
    const text = TEXT[data.locale] || TEXT.en;
    const result = await send({ endpoint: row.endpoint, keys: data.keys }, {
      title: text.title,
      body: `${tournament.name || 'Tournament'} · ${text.body}`,
      tag: `commander-resume-${tournament.id}`,
      url: `/commander/tournaments/${tournament.id}/phone`,
    }, { ttl: secondsLeft });
    if (result.ok) sent += 1;
    else if (result.expired) expired.push(row.id);
  };
  for (let i = 0; i < rows.length; i += SEND_BATCH) {
    const results = await Promise.allSettled(rows.slice(i, i + SEND_BATCH).map(one));
    for (const r of results) if (r.status === 'rejected') console.warn('[break-ending] push not sent:', r.reason?.message || r.reason);
  }
  await pruneExpiredTableSubs(supabase, expired);
  return sent;
}

function startPush(supabase, { tournament, clockState, blindRow, levelRemainingMs, nowMs = Date.now(), send = null }) {
  const held = heldUntil({ tournament, clockState, blindRow, levelRemainingMs, nowMs });
  const secondsLeft = held ? Math.ceil((held.endsAt - nowMs) / 1000) : 0;
  if (secondsLeft <= 0 || secondsLeft > BREAK_ALERT_LEAD_SECONDS) return null;
  if (!send && !isWebPushConfigured()) return null;
  const lookKey = `${tournament.id}:${held.key}`;
  if (!firstLook(lookKey)) return null;
  return afterResponse(sendAll(supabase, tournament, held, secondsLeft, send || sendWebPushNotification).catch((err) => {
    looked.delete(lookKey); // the next clock read tries again
    console.warn('[break-ending] phones not read:', err?.message || err);
    return 0;
  }));
}

/** Sends once per break, in its last two minutes, after the clock has answered. Never stops the clock from answering. */
export function pushBreakEnding(supabase, held) {
  try {
    return startPush(supabase, held);
  } catch (err) {
    console.warn('[break-ending] skipped:', err?.message || err);
    return null;
  }
}
