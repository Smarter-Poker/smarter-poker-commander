# A Home Games Onboarding Refusal Is A 403, Not A Server Error

Before: the database's older onboarding gate (`fn_hg_require_onboarded_on_write`)
refuses a write with ONBOARDING_REQUIRED. The join routes did not know the code
and threw it, so a player saw HTTP 500 and "Internal Server Error". Every
account created since 2026-04-27 hit it on join, because nothing set the
onboarding flag any more (fixed in Club Arena #13644: a current Home Game terms
or age acceptance now satisfies the gate).

After: `src/lib/home-games/trustDbError.js` maps ONBOARDING_REQUIRED to 403 with
the contract error body. Pinned by `tests/unit/homeGamesTrustDbError.test.js`
and the `error_codes` section of `tests/contracts/home-games-hub-contract.json`
(members-join and join-by-code), which World Hub shares.
