# Cash waiting-list provenance

The cash waiting board combined table labels and queue rows without checking the underlying table/game mode or tournament ownership. Tournament blind levels could appear as cash-game columns, and generic game-choice producers could admit players against a tournament with the same stakes.

A shared cash provenance classifier now filters the signed TV snapshot, staff/public waiting-list reads, visible groups/counts/calls/table labels, desk/kiosk choices and admissions. Explicit tournament ownership is excluded regardless of labels or stakes. Unknown linked tables fail closed; legitimate unlinked cash interest is retained. Tournament Manager alternate lists and actual tournament/table/player data are preserved.

Regressions reproduce tournament table labels on the TV and selection of a same-stakes tournament instead of the cash game. Focused producer, consumer, schema, authorization and privacy checks pass. Final required qualification, protected publication and physical TV proof are recorded in the existing checkpoint.
