/**
 * Settings Appearance & Theme Panel (lazy-loaded via next/dynamic in settings.js).
 */
import ThemeModeToggle from '@smarter-poker/commander-shared/components/commander/shared/ThemeModeToggle';
import { normalizeVenueThemeConfig } from '@smarter-poker/commander-shared/lib/commander/themeMode';
import { SatinButton } from '../shared/Satin';
import s from './SettingsPage.module.css';

export default function AppearanceThemePanel({ themeConfig, onChangeThemeConfig, disabled }) {
  const norm = normalizeVenueThemeConfig(themeConfig);

  return (
    <div className="p-4 space-y-4" data-settings-appearance="">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="font-medium text-white">This Device Appearance</p>
          <p className="text-sm text-[#BDD0E2]">
            Switch Between Dark, Light, Or Auto On This Device Immediately (Synced With World Hub)
          </p>
        </div>
        <div className="w-full sm:w-64 shrink-0">
          <ThemeModeToggle />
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
                  className="flex-1 min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-semibold"
                >
                  {opt.label}
                </SatinButton>
              );
            })}
          </div>
        </div>

        <div>
          <p className="text-sm font-medium text-white mb-1">Player Kiosk Theme</p>
          <p className="text-xs text-[#BDD0E2] mb-2">Check-In Kiosk Surface</p>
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
                  className="flex-1 min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-semibold"
                >
                  {opt.label}
                </SatinButton>
              );
            })}
          </div>
        </div>

        <div>
          <p className="text-sm font-medium text-white mb-1">Room TV Displays</p>
          <p className="text-xs text-[#BDD0E2] mb-2">Wall Boards Default Dark</p>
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
                  className="flex-1 min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-semibold"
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
      </div>
    </div>
  );
}
