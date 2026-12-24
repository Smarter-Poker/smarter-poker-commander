/** Prints the club's membership form, blank or filled in for one player. */
import { useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { openMembershipForm } from '../../../lib/commander/membershipForm';

async function loadForm() {
  const res = await commanderFetch('/api/commander/members/membership-form', { cache: 'no-store' });
  const json = await readJson(res);
  if (apiFailed(res, json)) throw new Error(apiError(res, json, 'Membership Form'));
  return apiData(json);
}

export default function MembershipFormButton({ member = null, label = 'Print Membership Form', className = '', disabled = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const print = async () => {
    setBusy(true);
    setError('');
    const result = await openMembershipForm(loadForm, member);
    if (!result.ok) setError(result.error);
    setBusy(false);
  };
  return (
    <>
      <SatinButton
        type="button"
        variant="secondary"
        data-testid="print-membership-form"
        disabled={busy || disabled}
        onClick={print}
        className={`min-h-[44px] gap-1.5 px-3 py-2 text-sm font-medium ${className}`}
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <FileText className="w-4 h-4" aria-hidden="true" />} {label}
      </SatinButton>
      {error && <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{error}</p>}
    </>
  );
}
