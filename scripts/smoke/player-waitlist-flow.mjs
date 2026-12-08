#!/usr/bin/env node
/**
 * Signed-in player waitlist flow, end to end against production
 * (2026-12-08). The parity doc listed "remote join" and "I have arrived" as
 * built but never run, because no signed-in player had ever gone through
 * them. This does, with the platform's service identity (PROBE_EMAIL /
 * PROBE_PASSWORD, never the owner's account; CLAUDE.md 10.10):
 *
 *   sign in -> join the list remotely -> read the status page -> "I Have
 *   Arrived" -> read it again (checked in) -> leave the list -> sign out
 *   (scope local, only the session this made).
 *
 * Every step is printed; any failure exits 1, and "could not tell" exits 3.
 * Run by .github/workflows/player-flow-smoke.yml (dispatch only).
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... SMOKE_VENUE_ID=3708 node scripts/smoke/player-waitlist-flow.mjs
 */
const CMD = process.env.COMMANDER_BASE || 'https://commander.smarter.poker';
const SUPABASE_URL = 'https://kuklfnapbkmacvwxktbh.supabase.co';
const SUPABASE_ANON = 'sb_publishable__41LpJpzrfrb3hSUpEaYCA_tF53bBJx';
const VENUE = Number(process.env.SMOKE_VENUE_ID || 0);
const GAME = { game_type: process.env.SMOKE_GAME_TYPE || 'nlh', stakes: process.env.SMOKE_STAKES || '1/2' };

let failed = false;
function step(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
  if (!ok) failed = true;
  return ok;
}
async function call(url, opts = {}) {
  const r = await fetch(url, opts);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: r.status, json, text };
}

async function main() {
  const email = process.env.PROBE_EMAIL;
  const password = process.env.PROBE_PASSWORD;
  if (!email || !password || !VENUE) {
    console.log('UNKNOWN: PROBE_EMAIL, PROBE_PASSWORD and SMOKE_VENUE_ID are required.');
    process.exit(3);
  }
  const grant = await call(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON },
    body: JSON.stringify({ email, password }),
  });
  const token = grant.json?.access_token;
  if (!step('sign in', Boolean(token), `status=${grant.status}`)) process.exit(1);
  const auth = { 'content-type': 'application/json', authorization: `Bearer ${token}` };

  let entryId = null;
  try {
    const join = await call(`${CMD}/api/commander/waitlist/public-join`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ venue_id: VENUE, games: [GAME], player_name: 'Smoke Test Probe' }),
    });
    entryId = join.json?.data?.entry?.id || null;
    step('join the waitlist remotely', join.status === 201 && Boolean(entryId), `status=${join.status} ${join.text.slice(0, 160)}`);
    if (!entryId) return;

    const before = await call(`${CMD}/api/commander/waitlist/${entryId}`, { headers: auth });
    const b = before.json?.data || {};
    step('status page reads the entry', before.status === 200 && b.status === 'waiting', `status=${before.status} entry=${b.status}`);
    step('status page shows a live wait', Number(b.estimated_wait_minutes) > 0, `estimated_wait_minutes=${b.estimated_wait_minutes}`);

    const arrive = await call(`${CMD}/api/commander/waitlist/arrive`, {
      method: 'POST', headers: auth, body: JSON.stringify({ venue_id: VENUE }),
    });
    step('I Have Arrived', arrive.status === 200 && arrive.json?.success !== false, `status=${arrive.status} ${arrive.text.slice(0, 160)}`);

    const after = await call(`${CMD}/api/commander/waitlist/${entryId}`, { headers: auth });
    const a = after.json?.data || {};
    step('arrival recorded on the entry', Boolean(a.checked_in_at || a.check_in_at || a.arrived_at), `checked_in_at=${a.checked_in_at || a.check_in_at || a.arrived_at || 'none'}`);
  } finally {
    if (entryId) {
      const leave = await call(`${CMD}/api/commander/waitlist/${entryId}`, { method: 'DELETE', headers: auth, body: JSON.stringify({}) });
      step('leave the waitlist', leave.status === 200, `status=${leave.status} ${leave.text.slice(0, 120)}`);
    }
    const out = await call(`${SUPABASE_URL}/auth/v1/logout?scope=local`, {
      method: 'POST', headers: { apikey: SUPABASE_ANON, authorization: `Bearer ${token}` },
    });
    step('sign out (local)', out.status === 204 || out.status === 200, `status=${out.status}`);
  }
}

main().then(() => process.exit(failed ? 1 : 0)).catch((e) => {
  console.log(`UNKNOWN: ${e?.message || e}`);
  process.exit(3);
});
