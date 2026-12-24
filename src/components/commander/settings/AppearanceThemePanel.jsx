/**
 * Settings Appearance & Theme Panel (lazy-loaded via next/dynamic in settings.js).
 *
 * Provides:
 *  - Immediate This-Device Dark / Light / Auto switcher + Use Room Default reset
 *  - High Contrast (Daylight Glare Boost) & Overnight Low-Glare Night Shift controls
 *  - Room Default Theme, Player Kiosk surface note, and Room TV Displays policy
 *  - Auto Day/Night Schedule with live room-timezone status & mini Tablet/TV preview
 */
import { useEffect, useMemo, useState } from 'react';
import { Contrast, Monitor, Moon, Sun, Tv } from 'lucide-react';
import ThemeModeToggle from '@smarter-poker/commander-shared/components/commander/shared/ThemeModeToggle';
import {
  THEME_CHANGE_EVENT,
  describeAutoScheduleStatus,
  normalizeVenueThemeConfig,
  readHighContrast,
  readNightDim,
  syncCurrentDocumentTheme,
  triggerThemeTransition,
  writeHighContrast,
  writeNightDim,
} from '@smarter-poker/commander-shared/lib/commander/themeMode';
import { SatinButton } from '../shared/Satin';
import s from './SettingsPage.module.css';

function formatClock12h(hhmm) {
  const [hRaw, mRaw] = String(hhmm || '07:00').split(':').map(Number);
  const h = Number.isFinite(hRaw) ? hRaw : 7;
  const m = Number.isFinite(mRaw) ? mRaw : 0;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export default function AppearanceThemePanel({
  themeConfig,
  onChangeThemeConfig,
  disabled,
  timeZone = 'America/Chicago',
}) {
  const norm = normalizeVenueThemeConfig(themeConfig);
  const [highContrast, setHighContrast] = useState(false);
  const [localNightDim, setLocalNightDim] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const refresh = () => {
      setHighContrast(readHighContrast());
      setLocalNightDim(readNightDim());
    };
    refresh();
    window.addEventListener(THEME_CHANGE_EVENT, refresh);
    const id = setInterval(() => setTick((t) => t + 1), 60_000);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, refresh);
      clearInterval(id);
    };
  }, []);

  const scheduleStatus = useMemo(
    () => describeAutoScheduleStatus(norm, new Date(), timeZone),
    [norm, timeZone, tick] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const previewTvTheme = norm.display_theme === 'follow'
    ? scheduleStatus.effectiveNow
    : norm.display_theme;

  const toggleHighContrast = () => {
    const next = !highContrast;
    writeHighContrast(next);
    setHighContrast(next);
    syncCurrentDocumentTheme();
  };

  const toggleLocalNightDim = () => {
    const next = !localNightDim;
    triggerThemeTransition();
    writeNightDim(next);
    setLocalNightDim(next);
    syncCurrentDocumentTheme();
  };

  return (
    <div className="p-4 space-y-4" data-settings-appearance="">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="font-medium text-white">This Device Appearance</p>
          <p className="text-sm text-[#BDD0E2]">
            Switch Between Dark, Light, Or Auto On This Device Immediately (Synced With World Hub · Shortcut: Alt+Shift+T)
          </p>
        </div>
        <div className="w-full sm:w-64 shrink-0">
          <ThemeModeToggle />
        </div>
      </div>

      <div className="pt-3 border-t border-[#445E77]/60 grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#040D18]/70 border border-[#2A4560]">
          <div className="min-w-0">
            <p className="text-sm font-medium text-white flex items-center gap-1.5">
              <Contrast className="w-4 h-4 shrink-0" aria-hidden="true" />
              Daylight High-Contrast Boost
            </p>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              Crisper WCAG AAA Ink &amp; Borders For Window-Facing Desks (This Device)
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={highContrast}
            aria-label="Toggle Daylight High-Contrast Boost"
            data-settings-high-contrast=""
            onClick={toggleHighContrast}
            className={s.switch}
          >
            <span className={s.switchTrack}>
              <span className={s.switchThumb} />
            </span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#040D18]/70 border border-[#2A4560]">
          <div className="min-w-0">
            <p className="text-sm font-medium text-white flex items-center gap-1.5">
              <Moon className="w-4 h-4 shrink-0" aria-hidden="true" />
              Overnight Low-Glare Night Shift
            </p>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              Softens Peak White Luminance In Dark Mode For Late-Night Rooms &amp; Wall TVs
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(norm.night_dim || localNightDim)}
            aria-label="Toggle Overnight Low-Glare Night Shift"
            data-settings-night-dim=""
            onClick={() => {
              const currentOn = Boolean(norm.night_dim || localNightDim);
              const next = !currentOn;
              if (!disabled) {
                onChangeThemeConfig({
                  ...norm,
                  night_dim: next,
                });
                triggerThemeTransition();
                writeNightDim(next);
                setLocalNightDim(next);
                syncCurrentDocumentTheme();
              } else {
                toggleLocalNightDim();
              }
            }}
            className={s.switch}
          >
            <span className={s.switchTrack}>
              <span className={s.switchThumb} />
            </span>
          </button>
        </div>
      </div>

      <div className="pt-3 border-t border-[#445E77]/60 grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <p className="text-sm font-medium text-white mb-1">Room Default Theme</p>
          <p className="text-xs text-[#BDD0E2] mb-2">Default For New Staff Devices</p>
          <div className="flex gap-2">
            {[
              { value: 'dark', label: 'Dark (Default)' },
              { value: 'light', label: 'Light' },
            ].map((opt) => {
              const active = norm.default_theme === opt.value;
              return (
                <SatinButton
                  key={opt.value}
                  type="button"
                  variant={active ? 'primary' : 'secondary'}
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => onChangeThemeConfig({ ...norm, default_theme: opt.value })}
                  className="flex-1 min-h-[44px] sm:min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold"
                >
                  {opt.label}
                </SatinButton>
              );
            })}
          </div>
        </div>

        <div>
          <p className="text-sm font-medium text-white mb-1">Player Kiosk Theme</p>
          <p className="text-xs text-[#BDD0E2] mb-2">Approved Kiosk Artwork Stays Dark; Applies To Overlays</p>
          <div className="flex gap-1.5">
            {[
              { value: 'follow', label: 'Follow' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ].map((opt) => {
              const active = norm.kiosk_theme === opt.value;
              return (
                <SatinButton
                  key={opt.value}
                  type="button"
                  variant={active ? 'primary' : 'secondary'}
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => onChangeThemeConfig({ ...norm, kiosk_theme: opt.value })}
                  className="flex-1 min-h-[44px] sm:min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-semibold"
                >
                  {opt.label}
                </SatinButton>
              );
            })}
          </div>
        </div>

        <div>
          <p className="text-sm font-medium text-white mb-1">Room TV Displays</p>
          <p className="text-xs text-[#BDD0E2] mb-2">Wall Boards Default Dark (Per-TV Override In Displays)</p>
          <div className="flex gap-1.5">
            {[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
              { value: 'follow', label: 'Follow' },
            ].map((opt) => {
              const active = norm.display_theme === opt.value;
              return (
                <SatinButton
                  key={opt.value}
                  type="button"
                  variant={active ? 'primary' : 'secondary'}
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => onChangeThemeConfig({ ...norm, display_theme: opt.value })}
                  className="flex-1 min-h-[44px] sm:min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-semibold"
                >
                  {opt.label}
                </SatinButton>
              );
            })}
          </div>
        </div>
      </div>

      <div className="pt-3 border-t border-[#445E77]/60 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-white">Auto Day / Night Schedule</p>
            <p className="text-xs text-[#BDD0E2]">
              Automatically Switch Devices Set To Auto Between Daytime Light Mode And Nighttime Dark Mode Using Your Room Time Zone
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(norm.auto_schedule?.enabled)}
            aria-label="Enable Auto Day / Night Schedule"
            disabled={disabled}
            onClick={() =>
              onChangeThemeConfig({
                ...norm,
                auto_schedule: {
                  ...norm.auto_schedule,
                  enabled: !norm.auto_schedule.enabled,
                },
              })
            }
            className={s.switch}
          >
            <span className={s.switchTrack}>
              <span className={s.switchThumb} />
            </span>
          </button>
        </div>

        {norm.auto_schedule?.enabled && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="theme-light-start" className="block text-xs font-medium text-[#BDD0E2] mb-1">
                Light Mode Starts
              </label>
              <input
                id="theme-light-start"
                type="time"
                value={norm.auto_schedule?.light_start || '07:00'}
                disabled={disabled}
                onChange={(e) =>
                  onChangeThemeConfig({
                    ...norm,
                    auto_schedule: { ...norm.auto_schedule, light_start: e.target.value },
                  })
                }
                className="cmd-input w-full text-sm"
              />
            </div>
            <div>
              <label htmlFor="theme-dark-start" className="block text-xs font-medium text-[#BDD0E2] mb-1">
                Dark Mode Starts
              </label>
              <input
                id="theme-dark-start"
                type="time"
                value={norm.auto_schedule?.dark_start || '18:00'}
                disabled={disabled}
                onChange={(e) =>
                  onChangeThemeConfig({
                    ...norm,
                    auto_schedule: { ...norm.auto_schedule, dark_start: e.target.value },
                  })
                }
                className="cmd-input w-full text-sm"
              />
            </div>
          </div>
        )}

        {/* Live Room-Timezone Schedule Status & Mini Device Preview */}
        <div
          className="rounded-xl p-3 bg-[#040D18]/75 border border-[#2A4560] space-y-2.5"
          data-theme-schedule-preview=""
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-white inline-flex items-center gap-1.5">
              {scheduleStatus.effectiveNow === 'light' ? (
                <Sun className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              Active Now ({scheduleStatus.timeZone}):{' '}
              {scheduleStatus.effectiveNow === 'light' ? 'Light Mode' : 'Dark Mode'}
            </span>
            <span className="text-[#BDD0E2]">
              {scheduleStatus.enabled
                ? `Next Switch To ${scheduleStatus.nextSwitchTheme === 'light' ? 'Light' : 'Dark'} At ${formatClock12h(scheduleStatus.nextSwitchTime)}`
                : 'Manual Room Default (Auto Schedule Off)'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div
              data-dark-surface={scheduleStatus.effectiveNow === 'dark' ? '' : undefined}
              className="rounded-lg p-2.5 border text-xs flex items-center justify-between"
              style={
                scheduleStatus.effectiveNow === 'light'
                  ? { background: '#F3F6FB', borderColor: '#B8CBE0', color: '#0B1C2E' }
                  : { background: '#0A1829', borderColor: '#2A4560', color: '#F2F7FF' }
              }
            >
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Monitor className="w-3.5 h-3.5" aria-hidden="true" />
                Staff Tablets
              </span>
              <span className="font-bold uppercase tracking-wide text-[10px]">
                {scheduleStatus.effectiveNow}
              </span>
            </div>
            <div
              data-dark-surface={previewTvTheme === 'dark' ? '' : undefined}
              className="rounded-lg p-2.5 border text-xs flex items-center justify-between"
              style={
                previewTvTheme === 'light'
                  ? { background: '#F3F6FB', borderColor: '#B8CBE0', color: '#0B1C2E' }
                  : { background: '#06111F', borderColor: '#2A4560', color: '#F2F7FF' }
              }
            >
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Tv className="w-3.5 h-3.5" aria-hidden="true" />
                Wall TVs
              </span>
              <span className="font-bold uppercase tracking-wide text-[10px]">
                {previewTvTheme}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
