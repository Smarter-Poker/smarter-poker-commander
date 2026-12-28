# Commander page scrolling

Staff and registration pages could request a full viewport below the in-flow
headers. The extra scroll was 183 px on short staff pages at 390 px wide.
Only the page root loses that minimum. The tournament phone clock uses the
public stage height, which already accounts for its header.

Payouts reserved the director nav twice. The final section now relies on the
page reserve. On desktop Quick Jump already measures and clears that nav.
Trim unused end padding in Exports, Membership Plans, Tournament Leaderboards
and the empty chip list. Keep the fixed actions on Schedule and Floor Calls clear.

The staff browser census now checks for a repeated viewport after reversing
scroll direction. Device tests also check short pages and the last section
above the payouts nav in Chromium and WebKit. No payout logic changed.
