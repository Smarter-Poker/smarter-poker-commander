/**
 * Shared Dark / Light / Auto Appearance Mode toggle for both Club Commander
 * hamburger menus (CommanderLayout & StandaloneGlobalHeader) and settings.
 *
 * Includes a one-tap "Use Room Default" reset action whenever a local device
 * override is active so shared front-desk tablets can rejoin the room's
 * configured theme or day/night auto-schedule cleanly.
 */
import { useEffect, useState } from 'react';
import { Monitor, Moon, RotateCcw, Sun } from 'lucide-react';
import {
  THEME_BROADCAST_CHANNEL,
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
  clearStoredThemeOverride,
  readStoredThemeMode,
  syncCurrentDocumentTheme,
  triggerThemeTransition,
  writeStoredThemeMode,
} from '../../../lib/commander/themeMode';

const OPTIONS = [
  { id: 'dark', label: 'Dark', Icon: Moon },
  { id: 'light', label: 'Light', Icon: Sun },
  { id: 'auto', label: 'Auto', Icon: Monitor },
];

export default function ThemeModeToggle({
  className = '',
  onChange = null,
  onReset = null,
  showReset = true,
}) {
  const [mode, setMode] = useState('dark');
  const [hasOverride, setHasOverride] = useState(false);

  useEffect(() => {
    const refresh = () => {
      const stored = readStoredThemeMode();
      setHasOverride(Boolean(stored));
      if (stored) {
        setMode(stored);
      } else {
        const current = typeof document !== 'undefined' ? document.documentElement.dataset.sdTheme : 'dark';
        setMode(current === 'light' ? 'light' : 'dark');
      }
    };
    refresh();

    const onThemeEvent = () => refresh();
    const onStorage = (e) => {
      if (!e || e.key === null || e.key === THEME_STORAGE_KEY) refresh();
    };
    const onFocus = () => refresh();
    const onVisibilityChange = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') refresh();
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeEvent);
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onFocus);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    let bc = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(THEME_BROADCAST_CHANNEL);
        bc.onmessage = () => refresh();
      }
    } catch { /* BroadcastChannel unavailable */ }

    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeEvent);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onFocus);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      try { bc?.close(); } catch { /* ignore */ }
    };
  }, []);

  const selectMode = (nextMode) => {
    triggerThemeTransition();
    const saved = writeStoredThemeMode(nextMode);
    setMode(saved);
    setHasOverride(true);
    const effective = syncCurrentDocumentTheme();
    if (typeof onChange === 'function') onChange(saved, effective);
  };

  const resetToRoomDefault = () => {
    triggerThemeTransition();
    clearStoredThemeOverride();
    setHasOverride(false);
    const effective = syncCurrentDocumentTheme();
    setMode(effective);
    if (typeof onReset === 'function') onReset(effective);
    else if (typeof onChange === 'function') onChange(null, effective);
  };

  return (
    <div className={`cmd-theme-toggle-wrap ${className}`.trim()} data-theme-toggle-wrap="">
      <div
        className="cmd-theme-toggle"
        data-theme-toggle=""
        role="group"
        aria-label="Appearance Mode"
      >
        {OPTIONS.map(({ id, label, Icon }) => {
          const active = mode === id;
          return (
            <button
              key={id}
              type="button"
              className={`cmd-theme-toggle__btn${active ? ' is-active' : ''}`}
              data-theme-option={id}
              aria-pressed={active}
              onClick={() => selectMode(id)}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
      {showReset && hasOverride && (
        <button
          type="button"
          className="cmd-theme-toggle__reset"
          data-theme-reset=""
          onClick={resetToRoomDefault}
        >
          <RotateCcw size={12} aria-hidden="true" />
          <span>Use Room Default</span>
        </button>
      )}
    </div>
  );
}
