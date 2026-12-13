/**
 * Member Card Sticker Settings Panel
 * Lazy-loaded via next/dynamic on /commander/settings to keep first-load JS lean.
 */
import { SatinButton, SatinChip } from '../shared/Satin';

export default function MemberCardStickerPanel({
  settings,
  controlsDisabled,
  venueName,
  onChange,
  onSuccess,
  onError,
}) {
  return (
    <div className="pt-4 border-t border-[#445E77]/60 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="font-medium text-white">Member Card Sticker Style</div>
          <p className="text-sm text-[#BDD0E2]">
            Choose White Background, Solid Black Background, Or Automatic Color By Membership Tier For All Printed Member Stickers
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <SatinChip
            selected={settings.member_card_theme === 'light'}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_theme', 'light')}
          >
            White Background
          </SatinChip>
          <SatinChip
            selected={settings.member_card_theme === 'dark'}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_theme', 'dark')}
          >
            Black Background
          </SatinChip>
          <SatinChip
            selected={settings.member_card_theme === 'by_tier'}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_theme', 'by_tier')}
          >
            Auto By Tier
          </SatinChip>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="font-medium text-white">Black Sticker Text Weight</div>
          <p className="text-sm text-[#BDD0E2]">
            Tune White Letter Stroke Compensation So Solid Black Thermal Stickers Stay Razor Sharp
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <SatinChip
            selected={settings.member_card_density === 'normal'}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_density', 'normal')}
          >
            Standard
          </SatinChip>
          <SatinChip
            selected={settings.member_card_density === 'crisp'}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_density', 'crisp')}
          >
            Crisp
          </SatinChip>
          <SatinChip
            selected={settings.member_card_density === 'bold'}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_density', 'bold')}
          >
            Bold
          </SatinChip>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="font-medium text-white">Sticker Copies And Sign-Up Auto-Print</div>
          <p className="text-sm text-[#BDD0E2]">
            Set Default Copy Count Per Print And Whether New Member Sign-Ups Automatically Print A Sticker
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <SatinChip
            selected={Number(settings.member_card_default_copies) !== 2}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_default_copies', 1)}
          >
            Single Copy
          </SatinChip>
          <SatinChip
            selected={Number(settings.member_card_default_copies) === 2}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_default_copies', 2)}
          >
            Two Copies
          </SatinChip>
          <SatinChip
            selected={settings.member_card_auto_print_on_enroll !== false}
            disabled={controlsDisabled}
            onClick={() => onChange('member_card_auto_print_on_enroll', settings.member_card_auto_print_on_enroll === false)}
          >
            Auto-Print On Sign-Up
          </SatinChip>
          <SatinButton
            variant="secondary"
            size="sm"
            type="button"
            onClick={async () => {
              try {
                const { autoPrintTestSticker } = await import('../../../lib/commander/memberCardPrint');
                const res = await autoPrintTestSticker({
                  venueName: venueName || 'Club Commander',
                  theme: settings.member_card_theme,
                  density: settings.member_card_density,
                });
                if (res?.printed) {
                  onSuccess?.('Test Sticker Sent To Printer');
                } else {
                  onError?.(res?.error || 'Could Not Print Test Sticker');
                }
              } catch {
                onError?.('Could Not Print Test Sticker');
              }
            }}
          >
            Print Test Sticker
          </SatinButton>
        </div>
      </div>
    </div>
  );
}
