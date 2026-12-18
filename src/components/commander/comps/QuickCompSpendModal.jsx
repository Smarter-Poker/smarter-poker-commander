/**
 * QuickCompSpendModal
 * One-Scan Table-Side Food & Beverage Comp Spend Modal (Wedge + Camera QR).
 * Scans player card -> picks F&B preset or custom amount + optional Table/Seat ->
 * atomically debits comps via POST /api/commander/comps/kiosk-redeem.
 */
import { useEffect, useState } from 'react';
import { CheckCircle2, QrCode, Utensils } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';

const FB_PRESETS = [
  { label: 'Coffee / Soda', amount: 4 },
  { label: 'Draft / Cocktail', amount: 9 },
  { label: 'Appetizer', amount: 12 },
  { label: 'Entree Meal', amount: 18 },
  { label: 'Steak / Premium', amount: 32 },
];

export default function QuickCompSpendModal({ open, onClose, venueId, defaultTableNumber = '', defaultSeatNumber = '', onRedeemed }) {
  const [scanCode, setScanCode] = useState('');
  const [member, setMember] = useState(null);
  const [amount, setAmount] = useState('12');
  const [itemLabel, setItemLabel] = useState('Food & Beverage');
  const [tableNumber, setTableNumber] = useState(String(defaultTableNumber || ''));
  const [seatNumber, setSeatNumber] = useState(String(defaultSeatNumber || ''));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);

  const lookupMember = async (code) => {
    const clean = String(code || '').trim();
    if (!clean) return;
    setLoading(true);
    setError('');
    setReceipt(null);
    try {
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qr_code: clean, venue_id: venueId, record_visit: false }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setError(json?.error || 'Member Card Not Found Or Restricted');
        setMember(null);
        return;
      }
      playScanTone('success');
      setScanCode(clean);
      setMember(json.data?.member || json.member || null);
    } catch {
      playScanTone('error');
      setError('Network Error Looking Up Member');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    const onHardwareScan = (ev) => {
      if (ev?.defaultPrevented) return;
      const parsed = ev?.detail;
      if (!parsed || !isMemberCardScan(parsed)) return;
      ev.preventDefault();
      lookupMember(parsed.code || parsed.raw);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [open, venueId]);

  if (!open) return null;

  const handleCharge = async (e) => {
    e?.preventDefault();
    if (!member?.id) {
      setError('Scan A Member Card First');
      return;
    }
    const parsedAmt = Math.round(Number(amount) * 100) / 100;
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setError('Enter A Valid Comp Amount');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const tableTag = tableNumber ? `Table ${tableNumber}${seatNumber ? ` Seat ${seatNumber}` : ''}` : 'Floor F&B';
      const res = await commanderFetch('/api/commander/comps/kiosk-redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          member_id: member.id,
          qr_code: scanCode || member.qr_code,
          amount: parsedAmt,
          redemption_type: 'food_beverage',
          idempotency_key: `fb-comp-${member.id}-${Date.now()}`,
          table_number: tableNumber ? Number(tableNumber) : undefined,
          seat_number: seatNumber ? Number(seatNumber) : undefined,
          notes: `${itemLabel} (${tableTag})`,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Comp Redemption Failed');
        setError(msg);
        return;
      }
      playScanTone('success');
      recordScanTelemetry({
        venueId,
        eventType: 'comp_fb_table_scan',
        message: `Table-Side F&B Comp Spend $${parsedAmt.toFixed(2)} (${tableTag})`,
        memberId: member.id,
      });
      const payload = (json && typeof json.data === 'object' && json.data) ? json.data : null;
      if (payload && Number.isFinite(Number(payload.new_balance))) {
        setMember((prev) => (prev ? { ...prev, comp_balance: Number(payload.new_balance) } : prev));
      }
      setReceipt(payload || { amount: parsedAmt, itemLabel, tableTag });
      if (typeof onRedeemed === 'function') onRedeemed(json.data);
    } catch {
      playScanTone('error');
      setError('Network Error Processing Comp Spend');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SatinDialog id="quick-comp-spend-dialog" open={open} onClose={onClose} title="One-Scan Table-Side Comp Spend" maxWidth="max-w-md">
      <div data-testid="quick-comp-spend-modal" className="text-[#F2F7FF]">
        <div className="flex items-center gap-2 text-xs text-[#BDD0E2] mb-2">
          <Utensils className="w-4 h-4 text-[#F2F7FF]" />
          <span>Scan Player Card And Charge Comps Directly At The Table</span>
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            placeholder="Scan Member QR Or Enter Code..."
            className="min-w-0 flex-1 h-10 rounded-lg border border-[#2A4560] bg-[#0D1E31] px-3 text-xs text-[#F2F7FF]"
          />
          <SatinButton type="button" variant="secondary" size="sm" onClick={() => lookupMember(scanCode)} disabled={loading}>
            <QrCode className="w-3.5 h-3.5 mr-1" />
            Lookup
          </SatinButton>
        </div>

        {member && (
          <div className="mt-3 rounded-xl border border-[#1054AE]/60 bg-[#0D1E31] p-3 flex items-center justify-between text-xs">
            <div>
              <p className="font-bold text-[#F2F7FF]">{member.first_name} {member.last_name}</p>
              <p className="text-[#9FB3C8] font-mono">{member.member_number || member.qr_code}</p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-[#9FB3C8]">Comp Balance</p>
              <p className="text-base font-extrabold text-[#F2F7FF]">${Number(member.comp_balance || 0).toFixed(2)}</p>
            </div>
          </div>
        )}

        <form onSubmit={handleCharge} className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {FB_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => { setAmount(String(p.amount)); setItemLabel(p.label); }}
                className="px-2.5 py-1.5 rounded-lg border border-[#2A4560] bg-[#0D1E31] hover:border-[#1054AE] text-[11px] font-semibold"
              >
                {p.label} (${p.amount})
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="text-[11px] text-[#9FB3C8]">Amount ($)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="mt-1 w-full h-9 rounded-lg border border-[#2A4560] bg-[#0D1E31] px-2.5 text-xs text-[#F2F7FF]"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#9FB3C8]">Table #</label>
              <input
                type="number"
                min="1"
                value={tableNumber}
                onChange={(e) => setTableNumber(e.target.value)}
                placeholder="Optional"
                className="mt-1 w-full h-9 rounded-lg border border-[#2A4560] bg-[#0D1E31] px-2.5 text-xs text-[#F2F7FF]"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#9FB3C8]">Seat #</label>
              <input
                type="number"
                min="1"
                max="10"
                value={seatNumber}
                onChange={(e) => setSeatNumber(e.target.value)}
                placeholder="Optional"
                className="mt-1 w-full h-9 rounded-lg border border-[#2A4560] bg-[#0D1E31] px-2.5 text-xs text-[#F2F7FF]"
              />
            </div>
          </div>

          {error && <p className="text-xs text-[#EF4444]">{error}</p>}
          {receipt && (
            <div className="rounded-lg border border-[#1054AE] bg-[#1054AE]/20 p-2.5 text-xs text-[#F2F7FF] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Comp Spend Approved &amp; Receipt Queued!</span>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <SatinButton type="button" variant="secondary" size="sm" onClick={onClose}>Close</SatinButton>
            <SatinButton type="submit" variant="primary" size="sm" disabled={loading || !member}>
              Charge ${Number(amount || 0).toFixed(2)} Comps
            </SatinButton>
          </div>
        </form>
      </div>
    </SatinDialog>
  );
}
