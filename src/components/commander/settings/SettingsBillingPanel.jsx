/**
 * SettingsBillingPanel
 * Dynamically loaded (ssr: false) on the "Time Billing & Comps" tab of
 * /commander/settings so initial First-Load JS stays well under budget.
 */
import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import { Plus, X as XIcon } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';

const VenueRewardRules = dynamic(
  () => import('../members/VenueRewards').then((m) => m.VenueRewardRules),
  { ssr: false }
);

function gameCode(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export default function SettingsBillingPanel({
  venueId,
  venueName = '',
  settings,
  controlsDisabled,
  canManageSettings,
  settingsLoaded,
  gameChoices,
  handleChange,
  SettingNumber,
}) {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash.replace(/^#/, '');
    if (hash === 'time-packages') {
      const target = document.getElementById('time-packages');
      if (target) target.scrollIntoView({ block: 'start' });
    }
  }, []);

  return (
    <>
      {venueId && <VenueRewardRules key={venueId} venueId={venueId} venueName={venueName} />}

      {/* Membership Plans & Public Listing Controls */}
      <section className="cmd-panel scroll-mt-40">
        <div className="p-4 border-b border-[#445E77]">
          <h2 className="font-semibold text-white">Membership Plans &amp; Public Visibility</h2>
        </div>
        <div className="divide-y divide-[#445E77]">
          <div className="p-4 flex items-center justify-between gap-4">
            <div>
              <p className="font-medium text-white">Paid Access Memberships</p>
              <p className="text-sm text-[#BDD0E2]">Turn Off For Free Home Games Or Charity Rooms Without Paid Passes</p>
            </div>
            <div className="flex gap-1.5">
              {[
                { val: true, label: 'Enabled' },
                { val: false, label: 'Off' },
              ].map((opt) => (
                <SatinChip
                  key={opt.label}
                  selected={(settings.paid_memberships_enabled !== false) === opt.val}
                  onClick={() => {
                    handleChange('paid_memberships_enabled', opt.val);
                    if (opt.val === false && settings.publish_membership_plans === true) {
                      handleChange('publish_membership_plans', false);
                    }
                  }}
                  disabled={controlsDisabled}
                  aria-pressed={(settings.paid_memberships_enabled !== false) === opt.val}
                  className="min-h-[44px] px-4 text-sm font-medium"
                >
                  {opt.label}
                </SatinChip>
              ))}
            </div>
          </div>
          <div className="p-4 flex items-center justify-between gap-4">
            <div>
              <p className="font-medium text-white">Publish Plans On Public Venue Page</p>
              <p className="text-sm text-[#BDD0E2]">
                {settings.paid_memberships_enabled === false
                  ? 'Enable Paid Access Memberships Above To Publish Plans Publicly'
                  : 'Opt-In Display Of Active Plan Prices And Perks On Poker Near Me'}
              </p>
            </div>
            <div className="flex gap-1.5">
              {[
                { val: true, label: 'Published' },
                { val: false, label: 'Private' },
              ].map((opt) => (
                <SatinChip
                  key={opt.label}
                  selected={(settings.paid_memberships_enabled !== false && settings.publish_membership_plans === true) === opt.val}
                  onClick={() => handleChange('publish_membership_plans', opt.val)}
                  disabled={controlsDisabled || settings.paid_memberships_enabled === false}
                  aria-pressed={(settings.paid_memberships_enabled !== false && settings.publish_membership_plans === true) === opt.val}
                  className="min-h-[44px] px-4 text-sm font-medium"
                >
                  {opt.label}
                </SatinChip>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Time Billing & Per-Game Overrides */}
      <section className="cmd-panel scroll-mt-40">
        <div className="p-4 border-b border-[#445E77]">
          <div className="flex items-center gap-3">
            <h2 className="font-semibold text-white">Time Billing &amp; Comps</h2>
          </div>
        </div>
        <div className="divide-y divide-[#445E77]">
          <div className="p-4 flex items-center justify-between gap-4">
            <div>
              <p className="font-medium text-white">Venue Type</p>
              <p className="text-sm text-[#BDD0E2]">Texas = Prepaid Time, Charity = No Time Billing</p>
            </div>
            <div className="flex gap-1.5">
              {['texas', 'charity'].map((t) => (
                <SatinChip
                  key={t}
                  selected={settings.venue_type === t}
                  onClick={() => handleChange('venue_type', t)}
                  disabled={controlsDisabled}
                  aria-pressed={settings.venue_type === t}
                  className="min-h-[44px] px-4 text-sm font-medium capitalize"
                >
                  {t}
                </SatinChip>
              ))}
            </div>
          </div>
          <SettingNumber
            label="Time Rate ($/Hour)"
            description="Hourly Rate Charged For Table Time"
            value={settings.time_billing_rate}
            onChange={(v) => handleChange('time_billing_rate', v)}
            min={0}
            max={500}
            disabled={controlsDisabled || settings.venue_type !== 'texas'}
          />
          <SettingNumber
            label="Auto-Comp Rate ($/Hour)"
            description="Comps Earned Per Hour Of Play"
            value={settings.auto_comp_rate}
            onChange={(v) => handleChange('auto_comp_rate', v)}
            min={0}
            max={100}
            step={0.25}
            disabled={controlsDisabled}
          />

          {/* Per-Game Rate Overrides */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium text-white">Per-Game Comp &amp; Time Overrides</p>
                <p className="text-xs text-[#BDD0E2]">Override Flat Room Rates For Specific Games Or Stakes</p>
              </div>
              {canManageSettings && (
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={!settingsLoaded}
                  onClick={() => {
                    const next = [
                      ...settings.game_rate_overrides,
                      {
                        id: `ovr-${Date.now()}`,
                        game: 'PLO',
                        stakes: '2/5',
                        time_rate: settings.time_billing_rate,
                        comp_rate: settings.auto_comp_rate,
                      },
                    ];
                    handleChange('game_rate_overrides', next);
                  }}
                  className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Override
                </SatinButton>
              )}
            </div>
            {settings.game_rate_overrides.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">No Per-Game Overrides Configured. All Games Use Default Rates.</p>
            ) : (
              <div className="space-y-2">
                {settings.game_rate_overrides.map((ovr, idx) => (
                  <div key={ovr.id} className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end bg-[#040D18] p-3 rounded-lg border border-[#445E77]">
                    <div>
                      <label htmlFor={`ovr-game-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Game</label>
                      <select
                        id={`ovr-game-${idx}`}
                        value={gameCode(ovr.game)}
                        disabled={controlsDisabled}
                        aria-label="Override Game"
                        onChange={(e) => {
                          const next = [...settings.game_rate_overrides];
                          next[idx] = { ...next[idx], game: e.target.value };
                          handleChange('game_rate_overrides', next);
                        }}
                        className="cmd-input w-full text-xs py-1.5"
                      >
                        {[...new Set([...gameChoices.map((g) => g.code), gameCode(ovr.game)].filter(Boolean))].map((code) => (
                          <option key={code} value={code}>{code}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`ovr-stakes-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Stakes</label>
                      <input
                        id={`ovr-stakes-${idx}`}
                        type="text"
                        value={ovr.stakes}
                        disabled={controlsDisabled}
                        onChange={(e) => {
                          const next = [...settings.game_rate_overrides];
                          next[idx] = { ...next[idx], stakes: e.target.value };
                          handleChange('game_rate_overrides', next);
                        }}
                        className="cmd-input w-full text-xs py-1.5"
                      />
                    </div>
                    <div>
                      <label htmlFor={`ovr-time-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Time $/Hr</label>
                      <input
                        id={`ovr-time-${idx}`}
                        type="number"
                        min={0}
                        max={500}
                        value={ovr.time_rate}
                        disabled={controlsDisabled}
                        onChange={(e) => {
                          const next = [...settings.game_rate_overrides];
                          next[idx] = { ...next[idx], time_rate: Number(e.target.value) || 0 };
                          handleChange('game_rate_overrides', next);
                        }}
                        className="cmd-input w-full text-xs py-1.5 text-center"
                      />
                    </div>
                    <div>
                      <label htmlFor={`ovr-comp-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Comp $/Hr</label>
                      <input
                        id={`ovr-comp-${idx}`}
                        type="number"
                        min={0}
                        max={100}
                        step={0.25}
                        value={ovr.comp_rate}
                        disabled={controlsDisabled}
                        onChange={(e) => {
                          const next = [...settings.game_rate_overrides];
                          next[idx] = { ...next[idx], comp_rate: Number(e.target.value) || 0 };
                          handleChange('game_rate_overrides', next);
                        }}
                        className="cmd-input w-full text-xs py-1.5 text-center"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={controlsDisabled}
                      onClick={() =>
                        handleChange(
                          'game_rate_overrides',
                          settings.game_rate_overrides.filter((item) => item.id !== ovr.id)
                        )
                      }
                      aria-label="Remove Override"
                      className="py-2 px-3 rounded-lg text-xs font-semibold text-[#EF4444] hover:bg-[#EF4444]/10 transition-colors"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Bulk Time Packages */}
      <section id="time-packages" className="cmd-panel scroll-mt-40">
        <div className="p-4 border-b border-[#445E77]">
          <div className="flex items-center gap-3">
            <div className="flex-1">
              <h2 className="font-semibold text-white">Bulk Time Packages</h2>
              <p className="text-xs text-[#BDD0E2]">Deals For Players Who Buy Time In Bulk</p>
            </div>
            {canManageSettings && (
              <SatinButton
                variant="primary"
                size="sm"
                disabled={!settingsLoaded}
                onClick={() => {
                  const pkgs = [...(settings.bulk_time_packages || [])];
                  pkgs.push({
                    id: `pkg-${Date.now()}`,
                    name: `Package ${pkgs.length + 1}`,
                    hours: 5,
                    price: 50,
                    active: true,
                  });
                  handleChange('bulk_time_packages', pkgs);
                }}
                className="min-h-[44px] px-3 text-xs font-medium"
              >
                + Add Package
              </SatinButton>
            )}
          </div>
        </div>
        <div className="divide-y divide-[#445E77]">
          {(!settings.bulk_time_packages || settings.bulk_time_packages.length === 0) ? (
            <div className="p-6 text-center">
              <p className="text-sm text-[#BDD0E2]">No Bulk Packages Configured</p>
              <p className="text-xs text-[#9FB3C8] mt-1">Add Packages For Discounted Bulk Time Purchases</p>
            </div>
          ) : (
            settings.bulk_time_packages.map((pkg, idx) => (
              <div key={pkg.id || idx} className="p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={pkg.name}
                    placeholder={`Package ${idx + 1}`}
                    aria-label={`Package ${idx + 1} Name`}
                    onChange={(e) => {
                      const pkgs = [...settings.bulk_time_packages];
                      pkgs[idx] = { ...pkgs[idx], name: e.target.value };
                      handleChange('bulk_time_packages', pkgs);
                    }}
                    disabled={controlsDisabled}
                    className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const pkgs = settings.bulk_time_packages.filter((_, i) => i !== idx);
                      handleChange('bulk_time_packages', pkgs);
                    }}
                    disabled={controlsDisabled}
                    aria-label="Remove Package"
                    className="p-2 text-[#EF4444] hover:bg-[#EF4444]/10 rounded-lg text-xs font-bold disabled:opacity-50"
                  >
                    <XIcon className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor={`pkg-hours-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Hours</label>
                    <input
                      id={`pkg-hours-${idx}`}
                      type="number"
                      value={pkg.hours}
                      min={1}
                      max={500}
                      onChange={(e) => {
                        const pkgs = [...settings.bulk_time_packages];
                        const parsed = parseInt(e.target.value, 10);
                        pkgs[idx] = { ...pkgs[idx], hours: Number.isFinite(parsed) ? Math.max(1, Math.min(500, parsed)) : 1 };
                        handleChange('bulk_time_packages', pkgs);
                      }}
                      disabled={controlsDisabled}
                      className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor={`pkg-price-${idx}`} className="text-xs text-[#BDD0E2] block mb-1">Price ($)</label>
                    <input
                      id={`pkg-price-${idx}`}
                      type="number"
                      value={pkg.price}
                      min={0}
                      max={50000}
                      step={0.01}
                      onChange={(e) => {
                        const pkgs = [...settings.bulk_time_packages];
                        const parsed = parseFloat(e.target.value);
                        pkgs[idx] = { ...pkgs[idx], price: Number.isFinite(parsed) ? Math.max(0, Math.min(50000, parsed)) : 0 };
                        handleChange('bulk_time_packages', pkgs);
                      }}
                      disabled={controlsDisabled}
                      className="w-full px-2 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm text-center focus:outline-none focus:border-[#1054AE] disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <p className="text-xs text-[#BDD0E2] block mb-1">Per Hour</p>
                    <div className="px-2 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-sm text-center font-mono">
                      <span
                        className={
                          pkg.hours > 0 && pkg.price / pkg.hours < settings.time_billing_rate
                            ? 'text-[#F2F7FF]'
                            : 'text-[#BDD0E2]'
                        }
                      >
                        ${pkg.hours > 0 ? (pkg.price / pkg.hours).toFixed(2) : '0.00'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}
