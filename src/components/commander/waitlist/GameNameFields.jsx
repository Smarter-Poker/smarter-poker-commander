/**
 * Game name and stakes as two drop-downs, each ending in its own custom entry
 * (owner request, 2026-12-23). Used by Edit Game and Add Game.
 *
 * The parent keeps the stored pair (gameType, stakes); this shows it the way
 * the room says it and hands back the room's own code (gameNameOptions).
 * Putting both drop-downs back where they started hands back the stored pair
 * untouched, so looking is never a rename. With matchCustom a typed name that
 * is a known game ("pl", "PLO") is that game, not a second spelling of it; Add
 * Game leaves it off because it names the match and lets the floor choose.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SatinInput, SatinSelect } from '../shared/SatinForms';
import { describeGame, gameNameOptions, resolveGame, stakesOptions } from '../../../lib/commander/gameNameOptions';

const CUSTOM = '::custom';
const same = (a, b) => a.name === b.name && a.stakes === b.stakes;

export default function GameNameFields({ gameType, stakes, onChange, venueGameTypes, disabled = false, autoFocus = false, matchCustom = false }) {
  const id = useId();
  const sent = useRef({ gameType, stakes });
  const start = useRef({ raw: { gameType, stakes }, shown: describeGame(gameType, stakes, venueGameTypes) });
  const [shown, setShown] = useState(start.current.shown);
  const [custom, setCustom] = useState({ name: false, stakes: false });
  const nameInput = useRef(null);
  const stakesInput = useRef(null);

  // The parent changed the game itself ("Use PLO 2/5/10"), or the room's list arrived: show that game.
  useEffect(() => {
    const outside = sent.current.gameType !== gameType || sent.current.stakes !== stakes;
    const untouched = same(shown, start.current.shown) && !custom.name && !custom.stakes;
    if (!outside && !untouched) {
      // Chosen before the room's list arrived: the same words may now be one of its games.
      if ((custom.name && !matchCustom) || same(shown, start.current.shown)) return;
      const stored = resolveGame(shown.name, shown.stakes, venueGameTypes);
      if (stored.gameType === gameType && stored.stakes === stakes) return;
      sent.current = stored;
      onChange(stored);
      return;
    }
    const next = describeGame(gameType, stakes, venueGameTypes);
    start.current = { raw: { gameType, stakes }, shown: next };
    sent.current = { gameType, stakes };
    if (outside) setCustom({ name: false, stakes: false });
    if (!same(next, shown)) setShown(next);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameType, stakes, venueGameTypes]);

  const names = useMemo(() => gameNameOptions(venueGameTypes, start.current.shown.name), [venueGameTypes, shown]);
  const blinds = useMemo(() => stakesOptions(venueGameTypes, start.current.shown.stakes), [venueGameTypes, shown]);

  const show = (next, customName = custom.name) => {
    setShown(next);
    const stored = same(next, start.current.shown) ? start.current.raw
      : customName && !matchCustom ? { gameType: next.name, stakes: next.stakes }
        : resolveGame(next.name, next.stakes, venueGameTypes);
    sent.current = stored;
    onChange(stored);
  };
  const pickName = value => {
    const own = value === CUSTOM;
    setCustom(now => ({ ...now, name: own }));
    show({ ...shown, name: own ? '' : value }, own);
    if (own) setTimeout(() => nameInput.current?.focus(), 0);
  };
  const pickStakes = value => {
    const own = value === CUSTOM;
    setCustom(now => ({ ...now, stakes: own }));
    show({ ...shown, stakes: own ? '' : value });
    if (own) setTimeout(() => stakesInput.current?.focus(), 0);
  };

  return (
    <div className="wl-gamename">
      <div>
        <label htmlFor={`${id}-name`}>Game Name</label>
        <SatinSelect id={`${id}-name`} disabled={disabled} autoFocus={autoFocus}
          value={custom.name ? CUSTOM : shown.name} onChange={event => pickName(event.target.value)}>
          {!shown.name && !custom.name && <option value="" disabled>Choose A Game</option>}
          {names.map(name => <option key={name} value={name}>{name}</option>)}
          <option value={CUSTOM}>Add Custom Name</option>
        </SatinSelect>
        {custom.name && <SatinInput ref={nameInput} disabled={disabled} aria-label="Custom Game Name" placeholder="Custom Game Name"
          maxLength={40} autoComplete="off" value={shown.name} onChange={event => show({ ...shown, name: event.target.value })} />}
      </div>
      <div>
        <label htmlFor={`${id}-stakes`}>Stakes</label>
        <SatinSelect id={`${id}-stakes`} disabled={disabled}
          value={custom.stakes ? CUSTOM : shown.stakes} onChange={event => pickStakes(event.target.value)}>
          {!shown.stakes && !custom.stakes && <option value="" disabled>Choose Stakes</option>}
          {blinds.map(value => <option key={value} value={value}>{value}</option>)}
          <option value={CUSTOM}>Add Custom Stakes</option>
        </SatinSelect>
        {custom.stakes && <SatinInput ref={stakesInput} disabled={disabled} aria-label="Custom Stakes" placeholder="Custom Stakes"
          maxLength={30} autoComplete="off" value={shown.stakes} onChange={event => show({ ...shown, stakes: event.target.value })} />}
      </div>
    </div>
  );
}
