# Email works, and owners get a weekly report (2026-12-07)

## What was wrong

Commander has never been able to send an email. Its Vercel project holds no
email key, so four features quietly did nothing: player email notifications,
the staff schedule broadcast, the onboarding welcome, and anything for owners.
The Go-Live card said "Email: Not Connected" and that was the honest answer.

## What changed

- `src/lib/commander/emailSender.js` is now the one place Commander sends
  email. With no key of its own it hands the message to the World Hub's relay
  (`/api/internal/commander-email`) with a relay ticket signed by
  `SUPABASE_JWT_SECRET` - the secret both projects already hold. Nothing was
  copied between projects. `src/lib/relay/relayTicket.js` is the same file as
  the hub's `src/lib/relayTicket.js`; both pin one vector.
- `notifications/send.js`, `schedule/broadcast.js` and `onboarding/request.js`
  send through it. No route talks to the email provider directly any more.
- Closing the day now emails the end-of-day digest to the room's owners
  (`notifications/eod-digest.js`), as well as texting it when texts work.
- `pages/api/internal/weekly-owner-report.js` emails each live room's owners
  one summary of the last full Monday-to-Sunday week. It has no schedule of
  its own: the hub's morning digest run calls it on Monday, and Tuesday as a
  catch-up. Each room's week is recorded in `commander_system_log`
  (`weekly_owner_email`) and a recorded week is skipped. A room with no
  activity gets nothing. A room with no owner email gets nothing.
- Settings, Notifications: an Owner Email Reports switch (on by default) and
  up to five extra addresses. Stored in `desk_customization.tc_config`, so no
  database change.
- The week's numbers come from `src/lib/commander/periodMetrics.js`, lifted
  out of `reports/summary.js`, so the email and the Reports Hub cannot
  disagree.

## Not changed

Texts still need a Twilio account and card payments still need Stripe prices.
Neither key exists on any project, so neither could be relayed.
