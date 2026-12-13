/**
 * CompQuickRedeemBar - 1-Tap Preset Comp Redemption Bar for /commander/comps
 *
 * Shown whenever a member is selected or scanned via QR on /commander/comps.
 * Provides face-match photo, live comp balance, and 1-tap preset redemptions
 * ($5 Drink, $10 Food, $25 Merch) with automatic Star TSP100III voucher print.
 */
import { useState } from 'react';
import { Coffee, Gift, Loader2, Printer, ShoppingBag, Utensils } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import { SatinButton } from '../shared/Satin';

export const COMP_QUICK_PRESETS = Object.freeze([
  { id: 'drink-5', amount: 5, label: '$5 Drink', redemptionType: 'food_beverage', description: 'Quick Comp: $5 Drink', icon: 'drink' },
  { id: 'food-10', amount: 10, label: '$10 Food', redemptionType: 'food_beverage', description: 'Quick Comp: $10 Food', icon: 'food' },
  { id: 'merch-25', amount: 25, label: '$25 Merch', redemptionType: 'merchandise', description: 'Quick Comp: $25 Merch', icon: 'merch' },
]);

export default function CompQuickRedeemBar({
  venueId,
  member,
  onRedeemed,
  onPrintVoucher,
  onNotify,
}) {
  const [busyId, setBusyId] = useState(null);
  if (!member?.id) return null;

  const balance = Number(member.comp_balance) || 0;
  const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
  const photoUrl = member.photo_url || member.avatar_url || null;

  const handleQuickRedeem = async (preset) => {
    if (busyId || balance < preset.amount) return;
    setBusyId(preset.id);
    try {
      const idempotencyKey = `quick_comp_${member.id}_${preset.id}_${Date.now()}`;
      const res = await commanderFetch('/api/commander/comps/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          member_id: member.id,
          amount: preset.amount,
          redemption_type: preset.redemptionType,
          description: preset.description,
          idempotency_key: idempotencyKey,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        const err = (typeof json?.error === 'string' && json.error) || json?.error?.message || 'Comp Redemption Failed';
        onNotify?.({ type: 'error', text: err });
        return;
      }
      const voucher = apiData(json);
      playScanTone('success');
      recordScanTelemetry({
        venueId,
        eventType: 'comp_quick_redeem',
        message: `Quick Comp Redeemed: ${preset.label} For ${fullName}`,
        memberId: member.id,
        metadata: { amount: preset.amount, voucher_code: voucher.voucher_code || null },
      });
      onPrintVoucher?.(voucher);
      onRedeemed?.(voucher);
      onNotify?.({ type: 'success', text: `Redeemed ${preset.label} For ${fullName} - Voucher Printed` });
    } catch {
      playScanTone('error');
      onNotify?.({ type: 'error', text: 'Network Error Redeeming Comp' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      data-testid="comp-quick-redeem-bar"
      className="mb-4 rounded-2xl border border-[#1054AE]/70 bg-[#0A1829] p-4 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-11 h-11 rounded-xl border border-[#2A4560] bg-[#132A42] overflow-hidden shrink-0 flex items-center justify-center">
          {photoUrl ? (
            <img src={photoUrl} alt={fullName} className="w-full h-full object-cover" />
          ) : (
            <Gift className="w-5 h-5 text-[#F2F7FF]" />
          )}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-bold text-[#F2F7FF] truncate">
            1-Tap Quick Redeem: {fullName}
          </p>
          <p className="text-xs text-[#BDD0E2]">
            Available Comp Balance: ${balance.toFixed(2)} · Auto-Prints Thermal Voucher
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {COMP_QUICK_PRESETS.map((preset) => {
          const disabled = Boolean(busyId) || balance < preset.amount;
          return (
            <SatinButton
              key={preset.id}
              type="button"
              variant="primary"
              size="sm"
              disabled={disabled}
              onClick={() => handleQuickRedeem(preset)}
              className="inline-flex items-center gap-1.5 text-xs"
            >
              {busyId === preset.id ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : preset.icon === 'drink' ? (
                <Coffee className="w-3.5 h-3.5" />
              ) : preset.icon === 'food' ? (
                <Utensils className="w-3.5 h-3.5" />
              ) : (
                <ShoppingBag className="w-3.5 h-3.5" />
              )}
              {preset.label}
              <Printer className="w-3 h-3 opacity-80" />
            </SatinButton>
          );
        })}
      </div>
    </div>
  );
}
