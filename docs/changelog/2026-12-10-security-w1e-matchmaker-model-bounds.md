# 2026-12-10 Security W1-E: the home game matchmaker's model call is bounded

`GET /api/home-games/matchmaker` sends a grok-3 prompt (up to 1500 tokens,
up to 60 public groups and games) on every request. Three gaps:

1. Cost: only the in-memory per-instance limiter stood in front of it, so a
   new serverless instance started every caller at zero. It now takes a
   durable per-account cap before the model call: `check_rate_limit_strict`
   (the same database counter the World Hub model routes use), keys
   `home-game-matchmaker-model:min:<user>` (5 a minute) and `:day:<user>`
   (50 a day). It fails closed (503) when the counter cannot be read.
2. Prompt injection: the prompt carries group names and descriptions other
   players wrote, and the route returned whatever `id`, `name` and `reason`
   the model produced. `keepOfferedMatches` now keeps a match only when its
   type and id name a candidate this request sent (each once), shows that
   candidate's own name, and bounds the reason to 300 characters of plain
   text.
3. `city`, `state` and `game_type` are text of at most 80 characters.

Test: `tests/unit/w1e-matchmaker-model-bounds.test.js` (5 cases, all fail on
the route before this change with `CMDJ_PRE`). The CMD-J test now installs
the cap's counter under its limit.

World Hub counterpart: Smarter-Poker-World-Hub
`.agent/audits/2026-12-10-w1-e-model-routes.md`.

`check_rate_limit_strict(p_key text, p_limit integer, p_window_seconds
integer) returns boolean` is added to `scripts/ci/commander-schema-manifest.json`
for the RPC contract law. The signature was read back from production
`pg_proc` on 2026-12-10; `service_role` holds EXECUTE.
