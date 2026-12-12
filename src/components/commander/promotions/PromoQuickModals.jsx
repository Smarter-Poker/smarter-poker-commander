/**
 * Quick Modals extracted from pages/commander/promotions.js:
 * - Splash Pot Quick-Trigger Dialog
 * - Edit Promo Code Dialog
 */
import { Check, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';

export function SplashPotModal({
  splashPromo,
  splashForm,
  setSplashForm,
  splashBusy,
  onClose,
  onTrigger,
}) {
  if (!splashPromo) return null;

  return (
    <SatinDialog
      id="promo-splash-pot"
      open={Boolean(splashPromo)}
      onDismiss={splashBusy ? undefined : onClose}
      labelledBy="splash-pot-modal-title"
      sheetClassName="w-full max-w-md p-5 space-y-4"
    >
      <div className="flex items-center justify-between border-b border-[#2A4560] pb-3">
        <h3 id="splash-pot-modal-title" className="text-lg font-bold text-white">
          Trigger Splash Pot
        </h3>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          disabled={splashBusy}
          aria-label="Close Splash Pot Modal"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="space-y-3">
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Amount ($)</label>
          <input
            type="number"
            value={splashForm.amount}
            onChange={(e) => setSplashForm((f) => ({ ...f, amount: e.target.value }))}
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table Number</label>
          <input
            type="text"
            value={splashForm.table_number}
            onChange={(e) => setSplashForm((f) => ({ ...f, table_number: e.target.value }))}
            placeholder="E.g., 7"
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Recipient / Note</label>
          <input
            type="text"
            value={splashForm.player_name}
            onChange={(e) => setSplashForm((f) => ({ ...f, player_name: e.target.value }))}
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
      </div>

      <div className="flex gap-3">
        <SatinButton
          variant="secondary"
          onClick={onClose}
          disabled={splashBusy}
          className="flex-1 min-h-[44px] text-sm font-semibold"
        >
          Cancel
        </SatinButton>
        <SatinButton
          variant="primary"
          disabled={splashBusy}
          onClick={onTrigger}
          className="flex-1 min-h-[44px] text-sm font-bold"
        >
          Splash Pot Now
        </SatinButton>
      </div>
    </SatinDialog>
  );
}

export function EditPromoCodeModal({
  editingPromoCode,
  editCodeForm,
  setEditCodeForm,
  onClose,
  onSave,
}) {
  if (!editingPromoCode) return null;

  return (
    <SatinDialog
      id="promo-edit-code"
      open={Boolean(editingPromoCode)}
      onDismiss={onClose}
      labelledBy="edit-promo-code-modal-title"
      sheetClassName="w-full max-w-md p-6 space-y-4"
    >
      <div className="flex items-center justify-between border-b border-[#2A4560] pb-3">
        <h3 id="edit-promo-code-modal-title" className="text-lg font-bold text-[#F2F7FF]">
          Edit Promo Code
        </h3>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label="Close Edit Promo Code Modal"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <div>
        <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">
          Code Name
        </label>
        <input
          value={editCodeForm.code}
          onChange={(e) => setEditCodeForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
          className="cmd-input w-full min-h-[44px] font-mono font-bold text-sm"
          placeholder="E.g., WELCOME50"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">
          Description
        </label>
        <input
          value={editCodeForm.description}
          onChange={(e) => setEditCodeForm((f) => ({ ...f, description: e.target.value }))}
          className="cmd-input w-full min-h-[44px] text-sm"
          placeholder="Promotion Description"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">
          Max Uses (Leave Blank For Unlimited)
        </label>
        <input
          type="number"
          value={editCodeForm.max_uses}
          onChange={(e) => setEditCodeForm((f) => ({ ...f, max_uses: e.target.value }))}
          className="cmd-input w-full min-h-[44px] text-sm"
          placeholder="Unlimited"
          min="0"
        />
      </div>

      <div className="flex gap-3 pt-2">
        <SatinButton
          variant="secondary"
          onClick={onClose}
          className="flex-1 min-h-[44px] text-sm font-semibold"
        >
          Cancel
        </SatinButton>
        <SatinButton
          variant="primary"
          onClick={onSave}
          className="flex-1 min-h-[44px] text-sm font-bold flex items-center justify-center gap-1.5"
        >
          <Check className="w-4 h-4" aria-hidden="true" />
          Save Changes
        </SatinButton>
      </div>
    </SatinDialog>
  );
}

export default function PromoQuickModals(props) {
  return (
    <>
      <SplashPotModal
        splashPromo={props.splashPromo}
        splashForm={props.splashForm}
        setSplashForm={props.setSplashForm}
        splashBusy={props.splashBusy}
        onClose={props.onCloseSplash}
        onTrigger={props.onTriggerSplash}
      />
      <EditPromoCodeModal
        editingPromoCode={props.editingPromoCode}
        editCodeForm={props.editCodeForm}
        setEditCodeForm={props.setEditCodeForm}
        onClose={props.onCloseEditCode}
        onSave={props.onSaveCode}
      />
    </>
  );
}
