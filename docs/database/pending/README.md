# Reviewed migrations waiting to be installed

A file here is reviewed SQL that is NOT installed in production. It lives
outside `supabase/migrations/` so the repository never claims a schema object
production does not have. To install one: confirm the pre-flight query in its
changelog returns zero rows, run it outside the 23:45 to 04:15 America/Chicago
DDL freeze, verify with the post-install query, then move it into
`supabase/migrations/` with a fresh timestamp in the same change that records
the installation.

Nothing is waiting.
