# 2026-12-22: home game reviews keep their text

**What was wrong.** The form sends `review_text`; the route read `comment`, so
the written review was dropped behind a 201. A refused review was thanked. The
public list included reviews staff had hidden, and who hid them. Three extra
star rows were asked for that the table has no columns for.

**Fix.** The route stores `review_text` (and still accepts `comment`), leaves
hidden reviews out, and names its columns. `PlayerRating` is synced from
commander-shared.

**Guard.** `tests/unit/homeGameReviews.test.js`, which also checks the written
columns against the live schema manifest.
