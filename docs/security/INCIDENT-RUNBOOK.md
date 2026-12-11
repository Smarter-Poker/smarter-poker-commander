# Security incident runbook

The one runbook for the whole estate (World Hub, Club Commander, Club Arena and
the workers share one database, so the freeze and the sign-out act on all of
them) lives in the Club Arena repository:

https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/blob/main/docs/security/INCIDENT-RUNBOOK.md

A. freeze every chip and seat movement (`fn_ca_emergency_money_freeze_open`,
or the owner route `POST https://smarter.poker/api/emergency/money-freeze`);
B. sign every user out (`DELETE FROM auth.sessions` and the two follow-ups);
C. rotate keys in blast-radius order (where each one lives);
D. maintenance mode (pause the Vercel project);
E. contacts and escalation.

Who holds which credential: `docs/security/AGENT-ACCESS.md` in this repository.
