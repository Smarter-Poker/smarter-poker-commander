# Approved Player Kiosk

Replaces the kiosk's narrow welcome card with the owner-approved navy, sculpted cobalt and chrome design. All kiosk modes, account tabs, signup, rewards, confirmations, PIN and error states share the kiosk material. The venue owns the header and Back navigation. Tournament self-registration and player-facing printer controls are removed.

Scan Player Card starts the camera immediately and reuses the browser's origin permission. Camera requests are cancelled on return and scans stop the stream. Receipts are dispatched automatically, including with the legacy auto-print preference off. New signup automatically prints the player's QR card and truthfully reports dispatch/failure. Physical printer delivery and permission persistence still require the configured kiosk hardware.

Check Balances replaces time purchases with QR-card-scoped account overview, earned reward points, comp-credit balances/history, visits/table sessions and contact editing. Predictable member numbers/UUIDs cannot open account data; the server allowlist refuses paid, privilege, compliance and staff-note fields. Venue scope and the actual card are checked again on update. History read failures are explicit and cannot make a committed profile update look failed.

Kiosk signup takes activation policy from poker_venues.venue_type. Clubs and unknown types create expired/inactive records until the existing paid membership flow activates them. Casinos, home games and charities self-activate without minting time or credits. Pending records are refused by check-in and the shared play eligibility guard.

The supplied official Club JAQK logo was prepared as a transparent WebP. The accompanying configuration migration replaces the old spade at the shared venue branding source after the new asset is deployed. A versioned branding cache avoids restoring the old logo.

Regression coverage: real-handler auth/venue/card/field-injection/partial-history and venue-activation tests; browser flows and return paths at phone, tablet and desktop widths; existing check-in, compliance, signup-filter and comp redemption suites. The new browser spec is added to the maintained CI selection so it executes in the existing required gate; no publication route or guard is changed.
