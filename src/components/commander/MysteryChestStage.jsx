import { memo, useId, useLayoutEffect, useRef } from 'react';
import { formatTournamentCurrency } from '../../lib/commander/tournamentAnalytics';
import s from './MysteryChestStage.module.css';

const METALS = {
  brass: ['#fff7bf', '#e89d32', '#9b4808', '#ffd775', '#fff5ab', '#b05c0b', '#ffce66', '#944307'],
  rail: ['#fffadc', '#ffd467', '#d48723', '#7d3608', '#d58325', '#69300a'],
  timber: ['#1f507d', '#133960', '#071b32', '#16314e', '#06152a'],
  shell: ['#081728', '#245788', '#3574aa', '#0e355c', '#041229'],
  band: ['#b46619', '#fff0a3', '#ffc151', '#c57416', '#914209', '#e29424'],
};

// All moving parts share the same hinge and projection. Unique paint IDs also let a
// builder preview and a live display coexist without sharing gradient references.
const Chest = memo(function Chest({ index }) {
  const id = 'chest' + useId().replace(/:/g, '');
  const ref = name => '#' + id + name;
  const paint = name => 'url(' + ref(name) + ')';
  return (
    <svg aria-hidden="true" className={s.art} viewBox="0 0 340 260" fill="none" focusable="false">
      <defs>
        {Object.entries(METALS).map(([name, colors]) => (
          <linearGradient key={name} id={id + name} x2={name === 'brass' ? 1 : 0} y2={name === 'brass' ? 0 : 1}>
            {colors.map((color, i) => (
              <stop key={i} offset={i / (colors.length - 1)} stopColor={color} />
            ))}
          </linearGradient>
        ))}
        <radialGradient id={id + 'stud'} cx=".36" cy=".22" r=".83">
          <stop stopColor="#fffdec" /><stop offset=".38" stopColor="#ffdf86" />
          <stop offset=".8" stopColor="#b36414" /><stop offset="1" stopColor="#613206" />
        </radialGradient>
        <radialGradient id={id + 'light'}>
          <stop stopColor="#ffffe8" /><stop offset=".38" stopColor="#ffec72" stopOpacity=".94" />
          <stop offset="1" stopColor="#ffac1e" stopOpacity="0" />
        </radialGradient>
        <g id={id + 'bolt'}>
          <circle r="4.1" cy="1" fill="#582100" /><circle r="3.7" fill={paint('stud')} />
        </g>
        <g id={id + 'coin'} stroke="#a5540d">
          <ellipse cy="3" rx="15" ry="6" fill={paint('brass')} />
          <ellipse rx="15" ry="6" fill={paint('band')} stroke="#fff9ad" />
          <ellipse rx="11" ry="4" fill="none" />
        </g>
        <g id={id + 'strap'} stroke="#6b3009" strokeWidth="1">
          <path d="M-10 149h20v69h-20z" fill={paint('brass')} />
          <path d="M-8 149v68M8 149v68" stroke="#ffef93" />
          <use href={ref('bolt')} y="170" /><use href={ref('bolt')} y="202" />
        </g>
        <g id={id + 'arch'}>
          <path d="M-10 145Q-12 65 23 63h20Q8 65 10 145Z" fill={paint('band')} stroke="#653109" strokeWidth="2" />
          <path d="M-8 143Q-10 68 23 64M9 144Q8 69 42 64" stroke="#ffffb4" strokeWidth="1.7" />
          <use href={ref('bolt')} x="4" y="94" /><use href={ref('bolt')} y="127" />
        </g>
        <path id={id + 'carving'} d="M0 0h39Q22 0 23 10q1 6 7 4t0-7M0 0v25Q0 9 11 11q6 1 3 6t-6-1M3 3l12 2-5 4Z" stroke="#f0b150" strokeWidth="1.6" />
        <path id={id + 'star'} d="M0-23L3-4 20 0 3 4 0 23 -3 4 -20 0 -3-4Z" fill="#fffddf" />
      </defs>
      <g transform={index === 2 ? 'translate(340 0) scale(-1 1)' : undefined}>
        {/* Front and right staves, feet and inset mouldings */}
        <path d="M35 208h244v19l-12 12H48l-13-11Z" fill="#050919" />
        {[44, 241].map(x => <rect key={x} x={x} y="220" width="29" height="18" rx="5" fill={paint('brass')} />)}
        <path d="M273 135l32-22v91l-32 23Z" fill="#081425" stroke="#b0641e" strokeWidth="3" />
        <path d="M277 174l26-19m-27 46 27-21" stroke="#263549" strokeWidth="3" />
        <path d="M301 118v87m-27 17 30-21" stroke="#b57732" strokeWidth="8" />
        <path d="M298 126v72l-22 17" stroke="#f8bb5c" />
        <path d="M280 163l18-12v9l-18 13Z" fill={paint('rail')} />
        <ellipse cx="289" cy="171" rx="6" ry="10" transform="skewY(-24) translate(0 128)" stroke="#c08340" strokeWidth="4" />
        <rect x="37" y="142" width="238" height="82" rx="3" fill={paint('timber')} stroke="#080e1e" strokeWidth="4" />
        <path d="M44 179H270M44 201H270" stroke="#061120" strokeWidth="3" />
        <path d="M44 181H270M44 203H270M64 192l44-2 18 1m76 20 38-2" stroke="#6297b9" opacity=".37" />
        {[45, 83, 226, 264].map(x => <use key={x} x={x} href={ref('strap')} />)}
        <rect x="34" y="215" width="243" height="14" rx="4" fill={paint('rail')} />
        <use href={ref('carving')} transform="translate(100 210) scale(1 -1)" />
        <use href={ref('carving')} transform="translate(209 210) scale(-1 -1)" />
        <path fill={paint('brass')} stroke="#673208" strokeWidth="2" d="M142 159h26v23q-1 9-13 17-12-8-13-17Z" />
        <path fill="#331a09" d="M150 186l2-8a5 5 0 1 1 6 0l2 8Z" />
        {/* Inside of the hinged lid, lit when it flips up */}
        <g className={s.lining}>
          <path d="M63 122L56 40Q56 24 72 24H278Q294 24 293 40L299 122Z" fill={paint('band')} stroke="#753406" strokeWidth="3" />
          <path d="M73 111L67 43Q67 35 75 35H273Q282 35 282 43L287 111Z" fill={paint('timber')} stroke="#ffdf80" strokeWidth="3" />
          <path d="M96 44l69 59m82-59-68 59m-52-59 51 60 40-60m-49-1 4 60" stroke="#5585a9" opacity=".5" strokeWidth="3" />
          <use href={ref('carving')} transform="translate(76 43)" /><use href={ref('carving')} transform="translate(272 43) scale(-1 1)" />
          <path d="M40 144l25-29 237-1-28 30Z" fill="#e89b27" stroke="#66310b" strokeWidth="4" />
          <ellipse cx="166" cy="118" rx="143" ry="84" fill={paint('light')} />
          {[0, 1, 2].map(row => (
            <g key={row} transform={'translate(' + (row * 11) + ' ' + (row * 10 + 119) + ')'}>
              {[0, 1, 2, 3, 4, 5, 6].map(n => (
                <use key={n} href={ref('coin')} x={76 + n * 28 - row * 18} y={Math.abs(3 - n) * 3} />
              ))}
            </g>
          ))}
          <ellipse cx="164" cy="114" rx="104" ry="51" fill={paint('light')} />
        </g>
        {/* Rolled lid. It tips backwards, exposing the inner rim. */}
        <g className={s.lid}>
          <path d="M36 146q0-82 34-82h204q39 0 32 59l-31 23Z" fill={paint('shell')} stroke="#edac4b" strokeWidth="3" />
          <path d="M45 91H263M39 113H260" stroke="#07172c" strokeWidth="2" />
          <path d="M45 93H263M39 115H260M69 74H270" stroke="#F2F7FF" strokeOpacity=".45" />
          <path d="M265 146q-1-82 13-81 35 4 27 58Z" fill="#0a1d33" stroke="#af6311" strokeWidth="3" />
          <path d="M265 146l40-23q7-51-27-58" stroke={paint('band')} strokeWidth="11" />
          <path d="M275 127q-1-71 16-44 9 15 7 31Z" stroke="#a96d24" strokeWidth="2" />
          {[45, 83, 226].map(x => <use key={x} x={x} href={ref('arch')} />)}
          <path d="M254 144Q252 64 278 63L291 67Q271 76 274 144Z" fill={paint('band')} stroke="#653109" strokeWidth="2" />
          <path d="M256 139Q254 68 278 64M273 140Q271 75 291 67" stroke="#ffffb4" strokeWidth="1.7" />
          <use href={ref('bolt')} x="268" y="94" /><use href={ref('bolt')} x="264" y="127" />
          <use href={ref('carving')} transform="translate(100 131) scale(1 -1)" />
          <use href={ref('carving')} transform="translate(207 131) scale(-1 -1)" />
          <path d="M61 66H279" stroke="#fff49b" strokeWidth="1.6" />
          <rect x="34" y="136" width="243" height="12" rx="3" fill={paint('rail')} />
        </g>
        <rect x="34" y="149" width="243" height="11" rx="3" fill={paint('rail')} />
        {[45, 83, 226, 264].map(x => <use key={x} x={x} y="154" href={ref('bolt')} />)}
        {/* Jewelled latch and embossed question mark */}
        <g className={s.latch}>
          <path d="M155 96l35 19v41l-35 26-35-26v-41Z" fill={paint('band')} stroke="#562408" strokeWidth="3" />
          <path d="M155 103l29 16v33l-29 22-29-22v-33Z" fill={paint('brass')} stroke="#ffeda4" strokeWidth="2" />
          <path d="M155 108l24 14v28l-24 18-24-18v-28Z" fill={paint('timber')} stroke="#693509" strokeWidth="2" />
          <g transform={index === 2 ? 'translate(310 0) scale(-1 1)' : undefined}>
            <path d="M144 129c0-13 22-14 22-1 0 9-11 7-11 16" stroke={paint('brass')} strokeWidth="7" strokeLinecap="round" />
            <circle cx="155" cy="154" r="4" fill={paint('stud')} />
          </g>
        </g>
        <g className={s.glint}>
          <use href={ref('star')} x="74" y="67" />
          <use href={ref('star')} transform="translate(267 156) scale(.5)" />
        </g>
      </g>
    </svg>
  );
});


// The award always comes from the server. No amounts or random choices are
// generated on this device, including during the suspense animation.
function money(value, currency) {
  return formatTournamentCurrency(value, currency, { decimals: Number.isInteger(value) ? 0 : 2 });
}

function CoinBurst() {
  return (
    <span aria-hidden="true" className={s.burst}>
      {Array.from({ length: 16 }, (_, n) => (
        <i key={n} style={{
          '--angle': (n - 7.5) * 8 + 'deg',
          '--reach': -(8 + (n * 7) % 8) * 100 + '%',
          '--lag': (n % 5) * 55 + 'ms',
        }} />
      ))}
    </span>
  );
}

export default function MysteryChestStage({
  playerName, tableNumber, prizes, selected, canPick, onPick, picking, currency, paused, children,
}) {
  const inFlight = useRef(false);
  const stage = useRef(null);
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
    <section ref={stage} tabIndex={-1} className={s.stage} data-testid="mystery-chest-stage" aria-label="Mystery Bounty">
      <div className={s.scene}>
        <div className={s.copy}>
          <div className={s.table}>Table {tableNumber}</div>
          <div className={s.title}>Mystery Bounty</div>
          <div className={s.status} role="status" aria-atomic="true">
            <b dir="auto">{playerName || 'Player'}</b>
            <span className={revealed ? s.earned : undefined}>
              {revealed ? 'Won ' + winner : instruction}
            </span>
          </div>
        </div>
        <div className={s.choices}>
          {[0, 1, 2].map(index => {
            const won = revealed && index === selected;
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
                style={{ '--wait': (won ? 0 : index < selected ? index + 1 : index) * 760 + 'ms', '--pulse': index * -900 + 'ms' }}
                onClick={() => pick(index)}
              >
                <span className={s.object}>
                  <Chest index={index} />
                  {won && <CoinBurst />}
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
      {children && <div className={s.controls}>{children}</div>}
    </section>
  );
}
