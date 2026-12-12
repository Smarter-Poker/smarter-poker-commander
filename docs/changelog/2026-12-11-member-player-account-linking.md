# 2026-12-11 - Club Member to Smarter.Poker Player Account Linking

## Summary
Wires `commander_members.user_id` (installed via Club Arena migration `20261212012023_commander_members_user_id_and_horse_links.sql`, PR #13248) end to end across Club Commander:

- **Member Detail API (`pages/api/members/[id].js`)**:
  - `GET` returns `linked_profile` (`id`, `username`, `display_name`, `full_name`, `avatar_url`) alongside `member` without exposing profile email/phone.
  - `PUT` accepts `user_id` (valid UUID to link/relink, or `null`/empty string to unlink) gated to `CASHIER_VIEW_ROLES`, validates profile existence (`404`), enforces per-venue uniqueness (`409 ALREADY_LINKED` plus `23505`/`23503` handling), and returns the refreshed `linked_profile`.
- **Player Account Search API (`pages/api/members/profiles-search.js`)**:
  - Staff-only (`CASHIER_VIEW_ROLES`) parameterized search over `profiles` by username, display name, full name, or exact UUID, annotating accounts already linked in the caller's venue.
- **Member Profile UI (`src/components/commander/members/LinkedPlayerAccountCard.jsx`, `pages/commander/members/[id].js`)**:
  - Lazy-loaded `#SmarterDesign` `SatinPanel` / `SatinButton` card on the Member Profile Overview tab with live account status badge, inline search picker, Link / Change Account / confirmed Unlink controls, double-tap protection, and role-locked guidance.
- **Notifications, Member Search, and Churn Prediction**:
  - `pages/api/notifications/send.js`: resolves room members by either `commander_members.id` or `commander_members.user_id`, writes `commander_notifications.player_id` from `member.user_id` (or `null` when unlinked so `profiles` FK is never violated), fixes `sendPushNotification` so unlinked members report `No Player Account For Push` instead of `Push Provider Not Configured`, and includes linked `user_id` for active `commander_table_sessions` seated broadcasts.
  - `pages/api/members/search.js`: selects and returns `user_id` on club member rows and cross-references staff by `user_id`.
  - `pages/api/ai/churn-prediction.js`: selects `user_id` on `commander_members` so existing `memberByUserId` session linking runs.
  - `scripts/ci/commander-schema-manifest.json`: declares `commander_members.user_id`.

## Verification
- Unit & route handler suite: `tests/unit/memberUserLink.test.js`, `tests/unit/notificationMemberContact.test.js`, `tests/unit/cmdi-notification-recipients.test.js`, `tests/unit/wave2-members.test.js`, `tests/unit/commanderSchema.law.test.js`, `tests/unit/satinFlatButtonRatchet.law.test.js`, `tests/unit/titleCase.law.test.js`, `tests/unit/effectCleanup.law.test.js`, and `npm run lint:undef`.
