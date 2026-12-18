/** Labels and colours the Cage Vault drawer tabs show. No React, no network. */

export const PAYMENT_METHODS = [
  { key: 'cash', label: 'Cash' },
  { key: 'chips', label: 'Chips' },
  { key: 'wire', label: 'Wire' },
  { key: 'check', label: 'Check' },
];

export const DENOM_RING_STYLE = {
  1: 'bg-[#FFFFFF] text-[#040D18] border-[#BDD0E2]',
  5: 'bg-[#2A0A0A] text-[#F87171] border-[#DC2626]',
  25: 'bg-[#132A42] text-[#F2F7FF] border-[#1054AE]',
  100: 'bg-[#000000] text-[#F2F7FF] border-[#7F97B0]',
  500: 'bg-[#07377E] text-[#F2F7FF] border-[#1054AE]',
  1000: 'bg-[#0D192E] text-[#F2F7FF] border-[#1054AE]',
  5000: 'bg-[#132A42] text-[#F2F7FF] border-[#1054AE]',
};

export function getVarianceBadgeMeta(status, withinTolerance) {
  if (status === 'balanced') {
    return {
      label: 'Balanced',
      classes: 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    };
  }
  if (status === 'over') {
    return {
      label: withinTolerance ? 'Over (Within Tolerance)' : 'Over (Sign-Off Required)',
      classes: withinTolerance
        ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
        : 'bg-[#2A0A0A] text-[#F87171] border border-[#DC2626]/60',
    };
  }
  return {
    label: withinTolerance ? 'Short (Within Tolerance)' : 'Short (Sign-Off Required)',
    classes: withinTolerance
      ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
      : 'bg-[#2A0A0A] text-[#F87171] border border-[#DC2626]/60',
  };
}

export function getMarkerStatusMeta(status) {
  if (String(status || '').toLowerCase() === 'paid') {
    return {
      label: 'Paid',
      classes: 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    };
  }
  return {
    label: 'Active',
    classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40',
  };
}
