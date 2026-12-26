import { Play } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import {
  CLOCK_MOMENT_INTENSITIES, CLOCK_MOMENT_KINDS, clockMomentSample, clockMomentSettings, setClockMoments,
} from '../../../lib/commander/clockMoments';
import ui from '../../../../styles/ClockGallery.module.css';

/**
 * The Moments tab (2026-12-14): switch each moment animation on or off for the
 * preset, pick Subtle or Full, and play any of them over the preview. Every
 * change goes through `onChange(nextDisplayOptions)`, so undo, versions and
 * locking cover it like any other edit.
 */
export default function ClockMomentsFields({ displayOptions, onChange, onPlay }) {
  const settings = clockMomentSettings(displayOptions);
  return <SatinPanel as="section" depth="inset" aria-label="Moments" className={ui.zone} data-tour="cs-moments">
    <h3 className={ui.zoneHead}>Moments<span>{`${settings.on.size} Of ${CLOCK_MOMENT_KINDS.length} On`}</span></h3>
    <div role="group" aria-label="Moment Intensity" className={ui.builderBar}>
      {CLOCK_MOMENT_INTENSITIES.map(item => (
        <SatinChip key={item.id} selected={settings.intensity === item.id}
          onClick={() => onChange(setClockMoments(displayOptions, { intensity: item.id }))}>{item.label}</SatinChip>
      ))}
    </div>
    <div className={ui.tileRow}>
      <span className={ui.tileName}>Eliminated Player Name In Chip Leaders</span>
      <SatinChip selected={settings.eliminationTicker} aria-label="Eliminated Player Name In Chip Leaders"
        onClick={() => onChange(setClockMoments(displayOptions, { eliminationTicker: !settings.eliminationTicker }))}>
        {settings.eliminationTicker ? 'On' : 'Off'}
      </SatinChip>
    </div>
    <ul aria-label="Moment Animations" className={ui.tileList}>
      {CLOCK_MOMENT_KINDS.map(kind => {
        const on = settings.on.has(kind.id);
        return <li key={kind.id} className={ui.tileRow} data-moment-kind={kind.id}>
          <span className={ui.tileName}>{kind.label}</span>
          <SatinChip selected={on} aria-label={`${kind.label} Animation`}
            onClick={() => onChange(setClockMoments(displayOptions, { kind: kind.id, on: !on }))}>{on ? 'On' : 'Off'}</SatinChip>
          <SatinButton size="sm" aria-label={`Play ${kind.label}`} onClick={() => onPlay?.(clockMomentSample(kind.id))}>
            <Play size={14} /> Play
          </SatinButton>
        </li>;
      })}
    </ul>
  </SatinPanel>;
}
