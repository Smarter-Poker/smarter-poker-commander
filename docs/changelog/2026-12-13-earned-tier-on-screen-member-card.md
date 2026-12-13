# Earned tier on the on-screen member card (2026-12-13)

The shared MemberCard (commander-shared #192) now draws the member's earned
rewards tier and its accent color. This change brings that card into the
vendored copy and has the member profile API return `earned_tier_color`
alongside `earned_tier_label`, so the card preview on Member Profile shows the
earned tier badge and accent ring the printed cards already carry.

Lock: `tests/unit/earnedTierMemberCard.law.test.js`.
