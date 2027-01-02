/**
 * Below-the-fold Kiosk Numeric Telephone Keypad & AAMVA ID Barcode Quick-Fill Drawer
 * extracted from `pages/commander/kiosk.js` for First-Load JS reduction (P3-07).
 */
import { Delete, X } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  canShowClubJaqkScanSimulator,
  buildSimulatedAamvaBarcodeString,
} from '../../../lib/commander/clubJaqkDemoScanSimulator';

function liveFormatPhone(value) {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
}

export function KioskNumericKeypad({ value, onChange, maxDigits = 10 }) {
  const append = (digit) => {
    const digits = String(value || '').replace(/\D/g, '');
    if (digits.length >= maxDigits) return;
    onChange(liveFormatPhone(digits + digit));
  };
  const backspace = () => {
    const digits = String(value || '').replace(/\D/g, '').slice(0, -1);
    onChange(liveFormatPhone(digits));
  };

  return (
    <div className="kiosk-telephone-keypad grid grid-cols-3 gap-2">
      {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Backspace', '0'].map((key) => (
        <SatinButton
          key={key}
          type="button"
          variant="secondary"
          aria-label={key}
          onClick={key === 'Backspace' ? backspace : () => append(key)}
          className={`companion-face kiosk-phone-key phone-key-${key.toLowerCase()}`}
        >
          {key === 'Backspace' ? <Delete aria-hidden="true" /> : key}
        </SatinButton>
      ))}
    </div>
  );
}

export function KioskIdQuickFillDrawer({
  titleText,
  hintText,
  applyLabel,
  cancelLabel,
  idRawInput,
  setIdRawInput,
  onApply,
  onClose,
}) {
  return (
    <div className="rounded-xl bg-[#0A1829] border border-[#1054AE]/60 p-3.5 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
          {titleText}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close ID Quick-Fill"
          className="text-[#9FB3C8] p-1"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <p className="text-xs text-[#BDD0E2]">{hintText}</p>
      {canShowClubJaqkScanSimulator() && (
        <SatinButton
          type="button"
          variant="secondary"
          size="sm"
          data-testid="jaqk-kiosk-simulate-id-btn"
          onClick={() => {
            const simRaw = buildSimulatedAamvaBarcodeString();
            setIdRawInput?.(simRaw);
            onApply?.(simRaw);
          }}
          className="w-full py-2 rounded-lg text-xs font-bold justify-center"
        >
          Simulate Sample TX Driver License
        </SatinButton>
      )}
      <img
        className="kiosk-barcode-example"
        src="/images/commander/kiosk/barcode-exception.webp"
        alt="Scanning The Barcode On The Back Of An ID"
      />
      <textarea
        rows={2}
        value={idRawInput}
        onChange={(e) => setIdRawInput(e.target.value)}
        onKeyDown={(e) => {
          if (
            e.key === 'Enter'
            && !e.shiftKey
            && (idRawInput.includes('DCS') || idRawInput.includes('DAC') || idRawInput.includes('DAA'))
          ) {
            e.preventDefault();
            onApply();
          }
        }}
        placeholder="Scan Or Paste PDF417 ID Barcode..."
        autoFocus
        className="w-full bg-[#040D18] border border-[#445E77] rounded-lg px-3 py-2 text-white text-xs font-mono placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
      />
      <div className="flex gap-2">
        <SatinButton
          variant="primary"
          type="button"
          onClick={onApply}
          disabled={!idRawInput.trim()}
          className="flex-1 py-2 rounded-lg text-white text-xs font-bold disabled:opacity-50"
        >
          {applyLabel}
        </SatinButton>
        <SatinButton
          variant="secondary"
          type="button"
          onClick={onClose}
          className="px-4 py-2 rounded-lg text-[#BDD0E2] text-xs font-semibold"
        >
          {cancelLabel}
        </SatinButton>
      </div>
    </div>
  );
}

export default KioskIdQuickFillDrawer;
