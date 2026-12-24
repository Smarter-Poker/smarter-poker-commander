/** The server's price for the chosen plan: early renewal, unused-term credit and promo code. */
import { useState, useEffect } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson, apiFailed, extractErrorMessage as apiMessage, apiData } from '../../../lib/commander/apiShape';
import { MEMBERSHIP_QUOTE_FAILED } from './cashierPageBasics';

export function useMembershipQuote({ venueId, selectedPlayer, showMembership, selectedTier }) {
  // Server quote for the selected plan: early renewal, unused-term credit, promo code.
  const [membershipPromoInput, setMembershipPromoInput] = useState('');
  const [membershipPromo, setMembershipPromo] = useState('');
  const [membershipQuote, setMembershipQuote] = useState(null);
  const [membershipQuoteError, setMembershipQuoteError] = useState('');
  const [membershipQuoteLoading, setMembershipQuoteLoading] = useState(false);
  const [membershipQuoteAttempt, setMembershipQuoteAttempt] = useState(0);

  const quoteMemberId = selectedPlayer?.id && !String(selectedPlayer.id).startsWith('wl-') ? selectedPlayer.id : null;
  useEffect(() => {
    if (!showMembership || !selectedTier || !quoteMemberId || !venueId) {
      setMembershipQuote(null); setMembershipQuoteError(''); return undefined;
    }
    let alive = true;
    setMembershipQuoteLoading(true);
    const qs = new URLSearchParams({ venue_id: String(venueId), member_id: quoteMemberId, plan_id: selectedTier });
    if (membershipPromo) qs.set('promo_code', membershipPromo);
    // A quote that did not arrive is an error with a retry, never "no quote":
    // without it the desk would show (and try to collect) the list price with
    // the member's unused-time credit silently left out.
    const quoteFailed = (text) => {
      if (!alive) return;
      setMembershipQuote(null);
      setMembershipQuoteError(text || MEMBERSHIP_QUOTE_FAILED);
    };
    commanderFetch(`/api/commander/memberships/lifecycle?${qs}`, {})
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (!alive) return;
        if (apiFailed(res, json)) { quoteFailed(apiMessage(json, MEMBERSHIP_QUOTE_FAILED)); return; }
        const data = apiData(json);
        if (!data?.quote) { quoteFailed(data?.quote_error); return; }
        setMembershipQuote(data.quote);
        setMembershipQuoteError('');
      })
      .catch(() => quoteFailed(''))
      .finally(() => { if (alive) setMembershipQuoteLoading(false); });
    return () => { alive = false; };
  }, [showMembership, selectedTier, quoteMemberId, venueId, membershipPromo, membershipQuoteAttempt]);

  useEffect(() => {
    if (!showMembership) { setMembershipPromoInput(''); setMembershipPromo(''); }
  }, [showMembership]);

  return {
    membershipPromoInput, setMembershipPromoInput, membershipPromo, setMembershipPromo, membershipQuote,
    membershipQuoteError, membershipQuoteLoading, setMembershipQuoteAttempt,
  };
}
