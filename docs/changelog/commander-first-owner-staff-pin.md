# First owner Staff PIN enrollment

New clubs keep the staff security gate enabled. Employee Maintenance requires a Staff PIN, so an owner with no staff PIN cannot use that page to create the first one. The registration checklist and the Admin dashboard now open the enrollment form under the existing Commander Admin PIN gate.

The enrolled PIN belongs only to the signed-in subscription owner in the selected club. Enrollment requires both the platform sign-in and that same user's verified Commander Admin PIN session. The write matches the active owner staff row and requires both PIN fields to remain empty, so it cannot replace an existing PIN. It preserves the existing staff PIN hashing trigger, duplicate check, and redacted staff audit.

Existing Staff PIN reset, the Commander Admin PIN, and club security settings are unchanged.

Dashboard startup stays within the existing size limit by loading additional tool icons only when needed.
