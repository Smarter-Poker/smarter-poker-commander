# The security sweeps are permanent gates (2026-12-10)

The secret sweep and database-advisor triage run by hand on 2026-12-10 are now pull request gates.

## Secret scanning (all three repositories)

`scripts/ci/gitleaks-pr-scan.sh BASE HEAD` (byte-identical in World Hub, Club Commander and Club Arena) downloads gitleaks 8.30.1, verifies the tarball against the release sha256, and scans every commit the pull request adds (`BASE..HEAD`, so a value added in one commit and removed in the next is still refused; anything already on main is never re-reported). Before scanning it proves the gate can fail: a throwaway repository holding a freshly generated AWS-style key and a service_role-shaped Supabase JWT must be refused, and one holding only the allowlisted public shapes must pass. Findings are redacted to rule, file, line and commit. Exit 3 means it could not tell (download, checksum, unreadable range), never clean.

`.gitleaks.toml` keeps the full default rule set and only narrows it: the project anon JWT (matched by its header and `role: anon` payload prefix, so a service_role key is still caught) and `sb_publishable_` keys; JWTs whose signature is shorter than any real algorithm (fixtures); and, for `generic-api-key` only, UUIDs, lowercase identifiers, VAPID public keys, digests named as digests, hash manifests and generated data paths. Measured on the 2026-12-10 trees: ~2,630 default findings down to 19 (World Hub), 2 (Commander) and 50 (Club Arena), none a live credential, and 0, 1 and 0 flagged commits (World Hub, Commander, Club Arena) over the last 45 commits of each main.

Where it runs: World Hub CHECK 31a in the required Pre-Deploy Safety Checks; Commander in the required `build` job; Club Arena in `credential_gate`, which the required TypeScript Check refuses without.

Verified locally: a temporary branch adding a generated AWS key in one commit and deleting it in the next was refused (exit 1, `aws-access-token`, `generic-api-key`); the last five commits of World Hub main passed (exit 0). The fake key was never committed to any pushed branch.

## Migration security lint (World Hub, Club Arena)

`scripts/ci/migration-security-lint.mjs` refuses, in the SQL a change adds: a SECURITY DEFINER function or procedure (or ALTER to definer) without `SET search_path`; a table grant (including column grants, ALL TABLES IN SCHEMA and default privileges) to anon or PUBLIC; a public table created without `ENABLE ROW LEVEL SECURITY` in the same file. A deliberate statement ends with `-- security-ok: <why>` (`-- public-ok:` is also accepted); a bare marker is not. World Hub runs it on the changed migrations in CHECK 31b, which also moves the existing explicit-table-access audit into a required context (its own job, U4.4, is not required). Club Arena pins it over every migration from 20261211010000 on in a law test.

## Dependency patches and security.txt

`.github/dependabot.yml`: npm security updates grouped into one PR, plus weekly patch-only version updates (minor and major ignored), grouped, at most two open. Security PRs also need "Dependabot security updates" enabled in each repository setting. security.txt (RFC 9116) names security@smarter.poker first and support@ as the fallback.
