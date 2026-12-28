// @ts-check
/**
 * Which comp-log void rows take an award back.
 *
 * commander_member_comp_log records a void with the signed balance change it
 * made (pages/api/comps/balances.js, voidComp): voiding an AWARD writes a
 * negative amount, voiding a REDEMPTION writes a positive one (the player gets
 * the comp back). Reports subtracted every void from "comps issued", so
 * reversing a $6 redemption made a day that issued $16.93 report $10.93
 * (QA sweep 2026-12-07). Only award reversals reduce what was issued.
 */
export function isCompAwardReversal(row) {
  return Boolean(row) && row.type === 'void' && (Number(row.amount) || 0) < 0;
}
