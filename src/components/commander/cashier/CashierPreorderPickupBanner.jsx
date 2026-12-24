/**
 * Chip pre-order pickup banner on the Cashier page.
 *
 * Lazy-loaded (next/dynamic) and rendered only while a player is selected, so
 * its lookup, the dispense write and the receipt print stay out of the
 * Cashier page's first load. Behaviour is the page's, moved here unchanged on
 * 2026-12-18 (docs/changelog/2026-12-18-cashier-reload-safe-and-light.md).
 */
import { useEffect, useState } from 'react';
import { SatinButton } from '../shared/Satin';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { matchChipPreorder } from '../../../lib/commander/cashierDialogRules';

export default function CashierPreorderPickupBanner({ venueId, venueName = '', selectedPlayer = null, onNotify = () => {} }) {
  const [matchedPreorder, setMatchedPreorder] = useState(null);
  const [dispensingPreorder, setDispensingPreorder] = useState(false);
  const [preorderIdentityConfirmed, setPreorderIdentityConfirmed] = useState(false);

  // The pickup banner. An order recorded for this member card (by id) is the
  // member's. An order recorded with no member at all that carries the same
  // name is only a possibility: it is labelled and cannot be dispensed until
  // the cashier confirms who is at the window. No name is sent in a request:
  // for a member the server finds the same-name orders from the member record
  // (include_name_matches=1). A waitlist-only player has no member record, so
  // the room queue the panel already loads is matched here instead.
  const preorderMemberId = realMemberId(selectedPlayer);
  const preorderPlayerName = selectedPlayer?.player_name || '';
  useEffect(() => {
    setMatchedPreorder(null);
    setPreorderIdentityConfirmed(false);
    if (!venueId || (!preorderMemberId && !preorderPlayerName)) return undefined;
    let active = true;
    const base = `/api/commander/cashier/chip-preorder?venue_id=${encodeURIComponent(venueId)}`;
    const read = (url) => commanderFetch(url)
      .then((res) => readJson(res).then((json) => (res.ok && json?.success ? asArray(apiData(json).orders) : null)))
      .catch(() => null);
    const lookup = preorderMemberId
      ? read(`${base}&member_id=${encodeURIComponent(preorderMemberId)}&include_name_matches=1`)
        .then((orders) => ({ forMember: orders || [], venueOrders: [] }))
      : read(base).then((orders) => ({ forMember: [], venueOrders: orders || [] }));
    lookup.then(({ forMember, venueOrders }) => {
      if (!active) return;
      setMatchedPreorder(matchChipPreorder({
        memberId: preorderMemberId,
        playerName: preorderPlayerName,
        memberOrders: forMember.filter((order) => order?.matched_by !== 'name'),
        nameMatchedOrders: forMember.filter((order) => order?.matched_by === 'name'),
        venueOrders,
      }));
    });
    return () => { active = false; };
  }, [venueId, preorderMemberId, preorderPlayerName]);

  const handleDispensePreorder = async () => {
    if (!matchedPreorder?.order || dispensingPreorder || !venueId) return;
    // A same-name order tied to no member card needs the cashier's word first.
    if (!matchedPreorder.confirmed && !preorderIdentityConfirmed) return;
    const order = matchedPreorder.order;
    const identityNote = matchedPreorder.confirmed ? '' : ', Name Only, Identity Confirmed By Cashier';
    setDispensingPreorder(true);
    try {
      const res = await commanderFetch('/api/commander/cashier/chip-preorder', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          id: order.id,
          stage: 'delivered',
          resolution: `Dispensed Via Cashier QR Scan (${selectedPlayer?.player_name || order.player_name}${identityNote})`,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        onNotify({ type: 'error', text: extractErrorMessage(json, 'Could Not Dispense Pre-Order') });
        return;
      }
      const orderAmt = Number(order.total_amount || 0);
      setMatchedPreorder(null);
      onNotify({ type: 'success', text: `Dispensed $${orderAmt.toLocaleString()} Chip Pre-Order For ${selectedPlayer?.player_name || order.player_name}` });
      broadcastChange('floor_calls');
      broadcastChange('cashier');
      import('../../../lib/commander/scanFeedback').then(({ recordScanTelemetry }) => {
        recordScanTelemetry({
          venueId,
          eventType: 'cashier_preorder_qr_dispense',
          message: `Dispensed $${orderAmt} Chip Pre-Order: ${selectedPlayer?.player_name || order.player_name}`,
          memberId: selectedPlayer?.member_id || null,
        });
      }).catch(() => {});
      import('../../../lib/commander/receiptTemplates').then(async ({ buildActionReceiptsHtml, buildThermalReceiptsForJob, autoPrintReceipt }) => {
        const receipt = {
          action_type: 'chip_preorder',
          venue_name: venueName || 'Club Commander',
          player_name: selectedPlayer?.player_name || order.player_name,
          amount: orderAmt,
          table_number: order.table_number || null,
          seat_number: order.seat_number || null,
          timestamp: new Date().toISOString(),
        };
        const thermal = buildThermalReceiptsForJob({ job_type: 'custom', payload: { receipts: [receipt] } });
        await autoPrintReceipt({
          html: buildActionReceiptsHtml([receipt]),
          thermalReceipts: thermal,
          title: `Chip Pre-Order - ${receipt.player_name}`,
        });
      }).catch(() => {});
    } catch {
      onNotify({ type: 'error', text: 'Could Not Dispense Pre-Order' });
    } finally {
      setDispensingPreorder(false);
    }
  };

  if (!matchedPreorder?.order) return null;
  return (
    <div
      data-testid="cashier-preorder-pickup-banner"
      data-identity={matchedPreorder.confirmed ? 'member' : 'name'}
      role="status"
      className="mx-2 mb-2 p-3 rounded-xl bg-[#1054AE]/20 border border-[#1054AE] flex flex-wrap items-center justify-between gap-2"
    >
      <div className="min-w-0">
        <p className="text-xs font-extrabold text-[#F2F7FF]">
          {matchedPreorder.confirmed ? 'Pending Chip Pre-Order' : 'Unconfirmed: Same Name, Not Linked To This Card'}: ${Number(matchedPreorder.order.total_amount || 0).toLocaleString()}
        </p>
        <p className="text-[11px] text-[#BDD0E2]">
          {matchedPreorder.order.player_name}
          {matchedPreorder.order.table_number ? ` · Table ${matchedPreorder.order.table_number}` : ''}
          {matchedPreorder.order.seat_number ? ` Seat ${matchedPreorder.order.seat_number}` : ''}
        </p>
        {!matchedPreorder.confirmed && (
          <label className="mt-1.5 flex items-start gap-2 text-[11px] font-semibold text-[#F2F7FF]">
            <input
              type="checkbox"
              data-testid="cashier-preorder-confirm-identity"
              checked={preorderIdentityConfirmed}
              onChange={(e) => setPreorderIdentityConfirmed(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#0C55C0]"
            />
            <span>This Order Was Placed By Name Only. I Confirmed It Belongs To This Player.</span>
          </label>
        )}
      </div>
      <SatinButton
        type="button"
        variant="primary"
        size="sm"
        disabled={dispensingPreorder || (!matchedPreorder.confirmed && !preorderIdentityConfirmed)}
        onClick={handleDispensePreorder}
        data-testid="cashier-preorder-dispense"
        className="text-xs font-bold px-3 py-1.5"
      >
        {dispensingPreorder ? 'Dispensing...' : 'Dispense Pre-Order & Print Receipt'}
      </SatinButton>
    </div>
  );
}
