/**
 * Nightly cage reconciliation (2026-12-18).
 *
 * Four screens tell a cashier how much cash should be in the drawer, and each
 * computes it with its own code:
 *   cashier_summary  the Cashier page bar: pages/api/cashier.js GET summary,
 *                    expected_cash_drawer = opening_bank + net_cash_flow
 *                    (expectedDrawerCash.js)
 *   close_day        Close Day: computeDayMoneySummary -> computeCageReconciliation
 *                    (accountingPeriodLock.js), as POST /api/close-day does
 *   z_report         Shift Handoff and the Z tape: buildCageZReport (cageReport.js)
 *   raw_ledger       an independent signed sum over the day's non-voided
 *                    commander_cash_transactions
 * They have disagreed before (2026-12-17: the cashier bar left out the bank).
 * For every venue with cage activity in its previous business day this check
 * computes all four with the SAME functions the screens use and reports any
 * venue-day where two differ by more than one cent. A finding is not repaired
 * here: it is reported, and the run fails so the dispatcher alerts.
 *
 * The comparison (compareDrawerFigures, rawLedgerDrawer) is pure and tested
 * on its own.
 *
 * Title 31 by member (2026-12-22). For the same venue-day it also computes
 * every member's Title 31 cash in and cash out twice: with the code the
 * cashier's Title 31 member check runs (pages/api/cashier/title31.js:
 * resolveLinkedMembers, the member's settlement history, title31OwnerOf and
 * aggregateAsOnePlayer, handed in as `deps.title31` because src/lib does not
 * import pages), and as a raw sum over the day's non-voided rows whose note
 * carries that member's tag (memberTagOf). A member whose two totals are more
 * than a cent apart on either side is a finding, and fails the run like a
 * drawer finding. The tag is how every reader ties cash to a member (Title 31,
 * Player History, member merge); the 2026-12-17 rebuy replay and the
 * 2026-12-18 untagged database writers both came from readers and writers
 * disagreeing about it, and a member's compliance total is where that costs
 * most. Runbook: docs/runbooks/cashier.md
 */
import { addDaysToKey, businessDateKey, businessDayRange } from './businessDate';
import { buildCageZReport, openingBankForDay, readCageTransactions, readSnapshotRows, roundMoney } from './cageReport';
import { computeCageReconciliation } from './accountingPeriodLock';
import { computeDayMoneySummary } from './dayMoneySummary';
import { expectedDrawerCash } from './expectedDrawerCash';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { runInBatches } from './batchAsync';
import { memberTagOf, normalizeMemberId } from './cashMemberTag';
import { TITLE31_CASH_IN_TYPES, TITLE31_CASH_OUT_TYPES } from './complianceGuard';

export const RUNBOOK_PATH = 'docs/runbooks/cashier.md';
/** Differences of up to one cent are rounding, not findings. */
export const TOLERANCE_CENTS = 1;
export const LEGS = Object.freeze(['cashier_summary', 'close_day', 'z_report', 'raw_ledger']);
/** Look-back that covers "yesterday" in every time zone and rollover hour. */
export const ACTIVITY_LOOKBACK_HOURS = 56;

/** @param {any} v */
const cents = (v) => Math.round((Number(v) || 0) * 100);

/**
 * Cash in the drawer by summing the ledger directly: money in paid in cash
 * (+), cash-outs paid in cash (-), promotion payouts paid in cash (-). Table
 * chip movements, voided rows and void audit rows move no drawer cash.
 * `classify` is the ledger's one row classifier (pages/api/cashier.js
 * classifyCashTxType): legacy [CHIP FILL] / [TABLE CREDIT] / [PROMO PAYOUT]
 * rows are stored under another type with a note tag.
 * @param {any[]} rows
 * @param {number} openingBank
 * @param {(row: any) => string} classify
 */
export function rawLedgerDrawer(rows, openingBank, classify) {
  let total = cents(openingBank);
  for (const row of rows || []) {
    if (!row || row.voided_at || row.type === 'void') continue;
    const kind = classify(row);
    if (String(row.payment_method || 'cash').toLowerCase() !== 'cash') continue;
    const amount = cents(row.amount);
    if (['buy_in', 'add_on', 'time_purchase', 'membership'].includes(kind)) total += amount;
    else if (kind === 'cash_out' || kind === 'promo_payout') total -= amount;
  }
  return total / 100;
}

/**
 * Do the figures agree to within one cent? `figures` maps leg -> number (a
 * leg that is absent or null is skipped). The reference is the value most
 * legs share (ties: the raw ledger, then the first leg); every leg more than
 * a cent from it disagrees.
 * @param {Record<string, any>} figures
 * @param {number} [toleranceCents]
 */
export function compareDrawerFigures(figures, toleranceCents = TOLERANCE_CENTS) {
  const present = LEGS.filter((leg) => figures[leg] !== undefined && figures[leg] !== null && Number.isFinite(Number(figures[leg])));
  if (present.length < 2) return { agree: true, reference: null, disagreeing: [], spread: 0, compared: present };
  const values = present.map((leg) => cents(figures[leg]));
  const spread = (Math.max(...values) - Math.min(...values)) / 100;
  if (Math.max(...values) - Math.min(...values) <= toleranceCents) {
    return { agree: true, reference: null, disagreeing: [], spread, compared: present };
  }
  /** @param {number} v */
  const support = (v) => values.filter((w) => Math.abs(w - v) <= toleranceCents).length;
  let refLeg = present.includes('raw_ledger') ? 'raw_ledger' : present[0];
  for (const leg of present) {
    if (support(cents(figures[leg])) > support(cents(figures[refLeg]))) refLeg = leg;
  }
  const ref = cents(figures[refLeg]);
  const disagreeing = present.filter((leg) => Math.abs(cents(figures[leg]) - ref) > toleranceCents);
  return { agree: false, reference: refLeg, disagreeing, spread, compared: present };
}

/**
 * The four figures for one venue's business day.
 * deps: { classify, cashierSummary?, computeDayMoneySummary?, timeZone, rolloverHour }
 * @param {any} db
 * @param {any} venueId
 * @param {string} dayKey
 * @param {Record<string, any>} deps
 */
export async function drawerFiguresForDay(db, venueId, dayKey, deps) {
  const { timeZone, rolloverHour, classify } = deps;
  const range = businessDayRange(dayKey, timeZone, rolloverHour);
  const [rows, settingsRes] = await Promise.all([
    readCageTransactions(db, venueId, range),
    db.from('commander_venue_settings').select('desk_customization').eq('venue_id', venueId).maybeSingle(),
  ]);
  if (settingsRes?.error) throw settingsRes.error;
  if (rows.length === 0) return { activity: false };
  const bank = openingBankForDay(settingsRes?.data || null, dayKey);

  const figures = {};
  const unavailable = {};

  // Cashier page: GET /api/cashier summary for the day.
  if (typeof deps.cashierSummary === 'function') {
    // The raw rows: the Cashier summary classifies them its own way.
    const summary = deps.cashierSummary(rows);
    figures.cashier_summary = expectedDrawerCash({ openingBank: bank ?? 0, netCashFlow: summary?.net_cash_flow });
  } else {
    unavailable.cashier_summary = 'no cashier summary builder was given';
  }

  // Close Day: the day's money summary, then the reconciliation with the
  // recorded bank (what POST /api/close-day computes before a count).
  const dayMoney = await (deps.computeDayMoneySummary || computeDayMoneySummary)(db, venueId, dayKey, { timeZone, rolloverHour });
  figures.close_day = computeCageReconciliation({
    startingBank: dayMoney.cage.opening_bank,
    cashIn: dayMoney.cage.cash_in,
    cashOut: dayMoney.cage.cash_out_cash,
    payouts: dayMoney.cage.promo_payout_cash,
  }).expected_closing_cash;

  // Shift Handoff / Z report.
  figures.z_report = buildCageZReport(rows, bank ?? 0).expected_cash_drawer;

  figures.raw_ledger = roundMoney(rawLedgerDrawer(rows, bank ?? 0, classify));

  return {
    activity: true,
    rows: rows.length,
    opening_bank: bank,
    figures,
    unavailable,
    desk_customization: settingsRes?.data?.desk_customization || null,
  };
}

/** @param {any} val */
function isFiniteNonBool(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return false;
  return Number.isFinite(Number(val));
}

/**
 * Pure audit of desk_customization custody invariants:
 *  1. Cage Vault (`cage_vault` / `vault_state`): balance / cash_bills_usd / chip_counts finite and >= 0
 *  2. Player Markers (`player_markers`): no active marker has remaining < -0.01, original < 0, or remaining - original > 0.01
 *  3. Player Safe-Deposit Chip Boxes (`player_boxes` / `player_chip_boxes` / `chip_boxes`):
 *     balance >= -0.01 and, when complete history/entries array is present, matches signed deposit/withdrawal sum within 1 cent.
 * @param {any} deskCustomization
 */
export function auditDeskCustodyInvariants(deskCustomization) {
  if (!deskCustomization || typeof deskCustomization !== 'object' || Array.isArray(deskCustomization)) {
    return [];
  }
  const tc = deskCustomization.tc_config && typeof deskCustomization.tc_config === 'object'
    ? deskCustomization.tc_config
    : {};
  const issues = [];

  // 1. Cage Vault
  const vault = tc.cage_vault ?? deskCustomization.cage_vault ?? tc.vault_state ?? deskCustomization.vault_state ?? null;
  if (vault && typeof vault === 'object' && !Array.isArray(vault)) {
    let vaultBroken = false;
    let recordedVal = 0;
    if (vault.balance !== undefined && vault.balance !== null) {
      if (!isFiniteNonBool(vault.balance) || Number(vault.balance) < 0) {
        vaultBroken = true;
        recordedVal = isFiniteNonBool(vault.balance) ? Number(vault.balance) : -1;
      }
    }
    if (!vaultBroken && vault.cash_bills_usd !== undefined && vault.cash_bills_usd !== null) {
      if (!isFiniteNonBool(vault.cash_bills_usd) || Number(vault.cash_bills_usd) < 0) {
        vaultBroken = true;
        recordedVal = isFiniteNonBool(vault.cash_bills_usd) ? Number(vault.cash_bills_usd) : -1;
      }
    }
    if (!vaultBroken && vault.chip_counts && typeof vault.chip_counts === 'object' && !Array.isArray(vault.chip_counts)) {
      for (const countVal of Object.values(vault.chip_counts)) {
        if (!isFiniteNonBool(countVal) || Number(countVal) < 0) {
          vaultBroken = true;
          recordedVal = isFiniteNonBool(countVal) ? Number(countVal) : -1;
          break;
        }
      }
    }
    if (vaultBroken) {
      issues.push({
        figures: { recorded: roundMoney(recordedVal), minimum: 0 },
        disagreeing: ['cage_vault'],
        reference: 'minimum',
        spread: roundMoney(Math.abs(recordedVal)),
      });
    }
  }

  // 2. Player Markers
  const markers = tc.player_markers ?? deskCustomization.player_markers ?? null;
  if (Array.isArray(markers)) {
    const inactiveStatuses = new Set(['paid', 'settled', 'void', 'cancelled']);
    for (const m of markers) {
      if (!m || typeof m !== 'object') continue;
      const status = String(m.status || 'active').trim().toLowerCase();
      if (inactiveStatuses.has(status)) continue;
      const rawOriginal = m.original_amount ?? m.amount_usd ?? m.amount ?? 0;
      const rawRemaining = m.remaining_amount ?? m.remaining_usd ?? m.remaining ?? 0;
      const origOk = isFiniteNonBool(rawOriginal);
      const remOk = isFiniteNonBool(rawRemaining);
      const orig = origOk ? Number(rawOriginal) : -1;
      const rem = remOk ? Number(rawRemaining) : -1;
      if (!origOk || !remOk || rem < -0.01 || orig < 0 || rem - orig > 0.01) {
        const spread = roundMoney(Math.max(Math.abs(Math.min(0, rem)), Math.abs(Math.min(0, orig)), Math.max(0, rem - orig)));
        issues.push({
          ...(m.id ? { marker_id: m.id } : {}),
          figures: { remaining_amount: roundMoney(rem), original_amount: roundMoney(orig) },
          disagreeing: ['player_markers'],
          reference: 'original_amount',
          spread,
        });
      }
    }
  }

  // 3. Player Safe-Deposit Chip Boxes
  const boxes =
    tc.player_boxes ??
    tc.player_chip_boxes ??
    tc.chip_boxes ??
    deskCustomization.player_boxes ??
    deskCustomization.player_chip_boxes ??
    deskCustomization.chip_boxes ??
    null;
  if (Array.isArray(boxes)) {
    for (const box of boxes) {
      if (!box || typeof box !== 'object') continue;
      const balOk = isFiniteNonBool(box.balance ?? 0);
      const bal = balOk ? Number(box.balance ?? 0) : -1;
      if (!balOk || bal < -0.01) {
        issues.push({
          ...(box.id ? { box_id: box.id } : {}),
          ...(box.box_number ? { box_number: box.box_number } : {}),
          figures: { recorded: roundMoney(bal), minimum: 0 },
          disagreeing: ['player_chip_boxes'],
          reference: 'minimum',
          spread: roundMoney(Math.abs(bal)),
        });
        continue;
      }

      const rawEntries = Array.isArray(box.history)
        ? box.history
        : (Array.isArray(box.entries) ? box.entries : null);
      const isTruncated =
        box.history_truncated === true ||
        box.entries_truncated === true ||
        box.truncated === true;

      if (rawEntries && !isTruncated) {
        let sumCents = isFiniteNonBool(box.opening_balance) ? cents(box.opening_balance) : 0;
        let malformedEntry = false;
        for (const entry of rawEntries) {
          if (!entry || typeof entry !== 'object') continue;
          if (entry.signed_amount !== undefined) {
            if (!isFiniteNonBool(entry.signed_amount)) {
              malformedEntry = true;
              break;
            }
            sumCents += cents(entry.signed_amount);
            continue;
          }
          const act = String(entry.action ?? entry.type ?? '').trim().toLowerCase();
          if (!isFiniteNonBool(entry.amount ?? 0)) {
            malformedEntry = true;
            break;
          }
          const amtCents = cents(entry.amount ?? 0);
          if (act === 'deposit') {
            sumCents += amtCents;
          } else if (act === 'withdraw' || act === 'withdrawal' || act === 'close') {
            sumCents -= amtCents;
          }
        }
        const recomputed = sumCents / 100;
        if (malformedEntry || Math.abs(cents(bal) - sumCents) > TOLERANCE_CENTS) {
          issues.push({
            ...(box.id ? { box_id: box.id } : {}),
            ...(box.box_number ? { box_number: box.box_number } : {}),
            figures: { recorded: roundMoney(bal), recomputed: roundMoney(recomputed) },
            disagreeing: ['player_chip_boxes'],
            reference: 'recomputed',
            spread: roundMoney(Math.abs(bal - recomputed)),
          });
        }
      }
    }
  }

  return issues;
}

/** Members a Title 31 comparison runs on concurrently (one history read each). */
const TITLE31_MEMBER_BATCH = 8;

/**
 * A member's raw Title 31 sides for the rows given: every non-voided row whose
 * note carries the member's tag, by its stored type (the Title 31 cash-in and
 * cash-out type lists), paid in cash, amount above 0. Deliberately not the
 * Title 31 code's own classifier or ownership rule: it is the independent leg.
 * Returns { cash_in, cash_out } in dollars.
 * @param {any[]} rows
 * @param {any} memberId
 */
export function rawMemberTitle31Cash(rows, memberId) {
  const member = normalizeMemberId(String(memberId ?? ''));
  let cashIn = 0;
  let cashOut = 0;
  if (!member) return { cash_in: 0, cash_out: 0 };
  for (const row of rows || []) {
    if (!row || row.voided_at || memberTagOf(row.notes) !== member) continue;
    if (String(row.payment_method || 'cash').trim().toLowerCase() !== 'cash') continue;
    const amount = cents(row.amount);
    if (amount <= 0) continue;
    const type = String(row.type || '').toLowerCase();
    if (TITLE31_CASH_IN_TYPES.includes(type)) cashIn += amount;
    else if (TITLE31_CASH_OUT_TYPES.includes(type)) cashOut += amount;
  }
  return { cash_in: cashIn / 100, cash_out: cashOut / 100 };
}

/**
 * The members a day's Title 31 comparison covers: everyone a row is tagged to,
 * and everyone the Title 31 code ties a row to through `linked` (the map
 * resolveLinkedMembers returns; values that are not member ids are skipped).
 * @param {any[]} rows
 * @param {any} linked
 */
export function title31MembersOfDay(rows, linked) {
  const members = new Set();
  for (const row of rows || []) {
    const tagged = memberTagOf(row?.notes);
    if (tagged) members.add(tagged);
  }
  for (const value of (linked instanceof Map ? linked.values() : [])) {
    const id = normalizeMemberId(String(value ?? ''));
    if (id) members.add(id);
  }
  return [...members].sort();
}

/**
 * Compare one member's two pairs of totals. Pure. `title31` and `raw` are
 * { cash_in, cash_out }. Returns null when both sides agree within the
 * tolerance, else { figures, disagreeing, direction, spread }.
 * @param {any} title31
 * @param {any} raw
 * @param {number} [toleranceCents]
 */
export function compareMemberTitle31(title31, raw, toleranceCents = TOLERANCE_CENTS) {
  /** @type {Record<string, number>} */
  const figures = {
    title31_cash_in: roundMoney(title31?.cash_in || 0),
    raw_cash_in: roundMoney(raw?.cash_in || 0),
    title31_cash_out: roundMoney(title31?.cash_out || 0),
    raw_cash_out: roundMoney(raw?.cash_out || 0),
  };
  const disagreeing = [];
  /** @type {Record<string, string>} */
  const direction = {};
  let spread = 0;
  for (const side of ['cash_in', 'cash_out']) {
    const diff = cents(figures[`title31_${side}`]) - cents(figures[`raw_${side}`]);
    if (Math.abs(diff) <= toleranceCents) continue;
    disagreeing.push(`title31_${side}`);
    direction[side] = diff > 0 ? 'title31_higher' : 'raw_higher';
    spread = Math.max(spread, Math.abs(diff) / 100);
  }
  return disagreeing.length ? { figures, disagreeing, direction, spread } : null;
}

/**
 * Every member's Title 31 totals for one venue-day, both ways.
 * `title31` = { columns, resolveLinkedMembers, ownerOf, aggregate, historyLimit }
 * from pages/api/cashier/title31.js. Returns the member findings (without the
 * venue and day) and how many members were compared.
 * @param {any} db
 * @param {any} venueId
 * @param {any} range
 * @param {any} title31
 */
export async function title31ByMemberForDay(db, venueId, range, title31) {
  const rows = await readSnapshotRows(() => db.from('commander_cash_transactions')
    .select(title31.columns)
    .eq('venue_id', venueId)
    .is('voided_at', null)
    .gte('created_at', range.start)
    .lt('created_at', range.end));
  if (!rows.length) return { members: 0, findings: [] };
  const linked = await title31.resolveLinkedMembers(db, venueId, rows);
  const members = title31MembersOfDay(rows, linked);
  const compared = await runInBatches(members, TITLE31_MEMBER_BATCH, async (memberId) => {
    // The member's settlement receipts, read exactly as the Title 31 member check reads them.
    const { data, error } = await db.rpc('commander_member_cashier_history', { p_venue: venueId, p_member: memberId, p_limit: title31.historyLimit });
    if (error) throw error;
    const ownerOf = title31.ownerOf(memberId, new Set((data || []).map((/** @type {any} */ r) => r.id)), linked);
    const own = title31.aggregate(rows.filter((row) => ownerOf(row) === memberId), memberId, 'Member', 'member');
    const diff = compareMemberTitle31(own ? { cash_in: own.cash_in, cash_out: own.cash_out } : null, rawMemberTitle31Cash(rows, memberId));
    return diff ? { member_id: memberId, ...diff } : null;
  });
  return { members: members.length, findings: compared.filter(Boolean) };
}

/**
 * Venues with any cage row in the look-back window.
 * @param {any} db
 * @param {Date} now
 */
export async function venuesWithRecentCageActivity(db, now) {
  const since = new Date(now.getTime() - ACTIVITY_LOOKBACK_HOURS * 3600 * 1000).toISOString();
  const rows = await readSnapshotRows(() => db.from('commander_cash_transactions')
    .select('id, venue_id')
    .gte('created_at', since)
    .lt('created_at', now.toISOString()));
  return [...new Set(rows.map((r) => r.venue_id).filter((v) => v !== null && v !== undefined))]
    .sort((a, b) => Number(a) - Number(b));
}

/**
 * Run the check. Returns { ok, checked, findings, errors, legs_unavailable }.
 * A venue whose figures cannot be read is an error, and errors fail the run
 * like findings do: a check that could not run is not a check that passed.
 * @param {any} db
 * @param {Record<string, any>} [deps]
 */
export async function runCageReconciliation(db, deps = {}) {
  const now = deps.now ? new Date(deps.now()) : new Date();
  const contextFor = deps.fetchVenueBusinessContext || fetchVenueBusinessContext;
  if (typeof deps.classify !== 'function') throw new TypeError('runCageReconciliation needs the ledger classifier');
  const venues = await venuesWithRecentCageActivity(db, now);
  /** @type {any[]} */
  const results = await runInBatches(venues, 4, async (venueId) => {
    try {
      const { timeZone, rolloverHour } = await contextFor(db, venueId);
      const dayKey = addDaysToKey(businessDateKey(now, timeZone, rolloverHour), -1) || '';
      const day = await drawerFiguresForDay(db, venueId, dayKey, { ...deps, timeZone, rolloverHour });
      if (!day.activity) return { venueId, dayKey, skipped: true };
      const verdict = compareDrawerFigures(day.figures || {});
      const drawers = deps.drawerRecords ? await deps.drawerRecords(db, venueId, dayKey) : [];
      const title31 = deps.title31
        ? await title31ByMemberForDay(db, venueId, businessDayRange(dayKey, timeZone, rolloverHour), deps.title31)
        : null;
      return { venueId, dayKey, day, verdict, drawers, title31 };
    } catch (err) {
      return { venueId, error: String(/** @type {any} */ (err)?.message || err).slice(0, 240) };
    }
  });

  const findings = [];
  const errors = [];
  const legsUnavailable = {};
  let checked = 0;
  let membersCompared = 0;
  if (!deps.title31) legsUnavailable.title31_by_member = 'no Title 31 reader was given';
  for (const r of results) {
    if (r.error) { errors.push({ venue_id: r.venueId, error: r.error }); continue; }
    if (r.skipped) continue;
    checked += 1;
    Object.assign(legsUnavailable, r.day.unavailable);
    // A cashier's closed drawer whose recorded figure no longer follows from its rows.
    for (const d of r.drawers) {
      findings.push({
        venue_id: r.venueId, business_date: r.dayKey, drawer_id: d.drawer_id,
        figures: { recorded: d.recorded, recomputed: d.recomputed },
        disagreeing: [`${d.staff_name} drawer`], reference: 'recomputed', spread: Math.abs(d.recorded - d.recomputed),
      });
    }
    if (!r.verdict.agree) {
      findings.push({
        venue_id: r.venueId,
        business_date: r.dayKey,
        figures: r.day.figures,
        opening_bank: r.day.opening_bank,
        disagreeing: r.verdict.disagreeing,
        reference: r.verdict.reference,
        spread: r.verdict.spread,
      });
    }
    if (r.title31) {
      membersCompared += r.title31.members;
      for (const m of r.title31.findings) {
        findings.push({ venue_id: r.venueId, business_date: r.dayKey, check: 'title31_by_member', reference: 'raw_ledger', ...m });
      }
    }
    for (const custodyIssue of auditDeskCustodyInvariants(r.day.desk_customization)) {
      findings.push({
        venue_id: r.venueId,
        business_date: r.dayKey,
        ...custodyIssue,
      });
    }
  }
  return {
    ok: findings.length === 0 && errors.length === 0,
    venues_seen: venues.length,
    checked,
    title31_members_compared: membersCompared,
    findings,
    errors,
    legs_unavailable: legsUnavailable,
    runbook: RUNBOOK_PATH,
  };
}
