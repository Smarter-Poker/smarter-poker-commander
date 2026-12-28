# STATUS: DRAFT FOR OWNER AND LEGAL COUNSEL REVIEW - NOT PUBLISHED TO LIVE SITE

> **IMPORTANT LEGAL & DEPLOYMENT NOTICE (`P6-22`, 2026-12-28):**  
> `STATUS: DRAFT FOR OWNER AND LEGAL COUNSEL REVIEW - NOT PUBLISHED TO LIVE SITE`  
> This document is an internal engineering-grounded legal and privacy disclosure draft prepared exclusively for review by the Smarter.Poker Owner and qualified outside Gaming / Privacy Counsel. It is **NOT** linked from or published to any live `/legal/*`, `/terms`, or `/privacy` route. Counsel must review state-specific gaming, cardroom, charity-poker, biometric/ID, wiretap/CCTV, and state privacy (CCPA/CPRA, TDPSA, VCDPA, GDPR) applicability before publication.

---

## Draft Club Commander Patron & Poker Room Operations Privacy Disclosure Addendum

**Effective Date:** `[PENDING OWNER & COUNSEL APPROVAL]`  
**Scope:** Physical poker room, social poker club, charity poker event, and casino cardroom operations powered by **Smarter.Poker Club Commander** (including lobby self-service kiosks, cashier cage terminals, floor/brush waitlist desks, table/dealer tablets, wall TV displays, feature-table RFID broadcast integrations, and transactional player notifications).

When you apply for or renew a club membership, check in at a Club Commander venue, join a cash-game waitlist, enter a poker tournament, redeem comps, or transact at the cashier cage, the host poker venue (acting as the primary Data Controller / Business under applicable law) and Smarter.Poker (acting as the platform service provider / processor, and as independent controller for cross-platform Smarter.Poker account features you explicitly link) process personal, financial, tax, and game-integrity data as described in this Addendum.

---

### 1. Taxpayer Identification (Form W-9 / TIN) Encryption & 7-Year IRS Statutory Retention

1. **Reportable Thresholds:**
   - **IRS Form W-2G (Poker Tournament Winnings):** Under Internal Revenue Code Section 6041 and IRS Instructions for Forms W-2G and 5754, poker tournament payouts are assessed on **net winnings** from the specific winning entry (gross payout proceeds minus that single entry's buy-in, fee, rebuys, and add-ons; separate re-entry bullets are distinct wagers and are not combined by the cage). When net tournament winnings meet or exceed **$5,000.00**, federal law requires collection of your Taxpayer Identification Number (SSN, ITIN, or EIN) prior to payout. If a winner declines to furnish a valid TIN, mandatory **24% federal backup withholding** applies to the reportable winnings (`src/lib/commander/taxEvents.js`).
   - **IRS Form 1099-MISC (Promotional Awards & Jackpots):** Non-wagering promotional payouts (such as high-hand bonuses, bad-beat/splash distributions where classified as promotional awards, leaderboard prizes, or drawing awards) reaching **$600.00 or more** in cumulative calendar-year value at a venue require IRS Form 1099-MISC reporting.
2. **Cryptographic Protection at Rest (`v1:` Envelope):**
   - Whenever a 9-digit TIN is captured digitally for W-9 / W-2G / 1099-MISC generation (`src/lib/commander/tinCrypto.js` and `src/lib/commander/irsFireGenerator.js`), it is encrypted prior to persistence using **AES-256-GCM** authenticated encryption (`v1:<iv>.<ciphertext>.<tag>`) with a dedicated subkey derived via **HKDF-SHA256** from rotatable server key material (`ACCOUNTING_TOKEN_KEY`).
   - Every encrypted TIN envelope binds the specific **`venue_id` as Additional Authenticated Data (AAD)** so ciphertext cannot be transplanted or decrypted outside the collecting venue, paired with a separate domain-separated **HMAC-SHA256** blind index (`tin_hmac_sha256`). Raw TIN ciphertexts and HMAC digests are stripped from standard API read responses (`sanitizeTaxEventRecord`).
3. **Mandatory 7-Year Retention:**
   - Completed tax events, W-2G / 1099-MISC filing records, withholding ledgers, and supporting payout accounting records are retained for a minimum of **seven (7) years** following the applicable tax year (26 CFR 31.6001-1 and state tax audit statutes) and are exempt from consumer deletion requests during that statutory period.

---

### 2. Responsible Gaming Self-Exclusion Registry, Floor/Cage/Clock Enforcement & Marketing Suppression

1. **Cooling-Off & Self-Exclusion Enrollment:**
   - Patrons may request a temporary cooling-off period or long-term/permanent Responsible Gaming self-exclusion, either scoped to an individual venue (`scope: 'venue'`) or, where offered and elected, across participating network/sister clubs (`scope: 'network'` or hashed sister-club federation via `src/lib/commander/sisterClubFederation.js`).
2. **Fail-Closed Operational Enforcement:**
   - Active self-exclusion and ban records (`commander_self_exclusions` and `commander_members` status/tags evaluated by `src/lib/commander/selfExclusionGuard.js`) are enforced **fail-closed** across door check-in, self-service lobby kiosks (`/commander/kiosk`), cash-game waitlist sign-up, dealer/table QR seat scan-in, tournament registration and clock seating, and cashier cage buy-in windows. If the Responsible Gaming registry is unreachable due to a system fault, admission and wagering actions are automatically refused (`HTTP 503`) rather than bypassed.
3. **Mandatory Marketing & Promotional Suppression:**
   - While any cooling-off or self-exclusion record is active, your phone number, email address, push endpoints, and member profile are automatically suppressed from promotional SMS blasts, win-back offers, freeroll marketing invitations, and loyalty/comp encouragement prompts (`getExcludedPlayerIdsForVenue` in `src/lib/commander/selfExclusionGuard.js` and `src/lib/commander/rgSuppression.js`). Self-exclusion records cannot be erased early via privacy deletion requests to circumvent an active exclusion term.

---

### 3. Voluntary Government Photo-ID Verification, Local Barcode/OCR Processing & Storage

1. **Purpose of Collection:**
   - Venues inspect government-issued photo identification (driver's license, state ID card, passport, or passport card) at the entrance desk or cashier cage to verify minimum legal gaming age, confirm patron identity, prevent duplicate or banned-account evasion, and satisfy FinCEN Title 31 / IRS tax identification duties (`src/lib/commander/expiredIdStop.js`).
2. **On-Device Barcode & Self-Hosted WASM OCR (Zero Third-Party Cloud OCR):**
   - When a venue scans an ID using an optical flatbed imager (such as an E-Seek M280), WebSerial reader, or staff tablet camera (`src/lib/commander/flatbedIdScan.js` and `vendor/commander-shared/src/lib/idscan/`), AAMVA PDF417 barcodes, MRZ lines, and front-face optical character recognition (Tesseract WebAssembly served directly from the platform's own first-party static assets via `scripts/copy-tesseract-assets.mjs`) are decoded locally in browser memory.
   - Raw scanner RGBA pixel buffers are overwritten with zeros (`rgba.fill(0)`) immediately after decode completion. No ID image is transmitted to external third-party AI or cloud OCR vendors. No facial-geometry biometric template or biometric identifier (as defined under Illinois BIPA, Texas CUBI, or Washington biometric statutes) is extracted or indexed.
3. **Venue-Scoped Private Storage:**
   - Where a venue's compliance policy retains cropped ID verification images or signed membership waiver signatures, objects are stored inside a private, non-public bucket scoped strictly to `(venue_id, member_id)` (`src/lib/commander/memberIdStorage.js`), accessible only via short-lived, staff-authenticated, audited view tokens.

---

### 4. Venue NVR / CCTV Surveillance Camera Timestamp Bookmarking (`T - 30s`)

1. **Premises Video Surveillance:**
   - Physical poker rooms operate continuous closed-circuit television (CCTV) and Network Video Recorder (NVR / VMS) surveillance over gaming tables, cashier cages, and lobby areas for patron safety, game integrity, chip/cash custody verification, promotional high-hand/jackpot confirmation, and regulatory compliance.
2. **Deterministic Timestamp Bookmarking (`T - 30s` to `T + 60s`):**
   - Club Commander does **not** ingest continuous video feeds into cloud marketing databases. Instead, when a high-value cage transaction, void, floor incident, promotional jackpot verification, or chargeback/patron dispute occurs, Club Commander records an audited UTC event timestamp and computes an HTTPS NVR deep-link pointer spanning **30 seconds prior (`T - 30s`) through 60 seconds after (`T + 60s`)** the event (`src/lib/commander/surveillanceBookmark.js`, `src/lib/commander/nvrDeepLink.js`, and `pages/api/cashier/dispute-evidence-packet.js`) so authorized venue security and compliance personnel can review the exact footage on the venue's local NVR system.

---

### 5. PokerGFX / RFID Feature-Table Hand-History Capture & Broadcast Delay Embargo

1. **Feature-Table RFID Hand Capture:**
   - When you participate at a designated feature or live-streamed poker table equipped with RFID card-reading antennas (such as PokerGFX integrations via `pages/api/public/rfid-hand-ingest.js` and `pages/api/streaming/rfid-config.js`), table hardware transmits hand numbers, community board cards, pot sizes, betting action summaries, and dealt hole-card identifiers into `commander_hand_history` (`rfid_captured: true`). Venues requiring signed broadcast/likeness releases enforce waiver checks (`stream_likeness_required`) prior to feature-table seating.
2. **Mandatory Anti-Cheating Stream Embargo (`embargo_until`):**
   - To protect live game integrity against real-time hole-card exposure, every RFID-ingested hand is placed under a server-enforced broadcast embargo (`player_cards.embargo_until` and `commander_stream_hand_buffer.release_not_before`) with a **mandatory minimum 15-minute delay** (configurable by the venue up to 120 minutes via `rfid_delay_minutes`). Hole-card data is withheld from public hand-history feeds and player review endpoints until the embargo timestamp has elapsed.

---

### 6. WebPush-First & Transactional SMS Waitlist Seat-Call Failover (`STOP` Opt-Out Compliance)

1. **Transactional Seat-Call & Tournament Notifications:**
   - When you provide a mobile telephone number or enable browser/wallet push notifications while joining a waitlist or tournament, Club Commander uses a **WebPush-First with SMS Failover** delivery architecture (`src/lib/commander/actionableSeatCall.js`).
   - If your device has an active WebPush subscription, seat-ready alerts (including cryptographic HMAC-signed lock-screen quick actions such as `On My Way`, `Slide Back`, or `Leave List`) are delivered via WebPush first. Only if no push subscription is active, or if the push alert goes unacknowledged past the venue's configured failover window (`webpush_first_failover_seconds`, default **45 seconds**), does the system dispatch a transactional SMS seat call.
2. **Anti-Abuse Controls & `STOP` Opt-Out Rights:**
   - Outbound SMS traffic is protected by E.164 region/line-type validation and strict per-number, per-IP, and global rate ceilings (`src/lib/commander/smsSendGuard.js`).
   - Message and data rates may apply. You may reply **`STOP`**, **`UNSUBSCRIBE`**, **`CANCEL`**, or **`QUIT`** to any SMS message at any time (`src/lib/commander/smsReplyParser.js`, `src/lib/commander/freerollPhase5Engine.js`, `src/lib/commander/tournamentAlerts.js`) to immediately drop from an active waitlist call and opt out of automated SMS messages, or reply **`START`** to re-enable SMS alerts. Opting out of promotional texts does not require waiving in-room visual waitlist board display (which displays privacy-abbreviated names/initials when configured by the venue).

---

### 7. GDPR / CCPA Right-to-Erasure Scope vs. FinCEN Title 31 / BSA / IRS Statutory Exceptions

1. **Exercising Access & Lawful Erasure Rights:**
   - Subject to identity verification by the venue Owner (`POST /api/commander/compliance/lawful-erasure`, `pages/api/compliance/lawful-erasure.js`, gated by live Owner role + Owner PIN verification), eligible patrons under the California Consumer Privacy Act (CCPA/CPRA), Texas Data Privacy and Security Act (TDPSA), GDPR, or equivalent state/national laws may request erasure of their personal identifying information.
2. **What Lawful Erasure Deletes & Redacts:**
   - Executing lawful erasure permanently deletes stored government-ID front/back images and waiver signature files from private object storage, purges lobby pre-fill records (`commander_member_prefills`), member invite tokens (`commander_member_invites`), message logs (`commander_member_message_log`), and mobile wallet push registrations (`commander_wallet_pass_registrations`), anonymizes league leaderboard names (`commander_anonymize_league_member`) and 17 secondary operational tables (host alerts, guest passes, gift passes, safe-deposit locker labels, abandoned chip-bag labels, rathole locks, absent timers, staking split names, dinner pre-orders, must-move queues, and table-transfer requests), revokes all member QR cards, and overwrites the `commander_members` profile with `REDACTED ERASURE`.
   - To preserve cryptographic tamper-evidence across the venue's append-only audit log without retaining your erased PII, the system records an **HMAC-SHA256 signed tombstone** (`commander-lawful-erasure-tombstone-v1`, verified by `src/lib/commander/auditWitness.js`).
3. **Mandatory Statutory Retention Exceptions (FinCEN Title 31 / BSA & IRS):**
   - Under **CCPA Cal. Civ. Code Section 1798.105(d)(8)**, **GDPR Article 17(3)(b)**, and equivalent statutory-compliance exemptions, neither the venue nor Smarter.Poker may delete records required to comply with federal or state legal obligations, including:
     - **Bank Secrecy Act / FinCEN Title 31 Records (5-Year Statutory Retention, 31 CFR 1010.430 & 1021.311):** Currency Transaction Reports (CTRs for rolling 24-hour cash-in or cash-out exceeding **$10,000.00**, tracked via `src/lib/commander/rolling24hTitle31.js`), Suspicious Activity Report (SAR) compliance files (`src/lib/commander/fincenSarAndOfac.js`), and negotiable instrument / cage monetary logs.
     - **IRS Federal Tax Reporting Records (7-Year Statutory Retention):** Form W-2G (`$5,000+` net tournament payouts), Form 1099-MISC (`$600+` annual promotional awards), backup withholding ledgers, and encrypted W-9 tax filings.
     - **Financial Accounting & Active Responsible Gaming / Fraud Holds:** Aggregate non-PII financial ledger amounts (preserving balanced cage drawer/vault tie-outs), unresolved NSF/chargeback financial holds, and active Responsible Gaming self-exclusion or patron safety ban records during their enforceable term.

---

### Counsel Sign-Off Checklist Prior To Any Live Publication
- [ ] Confirm venue-controller vs. Smarter.Poker processor/service-provider role allocations match Master SaaS Subscription Agreement & DPA.
- [ ] Review jurisdiction-specific cardroom / social-club / charity-poker regulatory citations (TX, FL, CA, NV, OR, tribal/state gaming commissions).
- [ ] Approve SMS opt-in / `STOP` disclosure wording for Twilio A2P 10DLC campaign compliance.
- [ ] Explicit written Owner authorization recorded before linking or publishing to any public legal URL.
