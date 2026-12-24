# Printable membership form (2026-12-24)

Clubs sign new members on paper. Commander had only a signature on a screen,
under house rules that were called a waiver but covered nothing. A club now has
a one-sheet form ready to print: the application on the front, the membership
agreement on the back. Blank (Members, Tools) or filled in for one player (Add
Member, renewal, the member's profile). Settings, ID Security, previews it.

Settings also says where members sign: paper, screen or both (the default). A
paper club refuses a screen signature at the server, does not offer one on the
player's phone, and Add Member asks staff to confirm the signed form and its
version, with an optional photo of the page filed with the member's private
documents. The sale's audit entry records paper or screen.

## What clubs ask for

Read: the agreements of Texas Card House, The Lodge, The Fort Card Room (a paper
form) and The Office, and the Champions Club application. Common to nearly all:
age, the right to refuse or end membership, fees, house rules, no ownership,
members' privacy, own judgement, a release of liability, governing law, and
name, email, phone, ZIP, how they heard of the club, date and signature.

Decisions: no state is named, because clubs run in several. The release says
negligence in capitals and in a box, which Kentucky (Hargis v. Baize), Texas
(fair notice) and Illinois courts look for, and leaves gross negligence and
intent alone. Text, email and photo consent are separate choices, not a
condition of joining. Background checks and arbitration are left out: those are
a club's own decision. The full ID number is never printed. The help line is
1-800-MY-RESET, the national number since January 2026.

It is a template and says so in Settings: a club should have its lawyer read it.

`src/lib/commander/membershipAgreement.js` is the one text for paper, desk,
phone and counter iPad. A club's own text replaces it whole.
Tests: `membershipForm.law.test.js`, `membershipForm.route.test.js`, and the
paper case in `phone-waiver-bundle-and-renew.spec.ts`.
