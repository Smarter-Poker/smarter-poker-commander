# Signed-Out Visitors Read Public Freerolls

**Broke:** every signed-out read of `commander_freerolls` ended "permission denied for function fn_user_is_active_staff_at_venue". No freeroll was public that night, so no visitor met it; the first published one would have.

**Why:** installed version 20261226002738 put `anon` and `authenticated` in one policy that calls the staff function. `anon` may not run it, on purpose, and PostgreSQL checks that right whatever the rest of the policy says. World Hub's live drift check saw it (issue #4806); nothing here asked before the install.

**Now:** `anon` has its own policy, `is_public = true`, that calls nothing. The staff function stays closed to `anon`. Proved in a rolled-back transaction with one public row (the visitor saw one) and read back after the install: `fn_policy_function_grant_gaps()` is empty.

**Guard:** migration law 7. A policy that calls one of our functions must be followed by a DO block that reads `fn_policy_function_grant_gaps()` and refuses the install.
