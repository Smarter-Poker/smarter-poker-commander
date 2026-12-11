# Notifications And Streaming page audit (2026-12-11)

Every button, form, filter, toggle and modal on `/commander/notifications` and
`/commander/streaming` was traced from the click to the route and back. This is
what was wrong and what changed. Tests: `tests/unit/notifications-streaming-audit.test.js`.

## Notifications

1. **A message to one member went to the whole room.** `POST /api/notifications/send`
   treated any request of type `announcement` as a broadcast, before looking at
   `player_id` or `phone`. Announcement is the composer's default type, so
   "Specific Member" with the default type was sent to every active player
   (waitlist and seated) on every chosen channel. A request that names a player
   or a phone is now always a direct send (`isBroadcastRequest`). The handler
   test posts exactly what the composer posts and fails on the old route.
2. **Search results were all named "Member".** The picker read `full_name`,
   `name` and `display_name`; the members route returns `first_name` and
   `last_name`. The name is now built from the row.
3. **One member's phone followed the next member.** Picking a member with a
   phone, then a member without one, kept the first phone, and the route texts
   the phone it is given. A pick now replaces the phone, and typing a different
   name drops the earlier pick.
4. **A room-wide send had no confirmation and could fire twice.** The guard was
   a state value, which two taps in one frame both read as false. The send is
   now guarded by a ref, the composer cannot be closed mid-send, and a
   room-wide send first asks the route for the audience size and confirms
   ("Send To 7 Players?"). An empty audience says so and sends nothing.
5. **Retry always said "Delivery Retried".** The route answers 200 with the row
   as it stands after the attempt. The toast now reads the row: success only
   when it was sent, otherwise the failure reason.
6. **The Announcement and Alert type filters never matched.** Both are stored
   as `custom` with the requested type in metadata. Rows are now shown and
   filtered as the type they were sent as, direct sends record the requested
   type too, and the filter gained Comp Earned and Other.
7. **The Failed, Pending and Channel filters only looked at the newest 100
   rows.** One broadcast writes a row per player per channel, so an older
   failure could not be found. Those filters are now sent to the route (which
   already supported them).
8. **Target Display Surfaces did nothing.** The three toggles were never sent
   and the route has no such field; every announcement shows on every surface.
   The toggles are replaced by one line saying where announcements show.
9. **The TV Announcements tab count was empty until the tab was opened.** The
   count is now loaded with the page.
10. **A failed background refresh replaced the list with an error panel.** The
    list on screen is kept; the error panel is for a load the user asked for.
11. Send Now is disabled with the reason shown (no message, too long for SMS,
    no member chosen). Turning SMS on over a long message used to send it.
12. An empty member search says "No Members Match That Search"; a failed one
    says so instead of showing nothing.

## Streaming

1. **Start Stream on a table with no saved settings recorded YouTube.** The
   page sent only the venue, and the route's default platform is YouTube. The
   page now sends what the card shows.
2. **A failed 15 second background poll replaced every table with an error
   panel** until the next poll. The tables stay on screen.
3. **Start and Stop could fire twice** (state guard, same cause as above), and
   a refusal ("Table Is Already Streaming", "No Active Stream Found") left the
   card showing the old state. Both are guarded by a ref and refresh the list
   after a refusal. Success now requires a confirmed success answer.
4. **Custom delay accepted values the route refuses.** A blank box saved the
   last valid number; 500 or a negative number failed only after Save. The
   form now names the problem and disables Save.
5. **Floor and dual rate could untick the Security Lock, then be refused on
   Save.** The route allows only owner, manager and admin to turn it off. The
   box is disabled for other roles with the reason.
6. **The auto-detecting tournament overlay looked once.** A browser source
   opened before the event existed said "No Active Tournament Found" until
   reloaded. It now looks again every 30 seconds until it finds one.

## Found, not changed

- Viewer counts are always 0: nothing in this repository writes
  `commander_streams.viewer_count`, and Start Stream records a status, it does
  not push video to any platform. The tiles are left as they are.
- A floor or dual rate session cannot save any stream setting for a table
  whose lock a manager already turned off (the route sees "off" and asks for a
  manager). Relaxing that is a security decision, so the route is unchanged.
- The composer sends a member row id as `player_id`. The route accepts it;
  whether push and email reach a member that way depends on that id matching a
  player account, which could not be checked without the database.
- The TV Announcements header says "Active" for a count that includes
  scheduled announcements.
