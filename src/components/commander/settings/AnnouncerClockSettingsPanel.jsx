/**
 * Venue-Wide Default Announcer Voice & Tournament Auto-Pause Guardrails Panel
 * Dynamically loaded (ssr: false) on pages/commander/settings.js to preserve
 * /commander/settings first-load JS budget headroom.
 */
import { Volume2, Pause } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  ANNOUNCER_VOICES,
  DEFAULT_ANNOUNCER_VOICE,
  normalizeAnnouncerVoice,
  setSelectedAnnouncerVoice,
  previewAnnouncerVoice,
} from '../../../lib/commander/announcementVoices';

export default function AnnouncerClockSettingsPanel({
  settings = {},
  controlsDisabled = false,
  onChange,
  onError,
}) {
  const voiceId = normalizeAnnouncerVoice(settings.default_announcer_voice || DEFAULT_ANNOUNCER_VOICE);
  const rules = settings.auto_pause_rules && typeof settings.auto_pause_rules === 'object'
    ? settings.auto_pause_rules
    : {};

  const updateRule = (key, value) => {
    onChange?.('auto_pause_rules', {
      on_final_table: Boolean(rules.on_final_table),
      on_final_level_end: Boolean(rules.on_final_level_end),
      on_emergency: Boolean(rules.on_emergency),
      [key]: Boolean(value),
    });
  };

  return (
    <div className="pt-4 mt-4 border-t border-[#445E77]/60 space-y-4" data-testid="announcer-clock-settings-panel">
      <div>
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          Room Announcer Voice
        </h3>
        <p className="text-xs text-[#BDD0E2] mt-0.5">
          Default Studio Human Voice Inherited By Tournament Clocks, TD Tablets, And Brush Desks.
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <select
            aria-label="Room Default Announcer Voice"
            value={voiceId}
            disabled={controlsDisabled}
            onChange={(e) => {
              const nextVoice = normalizeAnnouncerVoice(e.target.value);
              onChange?.('default_announcer_voice', nextVoice);
              setSelectedAnnouncerVoice(nextVoice);
            }}
            className="flex-1 min-w-[220px] min-h-[42px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm font-semibold text-[#F2F7FF] disabled:opacity-50"
          >
            {ANNOUNCER_VOICES.map((v) => (
              <option key={v.id} value={v.id}>{v.label} - {v.tagline}</option>
            ))}
          </select>
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              const ok = previewAnnouncerVoice(voiceId);
              if (!ok) onError?.('Audio Playback Unavailable In This Browser.');
            }}
            className="min-h-[42px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Volume2 className="w-4 h-4" aria-hidden="true" />
            Preview
          </SatinButton>
        </div>
      </div>

      <div className="pt-3 border-t border-[#445E77]/40 space-y-2.5">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <Pause className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          Tournament Auto-Pause Guardrails
        </h3>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules.on_final_table)}
            disabled={controlsDisabled}
            onChange={(e) => updateRule('on_final_table', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Auto-Pause Clock When Final Table Redraw Begins</span>
        </label>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules.on_final_level_end)}
            disabled={controlsDisabled}
            onChange={(e) => updateRule('on_final_level_end', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Auto-Pause Clock When Final Scheduled Level Reaches Zero</span>
        </label>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules.on_emergency)}
            disabled={controlsDisabled}
            onChange={(e) => updateRule('on_emergency', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Auto-Pause Clock When Room Emergency Alert Triggers</span>
        </label>
      </div>
    </div>
  );
}
