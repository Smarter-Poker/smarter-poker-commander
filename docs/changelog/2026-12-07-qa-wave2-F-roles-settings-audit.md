# QA wave 2, agent F: role access, settings that work, audit trail (2026-12-07)

- Role access: club logo changes are owner/manager/floor only; settings GET no
  longer hands non-managers the vault, player boxes, jackpot ledger or owner
  email lists; incidents, shift handoffs, time billing, high hands and churn
  prediction answer only the roles whose screens show them; dealers can no
  longer open or close games or remove waitlist names; floor can change the
  interest list and launch a game from it.
- Audit: incidents, shift handoffs, schedule shifts, dealer roster changes,
  room presets, logo changes, claim links and kiosk unlocks write an audit row
  and a "Staff Action" row in the Activity log (src/lib/commander/staffAudit.js).
- Settings now obeyed (src/lib/commander/venueSettings.js): default wait per
  player, max waitlist size, max tables, default seats per table, default
  starting chips, late registration levels, per-game rate overrides, floor call
  categories, show player names on TV, auto refresh on TV boards, kiosk exit
  PIN, default game and stakes in Open Game, SMS on/off, cooldown and both
  templates, push on/off. Business-day rollover hour is NOT wired (needs the
  vendored businessDate module; owner H).
- Dealer rotation: one next-dealer rule for the server and both displays; the
  push schedule reloads when a dealer is deleted.
- Marketplace: the six 2026-02-16 demo listings set inactive and filtered by id;
  book/rent never notify through them.
- Staff: managers are not offered Owner; one PIN rule (set 4 digits, enter 4-6);
  a refused stored session shows Session Expired; another room's comp balances
  answer 403.
- Pinned by tests/unit/qaWave2F.law.test.js.
