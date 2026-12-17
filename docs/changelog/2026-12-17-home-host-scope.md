# Home Game hosts see only Home Game pages, and edits are bounded

Four defects found in the December 17 audit of the Home Game host experience.

**Command palette.** The palette (Cmd+K, `/`) filtered pages by staff role only, so a Home Game owner was offered Cashier & Cage, Time Billing, Time Clock, Staff Schedule, Tax & W-2G, Promotions, Print Station, the TV fleet and the rest. The sidebar had been limited on December 16; the palette was a second list nobody limited. `src/lib/home-games/hostScope.js` now holds one rule, `homeHostCanOpen`: a host is offered a page only when the plan table (`NAV_ROUTE_FEATURES`) names it and the Home Game plan includes it. A page the table does not name is not offered, so a new commercial page stays out by default.

**Settings.** The Time Billing & Comps tab (hourly rates, bulk time packages, paid memberships) was shown to hosts because tabs were filtered by owner only. Hosts no longer get that tab. A link to it lands on the first tab.

**Group edits.** Creating a group bounded its fields and required an uploaded cover image. Editing a group did neither, so any address could be stored as the cover and the settings document had no size limit after creation. `homeGroupUpdateError` applies the same bounds to an edit and accepts a new cover only from the editor's or the owner's upload folder. A cover already stored may be sent back unchanged.

**Start Game and End Game.** After a failed attempt the button stayed disabled until the page was reloaded, because the busy flag was only cleared by the reload that follows success. It is cleared in `finally` now.

Pinned by `tests/unit/homeHostScope.law.test.js`.
