import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Copy, Plus, Trash2 } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import {
  CLOCK_SCREEN_KINDS, CLOCK_SCREEN_MAX, CLOCK_SCREEN_NAME_MAX, CLOCK_SCREEN_SECONDS_MAX, CLOCK_SCREEN_SECONDS_MIN,
  CLOCK_SCREEN_TRIGGERS, CLOCK_TOURNAMENT_TYPES, cleanClockTournamentTypes,
} from '../../../lib/commander/clockLayout';
import {
  addClockScreen, clockScreenList, deleteClockScreen, duplicateClockScreen, moveClockScreen, updateClockScreen,
} from '../../../lib/commander/clockScreens';
import ui from '../../../../styles/ClockGallery.module.css';

const TRIGGER_LABEL = Object.fromEntries(CLOCK_SCREEN_TRIGGERS.map(trigger => [trigger.id, trigger.label]));

/**
 * The Screens strip (Clock Builder Phase 4): the preset's screens in order. The
 * selected screen is the one the preview shows and the Elements and Brand tabs
 * edit. Every change goes through `onChange(nextDisplayOptions, meta)`, the same
 * path as every other edit, so undo, versions and locking cover the whole preset.
 */
export function ClockScreensStrip({ displayOptions, selected, onSelect, onChange }) {
  const [kind, setKind] = useState('pre_start');
  const list = clockScreenList(displayOptions);
  const current = list.find(screen => screen.id === selected) || list[0];
  const index = list.indexOf(current);
  const full = list.length >= CLOCK_SCREEN_MAX;
  const add = () => {
    const result = addClockScreen(displayOptions, kind);
    if (!result) return;
    onChange(result.displayOptions);
    onSelect(result.id);
  };
  const duplicate = () => {
    const result = duplicateClockScreen(displayOptions, current.id);
    if (!result) return;
    onChange(result.displayOptions);
    onSelect(result.id);
  };
  const remove = () => {
    onChange(deleteClockScreen(displayOptions, current.id));
    onSelect(list[Math.max(0, index - 1)].id);
  };
  const update = (patch, meta) => onChange(updateClockScreen(displayOptions, current.id, patch), meta);
  return <SatinPanel as="section" depth="inset" aria-label="Screens" className={`${ui.zone} ${ui.screens}`} data-tour="cs-screens">
    <h3 className={ui.zoneHead}>Screens<span>{`${list.length} Of ${CLOCK_SCREEN_MAX}`}</span></h3>
    <div role="group" aria-label="Preset Screens" className={ui.screenStrip}>
      {list.map(screen => <SatinButton key={screen.id} size="sm" pressed={screen.id === current.id} data-screen-id={screen.id}
        aria-label={`${screen.name}, ${TRIGGER_LABEL[screen.trigger]}`} onClick={() => onSelect(screen.id)}>
        <span className={ui.screenName}>{screen.name}</span>
        <small>{screen.trigger === 'rotation' ? `${TRIGGER_LABEL.rotation} · ${screen.seconds}s` : TRIGGER_LABEL[screen.trigger]}</small>
      </SatinButton>)}
    </div>
    <div className={ui.tileSettings} role="group" aria-label={`${current.name} Settings`}>
      <ScreenNameField key={`name-${current.id}`} value={current.name} onCommit={name => update({ name }, { typing: true })} />
      <label className={ui.tileField} data-tour="cs-screen-trigger"><span>Show</span>
        <select aria-label="Screen Trigger" value={current.trigger} onChange={event => update({ trigger: event.target.value })}>
          {CLOCK_SCREEN_TRIGGERS.map(trigger => <option key={trigger.id} value={trigger.id}>{trigger.label}</option>)}
        </select>
      </label>
      {current.trigger === 'rotation' && <ScreenSecondsField key={`seconds-${current.id}`} value={current.seconds}
        onCommit={seconds => update({ seconds }, { typing: true })} />}
    </div>
    <div className={ui.builderBar} role="group" aria-label="Screen Actions">
      <SatinButton size="sm" aria-label="Move Screen Earlier" disabled={index <= 0} onClick={() => onChange(moveClockScreen(displayOptions, current.id, -1))}><ArrowLeft size={16} /></SatinButton>
      <SatinButton size="sm" aria-label="Move Screen Later" disabled={index >= list.length - 1} onClick={() => onChange(moveClockScreen(displayOptions, current.id, 1))}><ArrowRight size={16} /></SatinButton>
      <SatinButton size="sm" disabled={full} onClick={duplicate}><Copy size={15} /> Duplicate Screen</SatinButton>
      {current.kind !== 'main' && <SatinButton size="sm" variant="danger" onClick={remove}><Trash2 size={15} /> Delete Screen</SatinButton>}
    </div>
    <div className={ui.tileSettings} role="group" aria-label="Add Screen" data-tour="cs-screen-add">
      <label className={ui.tileField}><span>New Screen</span>
        <select aria-label="New Screen Kind" value={kind} onChange={event => setKind(event.target.value)}>
          {CLOCK_SCREEN_KINDS.filter(item => item.id !== 'main').map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <SatinButton size="sm" disabled={full} onClick={add}><Plus size={16} /> Add Screen</SatinButton>
    </div>
  </SatinPanel>;
}

// A field kept as typed while it has focus; an outside change (undo, redo) shows once it does not.
function useDraft(value) {
  const field = useRef(null);
  const [draft, setDraft] = useState(String(value ?? ''));
  useEffect(() => {
    if (typeof document === 'undefined' || document.activeElement !== field.current) setDraft(String(value ?? ''));
  }, [value]);
  return [draft, setDraft, field];
}

// Seconds are kept as typed until they are a whole number in range, then stored.
function ScreenSecondsField({ value, onCommit }) {
  const [draft, setDraft, field] = useDraft(value);
  return <label className={ui.tileField}><span>Seconds</span>
    <input ref={field} type="number" aria-label="Screen Seconds" min={CLOCK_SCREEN_SECONDS_MIN} max={CLOCK_SCREEN_SECONDS_MAX} value={draft}
      onChange={event => {
        setDraft(event.target.value);
        const seconds = Number(event.target.value);
        if (Number.isInteger(seconds) && seconds >= CLOCK_SCREEN_SECONDS_MIN && seconds <= CLOCK_SCREEN_SECONDS_MAX) onCommit(seconds);
      }} onBlur={() => setDraft(String(value))} />
  </label>;
}

// Typing is kept locally so spaces survive; the screen stores the cleaned name.
function ScreenNameField({ value, onCommit }) {
  const [draft, setDraft, field] = useDraft(value);
  return <label className={ui.tileField}><span>Screen Name</span>
    <input ref={field} type="text" aria-label="Screen Name" value={draft} maxLength={CLOCK_SCREEN_NAME_MAX}
      onChange={event => { setDraft(event.target.value); onCommit(event.target.value); }} />
  </label>;
}

/**
 * Layouts by tournament type: the types this preset is used for when an event
 * has no preset of its own (and no schedule applies). `others` names the other
 * presets in the room already used for a type.
 */
export function ClockTypeFields({ displayOptions, onChange, others = {} }) {
  const picked = cleanClockTournamentTypes(displayOptions?.tournament_types) || [];
  const toggle = id => {
    const next = picked.includes(id) ? picked.filter(type => type !== id) : [...picked, id];
    const { tournament_types: _old, ...rest } = displayOptions || {};
    const types = cleanClockTournamentTypes(next);
    onChange(types ? { ...rest, tournament_types: types } : rest);
  };
  const taken = picked.filter(id => others[id]);
  return <section aria-label="Use For Tournament Types" className={ui.types} data-tour="cs-types">
    <p className={ui.typesHead}>Use For Tournament Types</p>
    <div role="group" aria-label="Tournament Types" className={ui.chipRow}>
      {CLOCK_TOURNAMENT_TYPES.map(type => <SatinChip key={type.id} selected={picked.includes(type.id)} onClick={() => toggle(type.id)}>{type.label}</SatinChip>)}
    </div>
    {taken.length > 0 && <p className={ui.tileWarning} role="status" data-type-shared="1">
      {taken.map(id => `${CLOCK_TOURNAMENT_TYPES.find(type => type.id === id).label}: Also Used By ${others[id]}`).join(' · ')}
    </p>}
  </section>;
}
