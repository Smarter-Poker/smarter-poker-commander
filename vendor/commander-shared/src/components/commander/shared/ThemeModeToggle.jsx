/**
 * Shared Dark / Light / Auto Appearance Mode toggle for both Club Commander
 * hamburger menus (CommanderLayout & StandaloneGlobalHeader) and settings.
 */
import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import {
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
  readStoredThemeMode,
  syncCurrentDocumentTheme,
  writeStoredThemeMode,
} from '../../../lib/commander/themeMode';

const OPTIONS = [
  { id: 'dark', label: 'Dark', Icon: Moon },
  { id: 'light', label: 'Light', Icon: Sun },
  { id: 'auto', label: 'Auto', Icon: Monitor },
];

export default function ThemeModeToggle({ className = '', onChange = null }) {
  const [mode, setMode] = useState('dark');

  useEffect(() => {
    const refresh = () => {
      const stored = readStoredThemeMode();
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
    window.addEventListener(THEME_CHANGE_EVENT, onThemeEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const selectMode = (nextMode) => {
    const saved = writeStoredThemeMode(nextMode);
    setMode(saved);
    const effective = syncCurrentDocumentTheme();
    if (typeof onChange === 'function') onChange(saved, effective);
  };

  return (
    <div
      className={`cmd-theme-toggle ${className}`.trim()}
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
  );
}
