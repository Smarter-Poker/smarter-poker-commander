/**
 * Cage vault of the practice room: the vault count, drop boxes and player
 * markers (the rules of pages/api/cashier/vault-markers.js). As in the real
 * cage a marker and its repayment move the vault's receivables, not the ledger.
 */
import {
  DEFAULT_DROP_TOLERANCE_USD, DEFAULT_MARKER_DUAL_SIGNOFF_USD, DEFAULT_VAULT_DENOMINATIONS,
  calculateVaultBalance, computeMarkerAgeing, evaluateMarkerRequest, reconcileDropBox,
} from '../cageVault';
import {
  VALID_PAYMENT_METHODS, MAX_DROP_RECONCILIATIONS, MAX_MARKER_AMOUNT_USD, MAX_MONEY_USD, MAX_OPEN_MARKERS, boundedMoney,
  findPlayerOutstandingUsd, isOpenMarker, normalizeLookupName, roundMoney, resolveServerMarkerLimit, sanitizeChipCounts, trimMarkerLedger,
} from '../markerRules';
import { VAULT_KEYED_ACTIONS, findVaultReplay, readVaultRequestKey, stampVaultRequest } from '../cashier/vaultRequestKeys';
import { evaluateMemberExclusionRecord } from '../selfExclusionGuard';
import { DAY_MS, PRACTICE_MANAGER, PRACTICE_PIN, PRACTICE_VENUE_ID, nameOf, ok, refuse, text } from './answers';

export function vaultDesk(room) {
  const { members, cashier, today, at, now, newId, findMember, finish } = room;
  const actor = cashier.display_name;
  const state = {
    vault: { chip_counts: sanitizeChipCounts({ 1: 500, 5: 2000, 25: 1200, 100: 400, 500: 40 }), cash_bills_usd: 25000, updated_at: at(-5 * 3600000), updated_by: 'Opening Shift', note: '' },
    drops: [],
    markers: [],
  };
  const newMarker = (fields) => ({
    id: newId(), marker_number: `MRK-P${String(state.markers.length + 1).padStart(3, '0')}`, venue_id: PRACTICE_VENUE_ID, member_id: null, member_link: 'name_only',
    member_limit_usd: 5000, server_policy_limit_usd: 5000, credit_limit_override: false, repaid_usd: 0, status: 'active', business_date: today,
    issued_at: at(), issued_by: actor, paid_at: null, updated_at: at(), requires_manager_pin: false, manager_pin_verified: false, manager_pin_actor: null, note: '', repayments: [],
    ...fields, remaining_usd: fields.amount_usd,
  });
  const chip = members.find((m) => m.first_name === 'Chip');
  state.markers.push(newMarker({ member_id: chip.id, member_link: 'member_id', player_name: nameOf(chip), amount_usd: 300, issued_at: at(-9 * DAY_MS), issued_by: 'Practice Manager' }));
  state.markers.push(newMarker({ player_name: 'Walter Walk-Up', amount_usd: 200, issued_at: at(-2 * DAY_MS), issued_by: 'Practice Manager' }));

  const snapshot = () => {
    const marker_ageing = computeMarkerAgeing(state.markers, now());
    return {
      marker_ageing,
      vault_balance: calculateVaultBalance({ chipCounts: state.vault.chip_counts, cashBillsUsd: state.vault.cash_bills_usd, markerReceivablesUsd: marker_ageing.totalOutstandingUsd }),
      vault_state: state.vault, drop_reconciliations: state.drops, player_markers: state.markers,
    };
  };
  const done = (task, extra = {}) => { finish(task); return ok({ venue_id: PRACTICE_VENUE_ID, business_date: today, ...snapshot(), ...extra }); };

  const readVault = () => ok({
    venue_id: PRACTICE_VENUE_ID, business_date: today, ...snapshot(), default_denominations: DEFAULT_VAULT_DENOMINATIONS,
    default_member_limit_usd: resolveServerMarkerLimit({}, null, '').serverPolicyLimitUsd, dual_signoff_threshold_usd: DEFAULT_MARKER_DUAL_SIGNOFF_USD, drop_tolerance_usd: DEFAULT_DROP_TOLERANCE_USD,
  });

  /** A refusal, or null once a manager other than the cashier has signed. */
  function managerSigns(body, needed, data) {
    const pin = String(body.manager_pin ?? '').trim();
    if (!pin) return refuse(403, needed, 'MANAGER_PIN_REQUIRED', { data });
    return pin === PRACTICE_PIN ? null : refuse(403, 'Invalid Manager PIN', 'INVALID_MANAGER_PIN');
  }

  function saveCount(body) {
    const cash = Number(body.cash_bills_usd ?? state.vault.cash_bills_usd);
    if (!Number.isFinite(cash) || cash < 0 || cash > MAX_MONEY_USD) return refuse(400, 'Cash Bills Amount Must Be Zero Or Greater');
    state.vault = { chip_counts: sanitizeChipCounts(body.chip_counts ?? state.vault.chip_counts), cash_bills_usd: roundMoney(cash), updated_at: at(), updated_by: actor, note: text(body.note, 300) };
    return done('vault');
  }

  function recordDrop(body) {
    const money = (key) => Number(body[key] ?? 0);
    const asked = {
      expectedTableDropUsd: money('expected_table_drop_usd'), countedDropUsd: money('counted_drop_usd'), tableOpenersUsd: money('table_openers_usd'),
      tableClosersUsd: money('table_closers_usd'), fillsUsd: money('fills_usd'), creditsUsd: money('credits_usd'),
    };
    if (![asked.expectedTableDropUsd, asked.countedDropUsd].every((n) => Number.isFinite(n) && n >= 0)) return refuse(400, 'Expected Drop And Counted Drop Must Be Valid Non-Negative Amounts');
    if (!Object.values(asked).every(boundedMoney)) return refuse(400, 'Drop Amounts Must Be Between Zero And The Room Maximum', 'AMOUNT_OUT_OF_RANGE');
    // A request may only tighten the room's tolerance.
    const tolerance = Number(body.tolerance_usd ?? NaN);
    const calc = reconcileDropBox({ ...asked, toleranceUsd: tolerance >= 0 ? Math.min(tolerance, DEFAULT_DROP_TOLERANCE_USD) : DEFAULT_DROP_TOLERANCE_USD });
    const unsigned = calc.requiresManagerSignoff && managerSigns(body, 'Manager PIN Required For Drop Variance Above Tolerance', { reconciliation: calc });
    if (unsigned) return unsigned;
    const table = Number.parseInt(body.table_number, 10);
    const drop = {
      id: newId(), venue_id: PRACTICE_VENUE_ID, business_date: today, table_number: table > 0 ? table : null, shift_label: text(body.shift_label, 60) || 'Main Shift',
      expected_table_drop_usd: calc.expectedTableDropUsd, counted_drop_usd: calc.countedDropUsd, table_openers_usd: calc.tableOpenersUsd, table_closers_usd: calc.tableClosersUsd,
      fills_usd: calc.fillsUsd, credits_usd: calc.creditsUsd, tolerance_usd: calc.toleranceUsd, net_table_chip_delta: calc.netTableChipDelta, variance_usd: calc.varianceUsd,
      abs_variance_usd: calc.absVarianceUsd, status: calc.status, within_tolerance: calc.withinTolerance, requires_manager_signoff: calc.requiresManagerSignoff,
      manager_signoff_verified: calc.requiresManagerSignoff, manager_signoff_actor: calc.requiresManagerSignoff ? PRACTICE_MANAGER : null, note: text(body.note, 300), recorded_by: actor, created_at: at(),
    };
    state.drops = [drop, ...state.drops].slice(0, MAX_DROP_RECONCILIATIONS);
    return done('drop', { reconciliation: drop, calculation: calc });
  }

  function issueMarker(body) {
    const typed = String(body.player_name ?? '').trim().slice(0, 120);
    if (!typed) return refuse(400, 'Player Name Required');
    const hasLimit = body.member_limit_usd !== undefined;
    const asked = Number(body.requested_amount_usd ?? 0);
    if (hasLimit && !boundedMoney(body.member_limit_usd)) return refuse(400, 'Credit Limit Must Be Between Zero And The Room Maximum', 'AMOUNT_OUT_OF_RANGE');
    if (Number.isFinite(asked) && asked > MAX_MARKER_AMOUNT_USD) return refuse(400, 'Marker Amount Exceeds The Per-Marker Maximum', 'MARKER_AMOUNT_TOO_LARGE');
    if (state.markers.filter(isOpenMarker).length >= MAX_OPEN_MARKERS) return refuse(409, 'The Room Has Reached Its Open Marker Limit, Settle Markers Before Issuing More', 'OPEN_MARKER_LIMIT');
    const linked = body.member_id ? findMember(body.member_id) : null;
    if (body.member_id && !linked) return refuse(404, 'Member Not Found At This Venue', 'MEMBER_NOT_FOUND');
    // A typed name never links the marker, but everyone who carries it is checked.
    const checked = linked ? [linked] : members.filter((m) => normalizeLookupName(nameOf(m)) === normalizeLookupName(typed));
    const barred = checked.map((member) => evaluateMemberExclusionRecord({ member, nowMs: now() })).find((verdict) => verdict.excluded);
    if (barred) return refuse(403, barred.reason, 'PLAYER_SELF_EXCLUDED');
    const strictest = checked[0] || null;
    const player_name = strictest ? nameOf(strictest) : typed;
    const owed = findPlayerOutstandingUsd(state.markers, strictest?.id, player_name, [typed]);
    const policy = resolveServerMarkerLimit({}, strictest?.id, player_name);
    const wanted = hasLimit ? roundMoney(body.member_limit_usd) : policy.serverPolicyLimitUsd;
    const base = Math.min(wanted, policy.serverPolicyLimitUsd);
    const most = Math.min(wanted, policy.venueHardMaxLimitUsd);
    const projected = roundMoney(owed + asked);
    const override = asked > 0 && projected > base && wanted > policy.serverPolicyLimitUsd && projected <= most;
    const evaluation = evaluateMarkerRequest({ memberLimitUsd: override ? most : base, currentOutstandingUsd: owed, requestedAmountUsd: asked, dualSignoffThresholdUsd: DEFAULT_MARKER_DUAL_SIGNOFF_USD });
    if (!evaluation.allowed) return refuse(400, evaluation.code === 'CREDIT_LIMIT_EXCEEDED' ? 'Marker Request Exceeds Player Credit Limit' : 'Valid Marker Amount Required', evaluation.code, { data: { evaluation, server_policy_limit_usd: policy.serverPolicyLimitUsd } });
    const signed = evaluation.requiresManagerPin || override;
    const unsigned = signed && managerSigns(body, override ? 'Manager Override PIN Required To Exceed Server Credit Limit' : 'Manager PIN Required For Marker At Or Above Threshold', { evaluation: { ...evaluation, requiresManagerPin: true }, requires_credit_limit_override: override });
    if (unsigned) return unsigned;
    const marker = newMarker({
      member_id: linked?.id || null, member_link: linked ? 'member_id' : 'name_only', player_name, member_limit_usd: evaluation.memberLimitUsd, server_policy_limit_usd: policy.serverPolicyLimitUsd,
      credit_limit_override: override, amount_usd: evaluation.requestedAmountUsd, requires_manager_pin: signed, manager_pin_verified: signed, manager_pin_actor: signed ? PRACTICE_MANAGER : null, note: text(body.note, 300),
    });
    state.markers = trimMarkerLedger([marker, ...state.markers]);
    return done('marker', { marker, evaluation });
  }

  function repayMarker(body) {
    const id = String(body.marker_id ?? '').trim();
    if (!id) return refuse(400, 'Marker ID Required');
    const marker = state.markers.find((m) => m.id === id);
    if (!marker) return refuse(404, 'Player Marker Not Found');
    if (!marker.member_id && body.identity_confirmed !== true) return refuse(409, 'This Marker Has A Name Only. Confirm The Player\'s Identity Before Recording A Repayment.', 'IDENTITY_CONFIRMATION_REQUIRED');
    if (!isOpenMarker(marker)) return refuse(400, 'Player Marker Already Paid');
    const amount = roundMoney(body.amount_usd);
    if (!Number.isFinite(Number(body.amount_usd)) || amount <= 0) return refuse(400, 'Valid Repayment Amount Required');
    if (amount > marker.remaining_usd) return refuse(400, 'Repayment Amount Exceeds Remaining Marker Balance');
    const method = String(body.payment_method ?? 'cash').trim().toLowerCase();
    const repayment = {
      id: newId(), amount_usd: amount, payment_method: VALID_PAYMENT_METHODS.has(method) ? method : 'cash', business_date: today, recorded_by: actor, recorded_at: at(), note: text(body.note, 300),
      ...(marker.member_id ? {} : { identity_confirmed_by: actor }),
    };
    marker.repaid_usd = roundMoney(marker.repaid_usd + amount);
    marker.remaining_usd = roundMoney(marker.remaining_usd - amount);
    marker.repayments.push(repayment);
    Object.assign(marker, { updated_at: at(), ...(marker.remaining_usd === 0 ? { status: 'paid', paid_at: at() } : {}) });
    return done('marker', { marker, repayment });
  }

  const actions = { update_vault: saveCount, reconcile_drop: recordDrop, issue_marker: issueMarker, repay_marker: repayMarker };
  /** One press is one record: the key is kept on the record it made, as the real route keeps it (vaultRequestKeys.js). */
  function workVault(body, headers) {
    const { action } = body;
    const { key, invalid } = readVaultRequestKey({ headers, body });
    if (invalid || (VAULT_KEYED_ACTIONS.has(action) && !key)) return refuse(400, 'Refresh The Cashier Before Recording This', 'IDEMPOTENCY_KEY_REQUIRED');
    const before = findVaultReplay({ key, action, body, drops: state.drops, markers: state.markers });
    if (before && !before.same) return refuse(409, 'This Request Was Already Used For Another Vault Entry', 'IDEMPOTENCY_KEY_REUSED');
    if (before) return ok({ venue_id: PRACTICE_VENUE_ID, business_date: today, ...snapshot(), ...before.record }, { replayed: true });
    if (!Object.hasOwn(actions, action)) return refuse(400, 'Invalid Vault Or Marker Action');
    const answer = actions[action](body);
    if (answer.body.success) stampVaultRequest({ key, action, body, nextDrops: state.drops, nextMarkers: state.markers, responseExtras: answer.body.data });
    return answer;
  }

  return { readVault, workVault, vault: state };
}
