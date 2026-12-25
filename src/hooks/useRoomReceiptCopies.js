/**
 * The room's receipt copies on this computer. The Cashier gets them with its live
 * tournaments; the other desks read them here when they open.
 */
import { useCallback, useEffect, useState } from 'react';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { rememberRoomReceiptCopies, resolveConfiguredReceiptCopies } from '../lib/commander/receiptCopyPolicy';

const ROUTE = '/api/commander/print-jobs/receipt-copies';
const practice = () => Boolean(globalThis.window?.__cashierPractice);
const now = () => resolveConfiguredReceiptCopies('tournament').length;

export function useRoomReceiptCopies() {
  const [copies, setCopies] = useState(2);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    setCopies(now());
    if (practice()) return undefined;
    commanderFetch(ROUTE, {})
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => { if (live) { rememberRoomReceiptCopies(json?.data?.copies); setCopies(now()); } })
      .catch(() => { /* this computer keeps the last choice it knew */ });
    return () => { live = false; };
  }, []);

  const save = useCallback(async (count) => {
    // The practice room changes nothing outside itself.
    if (practice()) { setCopies(count); return true; }
    setSaving(true);
    setError('');
    try {
      const res = await commanderFetch(ROUTE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ copies: count }) });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error?.message || 'The Setting Was Not Saved. Try Again');
      rememberRoomReceiptCopies(count);
      setCopies(count);
      return true;
    } catch (err) {
      setError(err?.message || 'The Setting Was Not Saved. Try Again');
      return false;
    } finally { setSaving(false); }
  }, []);
  return { copies, save, saving, error };
}
