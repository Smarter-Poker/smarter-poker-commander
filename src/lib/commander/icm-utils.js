/**
 * ICM (Independent Chip Model) & Min-Cash-Floored Chip Chop
 * Re-exports the authoritative subset-DP Malmuth-Harville (EXACT_MAX = 18)
 * and min-cash-floored calculateChipChop implementation from commander-shared.
 */
import {
  computeExactMalmuthHarville,
  calculateICM,
  calculateChipChop,
  formatPrize,
} from '../../../vendor/commander-shared/src/lib/commander/icm-utils.js';

export const EXACT_MAX = 18;

export {
  computeExactMalmuthHarville,
  calculateICM,
  calculateChipChop,
  formatPrize,
};
