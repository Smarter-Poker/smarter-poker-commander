# Dashboard Waitlist Card Rename

Date: 2026-12-12

## Change

- Renamed the `waitlist` room card title on `/commander/dashboard` (`pages/commander/dashboard.js`) from `Waitlist` to `Waiting List & Player Management`.
- Preserved `card.id` (`waitlist`) and included `card.id` in quick-jump search matching so searching `waitlist` continues to match the section.
- Adjusted responsive `font-size` rules in `src/components/commander/dashboard/CobaltDashboard.module.css` and `src/components/commander/dashboard/DashboardToolsDialog.module.css` so the longer title stays single-line, centered, readable, and free of overflow across mobile, tablet, and desktop viewports.
- Added the Spanish staff translation key for `Waiting List & Player Management` in `src/lib/commander/i18n/staff-es.json`.
- Updated dashboard E2E expectations in `tests/e2e/cobalt-dashboard.spec.ts` and `tests/e2e/commander-visual-contract.spec.ts`.
