import { Contrast, Type } from 'lucide-react';
import { SatinChip, SatinPanel } from '../shared/Satin';
import { setClockLook } from '../../../lib/commander/clockLayout';
import ui from '../../../../styles/ClockGallery.module.css';

/**
 * Accessibility for the whole board (Clock Builder Phase 6): High Contrast (pure
 * black fields, white numerals, silver frames) and Larger Text (nothing below
 * the Standard size, every size a step larger, a stricter readability check).
 * Each is a toggle key; its pressed state is announced and shown by an icon and
 * its words, not by colour alone.
 */
export default function ClockAccessibilityFields({ layout, look, onLayout }) {
  const high = look.contrast === 'high', large = look.largeText === true;
  return <SatinPanel as="section" depth="inset" aria-label="Accessibility" className={ui.zone} data-tour="cs-accessibility">
    <h3 className={ui.zoneHead}>Accessibility<span>{[high && 'High Contrast', large && 'Larger Text'].filter(Boolean).join(' · ') || 'Standard'}</span></h3>
    <div role="group" aria-label="Accessibility Options" className={ui.chipRow}>
      <SatinChip selected={high} data-testid="clock-high-contrast" onClick={() => onLayout(setClockLook(layout, { contrast: high ? '' : 'high' }))}>
        <Contrast size={16} aria-hidden="true" /> High Contrast{high ? ' On' : ''}
      </SatinChip>
      <SatinChip selected={large} data-testid="clock-larger-text" onClick={() => onLayout(setClockLook(layout, { largeText: large ? '' : true }))}>
        <Type size={16} aria-hidden="true" /> Larger Text{large ? ' On' : ''}
      </SatinChip>
    </div>
  </SatinPanel>;
}
