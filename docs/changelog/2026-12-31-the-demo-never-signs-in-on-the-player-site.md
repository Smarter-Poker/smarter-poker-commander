# The demo never signs in on the player site (2026-12-31)

`/commander/demo` signs itself in as the shared Club JAQK account on load. Commander is
also proxied onto `smarter.poker`, where its session key (`smarter-poker-auth`) is the
player's own. Opening the demo there replaced the visitor's Smarter.Poker login: a paying
VIP returned to the Hub as the demo account and was asked to buy VIP.

The demo page and the sign-in form (for the demo login only) now move to
`commander.smarter.poker`, which has its own storage, before any session exists. The World
Hub also redirects the address and puts away a demo login already left on its origin.
Pinned by `tests/unit/demoNeverRunsOnThePlayerSite.law.test.js`.
