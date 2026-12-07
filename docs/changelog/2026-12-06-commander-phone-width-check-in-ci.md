# Every staff page is checked at phone width on every change

The Waitlist Desk title ran 310px off the side of a phone and no check saw it:
every automated page check opened pages at desktop width. The required build
job's page check (`scripts/check-api-resilience.mjs`) now makes one more pass
at 390px and fails any page that scrolls sideways. All 85 registered routes
pass today; `scripts/ci/phone-overflow-baseline.json` is empty and may only
stay that way.
