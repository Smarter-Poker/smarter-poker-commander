# Member invite sender uses Commander Prelude

Current main introduced a new member invitation sender after the Prelude migration candidate was qualified. Its direct former-provider and Hub relay branches would have reintroduced that transport. The sender now reuses the maintained local Prelude boundary, retaining destination, suppression, preference and rate-limit checks and the existing staff enrollment/resend response and copy/email behavior.

Each venue, member and invitation mode owns a stable canonical notification row reserved before creating or replacing a signup token and before provider dispatch. A unique row and per-attempt compare-and-set prevent concurrent duplicate sends; unresolved acknowledgments retain their original ownership. Signed early delivery callbacks remain authoritative over delayed request acknowledgment. Template-variable rejection is returned visibly without claiming a text was accepted. Actual approved-template URL compatibility remains an account qualification prerequisite.

Focused tests preserve enrollment/auth/financial and shared invite URL assertions and cover concurrent duplicates, unknown acknowledgment, early receipt, provider variable rejection and sensitive log omission. No provider requests or configuration changes were made during qualification.
