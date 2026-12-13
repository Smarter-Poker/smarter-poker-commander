import { useEffect, useRef, useState } from 'react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { SatinSelect } from '../shared/SatinForms';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { supabase } from '../../../lib/supabase';
import { formatClientDateTime } from '../../../hooks/useClientNow';

const RECEIPT_NAMES = {
  buy_in: 'Buy-In',
  add_on: 'Add-On',
  cash_out: 'Cash-Out',
  membership: 'Membership',
  time_purchase: 'Time Purchase',
};
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export default function DigitalCustomerReceipts({ venues, userId, resolvePlayerToken }) {
  const [roomChoice, setRoomChoice] = useState('');
  const [receipts, setReceipts] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [authLost, setAuthLost] = useState(false);
  const request = useRef(null);
  const rooms = venues.filter((room) => room.membership && room.venue?.id);
  const room = rooms.find(({ venue }) => String(venue.id) === roomChoice) || rooms[0];

  function resetReceipts() {
    request.current?.abort();
    request.current = null;
    setReceipts(null);
    setLoading(false);
    setError('');
  }

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (session?.user?.id && session.user.id !== userId)) {
        resetReceipts();
        setAuthLost(true);
      }
    });
    return () => {
      request.current?.abort();
      data.subscription.unsubscribe();
    };
  }, [userId]);

  async function loadReceipts() {
    if (!room || !userId || authLost) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setReceipts(null);
    setLoading(true);
    setError('');
    try {
      const token = await resolvePlayerToken();
      if (controller.signal.aborted) return;
      const response = await fetch(
        `/api/commander/player/my-receipts?venue_id=${encodeURIComponent(room.venue.id)}`,
        {
          credentials: 'same-origin',
          cache: 'no-store',
          ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
          signal: controller.signal,
        },
      );
      const json = await readJson(response);
      if (controller.signal.aborted) return;
      if (!response.ok || !json?.success) {
        setError(response.status === 401 ? 'Sign In Again To View Your Receipts.' : 'Could Not Load Your Receipts.');
        return;
      }
      setReceipts({ venueId: room.venue.id, rows: asArray(apiData(json)?.receipts) });
    } catch {
      if (!controller.signal.aborted) setError('Could Not Load Your Receipts. Try Again.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  if (!room || !userId || authLost) return null;
  const currentReceipts = receipts?.venueId === room.venue.id ? receipts.rows : null;
  return (
    <SatinPanel depth="raised" className="rounded-xl p-4 space-y-3" data-testid="digital-customer-receipts">
      <h2 className="text-base font-semibold">My Receipts</h2>
      <p className="text-sm text-[#BDD0E2]">View Recent Cage Transactions Linked To Your Club Membership.</p>
      <div className="flex flex-wrap items-end gap-3">
        {rooms.length > 1 && (
          <label className="block text-sm">
            Poker Room
            <SatinSelect
              value={String(room.venue.id)}
              onChange={(event) => {
                resetReceipts();
                setRoomChoice(event.target.value);
              }}
            >
              {rooms.map(({ venue }) => <option key={venue.id} value={String(venue.id)}>{venue.name}</option>)}
            </SatinSelect>
          </label>
        )}
        <SatinButton variant="primary" onClick={loadReceipts} disabled={loading}>
          {loading ? 'Loading Receipts...' : 'View Receipts'}
        </SatinButton>
        {currentReceipts && (
          <SatinButton variant="secondary" onClick={resetReceipts}>Hide Receipts</SatinButton>
        )}
      </div>
      {error && <p role="alert" className="text-sm">{error}</p>}
      {currentReceipts?.length === 0 && <p role="status" className="text-sm">No Recent Receipts For {room.venue.name}.</p>}
      {currentReceipts?.length > 0 && (
        <ul className="space-y-2" aria-label={`${room.venue.name} Customer Receipts`}>
          {currentReceipts.map((receipt) => (
            <li key={`${receipt.reference}:${receipt.issued_at}`} className="rounded-lg border border-[#445E77] p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <p className="font-semibold">{RECEIPT_NAMES[receipt.type]}{receipt.voided ? ' (Voided)' : ''}</p>
                <p className="font-semibold tabular-nums">{money.format(receipt.amount)}</p>
              </div>
              <p className="break-words text-sm text-[#BDD0E2]">
                Receipt {receipt.reference} · {formatClientDateTime(receipt.issued_at)}
                {receipt.payment_method ? ` · ${cashTxPaymentMethodLabel(receipt.payment_method)}` : ''}
              </p>
              <p className="mt-2 text-xs font-semibold text-[#BDD0E2]">CUSTOMER COPY</p>
            </li>
          ))}
        </ul>
      )}
    </SatinPanel>
  );
}
