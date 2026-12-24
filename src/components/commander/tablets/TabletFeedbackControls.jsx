import { useEffect, useState } from 'react';
import { Volume2, VolumeX, Vibrate } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { isAudioMuted, setAudioMuted } from '../../../lib/commander/soundEngine';
import { TABLET_HAPTICS_EVENT, tabletHapticsEnabled, setTabletHapticsEnabled, tabletFeedback } from '../../../lib/commander/tabletFeedback';

export default function TabletFeedbackControls() {
  const [muted, setMuted] = useState(false);
  const [haptics, setHaptics] = useState(true);
  const [supportsHaptics, setSupportsHaptics] = useState(false);
  useEffect(() => {
    const syncAudio = () => setMuted(isAudioMuted());
    const syncHaptics = (event) => setHaptics(event?.detail?.enabled ?? tabletHapticsEnabled());
    syncAudio(); syncHaptics();
    setSupportsHaptics(typeof navigator.vibrate === 'function');
    window.addEventListener('commander-audio-mute-change', syncAudio);
    window.addEventListener(TABLET_HAPTICS_EVENT, syncHaptics);
    window.addEventListener('storage', syncAudio);
    window.addEventListener('storage', syncHaptics);
    return () => {
      window.removeEventListener('commander-audio-mute-change', syncAudio);
      window.removeEventListener(TABLET_HAPTICS_EVENT, syncHaptics);
      window.removeEventListener('storage', syncAudio);
      window.removeEventListener('storage', syncHaptics);
    };
  }, []);
  return <div className="tt-feedback-controls" data-tablet-feedback="off" aria-label="Tablet Feedback">
    <SatinButton size="sm" variant="secondary" pressed={!muted} aria-label={muted ? 'Turn Sound On' : 'Mute Sound'} title={muted ? 'Sound Off' : 'Sound On'} onClick={() => {
      setAudioMuted(!muted); setMuted(!muted); if (muted) tabletFeedback('tap');
    }}>{muted ? <VolumeX size={17} /> : <Volume2 size={17} />}</SatinButton>
    {supportsHaptics && <SatinButton size="sm" variant="secondary" pressed={haptics} aria-label={haptics ? 'Turn Haptics Off' : 'Turn Haptics On'} title={haptics ? 'Haptics On' : 'Haptics Off'} onClick={() => {
      setTabletHapticsEnabled(!haptics); setHaptics(!haptics); if (!haptics) tabletFeedback('tap');
    }}><Vibrate size={17} /></SatinButton>}
  </div>;
}
