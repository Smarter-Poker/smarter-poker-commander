/**
 * Compact TV Display Accessibility, Overscan, Burn-In Protection & Offline Audio Bar
 * Non-intrusive bottom/corner control pill for HDMI wall TVs.
 */
import { Eye, Maximize, ShieldCheck, Volume2 } from 'lucide-react';
import { OVERSCAN_OPTIONS } from '../../../lib/commander/displayPrefs';

export default function DisplayAccessibilityBar({
  prefs,
  onChange,
  voiceEnabled,
  onToggleVoice,
  showVoiceToggle = false,
}) {
  if (!prefs || typeof onChange !== 'function') return null;

  const cycleOverscan = () => {
    const idx = OVERSCAN_OPTIONS.indexOf(Number(prefs.overscanPct) || 0);
    const next = OVERSCAN_OPTIONS[(idx + 1) % OVERSCAN_OPTIONS.length];
    onChange({ ...prefs, overscanPct: next });
  };

  return (
    <div
      role="toolbar"
      aria-label="TV Display Accessibility Controls"
      className="no-print inline-flex items-center gap-1.5 rounded-xl bg-[#040D18]/85 border border-[#445E77] px-2 py-1 text-xs"
    >
      <button
        type="button"
        onClick={() => onChange({ ...prefs, highContrast: !prefs.highContrast })}
        aria-pressed={Boolean(prefs.highContrast)}
        className={`px-2 py-1 rounded-lg font-bold inline-flex items-center gap-1 ${
          prefs.highContrast ? 'bg-[#0C55C0] text-white' : 'text-[#BDD0E2] hover:text-white'
        }`}
        title="Toggle High-Contrast / Color-Blind Safe Display Mode"
      >
        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Contrast</span>
      </button>

      <button
        type="button"
        onClick={cycleOverscan}
        className={`px-2 py-1 rounded-lg font-bold inline-flex items-center gap-1 ${
          prefs.overscanPct > 0 ? 'bg-[#0C55C0] text-white' : 'text-[#BDD0E2] hover:text-white'
        }`}
        title="Cycle TV Overscan Safe Margin (0% / 2.5% / 5%)"
      >
        <Maximize className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Margin {prefs.overscanPct}%</span>
      </button>

      <button
        type="button"
        onClick={() => onChange({ ...prefs, burnInShift: !prefs.burnInShift })}
        aria-pressed={Boolean(prefs.burnInShift)}
        className={`px-2 py-1 rounded-lg font-bold inline-flex items-center gap-1 ${
          prefs.burnInShift ? 'bg-[#0C55C0] text-white' : 'text-[#BDD0E2] hover:text-white'
        }`}
        title="Toggle OLED/LED Burn-In Pixel-Shift Protection"
      >
        <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
        <span>OLED Safe</span>
      </button>

      {showVoiceToggle && typeof onToggleVoice === 'function' && (
        <button
          type="button"
          onClick={onToggleVoice}
          aria-pressed={Boolean(voiceEnabled)}
          className={`px-2 py-1 rounded-lg font-bold inline-flex items-center gap-1 ${
            voiceEnabled ? 'bg-[#22D3EE] text-[#040D18]' : 'text-[#BDD0E2] hover:text-white'
          }`}
          title="Toggle Offline Blind-Level Voice Announcer"
        >
          <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Voice</span>
        </button>
      )}
    </div>
  );
}
