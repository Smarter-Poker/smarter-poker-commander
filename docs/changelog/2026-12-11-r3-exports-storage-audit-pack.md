# Regulatory Audit Pack reads every row, in pages (2026-12-11, round 3 lane 6)

Based on the audit pack as it stands on `codex/reports-systems-round2` (the
stored audit hash chain), which merges first.

The pack used to ask for 5,000 audit rows, 5,000 tax events and 5,000 cash
transactions in one request each. The database API hands back at most 1,000
rows a request, so a busy window came back with 1,000 of each and the
"Incomplete" warning (which looked for 5,000) never showed.

Each source is now read 1,000 rows a page until it is done (the same paged
reader the exports use, `src/lib/commander/pagedRead.js`), up to 250,000 rows a
source, then put back in chain, date and time order. A page that fails refuses
the pack rather than issuing part of it. A source past 250,000 rows still marks
the pack Incomplete, in the CSV header, the `X-Audit-Pack-Truncated` header and
on the Tax Compliance page ("Incomplete: A Source Passed 250,000 Rows. Export A
Shorter Window.").
