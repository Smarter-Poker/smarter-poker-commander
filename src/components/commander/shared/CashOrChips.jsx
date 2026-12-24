/** How the player is paying for a buy-in, rebuy or add-on. Cash or chips, never a card (owner, 2026-12-24). */
import { SatinButton } from './Satin';
import { BUY_IN_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';

export default function CashOrChips({ value, onChange, disabled = false, className = '' }) {
  return (
    <div role="group" aria-label="Paid With" data-testid="cash-or-chips" className={`flex flex-wrap items-center gap-2 ${className}`}>
      <span className="text-xs font-semibold text-[#BDD0E2]">Paid With</span>
      {BUY_IN_PAYMENT_METHOD_OPTIONS.map((option) => (
        <SatinButton
          key={option.value}
          type="button"
          variant={value === option.value ? 'primary' : 'secondary'}
          pressed={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className="min-h-11 px-5"
        >
          {option.label}
        </SatinButton>
      ))}
    </div>
  );
}
