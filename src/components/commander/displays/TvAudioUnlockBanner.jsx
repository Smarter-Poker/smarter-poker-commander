/**
 * Compact High-Contrast Autoplay Unlock Banner for Room TV Displays
 *
 * Surfaces immediately when a browser blocks PA audio with NotAllowedError,
 * giving floor staff a single tap target to resume Web Audio and HTMLAudio.
 */
import { Volume2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { unlockRoomAudioOnGesture } from '../../../lib/commander/paAudioEnhancer';

export default function TvAudioUnlockBanner({
  visible = true,
  position = 'top',
  onUnlocked,
  className = '',
}) {
  if (!visible) return null;

  const positionClass = position === 'bottom' ? 'bottom-4' : 'top-4';

  const handleUnlock = () => {
    const ok = unlockRoomAudioOnGesture();
    if (typeof onUnlocked === 'function') {
      onUnlocked(ok);
    }
  };

  return (
    <div
      data-testid="tv-audio-unlock-banner"
      role="alert"
      aria-live="assertive"
      className={`fixed inset-x-0 ${positionClass} z-[120] flex justify-center px-4 pointer-events-none font-sans select-none ${className}`.trim()}
    >
      <div
        className="pointer-events-auto flex flex-wrap items-center justify-between gap-4 w-full max-w-3xl rounded-2xl bg-[#040D18]/95 px-5 py-3.5"
        style={{
          border: '2px solid #1054AE',
          boxShadow: '0 10px 32px rgba(4, 13, 24, 0.85)',
        }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span
            className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-[#0A1829] shrink-0"
            style={{ border: '1.5px solid #1054AE' }}
          >
            <Volume2 className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </span>
          <span className="text-base sm:text-lg font-extrabold tracking-wide text-[#F2F7FF]">
            Room Audio Blocked By Browser
          </span>
        </div>

        <SatinButton
          type="button"
          variant="primary"
          size="sm"
          onClick={handleUnlock}
          className="px-4 py-2 text-sm font-bold shrink-0"
        >
          Tap To Enable Room Audio
        </SatinButton>
      </div>
    </div>
  );
}
