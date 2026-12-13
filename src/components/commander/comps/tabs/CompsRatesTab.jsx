/**
 * Comp System Rates Tab (lazy-loaded via next/dynamic from pages/commander/comps.js).
 * Includes the live Comp Rate & Happy Hour Payout Simulator (Phase 4 Item #6).
 */
import { TrendingUp, Plus, Loader2, Pencil, Trash2, Shield } from 'lucide-react';
import { SatinButton } from '../../shared/Satin';
import { asNumber } from '../../../../lib/commander/apiShape';
import { unitLabelForRateType } from '../../../../lib/commander/compRules';
import {
  describeRate,
  formatHappyHourWindows,
  gameLabel,
  normalizeHappyHourWindows,
} from '../../../../lib/commander/compRateRules';
import CompRateSimulatorPanel from '../CompRateSimulatorPanel';
import { COMP_CATEGORIES, EMPTY_RATE_FORM, RATE_TYPE_OPTIONS } from './compsShared';

export default function CompsRatesTab({ ctx }) {
  const {
    autoCompRate,
    router,
    setRateForm,
    setRateModalOpen,
    ratesLoading,
    compRates,
    openPinModal,
    venueTimeZone,
  } = ctx;

  return (
    <div className="space-y-4">
      <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#1054AE]/10 flex items-center justify-center">
            <TrendingUp className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <p className="text-base font-bold text-white">Default Auto Rake-Back</p>
            <p className="text-[13px] text-[#BDD0E2]">Paid Per Hour Of Play When No Active Hourly Rate Below Fits The Table</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-2xl font-bold text-[#F2F7FF] font-mono">
            ${autoCompRate.toFixed(2)}/hr
          </span>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => router.push('/commander/settings')}
            className="px-3 py-2 text-xs font-medium"
          >
            Venue Settings
          </SatinButton>
        </div>
      </div>

      {/* Live Comp Rate & Happy Hour Payout Preview Calculator (Phase 4 Item #6) */}
      <CompRateSimulatorPanel
        rates={compRates}
        autoCompRate={autoCompRate}
        timeZone={venueTimeZone}
      />

      <div>
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Per-Game &amp; Tier Comp Rates</p>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => { setRateForm(EMPTY_RATE_FORM); setRateModalOpen(true); }}
            className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            New Comp Rate
          </SatinButton>
        </div>

        {ratesLoading ? (
          <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" /></div>
        ) : compRates.length > 0 ? (
          <div className="space-y-2">
            {compRates.map(r => (
              <div
                key={r.id}
                className={`p-4 bg-[#0A1829] border rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  r.is_active === false ? 'border-[#445E77]/50 opacity-60' : 'border-[#445E77]'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-bold text-white truncate">{r.name}</p>
                    {r.is_default && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[#0C55C0]/25 text-[#F2F7FF] font-semibold">
                        Default
                      </span>
                    )}
                    <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
                      r.is_active === false ? 'bg-[#EF4444]/15 text-[#EF4444]' : 'bg-[#1054AE]/15 text-[#F2F7FF]'
                    }`}>
                      {r.is_active === false ? 'Inactive' : 'Active'}
                    </span>
                  </div>
                  <p className="text-xs text-[#93A9C0] mt-1">
                    {(RATE_TYPE_OPTIONS.find(o => o.key === r.rate_type)?.label) || (r.rate_type ? String(r.rate_type).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Hourly')}
                    {Array.isArray(r.game_types) && r.game_types.length > 0 ? ` · ${r.game_types.map(gameLabel).join(', ')}` : ''}
                    {r.min_stakes ? ` · Min ${r.min_stakes}` : ''}
                    {Number(r.weekend_multiplier) > 1 ? ` · Weekend ${r.weekend_multiplier}x` : ''}
                    {Number(r.vip_multiplier) > 1 ? ` · VIP ${r.vip_multiplier}x` : ''}
                    {normalizeHappyHourWindows(r).length > 0 && Number(r.happy_hour_multiplier) > 1
                      ? ` · Happy Hour ${r.happy_hour_multiplier}x (${formatHappyHourWindows(r)})`
                      : ''}
                  </p>
                  {(() => {
                    const use = describeRate(r, compRates, { autoCompRate });
                    return (
                      <div className="mt-1.5 space-y-0.5" data-testid="comp-rate-usage">
                        <p className="text-xs text-[#BDD0E2]">
                          <span className={`font-semibold ${use.applied ? 'text-[#F2F7FF]' : 'text-[#93A9C0]'}`}>
                            {use.applied ? 'In Use For: ' : 'Not In Use: '}
                          </span>
                          {use.usedFor}
                          {use.shadowedBy ? ` · Same Tables Earn Under ${use.shadowedBy.name || 'Another Rate'}` : ''}
                        </p>
                        <p className="text-xs text-[#93A9C0]">{use.example}</p>
                      </div>
                    );
                  })()}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-base font-bold text-[#F2F7FF] font-mono mr-2">
                    ${asNumber(r.comp_value, 0).toFixed(2)}/{r.unit_label || 'hr'}
                  </span>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => openPinModal('rate_toggle', r)}
                    className="px-2.5 py-1.5 text-xs font-medium"
                  >
                    {r.is_active === false ? 'Enable' : 'Disable'}
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const existingWindows = normalizeHappyHourWindows(r);
                      const firstWin = existingWindows[0] || null;
                      const remainingWins = existingWindows.slice(1);
                      const { happy_hour_windows: _omitHh, ...restSettings } = (r.settings && typeof r.settings === 'object' ? r.settings : {});
                      setRateForm({
                        id: r.id,
                        expected_updated_at: r.updated_at || null,
                        name: r.name || '',
                        description: r.description || '',
                        rate_type: r.rate_type || 'hourly',
                        comp_value: String(r.comp_value ?? 0),
                        unit_label: r.unit_label || unitLabelForRateType(r.rate_type || 'hourly'),
                        game_types: Array.isArray(r.game_types) ? r.game_types.join(', ') : '',
                        min_stakes: r.rate_type === 'tournament' ? '' : (r.min_stakes || ''),
                        weekday_multiplier: String(r.weekday_multiplier ?? 1),
                        weekend_multiplier: String(r.weekend_multiplier ?? 1),
                        happy_hour_multiplier: String(r.happy_hour_multiplier ?? 1),
                        vip_multiplier: String(r.vip_multiplier ?? 1),
                        happy_hour_enabled: Boolean(firstWin),
                        happy_hour_days: firstWin ? firstWin.days : [1, 2, 3, 4, 5],
                        happy_hour_start: firstWin ? firstWin.start_time : '14:00',
                        happy_hour_end: firstWin ? firstWin.end_time : '18:00',
                        extra_happy_hour_windows: remainingWins,
                        extra_settings: restSettings,
                        is_active: r.is_active !== false,
                        is_default: Boolean(r.is_default),
                      });
                      setRateModalOpen(true);
                    }}
                    aria-label="Edit Comp Rate"
                    className="p-2 text-[#F2F7FF]"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </SatinButton>
                  <SatinButton
                    variant="danger"
                    size="sm"
                    onClick={() => openPinModal('rate_delete', r)}
                    aria-label="Delete Comp Rate"
                    className="p-2"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </SatinButton>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="px-4 py-6 bg-[#0A1829] border border-[#445E77] rounded-xl text-center">
            <p className="text-xs text-[#93A9C0]">
              No Custom Comp Rates Configured Yet. Click New Comp Rate To Add Per-Game Or Tier Rules.
            </p>
          </div>
        )}
      </div>

      <div>
        <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-2">Manual Comp Categories</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {COMP_CATEGORIES.map(cat => {
            const Icon = cat.icon;
            return (
              <div key={cat.key} className="flex items-center gap-3 px-4 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-xl">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '20' }}>
                  <Icon className="w-4 h-4" style={{ color: cat.color }} />
                </div>
                <div className="flex-1">
                  <p className="text-sm font-medium text-white">{cat.label}</p>
                  <p className="text-xs text-[#93A9C0]">{cat.desc}</p>
                </div>
                <Shield className="w-3.5 h-3.5 text-[#F2F7FF]" />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
