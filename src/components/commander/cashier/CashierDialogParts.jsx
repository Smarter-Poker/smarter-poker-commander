import { Lock, Loader2, Banknote, CreditCard, CheckCircle2, X } from 'lucide-react';
import { useConfirmationClub } from '../../../lib/commander/clubConfirmation';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import dlg from './CashierDialogs.module.css';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
export const STATION_ART_ROOT = `${ASSET_PREFIX}/images/commander/cashier-station`;

/** Shared satin chrome for the cashier dialogs. */
export function DialogHead({ title, closeLabel, onClose, Icon, art }) {
  return (
    <div className={dlg.head}>
      <div className={dlg.headText}>
        {art ? (
          <img
            src={`${STATION_ART_ROOT}/${art}`}
            alt=""
            aria-hidden="true"
            width="46"
            height="46"
            decoding="async"
            className={dlg.headArt}
            style={{ mixBlendMode: 'screen' }}
          />
        ) : (
          Icon && <span className={dlg.headIcon} aria-hidden="true"><Icon size={21} /></span>
        )}
        <h3 className={dlg.title}>{title}</h3>
      </div>
      <SatinButton variant="secondary" size="lg" aria-label={closeLabel} onClick={onClose} className={dlg.close}>
        <X size={20} aria-hidden="true" />
      </SatinButton>
    </div>
  );
}

export function PaymentMethodGrid({ value, onChange, withIcons = false, excludeMethod = null }) {
  const options = excludeMethod
    ? CASH_TX_PAYMENT_METHOD_OPTIONS.filter((opt) => opt.value !== excludeMethod)
    : CASH_TX_PAYMENT_METHOD_OPTIONS;
  return (
    <div className={dlg.methods}>
      {options.map((opt) => (
        <SatinChip
          key={opt.value}
          selected={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={dlg.method}
        >
          {withIcons && opt.value === 'cash' && <Banknote className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          {withIcons && opt.value === 'card' && <CreditCard className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          {opt.label}
        </SatinChip>
      ))}
    </div>
  );
}

export function CashierPinSubmitButton({
  action,
  label,
  color = '#0C55C0',
  disabled = false,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
}) {
  const club = useConfirmationClub();
  return (
    <div className={dlg.submitBlock}>
      <p className={`normal-case ${dlg.clubLine}`}>{club.name}</p>
      {pinCached && (
        <SatinPanel depth="row" className={dlg.verified}>
          <div>
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              Verified As {verifiedStaff?.display_name || 'Staff'}
            </span>
          </div>
          <SatinButton variant="ghost" size="sm" onClick={onLockPin} className={dlg.touch}>
            <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Lock
          </SatinButton>
        </SatinPanel>
      )}
      <SatinButton
        variant={/^#ef4444$/i.test(String(color)) ? 'danger' : 'primary'}
        size="lg"
        onClick={() => onRequestPin(action)}
        disabled={actionLoading || disabled}
        className={dlg.submit}
      >
        {actionLoading ? (
          <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
        ) : (
          !pinCached && <Lock className="w-4 h-4" aria-hidden="true" />
        )}
        {label}
      </SatinButton>
    </div>
  );
}
