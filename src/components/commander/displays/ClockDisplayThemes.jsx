import { Check, Copy, Eye, Plus, SlidersHorizontal, Star, Trash2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { DEFAULT_CLOCK_THEME } from './TournamentClockBoard';
import styles from '../../../../styles/ClockGallery.module.css';

const clockArt = `${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/commander/poker-tools/displays-filter-clock.webp`;
const swatches = ['background', 'text', 'accent'];

// Gallery choices are local. Only a deliberate save or preset action can affect a TV.
export default function ClockDisplayThemes({
  starters, presets, saved, selected, canEdit, busy, previewing,
  onGroup, onSelect, onPreview, onCustomize, onNew, onDuplicate, onDefault, onDelete,
}) {
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Clock Templates">
        <SatinButton pressed={!saved} onClick={() => onGroup(false)}>Starter Themes</SatinButton>
        <SatinButton pressed={saved} onClick={() => onGroup(true)}>My Presets ({presets.length})</SatinButton>
      </div>
      {canEdit && <SatinButton onClick={onNew} disabled={busy} data-tour="cs-new"><Plus size={16} /> New Preset</SatinButton>}
    </div>
    <div className={styles.grid} data-tour="cs-list">
      {(saved ? presets : starters).map(item => {
        const active = item === selected;
        const colors = { ...DEFAULT_CLOCK_THEME, ...item.theme };
        return <SatinButton key={item.id || item.name} variant="card" pressed={active}
          className={styles.card} onClick={() => onSelect(item)} aria-label={item.name}>
          <span className={styles.art} style={{ '--face': colors.background, '--light': colors.accent }} aria-hidden="true">
            <img src={clockArt} alt="" width="112" height="112" />
            {active && <span className={styles.check}><Check size={17} strokeWidth={3} /></span>}
          </span>
          <span className={styles.caption}>
            <span className={styles.swatches} aria-hidden="true">
              {swatches.map(key => <span key={key} style={{ backgroundColor: colors[key] }} />)}
            </span>
            <span className="block font-bold text-sm sm:text-base break-words">{item.name}</span>
            {item.is_default && <span className="block text-xs text-[#BDD0E2]">Default</span>}
          </span>
        </SatinButton>;
      })}
    </div>
    {selected ? <>
      <div className="flex flex-wrap justify-center gap-2">
        <SatinButton pressed={previewing} onClick={onPreview}><Eye size={16} /> {previewing ? 'Hide Preview' : 'Preview Clock'}</SatinButton>
        {canEdit && <SatinButton variant="primary" disabled={busy} onClick={onCustomize}><SlidersHorizontal size={16} /> Customize Preset</SatinButton>}
      </div>
      {saved && canEdit && <div className="flex flex-wrap justify-center gap-2 mt-3">
        <SatinButton size="sm" disabled={busy} onClick={onDuplicate}><Copy size={15} /> Duplicate</SatinButton>
        <SatinButton size="sm" disabled={busy || selected.is_default} onClick={onDefault}><Star size={15} /> Set As Default</SatinButton>
        <SatinButton size="sm" variant="danger" disabled={busy} onClick={onDelete}><Trash2 size={15} /> Delete Preset</SatinButton>
      </div>}
    </> : <p className="text-center text-sm text-[#BDD0E2]">
      {busy ? 'Loading Presets...' : 'No Saved Presets Yet. Choose A Starter Theme To Preview It.'}
    </p>}
  </>;
}
