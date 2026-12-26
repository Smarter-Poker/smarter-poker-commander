# A Removed Tablet Is Given Its Fifteen Seconds

**What broke.** "Floor sandbox probe FAILING" opened and closed by itself eight times between December 23 and 26.

**Why.** Each server remembers which tablets a venue removed for 15 seconds, on purpose. The hourly check removed a tablet and asked again at once. When a different server answered, it still honoured the old credential, and the check called that a failure.

**The fix.** The check asks for up to 20 seconds and fails only if the tablet still works after that. An error or an unknown answer still fails at once. No tablet rule changed.

**What holds it.** `tests/unit/aRemovedTabletIsGivenItsFifteenSeconds.law.test.js`. The limit is read from the cache itself, so a longer cache cannot quietly loosen the check past its own promise.
