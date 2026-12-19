# A stale write is answered once

**What staff saw.** When two devices changed the same tournament clock, the second request hung instead of saying "Clock Changed On Another Device".

**Cause.** The database refused the stale change with code `40001`. PostgREST 14 reruns a request that ends in `40001` with no limit. On 2026-12-18 one refusal was rerun about once a second all day, 85,553 times across nine database connections.

**Why it came back.** Club Arena banned the code in October, but its guard reads only Club Arena migrations. Commander uses the same database and added five functions with it in December.

**Fix.** Routes recognise `PT409`, the code PostgREST returns straight away as HTTP 409. The final table route now reports a clock conflict as a conflict instead of a server error. The functions themselves move to `PT409` in a Club Arena migration, installed after this release is live.

**Guard.** `tests/unit/staleWriteAnsweredOnce.law.test.js`, plus a refusal in the shared database that covers every repo.
