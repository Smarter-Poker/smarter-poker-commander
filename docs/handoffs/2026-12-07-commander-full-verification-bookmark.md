# Bookmark: Club Commander full verification (paused 2026-12-07 ~15:30 Central)

Owner's ask: verify every Commander feature, button and function works, is a 1:1-but-better Table Captain
clone, has no bugs/gaps/stubs/errors/regressions/wiring issues, UI correct, ready for human review.
Owner said: "proceed with the install then pause and leave a book mark". Paused here.

## What is LIVE (commander.smarter.poker)
- Wave 1 QA fixes, all merged and deployed: #260 (cash floor), #262 (tournaments), #261 (staff/settings),
  #263 (money/players).
- Wave 2 F (staff, settings, roles, settings-that-did-nothing, marketplace demo rows hidden): #267 merged.
  NOT yet re-verified live after deploy.
- Hub: #3770, #3771 (player tournament tabs wrap on phone), #3774 (no waitlist call when signed out) merged.

## Database changes (wave 2)
INSTALLED (by me, through the Supabase tool):
- recalculate_waitlist_positions keeps relative order (A12) - verified live by agent G
- commander_table_seats away_status / away_since / missed_blinds + clear trigger (A6)
- commander_time_clock break_start / break_minutes / notes (O-2, D-5)
- commander_analytics_daily money columns (O-4)
- commander_claim_finish_position skips re-entered places (tournament hardening)

NOT INSTALLED - the database's live-table guard refuses manual DDL that touches profiles/tournaments:
- 20261207210000_commander_rg_rows_for_room_members.sql (O-1) - refused (lock on profiles)
- 20261207210200_commander_export_jobs_all_export_types.sql (O-3) - refused (names public.tournaments)
- 20261207210500_commander_reputation_rows_for_room_members.sql - refused (lock on profiles)
- 20261207204500_commander_boards_and_leagues_count_every_player.sql (B-27/B-28) - refused (profiles, tournaments)
  Guard's own instruction: merge them as migrations so they install through apply-merged-migration.yml
  (lives in the Club Arena repo - find out how it picks up Commander migrations), or in the daily 04:00
  America/Chicago window. Do NOT bypass the guard.
- 20261207210400_commander_promotion_totals_from_award_rows.sql (O-5) - the tool asked the owner a
  confirmation question that got no answer; NOT applied (trigger still present). Re-run once owner confirms.

## Open PRs (commander repo) and what blocks each
- #264 wave2-E (money/players: drawings, O-6 closed-day lock, O-7 opening bank, O-9, O-10, tags, etc.)
  DRAFT. Needs: O-1, O-3, O-5 and reputation migrations installed first (code writes member_id etc.).
  Option: split out the parts with no schema dependency and ship them first.
- #265 wave2-I (tournaments: B-24, B-26, B-07, B-08, B-30, B-29 page side, PKO/bounty knockouts paid $0
  platform-wide FIX, mystery bounty credit, tables released on finish) DRAFT, main merged in (baf87c9).
  Needs: boards/leagues migration (B-27/B-28 code reads player_key). Same split option.
- #266 wave2-G (cash floor: A6, A13, A22 break-table, A24 call-in expiry, kiosk sign-up, announcements on
  kiosk/dealer tablet, tablet layout, a11y) label do-not-ship, main merged in (991f8b0).
  Its A6 migration IS now installed, so it can ship: remove the do-not-ship label, wait for `build`, merge.

## Agent H (shared layout + vendor) - STOPPED mid-work by a server restart, no report
Resume by SendMessage to agent id aba29fb799c4e9c03 (it continues from its transcript).
Its worktree: /home/claude/wt-H, branches qa/wave2-H-20261207 in commander AND commander-shared.
Its items: D-1 manager PIN override uses floor session; A15 staff header + global site header on public/TV/
kiosk/tablet screens; A16/B-22 Quick Jump bar covering content; B-04/B-25 CreateTournamentModal; favicon/
console 404; D-13 plan locks on pages; full UI review pass. Forwarded to it later: O-8 AddMemberModal
default "No Plan"; B-29 roleAccess cashier -> /commander/td/<id>/results only; CommanderPowerHost raw
[CHIP_PREORDER] JSON in the floor-call popup; BlindStructureEditor "1 Levels, 0 Breaks"; merge main first.
Vendor law: upstream commander-shared PR merges first, then sync, then the commander PR.

## Left for the lead (me)
- business_day_rollover_hour setting is saved but not used (vendored businessDate.js, ~48 callers).
- Win-back campaign is a stub (Queue writes an audit row only) - finish without messaging real players.
- Promo Codes "Load 25 Pre-Made" untested (needs a full owner account login).
- Signed-in player flows (remote join, Arrive) untested: no test player account; never use Dan's.
- Real $1 first-month payment: owner's to do.
- After all merges: `next build`, live re-verification of every wave-2 fix, the Table Captain parity
  matrix (.agent/audits/2026-08-04-tablecaptain-parity-master-list.md), plain-English final report.
- Cleanup at the very end: QA rooms 3705-3708 - disable staff logins (is_active=false, pin cleared),
  commander_enabled=false, close games/sessions; delete /home/claude/qa session files; remove worktrees.
  Room 3706 has auto_text_enabled=false on purpose.

## Reference
- Briefs: /home/claude/qa/BRIEF.md, /home/claude/qa/BRIEF-WAVE2.md. Shots: /home/claude/qa/shots/<letter>/.
- Test PINs: room 3708 owner 7350 cashier 7351 manager 7352 floor 7353 dealer 7354.
- Agent reports (A-I) were returned as messages in the session, not files.
