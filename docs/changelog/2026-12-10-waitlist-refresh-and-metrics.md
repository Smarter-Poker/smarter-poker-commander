# Waitlist refresh and metrics corrections

- A slow status response could replace an already confirmed seat-call deadline or re-open a player who had left. Phone status accepts only its latest request and invalidates outstanding reads after leaving.
- The TV used the default 200-entry staff read and applied partial responses as their bodies arrived. It now requests all active entries and applies only the current read.
- The metrics report could show earlier results for an empty or reversed date selection. The screen clears invalid results and the API rejects invalid custom ranges. An end boundary belongs to the next day, and the median for an even sample averages the two middle values.
- The TV could retain full names from a previously approved setting after it lost that setting or lost queue authorization. Missing settings restore masking, and denied requests clear the stored queue and tables.
- Player status and the signed-in list both read a partial set of same-format entries before checking stakes. A player could lose their position when other stakes filled the result limit. Both routes now read by stable ID and use one queue position calculation that excludes expired holds and normalizes stakes.
- Looking up optional table numbers for all active calls in one long audit query could fail as the display grew. Bounded lookups keep the exact-call match, and an unavailable batch no longer discards the results of successful batches.
- Arrival accepted a zero-row update as a new check-in and selected entries whose hold or seat call had elapsed. The write now targets live entries, honors the database deadline guard, and confirms an existing arrival before reporting a successful repeat.
- Large reports counted partial source tables because their queries were bounded by the database response limit. Both sources use stable pagination, and the report only retrieves columns it needs for counts and timing.
