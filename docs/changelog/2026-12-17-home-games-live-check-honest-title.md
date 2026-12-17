# Home Games Live Check: Honest Incident Title

The first live run after #734 had no probe accounts configured, stopped before touching production, and filed issue #735 titled "join or Seat 5 may be broken in production". That told the reader the product was broken when only the check was unable to run.

Root cause: one title template for every failing outcome. Fix: `secret-missing` and `sign-in-refused` now file "CANNOT RUN ... production was not tested"; real product failures keep the FAILING title. Pinned in `tests/unit/homeGamesLiveCheck.test.js`.
