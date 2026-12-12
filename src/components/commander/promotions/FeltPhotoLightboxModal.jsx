/**
 * Felt Photo Proof Lightbox Dialog.
 * Renders the verified felt photo attached to a high hand, promotion award,
 * or bad beat jackpot payout.
 */
import { Camera, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';

export default function FeltPhotoLightboxModal({
  open,
  photoUrl = '',
  title = 'Felt Photo Proof',
  subtitle = '',
  onClose,
}) {
  if (!open || !photoUrl) return null;

  return (
    <SatinDialog
      id="promo-felt-photo-lightbox"
      open={open}
      onDismiss={onClose}
      labelledBy="felt-photo-lightbox-title"
      sheetClassName="w-full max-w-2xl max-h-[90vh] flex flex-col p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[#2A4560] pb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Camera className="w-5 h-5 text-[#22D3EE] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 id="felt-photo-lightbox-title" className="text-base font-bold text-[#F2F7FF] truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs text-[#9FB3C8] truncate">{subtitle}</p>
            )}
          </div>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label="Close Photo Preview"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center shrink-0"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="flex-1 overflow-auto flex items-center justify-center rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
        <img
          src={photoUrl}
          alt={title || 'Felt Photo Proof'}
          data-testid="felt-photo-lightbox-img"
          className="max-w-full max-h-[65vh] object-contain rounded-lg"
        />
      </div>

      <div className="flex justify-end">
        <SatinButton
          variant="secondary"
          onClick={onClose}
          className="min-h-[44px] px-5 text-sm font-semibold"
        >
          Close Preview
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
