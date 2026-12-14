import { Check, Copy, Eye, Layers, Lock, Plus, Star, Trash2, PlayCircle } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { ClockPresetImportButton, ClockPresetShareTools, ClockTileUsagePanel } from './ClockPresetTools';
import {
  clockPresetLastUsed, formatClockLastUsed, isClockPresetLocked, mayManageClockPresetLocks,
} from '../../../lib/commander/clockPresetSharing';
import { DEFAULT_CLOCK_THEME } from './TournamentClockBoard';
import { clockScreenList, hasClockScreens } from '../../../lib/commander/clockScreens';
import styles from '../../../../styles/ClockGallery.module.css';

const art = `${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/smarterdesign/headers/clock-studio`;
const swatches = ['background', 'text', 'accent'];

// Use the actual saved colors for the three samples, including customized presets.
function material(theme) {
  if (theme.accent === '#EF4444' || theme.background === '#2A0A0A') return 'crimson';
  if (theme.background === '#000000') return 'black';
  if (theme.background === '#0A1829') return 'ice';
  if (theme.background === '#122B46') return 'navy';
  if (theme.background === '#0D192E') return 'midnight';
  return 'royal';
}

export default function ClockDisplayThemes({
  starters, presets, saved, selected, original, pending, canEdit, busy, previewing, children,
  onGroup, onSelect, onPreview, onRehearse, onCustomize, onNew, onDuplicate, onDefault, onDelete,
  staff, onChanged, onImported, onToast,
}) {
  const builtin = saved && selected === original;
  // A locked preset is used by every supervisor and changed by owner or manager.
  const editable = canEdit && (builtin || !saved || !isClockPresetLocked(selected) || mayManageClockPresetLocks(staff));
  const tools = Boolean(staff && onChanged && onToast);
  const cards = saved ? presets : starters;
  const actions = <>
    {children}
    <div className={styles.actions}>
      <SatinButton pressed={previewing} onClick={onPreview}>
        <Eye size={21} /> {previewing ? 'Hide Preview' : 'Preview Clock'}
      </SatinButton>
      {onRehearse && <SatinButton onClick={onRehearse} data-testid="clock-rehearse"><PlayCircle size={21} /> Rehearse</SatinButton>}
      {editable && <SatinButton variant="primary" disabled={busy} onClick={onCustomize}>Customize Preset</SatinButton>}
    </div>
    {saved && canEdit && (!builtin || !original.is_default) && <div className={styles.manage}>
      {!builtin && <SatinButton disabled={busy} onClick={onDuplicate}><Copy size={15} /> Duplicate</SatinButton>}
      <SatinButton disabled={busy || selected.is_default} onClick={onDefault}><Star size={15} /> Set As Default</SatinButton>
      {!builtin && editable && <SatinButton variant="danger" disabled={busy} onClick={onDelete}><Trash2 size={15} /> Delete Preset</SatinButton>}
    </div>}
    {saved && canEdit && tools && !builtin && selected?.id && <ClockPresetShareTools key={selected.id} staff={staff}
      preset={selected} busy={busy} onChanged={onChanged} onToast={onToast} />}
  </>;
  return <>
    <div className={styles.segment} role="group" aria-label="Clock Templates">
      <SatinButton pressed={!saved} onClick={() => onGroup(false)}>Starter Themes</SatinButton>
      <SatinButton pressed={saved} onClick={() => onGroup(true)}>My Presets</SatinButton>
    </div>
    {saved && <div className={styles.original}>
      <SatinButton pressed={builtin} onClick={() => onSelect(original)}>
        {builtin && <Check size={17} strokeWidth={3} />}
        {original.name}
        {original.is_default && !pending && <span className={styles.badge}><Star size={14} /> Default</span>}
      </SatinButton>
      {canEdit && <SatinButton onClick={onNew} disabled={busy} data-tour="cs-new">
        <Plus size={17} /> New Preset
      </SatinButton>}
      {canEdit && tools && <ClockPresetImportButton busy={busy} onImported={onImported || onChanged} onToast={onToast} />}
    </div>}
    {saved && tools && String(staff?.role || '').toLowerCase() === 'owner' && <ClockTileUsagePanel />}
    {builtin && actions}
    {cards.length > 0 && <div className={styles.grid} data-tour="cs-list">
      {cards.map(item => {
        const active = item === selected;
        const colors = { ...DEFAULT_CLOCK_THEME, ...item.theme };
        return <SatinButton key={item.id || item.name} variant="card" pressed={active}
          className={styles.card} onClick={() => onSelect(item)} aria-label={item.name}>
          <span className={styles.art} data-material={material(colors)} aria-hidden="true">
            <picture>
              <source type="image/avif" srcSet={`${art}.avif`} />
              <img src={`${art}.webp`} width="960" height="480" alt="" />
            </picture>
            {active && <span className={styles.check}><Check size={18} strokeWidth={3.5} /></span>}
            {item.is_default && <span className={styles.default}><Star size={14} /> Default</span>}
            {saved && isClockPresetLocked(item) && <span className={styles.locked}><Lock size={13} /> Locked</span>}
            {!item.is_default && hasClockScreens(item.display_options) && <span className={styles.templateBadge} data-clock-screen-count={clockScreenList(item.display_options).length}>
              <Layers size={13} /> {clockScreenList(item.display_options).length} Screens
            </span>}
            <span className={styles.swatches}>
              {swatches.map(key => <span key={key} style={{ backgroundColor: colors[key] }} />)}
            </span>
          </span>
          <span className={styles.caption}>
            <span>{item.name}{saved && <span className={styles.lastUsed} data-testid="clock-preset-last-used">
              Last Used {formatClockLastUsed(clockPresetLastUsed(item))}
            </span>}</span>
          </span>
        </SatinButton>;
      })}
    </div>}
    {!builtin && actions}
  </>;
}
