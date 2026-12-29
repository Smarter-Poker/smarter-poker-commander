// @ts-check
/**
 * Cage Vault, Drop-Box Reconciliation & Player Marker Mutation Builders
 * Extracted from `pages/api/cashier/vault-markers.js` (Phase 3 decomposition).
 */
import crypto from 'node:crypto';
import { normalizeDualApprovalThresholds } from '../auditChain';
import {
  DEFAULT_MARKER_DUAL_SIGNOFF_USD,
  calculateVaultBalance,
  reconcileDropBox,
  evaluateMarkerRequest,
  computeMarkerAgeing,
} from '../cageVault';
import {
  MAX_DROP_RECONCILIATIONS,
  MAX_MONEY_USD,
  VALID_PAYMENT_METHODS,
  boundedMoney,
  buildMarkerNumber,
  isSameStaffPerson,
  roundMoney,
  sanitizeChipCounts,
  trimMarkerLedger,
} from './vaultMarkersHelpers';

export function buildUpdateVaultMutation({
  body,
  venue_id,
  businessDate,
  actor,
  nowIso,
  cleanNote,
  currentVaultState,
  nextMarkers,
}) {
  const rawCash = body.cash_bills_usd ?? body.cashBillsUsd ?? currentVaultState.cash_bills_usd;
  const parsedCash = Number(rawCash);
  if (!Number.isFinite(parsedCash) || parsedCash < 0 || parsedCash > MAX_MONEY_USD) {
    return {
      refusal: {
        status: 400,
        body: { success: false, error: 'Cash Bills Amount Must Be Zero Or Greater' },
      },
    };
  }

  const rawCounts = body.chip_counts ?? body.chipCounts ?? currentVaultState.chip_counts;
  const cleanCounts = sanitizeChipCounts(rawCounts);
  const cleanCash = roundMoney(parsedCash);

  const nextVaultState = {
    chip_counts: cleanCounts,
    cash_bills_usd: cleanCash,
    updated_at: nowIso,
    updated_by: actor,
    note: cleanNote,
  };

  const markerAgeing = computeMarkerAgeing(nextMarkers);
  const vaultBalance = calculateVaultBalance({
    chipCounts: nextVaultState.chip_counts,
    cashBillsUsd: nextVaultState.cash_bills_usd,
    markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
  });

  return {
    nextVaultState,
    auditAction: 'cage_vault_updated',
    auditTargetType: 'cage_vault',
    auditTargetId: String(venue_id),
    auditTargetName: 'Main Cage Vault',
    auditMetadata: {
      business_date: businessDate,
      total_chips_usd: vaultBalance.totalChipsUsd,
      cash_bills_usd: vaultBalance.cashBillsUsd,
      marker_receivables_usd: vaultBalance.markerReceivablesUsd,
      total_cage_bankroll_usd: vaultBalance.totalCageBankrollUsd,
      chip_counts: cleanCounts,
      note: cleanNote || null,
    },
    responseExtras: {
      vault_state: nextVaultState,
      vault_balance: vaultBalance,
      marker_ageing: markerAgeing,
    },
  };
}

export async function buildReconcileDropMutation({
  supabase,
  res,
  body,
  venue_id,
  businessDate,
  staff,
  actor,
  nowIso,
  cleanNote,
  managerPinInput,
  currentTcConfig,
  nextVaultState,
  nextDrops,
  nextMarkers,
  verifyManagerPin,
}) {
  const expectedTableDropUsd = Number(body.expected_table_drop_usd ?? body.expectedTableDropUsd ?? 0);
  const countedDropUsd = Number(body.counted_drop_usd ?? body.countedDropUsd ?? 0);
  const tableOpenersUsd = Number(body.table_openers_usd ?? body.tableOpenersUsd ?? 0);
  const tableClosersUsd = Number(body.table_closers_usd ?? body.tableClosersUsd ?? 0);
  const fillsUsd = Number(body.fills_usd ?? body.fillsUsd ?? 0);
  const creditsUsd = Number(body.credits_usd ?? body.creditsUsd ?? 0);

  const roomToleranceUsd = normalizeDualApprovalThresholds(
    currentTcConfig.dual_approval_thresholds,
  ).variance_tolerance_usd;
  const requestedToleranceUsd =
    body.tolerance_usd !== undefined || body.toleranceUsd !== undefined
      ? Number(body.tolerance_usd ?? body.toleranceUsd)
      : NaN;
  const toleranceUsd =
    Number.isFinite(requestedToleranceUsd) && requestedToleranceUsd >= 0
      ? Math.min(requestedToleranceUsd, roomToleranceUsd)
      : roomToleranceUsd;

  if (
    !Number.isFinite(expectedTableDropUsd) ||
    !Number.isFinite(countedDropUsd) ||
    expectedTableDropUsd < 0 ||
    countedDropUsd < 0
  ) {
    return {
      refusal: {
        status: 400,
        body: {
          success: false,
          error: 'Expected Drop And Counted Drop Must Be Valid Non-Negative Amounts',
        },
      },
    };
  }
  if (![expectedTableDropUsd, countedDropUsd, tableOpenersUsd, tableClosersUsd, fillsUsd, creditsUsd].every(boundedMoney)) {
    return {
      refusal: {
        status: 400,
        body: {
          success: false,
          code: 'AMOUNT_OUT_OF_RANGE',
          error: 'Drop Amounts Must Be Between Zero And The Room Maximum',
        },
      },
    };
  }

  const calc = reconcileDropBox({
    expectedTableDropUsd,
    countedDropUsd,
    tableOpenersUsd,
    tableClosersUsd,
    fillsUsd,
    creditsUsd,
    toleranceUsd,
  });

  let managerSignoffVerified = false;
  let managerSignoffActor = null;

  if (calc.requiresManagerSignoff) {
    if (!String(managerPinInput || '').trim()) {
      return {
        refusal: {
          status: 403,
          body: {
            success: false,
            error: 'Manager PIN Required For Drop Variance Above Tolerance',
            code: 'MANAGER_PIN_REQUIRED',
            data: { reconciliation: calc },
          },
        },
      };
    }

    const pinCheck = await verifyManagerPin(supabase, venue_id, managerPinInput, staff);
    if (!pinCheck.verified) {
      if (pinCheck.refusal?.retryAfter) res.setHeader('Retry-After', pinCheck.refusal.retryAfter);
      return {
        refusal: {
          status: pinCheck.refusal ? pinCheck.refusal.status : 403,
          body: {
            success: false,
            error: pinCheck.error || 'Invalid Manager PIN',
            code: pinCheck.refusal ? pinCheck.refusal.code : 'INVALID_MANAGER_PIN',
          },
        },
      };
    }
    if (isSameStaffPerson(staff, pinCheck)) {
      return {
        refusal: {
          status: 403,
          body: {
            success: false,
            code: 'CO_SIGNER_IS_REQUESTER',
            error: 'A Different Manager Must Co-Sign This Action',
          },
        },
      };
    }

    managerSignoffVerified = true;
    managerSignoffActor = pinCheck.actorName;
  }

  const rawTable = body.table_number ?? body.tableNumber;
  const parsedTable =
    rawTable !== undefined && rawTable !== null && String(rawTable).trim() !== ''
      ? parseInt(String(rawTable), 10)
      : null;
  const cleanShift = typeof body.shift_label === 'string'
    ? body.shift_label.trim().slice(0, 60)
    : typeof body.shiftLabel === 'string'
      ? body.shiftLabel.trim().slice(0, 60)
      : 'Main Shift';

  const recordId = crypto.randomUUID();
  const savedDrop = {
    id: recordId,
    venue_id,
    business_date: businessDate,
    table_number: parsedTable !== null && Number.isFinite(parsedTable) && parsedTable > 0 ? parsedTable : null,
    shift_label: cleanShift || 'Main Shift',
    expected_table_drop_usd: calc.expectedTableDropUsd,
    counted_drop_usd: calc.countedDropUsd,
    table_openers_usd: calc.tableOpenersUsd,
    table_closers_usd: calc.tableClosersUsd,
    fills_usd: calc.fillsUsd,
    credits_usd: calc.creditsUsd,
    tolerance_usd: calc.toleranceUsd,
    net_table_chip_delta: calc.netTableChipDelta,
    variance_usd: calc.varianceUsd,
    abs_variance_usd: calc.absVarianceUsd,
    status: calc.status,
    within_tolerance: calc.withinTolerance,
    requires_manager_signoff: calc.requiresManagerSignoff,
    manager_signoff_verified: managerSignoffVerified,
    manager_signoff_actor: managerSignoffActor,
    note: cleanNote,
    recorded_by: actor,
    created_at: nowIso,
  };

  const updatedDrops = [savedDrop, ...nextDrops].slice(0, MAX_DROP_RECONCILIATIONS);
  const markerAgeing = computeMarkerAgeing(nextMarkers);
  const vaultBalance = calculateVaultBalance({
    chipCounts: nextVaultState.chip_counts,
    cashBillsUsd: nextVaultState.cash_bills_usd,
    markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
  });

  return {
    nextDrops: updatedDrops,
    auditAction: 'drop_box_reconciled',
    auditTargetType: 'drop_box_reconciliation',
    auditTargetId: recordId,
    auditTargetName: savedDrop.table_number
      ? `Table ${savedDrop.table_number} Drop Box`
      : 'Room Drop Box',
    auditMetadata: {
      business_date: businessDate,
      table_number: savedDrop.table_number,
      expected_table_drop_usd: calc.expectedTableDropUsd,
      counted_drop_usd: calc.countedDropUsd,
      variance_usd: calc.varianceUsd,
      status: calc.status,
      within_tolerance: calc.withinTolerance,
      requires_manager_signoff: calc.requiresManagerSignoff,
      manager_signoff_verified: managerSignoffVerified,
      manager_signoff_actor: managerSignoffActor,
      note: cleanNote || null,
    },
    responseExtras: {
      reconciliation: savedDrop,
      calculation: calc,
      drop_reconciliations: updatedDrops,
      vault_balance: vaultBalance,
      marker_ageing: markerAgeing,
    },
  };
}

export async function evaluateIssueMarkerApproval({
  supabase,
  res,
  body,
  venue_id,
  staff,
  managerPinInput,
  hasClientLimit,
  rawClientLimit,
  requestedAmountUsd,
  ledgerOutstandingUsd,
  serverLimitPolicy,
  verifyManagerPin,
}) {
  const requestedSignoffThresholdUsd =
    body.dual_signoff_threshold_usd !== undefined || body.dualSignoffThresholdUsd !== undefined
      ? Number(body.dual_signoff_threshold_usd ?? body.dualSignoffThresholdUsd)
      : NaN;
  const dualSignoffThresholdUsd =
    Number.isFinite(requestedSignoffThresholdUsd) && requestedSignoffThresholdUsd >= 0
      ? Math.min(requestedSignoffThresholdUsd, DEFAULT_MARKER_DUAL_SIGNOFF_USD)
      : DEFAULT_MARKER_DUAL_SIGNOFF_USD;

  const explicitOutstanding = Number(body.current_outstanding_usd ?? body.currentOutstandingUsd);
  const currentOutstandingUsd =
    ledgerOutstandingUsd > 0
      ? ledgerOutstandingUsd
      : Number.isFinite(explicitOutstanding) && explicitOutstanding >= 0
        ? roundMoney(explicitOutstanding)
        : 0;

  const clientRequestedLimitUsd = hasClientLimit
    ? roundMoney(rawClientLimit)
    : serverLimitPolicy.serverPolicyLimitUsd;
  const baseEffectiveLimitUsd = roundMoney(
    Math.min(clientRequestedLimitUsd, serverLimitPolicy.serverPolicyLimitUsd),
  );
  const maxOverridableLimitUsd = roundMoney(
    Math.min(clientRequestedLimitUsd, serverLimitPolicy.venueHardMaxLimitUsd),
  );
  const cleanRequestedAmount = Number.isFinite(requestedAmountUsd)
    ? roundMoney(requestedAmountUsd)
    : NaN;
  const projectedOutstandingUsd = Number.isFinite(cleanRequestedAmount)
    ? roundMoney(currentOutstandingUsd + cleanRequestedAmount)
    : NaN;

  const requiresCreditLimitOverride =
    Number.isFinite(cleanRequestedAmount) &&
    cleanRequestedAmount > 0 &&
    projectedOutstandingUsd > baseEffectiveLimitUsd &&
    clientRequestedLimitUsd > serverLimitPolicy.serverPolicyLimitUsd &&
    projectedOutstandingUsd <= maxOverridableLimitUsd;

  const authoritativeLimitUsd = requiresCreditLimitOverride
    ? maxOverridableLimitUsd
    : baseEffectiveLimitUsd;

  const evaluation = evaluateMarkerRequest({
    memberLimitUsd: authoritativeLimitUsd,
    currentOutstandingUsd,
    requestedAmountUsd,
    dualSignoffThresholdUsd,
  });

  if (!evaluation.allowed) {
    return {
      refusal: {
        status: 400,
        body: {
          success: false,
          error:
            evaluation.code === 'CREDIT_LIMIT_EXCEEDED'
              ? 'Marker Request Exceeds Player Credit Limit'
              : 'Valid Marker Amount Required',
          code: evaluation.code,
          data: {
            evaluation,
            server_policy_limit_usd: serverLimitPolicy.serverPolicyLimitUsd,
          },
        },
      },
    };
  }

  const requiresManagerApproval = evaluation.requiresManagerPin || requiresCreditLimitOverride;
  let managerPinVerified = false;
  let managerPinActor = null;
  let managerPinStaffId = null;

  if (requiresManagerApproval) {
    if (!String(managerPinInput || '').trim()) {
      return {
        refusal: {
          status: 403,
          body: {
            success: false,
            error: requiresCreditLimitOverride
              ? 'Manager Override PIN Required To Exceed Server Credit Limit'
              : 'Manager PIN Required For Marker At Or Above Threshold',
            code: 'MANAGER_PIN_REQUIRED',
            data: {
              evaluation: { ...evaluation, requiresManagerPin: true },
              server_policy_limit_usd: serverLimitPolicy.serverPolicyLimitUsd,
              requires_credit_limit_override: requiresCreditLimitOverride,
            },
          },
        },
      };
    }

    const pinCheck = await verifyManagerPin(supabase, venue_id, managerPinInput, staff);
    if (!pinCheck.verified) {
      if (pinCheck.refusal?.retryAfter) res.setHeader('Retry-After', pinCheck.refusal.retryAfter);
      return {
        refusal: {
          status: pinCheck.refusal ? pinCheck.refusal.status : 403,
          body: {
            success: false,
            error: pinCheck.error || 'Invalid Manager PIN',
            code: pinCheck.refusal ? pinCheck.refusal.code : 'INVALID_MANAGER_PIN',
          },
        },
      };
    }

    if (isSameStaffPerson(staff, pinCheck)) {
      return {
        refusal: {
          status: 403,
          body: {
            success: false,
            code: 'CO_SIGNER_IS_REQUESTER',
            error: 'A Different Manager Must Co-Sign This Action',
          },
        },
      };
    }

    managerPinVerified = true;
    managerPinActor = pinCheck.actorName;
    managerPinStaffId = pinCheck.staffId;
  }

  return {
    evaluation,
    requiresCreditLimitOverride,
    requiresManagerApproval,
    managerPinVerified,
    managerPinActor,
    managerPinStaffId,
  };
}

export function finalizeIssuedMarkerRecord({
  savedMarker,
  evaluation,
  requiresCreditLimitOverride,
  requiresManagerApproval,
  managerPinVerified,
  managerPinActor,
  managerPinStaffId,
  playerName,
  businessDate,
  cleanNote,
  nextVaultState,
  nextMarkers,
}) {
  const updatedMarkers = trimMarkerLedger([savedMarker, ...nextMarkers]);
  const markerAgeing = computeMarkerAgeing(updatedMarkers);
  const vaultBalance = calculateVaultBalance({
    chipCounts: nextVaultState.chip_counts,
    cashBillsUsd: nextVaultState.cash_bills_usd,
    markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
  });

  return {
    nextMarkers: updatedMarkers,
    auditAction: 'player_marker_issued',
    auditTargetType: 'player_marker',
    auditTargetId: savedMarker.id,
    auditTargetName: `${savedMarker.marker_number} - ${playerName}`,
    auditMetadata: {
      business_date: businessDate,
      marker_number: savedMarker.marker_number,
      member_id: savedMarker.member_id,
      member_link: savedMarker.member_link,
      player_name: playerName,
      member_limit_usd: savedMarker.member_limit_usd,
      server_policy_limit_usd: savedMarker.server_policy_limit_usd,
      credit_limit_override: requiresCreditLimitOverride,
      amount_usd: savedMarker.amount_usd,
      new_outstanding_usd: evaluation.newOutstandingUsd,
      requires_manager_pin: requiresManagerApproval,
      manager_pin_verified: managerPinVerified,
      manager_pin_actor: managerPinActor,
      manager_pin_staff_id: managerPinStaffId,
      note: cleanNote || null,
    },
    responseExtras: {
      marker: savedMarker,
      evaluation,
      player_markers: updatedMarkers,
      marker_ageing: markerAgeing,
      vault_balance: vaultBalance,
    },
  };
}

export function buildNewMarkerObject({
  venue_id,
  member_id = null,
  memberIdField,
  memberLinkField,
  playerName,
  evaluation,
  serverLimitPolicy,
  requiresCreditLimitOverride,
  businessDate,
  nowIso,
  actor,
  requiresManagerApproval,
  managerPinVerified,
  managerPinActor,
  managerPinStaffId,
  cleanNote,
}) {
  return {
    id: crypto.randomUUID(),
    marker_number: buildMarkerNumber(),
    venue_id,
    member_id: memberIdField ?? member_id,
    member_link: memberLinkField,
    player_name: playerName,
    member_limit_usd: evaluation.memberLimitUsd,
    server_policy_limit_usd: serverLimitPolicy.serverPolicyLimitUsd,
    credit_limit_override: requiresCreditLimitOverride,
    amount_usd: evaluation.requestedAmountUsd,
    repaid_usd: 0,
    remaining_usd: evaluation.requestedAmountUsd,
    status: 'active',
    business_date: businessDate,
    issued_at: nowIso,
    issued_by: actor,
    paid_at: null,
    updated_at: nowIso,
    requires_manager_pin: requiresManagerApproval,
    manager_pin_verified: managerPinVerified,
    manager_pin_actor: managerPinActor,
    manager_pin_staff_id: managerPinStaffId,
    note: cleanNote,
    repayments: [],
  };
}

export function buildRepayMarkerMutation({
  body,
  idx,
  existing,
  existingStatus,
  existingRemaining,
  nameOnlyMarker,
  businessDate,
  actor,
  nowIso,
  cleanNote,
  nextVaultState,
  nextMarkers,
}) {
  if (existingStatus === 'paid' || existingRemaining <= 0) {
    return {
      refusal: {
        status: 400,
        body: { success: false, error: 'Player Marker Already Paid' },
      },
    };
  }

  const rawRepay = Number(
    body.amount_usd ?? body.repayment_amount_usd ?? body.repaymentAmountUsd ?? body.amount ?? 0,
  );
  const repayAmount = roundMoney(rawRepay);

  if (!Number.isFinite(rawRepay) || repayAmount <= 0) {
    return {
      refusal: {
        status: 400,
        body: { success: false, error: 'Valid Repayment Amount Required' },
      },
    };
  }

  if (repayAmount > existingRemaining) {
    return {
      refusal: {
        status: 400,
        body: { success: false, error: 'Repayment Amount Exceeds Remaining Marker Balance' },
      },
    };
  }

  const rawMethod = String(body.payment_method ?? body.paymentMethod ?? 'cash').trim().toLowerCase();
  const paymentMethod = VALID_PAYMENT_METHODS.has(rawMethod) ? rawMethod : 'cash';

  const newRepaidUsd = roundMoney(Number(existing.repaid_usd || 0) + repayAmount);
  const newRemainingUsd = roundMoney(Math.max(0, existingRemaining - repayAmount));
  const newStatus = newRemainingUsd === 0 ? 'paid' : 'active';

  const repaymentEntry = {
    id: crypto.randomUUID(),
    amount_usd: repayAmount,
    payment_method: paymentMethod,
    business_date: businessDate,
    recorded_by: actor,
    recorded_at: nowIso,
    note: cleanNote,
    ...(nameOnlyMarker ? { identity_confirmed_by: actor } : {}),
  };

  const updatedMarker = {
    ...existing,
    repaid_usd: newRepaidUsd,
    remaining_usd: newRemainingUsd,
    status: newStatus,
    paid_at: newStatus === 'paid' ? nowIso : null,
    updated_at: nowIso,
    repayments: [...(Array.isArray(existing.repayments) ? existing.repayments : []), repaymentEntry],
  };

  const updatedMarkers = [...nextMarkers];
  updatedMarkers[idx] = updatedMarker;

  const markerAgeing = computeMarkerAgeing(updatedMarkers);
  const vaultBalance = calculateVaultBalance({
    chipCounts: nextVaultState.chip_counts,
    cashBillsUsd: nextVaultState.cash_bills_usd,
    markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
  });

  return {
    nextMarkers: updatedMarkers,
    auditAction: newStatus === 'paid' ? 'player_marker_paid' : 'player_marker_repayment',
    auditTargetType: 'player_marker',
    auditTargetId: String(updatedMarker.id),
    auditTargetName: `${updatedMarker.marker_number || 'Marker'} - ${updatedMarker.player_name}`,
    auditMetadata: {
      business_date: businessDate,
      marker_number: updatedMarker.marker_number,
      player_name: updatedMarker.player_name,
      member_id: updatedMarker.member_id || null,
      identity_confirmed_by_cashier: nameOnlyMarker,
      repayment_usd: repayAmount,
      payment_method: paymentMethod,
      repaid_usd: newRepaidUsd,
      remaining_usd: newRemainingUsd,
      status: newStatus,
      note: cleanNote || null,
    },
    responseExtras: {
      marker: updatedMarker,
      repayment: repaymentEntry,
      player_markers: updatedMarkers,
      marker_ageing: markerAgeing,
      vault_balance: vaultBalance,
    },
  };
}
