/**
 * Master End-of-Day Cage Balance Sheet Calculator & Deterministic SHA-256 Seal (P7-03)
 *
 * Reconciles the complete daily cage ledger:
 *   expected_closing_vault =
 *     openingVault + buyIns - cashouts
 *     + frontMoneyDeposits - frontMoneyWithdrawals
 *     - activeTableFills + tableCredits
 *
 * Computes integer-cents-accurate variance and a deterministic SHA-256 seal
 * over canonical sorted-key JSON for regulatory closeout audit trails.
 */
import crypto from 'node:crypto';

/** @param {unknown} val */
function toCents(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

/** @param {number} cents */
function fromCents(cents) {
  return Math.round(cents) / 100;
}

/**
 * Compute the Master End-of-Day Cage Balance Sheet and its deterministic SHA-256 seal.
 *
 * @param {object} params
 * @param {number} [params.openingVault]
 * @param {number} [params.buyIns]
 * @param {number} [params.cashouts]
 * @param {number} [params.frontMoneyDeposits]
 * @param {number} [params.frontMoneyWithdrawals]
 * @param {number} [params.activeTableFills]
 * @param {number} [params.tableCredits]
 * @param {number} [params.closingVaultCount]
 */
export function computeMasterCageBalanceSheet({
  openingVault = 0,
  buyIns = 0,
  cashouts = 0,
  frontMoneyDeposits = 0,
  frontMoneyWithdrawals = 0,
  activeTableFills = 0,
  tableCredits = 0,
  closingVaultCount = 0,
} = {}) {
  const openingCents = toCents(openingVault);
  const buyInsCents = toCents(buyIns);
  const cashoutsCents = toCents(cashouts);
  const fmDepositsCents = toCents(frontMoneyDeposits);
  const fmWithdrawalsCents = toCents(frontMoneyWithdrawals);
  const fillsCents = toCents(activeTableFills);
  const creditsCents = toCents(tableCredits);
  const closingCountCents = toCents(closingVaultCount);

  const expectedClosingCents =
    openingCents
    + buyInsCents
    - cashoutsCents
    + fmDepositsCents
    - fmWithdrawalsCents
    - fillsCents
    + creditsCents;

  const varianceCents = closingCountCents - expectedClosingCents;
  const isBalanced = varianceCents === 0;

  const canonicalPayload = {
    active_table_fills: fromCents(fillsCents),
    buy_ins: fromCents(buyInsCents),
    cashouts: fromCents(cashoutsCents),
    closing_vault_count: fromCents(closingCountCents),
    expected_closing_vault: fromCents(expectedClosingCents),
    front_money_deposits: fromCents(fmDepositsCents),
    front_money_withdrawals: fromCents(fmWithdrawalsCents),
    is_balanced: isBalanced,
    opening_vault: fromCents(openingCents),
    table_credits: fromCents(creditsCents),
    variance_dollars: fromCents(varianceCents),
  };

  const canonicalJson = JSON.stringify(canonicalPayload);
  const sha256Seal = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');

  return {
    ...canonicalPayload,
    sha256_seal: sha256Seal,
  };
}
