/**
 * Per-TV Audio Chime Profile & Quiet Hours Editor
 *
 * Lets staff configure per-event enablement & volume (high_hand, bbj,
 * table_break, emergency) plus quiet-hours mute windows stored inside
 * commander_table_displays.config.audio_profile.
 */
import { useState, useEffect, useRef } from 'react';
import { Volume2, Moon, Loader2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  CHIME_PROFILE_EVENTS,
  sanitizeTvChimeProfiles,
} from '../../../lib/commander/displayPrefs';

const CHIME_LABELS = {
  high_hand: 'High Hand',
  bbj: 'Bad Beat Jackpot',
  table_break: 'Table Break',
  emergency: 'Emergency Alert',
};

export default function TvAudioProfileEditor({ device, disabled, onSave }) {
  const [draft, setDraft] = useState(() => sanitizeTvChimeProfiles(device?.config?.audio_profile));
  const [masterChimes, setMasterChimes] = useState(() => Boolean(device?.config?.audio_chimes));
  const [state, setState] = useState(null);
  const savedKey = JSON.stringify({
    audio_profile: device?.config?.audio_profile || null,
    audio_chimes: Boolean(device?.config?.audio_chimes),
  });
  const inFlight = useRef(false);
  const masterTouchedRef = useRef(false);
  const chimeTouchedRef = useRef(false);
  const deviceRef = useRef(device);
  deviceRef.current = device;

  useEffect(() => {
    setDraft(sanitizeTvChimeProfiles(deviceRef.current?.config?.audio_profile));
    setMasterChimes(Boolean(deviceRef.current?.config?.audio_chimes));
    masterTouchedRef.current = false;
    chimeTouchedRef.current = false;
  }, [savedKey]);

  const name = device?.device_name || device?.device_id || 'TV';
  const saving = state?.status === 'saving';
  const anyChimeEnabled = CHIME_PROFILE_EVENTS.some((evt) => Boolean(draft.chimes?.[evt]?.enabled));

  const updateChime = (evt, patch) => {
    if (Object.prototype.hasOwnProperty.call(patch || {}, 'enabled') && patch.enabled === true) {
      chimeTouchedRef.current = true;
    }
    setDraft((prev) => ({
      ...prev,
      chimes: {
        ...prev.chimes,
        [evt]: { ...prev.chimes[evt], ...patch },
      },
    }));
  };

  const updateQuiet = (patch) => {
    setDraft((prev) => ({
      ...prev,
      quiet_hours: { ...prev.quiet_hours, ...patch },
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setState({ status: 'saving' });
    const nextMasterChimes = masterTouchedRef.current
      ? masterChimes
      : (chimeTouchedRef.current ? (masterChimes || anyChimeEnabled) : masterChimes);
    const result = await onSave(device.device_id, {
      audio_profile: draft,
      audio_chimes: nextMasterChimes,
    });
    inFlight.current = false;
    if (result?.ok) {
      setMasterChimes(nextMasterChimes);
      masterTouchedRef.current = false;
      chimeTouchedRef.current = false;
    }
    setState(result?.ok
      ? { status: 'saved', text: 'Audio Profile Saved' }
      : { status: 'failed', text: result?.message || 'Failed To Save Audio Profile' });
  };

  return (
    <details className="pt-2 border-t border-[#445E77]/40">
      <summary className="cursor-pointer text-xs font-semibold text-[#BDD0E2] flex items-center gap-1.5">
        <Volume2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
        Chime Profiles &amp; Quiet Hours{masterChimes ? ' (Chimes On)' : ' (Master Muted)'}{draft.quiet_hours.enabled ? ' · Quiet Hours On' : ''}
      </summary>
      <form onSubmit={handleSubmit} className="mt-2 space-y-2.5" aria-label={`Audio Chime Profiles For ${name}`}>
        <div className="rounded-lg border border-[#2A4560] bg-[#040D18] p-2.5 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF]">
            <input
              type="checkbox"
              checked={masterChimes}
              onChange={(e) => {
                masterTouchedRef.current = true;
                setMasterChimes(e.target.checked);
              }}
            />
            Enable Master Audio Chimes On This TV
          </label>
          <span className="text-[11px] font-semibold text-[#BDD0E2]">
            {masterChimes
              ? 'Master Chimes Active'
              : anyChimeEnabled && !masterTouchedRef.current
                ? 'Will Auto-Enable When Saved'
                : 'All Chimes Muted'}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {CHIME_PROFILE_EVENTS.map((evt) => {
            const cfg = draft.chimes[evt];
            const pct = Math.round((Number(cfg.volume) || 0) * 100);
            return (
              <div key={evt} className="rounded-lg border border-[#2A4560] bg-[#040D18] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF]">
                    <input
                      type="checkbox"
                      checked={Boolean(cfg.enabled)}
                      onChange={(e) => updateChime(evt, { enabled: e.target.checked })}
                    />
                    {CHIME_LABELS[evt]}
                  </label>
                  <span className="text-[11px] font-mono text-[#BDD0E2]">{pct}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={pct}
                  disabled={!cfg.enabled}
                  aria-label={`${CHIME_LABELS[evt]} Volume For ${name}`}
                  onChange={(e) => updateChime(evt, { volume: Number(e.target.value) / 100 })}
                  className="w-full accent-[#1054AE]"
                />
              </div>
            );
          })}
        </div>

        <div className="rounded-lg border border-[#2A4560] bg-[#040D18] p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#F2F7FF]">Voice PA Volume</span>
            <span className="text-[11px] font-mono text-[#BDD0E2]">
              {Math.round((Number(draft.voice_volume ?? 1)) * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round((Number(draft.voice_volume ?? 1)) * 100)}
            aria-label={`Voice PA Volume For ${name}`}
            onChange={(e) => setDraft((prev) => ({ ...prev, voice_volume: Number(e.target.value) / 100 }))}
            className="w-full accent-[#1054AE]"
          />
        </div>

        <div className="rounded-lg border border-[#2A4560] bg-[#040D18] p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF]">
              <input
                type="checkbox"
                checked={Boolean(draft.quiet_hours.enabled)}
                onChange={(e) => updateQuiet({ enabled: e.target.checked })}
              />
              <Moon className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              Mute Chimes During Quiet Hours
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-[11px] text-[#BDD0E2]">
                <input
                  type="checkbox"
                  checked={draft.quiet_hours.mute_voice !== false}
                  disabled={!draft.quiet_hours.enabled}
                  onChange={(e) => updateQuiet({ mute_voice: e.target.checked })}
                />
                Mute Voice PA
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-[#BDD0E2]">
                <input
                  type="checkbox"
                  checked={Boolean(draft.quiet_hours.mute_emergency)}
                  disabled={!draft.quiet_hours.enabled}
                  onChange={(e) => updateQuiet({ mute_emergency: e.target.checked })}
                />
                Also Mute Emergency Chime
              </label>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[11px] text-[#BDD0E2] flex flex-col">
              Quiet From
              <input
                type="time"
                value={draft.quiet_hours.start}
                onChange={(e) => updateQuiet({ start: e.target.value })}
                className="px-2 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </label>
            <label className="text-[11px] text-[#BDD0E2] flex flex-col">
              Until
              <input
                type="time"
                value={draft.quiet_hours.end}
                onChange={(e) => updateQuiet({ end: e.target.value })}
                className="px-2 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          {state?.status === 'saved' && <span role="status" className="text-xs font-semibold text-[#F2F7FF]">{state.text}</span>}
          {state?.status === 'failed' && <span role="alert" className="text-xs font-semibold text-[#EF4444]">{state.text}</span>}
          <SatinButton
            type="submit"
            variant="primary"
            size="sm"
            disabled={disabled || saving}
            className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {saving ? 'Saving...' : 'Save Audio Profile'}
          </SatinButton>
        </div>
      </form>
    </details>
  );
}
