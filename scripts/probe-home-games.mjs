#!/usr/bin/env node
/**
 * HOME GAMES LIVE CHECK (2026-12-17) - a host and a player, both dedicated
 * probe identities, run the Home Games join and Seat 5 journey against
 * production and undo it. The steps, the safety rules and the outcome words
 * are in src/lib/probe/homeGamesLiveCheck.mjs.
 *
 *   HG_PROBE_HOST_EMAIL=... HG_PROBE_HOST_PASSWORD=... \
 *   HG_PROBE_PLAYER_EMAIL=... HG_PROBE_PLAYER_PASSWORD=... \
 *   node scripts/probe-home-games.mjs
 *
 * Optional: HG_PROBE_HUB_ORIGIN (default https://smarter.poker),
 * NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, HG_PROBE_TIMEOUT_MS.
 *
 * Prints `outcome: <word>` and the timings, then a markdown report. Exit 0
 * only for `pass`; a missing secret is `secret-missing` and exit 1, never a
 * silent pass. No secret value is ever printed. With GITHUB_OUTPUT set it
 * writes `outcome`, `cause` and `report` for the workflow.
 */
import { appendFileSync } from 'node:fs';
import { runHomeGamesLiveCheck } from '../src/lib/probe/homeGamesLiveCheck.mjs';

const result = await runHomeGamesLiveCheck({ log: (line) => console.log(line) });

console.log(`outcome: ${result.outcome}${result.cause ? ` (after ${result.cause})` : ''}`);
console.log(`timings: ${JSON.stringify(result.timings)}`);
console.log(`\n${result.markdown}`);

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `outcome=${result.outcome}\ncause=${result.cause || ''}\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, `report<<HG_LIVE_EOF\n${result.markdown}\nHG_LIVE_EOF\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.markdown}\n`);
process.exit(result.ok ? 0 : 1);
