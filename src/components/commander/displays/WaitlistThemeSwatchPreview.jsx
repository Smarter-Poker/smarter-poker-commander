/**
 * Compact Live Waitlist TV Theme Swatch Preview
 *
 * Reads the venue's active Waitlist TV colors (defaulting new rooms with no
 * saved custom colors to #SmarterDesign Standard) and displays a compact live
 * swatch palette strip inside the Waitlist Display section on /commander/displays.
 */
import { useState, useEffect } from 'react';
import Link from 'next/link';
import { Palette } from 'lucide-react';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { DESK_COLOR_KEYS, normalizeSdColors } from '../../../lib/commander/sdPalette';
import {
  SMARTERDESIGN_WAITLIST_PALETTE,
  resolveWaitlistThemeColors,
} from '../../../lib/commander/displayPrefs';

const SWATCH_META = [
  { key: 'bgColor', label: 'Stage' },
  { key: 'cardBgColor', label: 'Panel' },
  { key: 'headerColor', label: 'Header' },
  { key: 'accentColor', label: 'Accent' },
  { key: 'textColor', label: 'Text' },
  { key: 'borderColor', label: 'Border' },
];

export default function WaitlistThemeSwatchPreview({ venueId }) {
  const [theme, setTheme] = useState({ ...SMARTERDESIGN_WAITLIST_PALETTE, isDefault: true });

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    commanderFetchJSON('/api/commander/settings', { signal: controller.signal })
      .then((json) => {
        if (controller.signal.aborted || !json?.success) return;
        const d = apiData(json);
        const normalized = normalizeSdColors(d?.desk_customization, DESK_COLOR_KEYS);
        setTheme(resolveWaitlistThemeColors(normalized));
      })
      .catch(() => { /* fallback to standard preview */ });
    return () => controller.abort();
  }, [venueId]);

  return (
    <div
      data-testid="waitlist-theme-swatch-preview"
      className="mt-2 rounded-xl border border-[#445E77]/70 bg-[#0A1829] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex flex-wrap items-center gap-3 min-w-0">
        <div className="flex items-center gap-2">
          <Palette className="w-4 h-4 text-[#86DAFF] shrink-0" aria-hidden="true" />
          <span className="text-xs font-bold text-[#F2F7FF]">
            Waitlist TV Palette:
          </span>
          <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#86DAFF]">
            {theme.isDefault ? 'SmarterDesign Standard' : 'Custom Room Theme'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2" aria-label="Active Waitlist Theme Swatches">
          {SWATCH_META.map((item) => (
            <span key={item.key} className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#BDD0E2]">
              <span
                className="w-4 h-4 rounded border border-white/30 inline-block shrink-0"
                style={{ backgroundColor: theme[item.key] }}
                title={`${item.label}: ${theme[item.key]}`}
              />
              {item.label}
            </span>
          ))}
        </div>
      </div>

      <Link
        href="/commander/waitlist/desk"
        className="text-xs font-semibold text-[#86DAFF] hover:underline shrink-0"
      >
        Customize On Waitlist Desk
      </Link>
    </div>
  );
}
