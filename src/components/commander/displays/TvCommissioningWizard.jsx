/**
 * 30-Second Wall Commissioning Wizard Modal (Lazy-Loaded)
 *
 * Guided 3-step hardware sign-off flow for every newly paired or mounted TV:
 *   Step 1: Flash 1920x1080 bezel/overscan calibration grid & tune 0%-5% inset live
 *   Step 2: Test Primary Audio chime / verify audio unlock readiness
 *   Step 3: Confirm Fullscreen + Wake-Lock telemetry -> save `commissioned_at`
 */
import { useState, useEffect } from 'react';
import { CheckCircle2, Grid, Volume2, ShieldCheck, X, Loader2, Tv } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';
import { TV_OVERSCAN_STEPS } from '../../../lib/commander/tvViewportFit';

export default function TvCommissioningWizard({
  open = true,
  venueId,
  device,
  onClose,
  onCompleted,
  onToast,
}) {
  const [step, setStep] = useState(1);
  const [overscanPct, setOverscanPct] = useState(Number(device?.config?.overscan_pct) || 0);
  const [gridSent, setGridSent] = useState(false);
  const [audioTested, setAudioTested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const deviceId = device?.device_id || '';
  const deviceName = device?.device_name || deviceId || 'Wall TV';
  const telemetry = device?.config?.telemetry && typeof device.config.telemetry === 'object'
    ? device.config.telemetry
    : {};

  useEffect(() => {
    setStep(1);
    setOverscanPct(Number(device?.config?.overscan_pct) || 0);
    setGridSent(false);
    setAudioTested(false);
    setErrorMsg('');
  }, [deviceId]);

  const patchDevice = async (payload, signalEvent = 'config', signalPayload = {}) => {
    if (!deviceId || busy) return false;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(deviceId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Update TV Commissioning State');
        setErrorMsg(msg);
        return false;
      }
      broadcastChange('displays');
      if (venueId && signalEvent) {
        broadcastTvSignal(venueId, signalEvent, { device_id: deviceId, ...signalPayload });
      }
      return true;
    } catch {
      setErrorMsg('Network Error Reaching TV Configuration API');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleToggleGrid = async (show) => {
    const ok = await patchDevice(
      { commissioning_grid: show, overscan_pct: overscanPct },
      'commissioning_grid',
      { show, duration_ms: 90000 }
    );
    if (ok) {
      setGridSent(show);
      onToast?.({
        type: 'success',
        text: show
          ? `Calibration Grid Flashing On ${deviceName}`
          : `Calibration Grid Cleared On ${deviceName}`,
      });
    }
  };

  const handleOverscanChange = async (pct) => {
    setOverscanPct(pct);
    const ok = await patchDevice(
      { overscan_pct: pct, commissioning_grid: true },
      'commissioning_grid',
      { show: true, overscan_pct: pct }
    );
    if (ok) setGridSent(true);
  };

  const handleTestAudio = async () => {
    const ok = await patchDevice(
      { audio_chimes: true, primary_audio: true, identify: true },
      'identify',
      { device_name: deviceName, duration_ms: 6000 }
    );
    if (ok) {
      setAudioTested(true);
      onToast?.({ type: 'success', text: `Audio Identify Pulse Sent To ${deviceName}` });
    }
  };

  const handleFinishCommissioning = async () => {
    const nowIso = new Date().toISOString();
    const ok = await patchDevice(
      { commissioning_grid: false, overscan_pct: overscanPct, commissioned_at: nowIso },
      'commissioning_grid',
      { show: false }
    );
    if (ok) {
      onToast?.({ type: 'success', text: `${deviceName} Commissioned And Ready For Floor Service` });
      await onCompleted?.();
      onClose?.();
    }
  };

  const handleDismiss = async () => {
    if (gridSent && deviceId) {
      await patchDevice({ commissioning_grid: false }, 'commissioning_grid', { show: false });
    }
    onClose?.();
  };

  if (!open || !deviceId) return null;

  return (
    <SatinDialog
      id="tv-commissioning-wizard"
      open
      onDismiss={handleDismiss}
      labelledBy="tv-commissioning-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      sheetClassName="w-full sm:max-w-xl max-h-[90vh] rounded-t-2xl sm:rounded-2xl border border-[#445E77] flex flex-col overflow-hidden"
      style={{ background: '#0A1829' }}
    >
      <div className="px-4 py-3.5 border-b border-[#2A4560] bg-[#040D18] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Tv className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 id="tv-commissioning-title" className="text-base font-bold text-[#FFFFFF] truncate">
              30-Second Wall Commissioning Wizard
            </h2>
            <p className="text-xs text-[#BDD0E2] truncate">
              {deviceName} · Step {step} Of 3
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          onClick={handleDismiss}
          aria-label="Close Wall Commissioning Wizard"
          className="min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="p-4 space-y-4 overflow-y-auto">
        {/* Step Progress Indicator */}
        <div className="grid grid-cols-3 gap-2">
          {[
            { num: 1, label: '1. Bezel Grid' },
            { num: 2, label: '2. Audio Test' },
            { num: 3, label: '3. Sign-Off' },
          ].map((s) => (
            <div
              key={s.num}
              className={`rounded-lg px-3 py-2 text-center text-xs font-bold border ${
                step === s.num
                  ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#FFFFFF]'
                  : step > s.num
                    ? 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                    : 'bg-[#040D18] border-[#2A4560] text-[#9FB3C8]'
              }`}
            >
              {s.label}
            </div>
          ))}
        </div>

        {errorMsg && (
          <p role="alert" className="rounded-xl border border-[#EF4444]/60 bg-[#2A0A0A] px-3 py-2 text-xs font-semibold text-[#EF4444]">
            {errorMsg}
          </p>
        )}

        {/* Step 1: Calibration Grid & Overscan */}
        {step === 1 && (
          <SatinPanel depth="inset" className="rounded-xl p-4 space-y-3" data-testid="commissioning-step-1">
            <div className="flex items-center gap-2 text-sm font-bold text-[#FFFFFF]">
              <Grid className="w-4 h-4 text-[#1054AE]" aria-hidden="true" />
              <span>Step 1: Bezel &amp; Overscan Calibration</span>
            </div>
            <p className="text-xs text-[#BDD0E2] leading-relaxed">
              Flash The 1920x1080 Edge-To-Edge Calibration Grid On This TV And Dial In The Overscan Safe Area Until All Four Corner Targets Are Fully Visible.
            </p>
            <div className="flex flex-wrap gap-2">
              <SatinButton
                variant="primary"
                size="sm"
                disabled={busy}
                data-testid="flash-calibration-grid-btn"
                onClick={() => handleToggleGrid(true)}
                className="min-h-[44px] sm:min-h-[42px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                Flash Calibration Grid
              </SatinButton>
              {gridSent && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => handleToggleGrid(false)}
                  className="min-h-[44px] sm:min-h-[42px] px-3 text-xs font-semibold"
                >
                  Hide Grid
                </SatinButton>
              )}
            </div>
            <div className="space-y-1.5 pt-2 border-t border-[#2A4560]">
              <p className="text-xs font-semibold text-[#BDD0E2]">Live Overscan Safe-Area Inset:</p>
              <div className="flex flex-wrap gap-1.5">
                {TV_OVERSCAN_STEPS.map((pct) => (
                  <SatinChip
                    key={pct}
                    selected={overscanPct === pct}
                    disabled={busy}
                    data-testid={`commissioning-overscan-${pct}`}
                    onClick={() => handleOverscanChange(pct)}
                    className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
                  >
                    {pct === 0 ? '0% Full' : `${pct}%`}
                  </SatinChip>
                ))}
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <SatinButton
                variant="primary"
                size="sm"
                disabled={busy}
                data-testid="commissioning-next-step-1"
                onClick={() => setStep(2)}
                className="min-h-[44px] sm:min-h-[42px] px-4 text-xs font-bold"
              >
                Continue To Audio Check
              </SatinButton>
            </div>
          </SatinPanel>
        )}

        {/* Step 2: Audio & Chime Test */}
        {step === 2 && (
          <SatinPanel depth="inset" className="rounded-xl p-4 space-y-3" data-testid="commissioning-step-2">
            <div className="flex items-center gap-2 text-sm font-bold text-[#FFFFFF]">
              <Volume2 className="w-4 h-4 text-[#1054AE]" aria-hidden="true" />
              <span>Step 2: Audio Chime &amp; Primary Speaker Readiness</span>
            </div>
            <p className="text-xs text-[#BDD0E2] leading-relaxed">
              Designate One Primary Audio TV Per Wall To Prevent Echo. Send A Test Pulse Or Skip If This Wall Panel Runs Muted.
            </p>
            <div className="rounded-lg bg-[#040D18] border border-[#2A4560] px-3 py-2 text-xs text-[#F2F7FF] flex flex-wrap gap-3">
              <span>Audio Unlocked: <strong>{telemetry.audio_unlocked ? 'Yes' : 'Tap OK On Remote'}</strong></span>
              <span>Chimes Enabled: <strong>{device?.config?.audio_chimes ? 'On' : 'Off'}</strong></span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="primary"
                size="sm"
                disabled={busy}
                data-testid="commissioning-test-audio-btn"
                onClick={handleTestAudio}
                className="min-h-[44px] sm:min-h-[42px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                Set Primary Audio &amp; Test Pulse
              </SatinButton>
              {audioTested && (
                <span className="text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1">
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Pulse Sent
                </span>
              )}
            </div>
            <div className="flex items-center justify-between pt-2">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => setStep(1)}
                className="min-h-[44px] sm:min-h-[42px] px-3.5 text-xs font-semibold"
              >
                Back
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                data-testid="commissioning-next-step-2"
                onClick={() => setStep(3)}
                className="min-h-[44px] sm:min-h-[42px] px-4 text-xs font-bold"
              >
                Continue To Final Sign-Off
              </SatinButton>
            </div>
          </SatinPanel>
        )}

        {/* Step 3: Fullscreen & Wake-Lock Telemetry Sign-Off */}
        {step === 3 && (
          <SatinPanel depth="inset" className="rounded-xl p-4 space-y-3" data-testid="commissioning-step-3">
            <div className="flex items-center gap-2 text-sm font-bold text-[#FFFFFF]">
              <ShieldCheck className="w-4 h-4 text-[#1054AE]" aria-hidden="true" />
              <span>Step 3: Fullscreen, Wake-Lock &amp; Commission Sign-Off</span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5">
                <p className="text-[#9FB3C8]">Fullscreen Status</p>
                <p className="font-bold text-[#FFFFFF] mt-0.5">
                  {telemetry.is_fullscreen === true ? 'Fullscreen Active' : 'Pending Remote OK'}
                </p>
              </div>
              <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5">
                <p className="text-[#9FB3C8]">Never-Sleep Wake Lock</p>
                <p className="font-bold text-[#FFFFFF] mt-0.5">
                  {telemetry.wake_lock && telemetry.wake_lock !== 'none' ? telemetry.wake_lock : 'Ready On Launch'}
                </p>
              </div>
              <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5">
                <p className="text-[#9FB3C8]">Overscan Calibrated</p>
                <p className="font-bold text-[#FFFFFF] mt-0.5">{overscanPct}% Safe Inset</p>
              </div>
              <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5">
                <p className="text-[#9FB3C8]">Viewport &amp; Scale</p>
                <p className="font-bold text-[#FFFFFF] font-mono mt-0.5">
                  {telemetry.viewport || '1920x1080'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between pt-2">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => setStep(2)}
                className="min-h-[44px] sm:min-h-[42px] px-3.5 text-xs font-semibold"
              >
                Back
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={busy}
                data-testid="commissioning-complete-btn"
                onClick={handleFinishCommissioning}
                className="min-h-[44px] sm:min-h-[42px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
                Mark TV Commissioned
              </SatinButton>
            </div>
          </SatinPanel>
        )}
      </div>
    </SatinDialog>
  );
}
