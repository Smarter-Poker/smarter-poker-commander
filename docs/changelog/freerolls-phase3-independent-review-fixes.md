# Free Rolls Phase 3: independent security review fixes (2026-12-13)

Independent review of PR #599 (Free Rolls Phase 3) by a second agent session
found four problems, all fixed in the same pull request before merge.

1. **Manager PIN override had no guess budget.** `resolveManagerPinOverride`
   in `pages/api/freerolls/[id]/qualifications.js` called `verifyPin` directly,
   so a signed-in supervisor could walk a manager's four-digit PIN through
   repeated roster writes. It now opens the shared staff PIN gate
   (`src/lib/commander/pinGuessBudget.js`) before checking and counts every
   failure, the same as close-day, shift handoff and the cashier co-sign.
2. **Client-asserted "PIN verified".** Both roster writes seeded the override
   result from `req.body.override_pin_verified`, and that value reached the
   audit row. The server now starts from "not verified" and only its own role
   or PIN check can change that.
3. **PIN gate only covered bonus chips.** A typed starting or bagged stack
   (bagged chips win when the tournament is seeded) bypassed it. The gate now
   also covers a starting or bagged stack above the room's own highest rule
   stack plus the PIN threshold.
4. **Seat deferral ignored the room's setting.** The policy check in
   `pages/api/freerolls/my.js` ended with `|| targetInSameVenue`, which is always
   true at that point, so any qualified player could defer. It now allows
   deferral only for `double_qualifier_policy = defer_next` or
   `no_show_policy = defer_allowed`; the player screen offers the button under
   the same two settings.

Also: the add-player screen verified the manager PIN in the modal but never sent
it, so a supervisor's manual add was refused whenever the PIN setting was on.
It now sends the PIN for the server to check.

Pinned by `tests/unit/freerollsOverrideHardening.law.test.js`.
