/**
 * Compact floating Light / Dark Mode pill for player-facing screens and kiosks
 * (/commander/kiosk, /commander/lobby, /commander/check-in/[code],
 *  /commander/waitlist/status/[id], /commander/my-promos, /commander/tournaments/[id]/public).
 *
 * Dynamically loaded via next/dynamic({ ssr: false }) in pages/_app.js only on
 * eligible player/kiosk routes — zero First-Load JS cost on staff or TV routes.
 */
import { useState, useEffect } from 'react';
import { Moon, Sun } from 'lucide-react';
import {
  THEME_CHANGE_EVENT,
  writeStoredThemeMode,
  syncCurrentDocumentTheme,
} from '@smarter-poker/commander-shared/lib/commander/themeMode';

export default function PublicThemeToggle() {
  const [effectiveTheme, setEffectiveTheme] = useState('dark');

  useEffect(() => {
    const sync = () => {
      const current = document?.documentElement?.dataset?.sdTheme === 'light' ? 'light' : 'dark';
      setEffectiveTheme(current);
    };
    sync();
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const nextTheme = effectiveTheme === 'light' ? 'dark' : 'light';

  const handleToggle = () => {
    writeStoredThemeMode(nextTheme);
    const applied = syncCurrentDocumentTheme();
    setEffectiveTheme(applied);
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      data-public-theme-toggle=""
      aria-label={effectiveTheme === 'light' ? 'Switch To Dark Mode' : 'Switch To Light Mode'}
      title={effectiveTheme === 'light' ? 'Switch To Dark Mode' : 'Switch To Light Mode'}
      className="cmd-public-theme-pill print:hidden"
    >
      {effectiveTheme === 'light' ? (
        <>
          <Moon size={15} aria-hidden="true" />
          <span>Dark</span>
        </>
      ) : (
        <>
          <Sun size={15} aria-hidden="true" />
          <span>Light</span>
        </>
      )}
    </button>
  );
}
