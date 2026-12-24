/** Today's Title 31 totals for the selected member, by member id. */
import { useState, useEffect } from 'react';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson, apiData } from '../../../lib/commander/apiShape';
import { title31ForMember } from '../../../lib/commander/cashierDialogRules';

export function useTitle31Watch({ venueId, businessDate, selectedPlayer }) {
  // Title 31 cumulative player status for the scanned member
  const [title31Row, setTitle31Row] = useState(null);
  // Same-name cash tied to no member card: shown apart, never part of the alert.
  const [title31Unconfirmed, setTitle31Unconfirmed] = useState(null);
  const [title31UnlinkedTotal, setTitle31UnlinkedTotal] = useState(0);

  // Fetch authoritative Title 31 cumulative totals for the selected member,
  // by member id. The alert is decided by the COMBINED total: rows linked to
  // this card plus same-name rows linked to no card (the server reads the name
  // from the member record, so none is sent here, and never includes a row
  // linked to another member). A by-id total alone can under-count, which is
  // the dangerous direction for a cash-reporting alert. A walk-up or a
  // waitlist-only row has no member id, so no alert is derived for it.
  const title31MemberId = realMemberId(selectedPlayer);
  useEffect(() => {
    setTitle31Row(null);
    setTitle31Unconfirmed(null);
    setTitle31UnlinkedTotal(0);
    if (!venueId || !title31MemberId) return undefined;
    let active = true;
    const qs = new URLSearchParams({ venue_id: String(venueId), member_id: title31MemberId, include_name_matches: '1' });
    if (businessDate) qs.set('date', businessDate);
    commanderFetch(`/api/commander/cashier/title31?${qs.toString()}`)
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (!active || !res.ok || !json?.success) return;
        const data = apiData(json);
        // The answer must be for the member asked about.
        if (String(data.member_id || '').toLowerCase() !== title31MemberId.toLowerCase()) return;
        const view = title31ForMember(data);
        setTitle31Row(view.alert);
        setTitle31Unconfirmed(view.unconfirmed);
        setTitle31UnlinkedTotal(view.includesUnlinked ? view.unlinkedTotal : 0);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [venueId, businessDate, title31MemberId]);

  return { title31Row, title31Unconfirmed, title31UnlinkedTotal };
}
