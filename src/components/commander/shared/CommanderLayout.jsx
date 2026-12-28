import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import SharedCommanderLayout from '@smarter-poker/commander-shared/components/commander/shared/CommanderLayout';
import GlobalHeader from './GlobalHeader';
import { FLOOR_THEME_CHANGE_EVENT, initFloorTheme, toggleFloorMode } from '../../../lib/commander/floorTheme';

// Staff with no authenticator: a once-a-day, non-blocking "Protect Your Club"
// prompt (2026-12-11). Client only, and loaded after the page.
const StaffTwoFactorPrompt = dynamic(() => import('../security/StaffTwoFactorPrompt'), { ssr: false });
const GlobalFloorCallOverlay = dynamic(() => import('./GlobalFloorCallOverlay'), { ssr: false });
// VIP arrival and tier-up alerts for Floor, Brush and Host staff (2026-12-14).
const HostAlertsBar = dynamic(() => import('./HostAlertsBar'), { ssr: false });
const CommanderAccountMenu = dynamic(() => import('./CommanderAccountMenu'), { ssr: false });
const PinLockoutHeaderPill = dynamic(() => import('../staff/PinLockoutHeaderPill'), { ssr: false });

export default function CommanderLayout({ dashboardCardIds: _unusedIds, dashboardOpenTools: _unusedOpen, dashboardVenueName, dashboardHelp, homeHost = false, ...props }) {
  const [openRequest, setOpenRequest] = useState(0);
  const [floorTheme, setFloorTheme] = useState({ highContrast: false, largeText: false });

  useEffect(() => {
    setFloorTheme(initFloorTheme());
    const onThemeChange = (ev) => {
      if (ev?.detail) setFloorTheme(ev.detail);
    };
    window.addEventListener(FLOOR_THEME_CHANGE_EVENT, onThemeChange);
    return () => window.removeEventListener(FLOOR_THEME_CHANGE_EVENT, onThemeChange);
  }, []);

  const floorModeActive = floorTheme.highContrast && floorTheme.largeText;

  const renderAccountMenu = ({ closeMenu }) => (
    <>
      <CommanderAccountMenu
        closeMenu={closeMenu}
        dashboardVenueName={dashboardVenueName}
        onTwoFactor={() => setOpenRequest((request) => request + 1)}
      />
      {!homeHost && (
        <div className="px-3 py-2 border-t border-[#132A42] print:hidden">
          <button
            type="button"
            data-testid="floor-mode-toggle"
            aria-pressed={floorModeActive}
            aria-label={floorModeActive ? 'Disable Dim-Room High-Contrast Floor Mode' : 'Enable Dim-Room High-Contrast Floor Mode'}
            title={floorModeActive ? 'Floor Mode: High-Contrast + Large Type On' : '1-Tap Dim-Room Floor Mode (High-Contrast + Large Type)'}
            onClick={() => setFloorTheme(toggleFloorMode(floorTheme))}
            className={`w-full inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-3 rounded-lg border text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-white ${
              floorModeActive
                ? 'bg-[#1B6EF3] border-[#FFFFFF] text-[#FFFFFF]'
                : 'bg-[#0A1829]/95 border-[#6A94BD] text-[#F2F7FF] hover:bg-[#0F2236]'
            }`}
          >
            <span aria-hidden="true" className="inline-block w-2.5 h-2.5 rounded-full border border-current bg-current opacity-90" />
            <span>{floorModeActive ? 'Floor Mode: On' : 'Floor Mode'}</span>
          </button>
        </div>
      )}
    </>
  );
  return (
    <>
      {!homeHost && <GlobalFloorCallOverlay positionMode="sticky" />}
      {!homeHost && <HostAlertsBar />}
      <SharedCommanderLayout {...props} PinLockoutHeaderPill={PinLockoutHeaderPill} renderGlobalHeader={headerProps => <GlobalHeader {...headerProps} dashboardVenueName={dashboardVenueName} dashboardHelp={dashboardHelp} />} renderAccountMenu={renderAccountMenu} />
      <StaffTwoFactorPrompt openRequest={openRequest} />
    </>
  );
}
