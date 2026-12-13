/**
 * Lazy-loaded modals for Comp System: Success Overlay, Unified PIN Authorization
 * SatinDialog, and Comp Rate Create/Edit SatinDialog.
 */
import { Check, Shield, Loader2, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../../shared/Satin';
import { unitLabelForRateType } from '../../../../lib/commander/compRules';
import { EMPTY_RATE_FORM, HAPPY_HOUR_DAY_OPTIONS, RATE_TYPE_OPTIONS } from './compsShared';

export default function CompsModals({ ctx }) {
  const {
    successOverlay,
    pinContext,
    pinModalMeta,
    pinCode,
    setPinCode,
    pinError,
    setPinError,
    verifying,
    setPinContext,
    handlePinAuthorize,
    rateModalOpen,
    setRateModalOpen,
    rateForm,
    setRateForm,
    rateSaving,
    openPinModal,
  } = ctx;

  return (
    <>
      {successOverlay && (
        <div role="status" data-dark-surface="" className="fixed inset-0 z-[100020] flex items-center justify-center bg-black/80">
          <div className="text-center px-6">
            <div className="w-24 h-24 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto mb-5">
              <Check className="w-14 h-14 text-[#F2F7FF]" />
            </div>
            <h2 className="text-2xl font-bold text-white mb-2">{successOverlay.title}</h2>
            <p className="text-4xl font-black text-[#F2F7FF] mb-3">{successOverlay.amount}</p>
            <p className="text-base text-[#BDD0E2] mb-1">{successOverlay.detail}</p>
            {successOverlay.balance && (
              <p className="text-sm font-semibold text-[#F2F7FF] mt-2 bg-[#0C55C0]/10 px-4 py-2 rounded-xl inline-block">
                {successOverlay.balance}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Rate Create/Edit Modal (rendered beneath PIN authorization dialog) */}
      <SatinDialog
        id="comps-rate-editor"
        open={Boolean(rateModalOpen)}
        onDismiss={rateSaving ? undefined : () => { setRateModalOpen(false); setRateForm(EMPTY_RATE_FORM); }}
        disableEscape={rateSaving || Boolean(pinContext && pinModalMeta)}
        pauseFocusTrap={Boolean(pinContext && pinModalMeta)}
        labelledBy="comps-rate-modal-title"
        sheetClassName="w-full max-w-md max-h-[90vh] overflow-y-auto"
      >
        <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
          <h3 id="comps-rate-modal-title" className="text-base font-bold text-white">
            {rateForm.id ? 'Edit Comp Rate' : 'New Comp Rate'}
          </h3>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => { setRateModalOpen(false); setRateForm(EMPTY_RATE_FORM); }}
            aria-label="Close Rate Modal"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </SatinButton>
        </div>
        <div className="p-4 space-y-3">
          <div>
            <label className="text-xs text-[#BDD0E2] block mb-1">Rate Name</label>
            <input
              type="text"
              value={rateForm.name}
              onChange={e => setRateForm(f => ({ ...f, name: e.target.value }))}
              placeholder="E.g., High-Stakes PLO Hourly"
              className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-[#BDD0E2] block mb-1">Rate Type</label>
              <select
                value={rateForm.rate_type}
                onChange={e => setRateForm(f => ({
                  ...f,
                  rate_type: e.target.value,
                  unit_label: unitLabelForRateType(e.target.value),
                  ...(e.target.value === 'tournament' ? { min_stakes: '', game_types: '' } : {}),
                }))}
                className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm"
              >
                {RATE_TYPE_OPTIONS.map(opt => (
                  <option key={opt.key} value={opt.key}>{opt.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-[#BDD0E2] block mb-1">Comp Value ($)</label>
              <input
                type="number"
                step="0.25"
                min="0"
                value={rateForm.comp_value}
                onChange={e => setRateForm(f => ({ ...f, comp_value: e.target.value }))}
                className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
              />
            </div>
          </div>
          <div className={`grid ${rateForm.rate_type === 'tournament' ? 'grid-cols-1' : 'grid-cols-2'} gap-3`}>
            <div>
              <label className="text-xs text-[#BDD0E2] block mb-1">Game Types</label>
              <input
                type="text"
                value={rateForm.game_types}
                onChange={e => setRateForm(f => ({ ...f, game_types: e.target.value }))}
                placeholder={rateForm.rate_type === 'tournament' ? 'All Games (Or E.g. NLH, PLO)' : 'NLH, PLO, Mixed'}
                className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm"
              />
            </div>
            {rateForm.rate_type !== 'tournament' && (
              <div>
                <label className="text-xs text-[#BDD0E2] block mb-1">Min Stakes</label>
                <input
                  type="text"
                  value={rateForm.min_stakes}
                  onChange={e => setRateForm(f => ({ ...f, min_stakes: e.target.value }))}
                  placeholder="E.g., 2/5"
                  className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm"
                />
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="comp-rate-weekday-multiplier" className="text-xs text-[#BDD0E2] block mb-1">Weekday Multiplier</label>
              <input
                id="comp-rate-weekday-multiplier"
                type="number"
                step="0.1"
                min="0.5"
                value={rateForm.weekday_multiplier}
                onChange={e => setRateForm(f => ({ ...f, weekday_multiplier: e.target.value }))}
                className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="comp-rate-happy-hour-multiplier" className="text-xs text-[#BDD0E2] block mb-1">Happy Hour Multiplier</label>
              <input
                id="comp-rate-happy-hour-multiplier"
                type="number"
                step="0.1"
                min="0.5"
                value={rateForm.happy_hour_multiplier}
                onChange={e => setRateForm(f => ({ ...f, happy_hour_multiplier: e.target.value }))}
                className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
              />
            </div>
            <div>
              <label className="text-xs text-[#BDD0E2] block mb-1">Weekend Multiplier</label>
              <input
                type="number"
                step="0.1"
                min="0.5"
                value={rateForm.weekend_multiplier}
                onChange={e => setRateForm(f => ({ ...f, weekend_multiplier: e.target.value }))}
                className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
              />
            </div>
            <div>
              <label className="text-xs text-[#BDD0E2] block mb-1">VIP Multiplier</label>
              <input
                type="number"
                step="0.1"
                min="0.5"
                value={rateForm.vip_multiplier}
                onChange={e => setRateForm(f => ({ ...f, vip_multiplier: e.target.value }))}
                className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
              />
            </div>
          </div>
          <SatinPanel depth="inset" className="rounded-xl p-3 space-y-2.5">
            <label className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(rateForm.happy_hour_enabled)}
                onChange={e => setRateForm(f => ({ ...f, happy_hour_enabled: e.target.checked }))}
              />
              Enable Happy Hour Schedule Window
            </label>
            {rateForm.happy_hour_enabled && (
              <div className="space-y-2.5 pt-1" data-testid="happy-hour-schedule-editor">
                <div>
                  <p className="text-xs text-[#BDD0E2] mb-1.5">Happy Hour Days</p>
                  <div className="flex flex-wrap gap-1.5">
                    {HAPPY_HOUR_DAY_OPTIONS.map(opt => {
                      const selected = Array.isArray(rateForm.happy_hour_days) && rateForm.happy_hour_days.includes(opt.day);
                      return (
                        <SatinChip
                          key={opt.day}
                          selected={selected}
                          onClick={() => setRateForm(f => {
                            const prev = Array.isArray(f.happy_hour_days) ? f.happy_hour_days : [];
                            const next = prev.includes(opt.day)
                              ? prev.filter(d => d !== opt.day)
                              : [...prev, opt.day].sort((a, b) => a - b);
                            return { ...f, happy_hour_days: next };
                          })}
                          className="min-h-[44px] min-w-[44px] justify-center text-xs font-semibold"
                        >
                          {opt.label}
                        </SatinChip>
                      );
                    })}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="comp-rate-happy-hour-start" className="text-xs text-[#BDD0E2] block mb-1">Start Time</label>
                    <input
                      id="comp-rate-happy-hour-start"
                      type="time"
                      value={rateForm.happy_hour_start || '14:00'}
                      onChange={e => setRateForm(f => ({ ...f, happy_hour_start: e.target.value }))}
                      className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="comp-rate-happy-hour-end" className="text-xs text-[#BDD0E2] block mb-1">End Time</label>
                    <input
                      id="comp-rate-happy-hour-end"
                      type="time"
                      value={rateForm.happy_hour_end || '18:00'}
                      onChange={e => setRateForm(f => ({ ...f, happy_hour_end: e.target.value }))}
                      className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                    />
                  </div>
                </div>
              </div>
            )}
            {Array.isArray(rateForm.extra_happy_hour_windows) && rateForm.extra_happy_hour_windows.length > 0 && (
              <p className="text-xs text-[#BDD0E2]" data-testid="extra-happy-hour-windows-badge">
                +{rateForm.extra_happy_hour_windows.length} Additional Schedule Window{rateForm.extra_happy_hour_windows.length === 1 ? '' : 's'} Preserved On Save
              </p>
            )}
          </SatinPanel>
          <div className="flex items-center gap-4 pt-1">
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <input
                type="checkbox"
                checked={rateForm.is_active}
                onChange={e => setRateForm(f => ({ ...f, is_active: e.target.checked }))}
              />
              Active Rate
            </label>
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
              <input
                type="checkbox"
                checked={rateForm.is_default}
                onChange={e => setRateForm(f => ({ ...f, is_default: e.target.checked }))}
              />
              Default For Type
            </label>
          </div>
          <div className="flex gap-2 pt-2">
            <SatinButton
              variant="secondary"
              onClick={() => { setRateModalOpen(false); setRateForm(EMPTY_RATE_FORM); }}
              className="flex-1 py-2.5 text-sm font-medium justify-center"
            >
              Cancel
            </SatinButton>
            <SatinButton
              variant="primary"
              onClick={() => openPinModal('rate_save', { ...rateForm })}
              disabled={rateSaving || !rateForm.name.trim() || rateForm.comp_value === '' || Number(rateForm.comp_value) < 0}
              className="flex-1 py-2.5 text-sm font-semibold flex items-center justify-center gap-1.5"
            >
              <Shield className="w-4 h-4" />
              Save With PIN
            </SatinButton>
          </div>
        </div>
      </SatinDialog>

      {/* Unified Staff/Manager PIN Modal (rendered AFTER and ABOVE the rate editor) */}
      <SatinDialog
        id="comps-pin-authorize"
        open={Boolean(pinContext && pinModalMeta)}
        onDismiss={verifying ? undefined : () => { setPinContext(null); setPinCode(''); setPinError(''); }}
        disableEscape={verifying}
        labelledBy="comps-pin-modal-title"
        className="z-[100010]"
        sheetClassName="w-full max-w-sm"
      >
        {pinModalMeta && (
          <>
            <div className="p-5 text-center border-b border-[#445E77]">
              <div className="w-14 h-14 rounded-full bg-[#1054AE]/10 flex items-center justify-center mx-auto mb-3">
                <Shield className="w-7 h-7 text-[#F2F7FF]" />
              </div>
              <h3 id="comps-pin-modal-title" className="text-lg font-bold text-white">{pinModalMeta.title}</h3>
              <p className="text-sm text-[#BDD0E2] mt-1">{pinModalMeta.subtitle}</p>
            </div>
            <div className="p-5 space-y-4">
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                data-wedge-allow-badge="true"
                value={pinCode}
                onChange={e => { setPinCode(e.target.value.replace(/\D/g, '')); setPinError(''); }}
                onKeyDown={e => { if (e.key === 'Enter' && !verifying) handlePinAuthorize(); }}
                placeholder="Enter 4-Digit PIN"
                autoFocus
                className="w-full px-4 py-4 bg-[#040D18] border border-[#5A7590] rounded-xl text-white text-center text-2xl tracking-[0.5em] placeholder:text-[#93A9C0] placeholder:tracking-normal placeholder:text-base focus:outline-none focus:border-[#1054AE]"
              />
              <p className="text-xs text-[#9FB3C8] text-center">
                Or Scan Supervisor Badge QR (Socket S740 Ready)
              </p>
              {pinError && (
                <p className="text-sm text-[#EF4444] text-center">{pinError}</p>
              )}
              <div className="flex gap-3">
                <SatinButton
                  variant="secondary"
                  onClick={() => { setPinContext(null); setPinCode(''); setPinError(''); }}
                  className="flex-1 py-3 font-medium justify-center"
                >
                  Cancel
                </SatinButton>
                <SatinButton
                  variant={pinModalMeta.accent === '#EF4444' ? 'danger' : 'primary'}
                  onClick={handlePinAuthorize}
                  disabled={verifying || pinCode.length !== 4}
                  className="flex-1 py-3 font-medium flex items-center justify-center gap-2"
                >
                  {verifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />}
                  {verifying ? 'Verifying...' : pinModalMeta.cta}
                </SatinButton>
              </div>
            </div>
          </>
        )}
      </SatinDialog>
    </>
  );
}
