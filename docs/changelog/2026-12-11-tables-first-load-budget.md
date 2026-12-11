# 2026-12-11 - /commander/tables first-load budget raised by 1.0 kB

`main` went red on the required `build` check after #367 (staff two-factor
step-up): `scripts/check-first-load-budget.mjs` measured `/commander/tables` at
208.1 kB against its limit of 208.1 kB (budget 198.2 kB + 5%), and every open
pull request failed the same step.

#367 had already moved the step-up retry out of the first load
(`secondFactorRetry.js` loads only on a 403); what remains is the 403 check in
`commanderFetch`, which every staff screen ships. A local `npm run build` of
main (7c6fb5ef) measures the same 208.1 kB. Nothing else on the page can move
to a lazy chunk without a behaviour change: its modals, drawers, pagination and
advisor panels are already `next/dynamic`, and the remaining shared chunks
(framework, Next runtime, Supabase auth, CommanderLayout) are on every staff
screen.

#380 (masthead title fit) then raised the budget to 198.5 kB for its own
0.26 kB, which left the page within about 0.1 kB of its limit again. This
change adds 1.0 kB on top: the budget for `/commander/tables` goes from 198.5
kB to 199.5 kB (limit 209.5 kB), which restores about 1 kB of headroom. Every other route is unchanged, the
5% tolerance is unchanged, and the crypto-polyfill guard is unchanged.
