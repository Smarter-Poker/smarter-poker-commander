import { useLayoutEffect, useRef, useState } from 'react';
import { formatTournamentCurrency } from '../../lib/commander/tournamentAnalytics';
import MysteryChestEffects from './MysteryChestEffects';
import s from './MysteryChestStage.module.css';
import { normalizeChestTheme, chestThemeUrl } from '../../lib/commander/mysteryChestThemes';

export function chestArtwork(theme) {
  return chestThemeUrl('/images/mystery-bounty/' + normalizeChestTheme(theme) + '-motion-v1.webp');
}

export function chestScene(theme) {
  return chestThemeUrl('/images/mystery-bounty/' + normalizeChestTheme(theme) + '-scene-v1.webp');
}

// Keep the name, available actions, labels and payout readable even if a
// display has to reconnect to fetch an illustration.
function useArtwork(src) {
  const [ready, setReady] = useState('');
  useLayoutEffect(() => {
    const image = new Image();
    image.onload = () => setReady(src);
    image.src = src;
    if (image.complete && image.naturalWidth) setReady(src);
    return () => { image.onload = null; };
  }, [src]);
  return ready === src;
}

function Spade() {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M12 1C9 5 2 8 2 13a5 5 0 0 0 9 3c-.3 2.7-1.4 4.5-3.5 6h9c-2.1-1.5-3.2-3.3-3.5-6a5 5 0 0 0 9-3C22 8 15 5 12 1Z" />
    </svg>
  );
}

function money(value, currency) {
  return formatTournamentCurrency(value, currency, { decimals: Number.isInteger(value) ? 0 : 2 });
}

export default function MysteryChestStage({
  theme, playerName, tableNumber, prizes, selected, canPick, onPick, picking, currency, paused, children,
}) {
  const inFlight = useRef(false);
  const stage = useRef(null);
  const id = normalizeChestTheme(theme);
  const motion = chestArtwork(id);
  const scenery = chestScene(id);
  const loaded = useArtwork(motion);
  const decorated = useArtwork(scenery);
  const illustration = decorated ? { backgroundImage: 'url("' + scenery + '")' } : undefined;
  // Keep the dialog's first focus neutral. A scanner may send Enter just
  // after a bust, which would select the first chest if it had focus.
  useLayoutEffect(() => {
    const sheet = stage.current?.closest('[data-satin-dialog]');
    (sheet || stage.current)?.focus({ preventScroll: true });
  }, []);
  const revealed = Number.isInteger(selected) && selected >= 0 && selected < 3
    && Array.isArray(prizes) && Number.isFinite(prizes[selected]);
  const enabled = canPick && selected == null && !prizes && !paused && !picking && typeof onPick === 'function';
  const instruction = paused ? 'Draw Paused' : picking ? 'Opening Chest…'
    : enabled ? 'Choose A Chest' : 'Waiting For The Player';
  const winner = revealed ? money(prizes[selected], currency) : '';
  async function pick(index) {
    // Also suppress a second finger landing before React commits the busy state.
    if (!enabled || inFlight.current) return;
    inFlight.current = true;
    try {
      await onPick(index);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <section ref={stage} tabIndex={-1} className={s.stage} data-testid="mystery-chest-stage" data-theme={id} data-decorated={decorated} aria-label="Mystery Bounty">
      <div className={s.table}>Table {tableNumber}</div>
      <div className={s.scene}>
        <div className={s.stars} aria-hidden="true" />
        <div className={s.dust} aria-hidden="true">
          {Array.from({ length: 56 }, (_, i) => <i key={i} style={{
            left: ((i * 73) % 101) + '%', top: ((i * 61) % 97) + '%',
            animationDelay: -(i * 17 % 31) / 4 + 's',
          }} />)}
        </div>
        <MysteryChestEffects selected={revealed ? selected : null} className={s.fx} />
        <div className={s.board}>
          <div className={s.mast}>
            <div className={s.title} style={illustration}>Mystery Bounty</div>
          </div>
          <div className={s.status} role="status" aria-atomic="true">
            <b dir="auto">{playerName || 'Player'}</b>
            <Spade />
            <span className={revealed ? s.earned : undefined}>
              {revealed ? 'Won ' + winner : instruction}
            </span>
          </div>
          <div className={s.choices}>
            {[0, 1, 2].map(index => {
              const won = revealed && index === selected;
              const firstOther = selected === 0 ? 1 : 0;
              const amount = revealed && Number.isFinite(prizes[index]) ? money(prizes[index], currency) : '';
              const chestName = 'Chest ' + (index + 1);
              const label = won ? 'Won' : amount ? 'Potential' : 'No More Prizes';
              return (
                <button
                  key={index}
                  type="button"
                  data-testid={'mystery-chest-' + (index + 1)}
                  aria-label={revealed ? [chestName, label + (amount ? ' ' + amount : '')].join(', ') : chestName}
                  disabled={!enabled}
                  className={s.pick}
                  data-outcome={won ? 'won' : revealed ? 'other' : 'closed'}
                  style={{
                    '--drop': (index * 180) + 'ms',
                    '--phase': (-.15 - index * 1.17) + 's',
                    // Lid motion starts 140ms before each scored impact.
                    '--open': (won ? 700 : index === firstOther ? 1840 : 2320) + 'ms',
                  }}
                  onClick={() => pick(index)}
                >
                  <span data-platform="" className={s.platform} aria-hidden="true" style={illustration}>
                    <span className={s.shadow} />
                  </span>
                  <span className={s.object} data-chest-art="" aria-hidden="true">
                    <span className={s.aura} />
                    <span className={s.hover}>
                      <span className={s.lift}>
                        {revealed && <span className={s.rays} />}
                        {loaded
                          ? <span className={s.art} style={{ backgroundImage: 'url("' + motion + '")' }} />
                          : <span className={s.seal}>?</span>}
                        {revealed ? <span className={s.flash} /> : <span className={s.glint} />}
                      </span>
                    </span>
                  </span>
                  <span className={s.caption}>
                    <span className={s.key} aria-hidden="true">{chestName}</span>
                    {revealed && (
                      <span className={s.result}>
                        <span>{label}</span>
                        {amount && <strong style={{ '--length': amount.length }}>{amount}</strong>}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className={s.controls}>{children}</div>
    </section>
  );
}
