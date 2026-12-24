/** The tone and vibration a card or voucher read gives at the cage. */
import { signalScanOutcome, browserVibrator } from '../../../lib/commander/scanFeedbackTone';
import { playScanTone } from '../../../lib/commander/scanFeedback';
import { tabletHapticsEnabled } from '../../../lib/commander/tabletFeedback';

/**
 * Tone (playScanTone: global mute and scan sound preference) and vibration
 * (device haptics preference, where supported) for a card or voucher read.
 */
export function scanSignal(outcome) {
  return signalScanOutcome(outcome, { playTone: playScanTone, vibrate: browserVibrator(), hapticsEnabled: tabletHapticsEnabled });
}
