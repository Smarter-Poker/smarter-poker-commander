import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, RotateCcw, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import {
  CLOCK_TILES, CLOCK_TILE_CATEGORIES, CLOCK_ZONES, applyClockLayout, clockTile,
  effectiveClockLayout, factoryClockLayout,
} from '../../../lib/commander/clockLayout';
import ui from '../../../../styles/ClockGallery.module.css';

const sameLayout = (a, b) => CLOCK_ZONES.every(zone => a.zones[zone.id].join() === b.zones[zone.id].join());

// Builds what the tournament clock shows. Every change is written back through
// applyClockLayout, so the preview, the saved preset and the TV read one layout.
export default function ClockElementsBuilder({ displayOptions, onChange }) {
  const [adding, setAdding] = useState(null);
  const layout = effectiveClockLayout(displayOptions);
  const placed = new Set(CLOCK_ZONES.flatMap(zone => layout.zones[zone.id]));
  const commit = (zoneId, ids) => onChange(applyClockLayout(displayOptions, { ...layout, zones: { ...layout.zones, [zoneId]: ids } }));
  const move = (zoneId, index, step) => {
    const ids = [...layout.zones[zoneId]];
    [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
    commit(zoneId, ids);
  };
  return <section aria-label="Clock Elements" className={ui.elements}>
    {CLOCK_ZONES.map(zone => {
      const ids = layout.zones[zone.id];
      const available = CLOCK_TILES.filter(tile => tile.zones.includes(zone.id) && !placed.has(tile.id));
      const full = ids.length >= zone.max;
      const open = adding === zone.id && !full && available.length > 0;
      return <SatinPanel as="section" depth="inset" key={zone.id} aria-label={zone.label} className={ui.zone}>
        <h3 className={ui.zoneHead}>{zone.label}<span>{ids.length} Of {zone.max}</span></h3>
        {ids.length > 0 && <ul className={ui.tiles}>
          {ids.map((id, index) => {
            const label = clockTile(id).label;
            return <SatinPanel as="li" depth="row" key={id} className={ui.tile}>
              <span>{label}</span>
              <SatinButton size="sm" aria-label={`Move ${label} Up`} disabled={index === 0} onClick={() => move(zone.id, index, -1)}><ArrowUp size={16} /></SatinButton>
              <SatinButton size="sm" aria-label={`Move ${label} Down`} disabled={index === ids.length - 1} onClick={() => move(zone.id, index, 1)}><ArrowDown size={16} /></SatinButton>
              <SatinButton size="sm" variant="danger" aria-label={`Remove ${label}`} onClick={() => commit(zone.id, ids.filter(item => item !== id))}><X size={16} /></SatinButton>
            </SatinPanel>;
          })}
        </ul>}
        <SatinButton size="sm" aria-expanded={open} disabled={full || available.length === 0}
          aria-label={`Add Element To ${zone.label}`} onClick={() => setAdding(open ? null : zone.id)}>
          <Plus size={16} /> Add Element
        </SatinButton>
        {open && <div className={ui.elementPicker} role="group" aria-label={`Elements For ${zone.label}`}>
          {CLOCK_TILE_CATEGORIES.map(category => {
            const choices = available.filter(tile => tile.category === category);
            return choices.length > 0 && <div key={category} role="group" aria-label={category}>
              <h4>{category}</h4>
              <div>{choices.map(tile => <SatinChip key={tile.id} onClick={() => commit(zone.id, [...ids, tile.id])}>{tile.label}</SatinChip>)}</div>
            </div>;
          })}
        </div>}
      </SatinPanel>;
    })}
    <SatinButton disabled={sameLayout(layout, factoryClockLayout())}
      onClick={() => { setAdding(null); onChange(applyClockLayout(displayOptions, factoryClockLayout())); }}>
      <RotateCcw size={16} /> Reset To Default Layout
    </SatinButton>
  </section>;
}
