import { memo, useId } from 'react';

// Keep each paint server local, including when all five swatches are mounted.
// The metal stops inherit the table finish. No network requests or icon fonts.
function Finish({ id }) {
  const shine = 'var(--tt-shine,#fff)';
  const bright = 'var(--tt-bright,#f4f7fa)';
  const mid = 'var(--tt-mid,#b5c1ce)';
  const dark = 'var(--tt-dark,#48515d)';
  return (
    <defs>
      <linearGradient id={`${id}-band`}>
        {[dark, mid, shine, mid, dark, mid, bright, dark].map((stopColor,i) => <stop key={i} offset={i/7} stopColor={stopColor} />)}
      </linearGradient>
      <linearGradient id={`${id}-silver`} x2="0" y2="1">
        {[shine, mid, bright, dark, mid, dark].map((stopColor,i) => <stop key={i} offset={i/5} stopColor={stopColor} />)}
      </linearGradient>
      <linearGradient id={`${id}-edge`} x2=".25" y2="1">
        <stop stopColor={shine}/><stop offset=".45" stopColor={mid}/><stop offset=".7" stopColor={bright}/><stop offset="1" stopColor={dark}/>
      </linearGradient>
      <linearGradient id={`${id}-light`} x2=".8" y2="1">
        <stop stopColor={shine}/><stop offset=".42" stopColor={bright}/><stop offset="1" stopColor={mid}/>
      </linearGradient>
      <radialGradient id={`${id}-dome`} cx=".34" cy=".15" r=".83">
        <stop stopColor={shine}/><stop offset=".2" stopColor={bright}/><stop offset=".57" stopColor={mid}/>
        <stop offset=".83" stopColor={dark}/><stop offset="1" stopColor={mid}/>
      </radialGradient>
    </defs>
  );
}

function Bell({ id, cloche }) {
  const band = `url(#${id}-band)`;
  const edge = `url(#${id}-edge)`;
  const silver = `url(#${id}-silver)`;
  return (
    <g>
      <ellipse cx="40" cy="57" rx="35" ry="4" fill="#040D18" />
      <path d="M5 53Q40 55 75 53L71 58H9Z" fill={band} stroke={edge} />
      {!cloche && <path d="M14 46H66L71 54H9Z" fill={silver} stroke="#111923" strokeWidth="2" />}
      <g className="tt-icon-lift">
        <path d="M38 9H42V19H38Z" fill={band}/>
        <ellipse cx="40" cy="9" rx={cloche ? 4 : 6} ry="4" stroke={edge} fill={`url(#${id}-dome)`} />
        <path d={cloche ? 'M10 49C12 4 68 4 70 49Z' : 'M12 43C13 8 67 8 68 43Z'} fill={`url(#${id}-dome)`} stroke={edge} strokeWidth="1.6" />
        <path d={cloche ? 'M16 40Q20 25 31 21' : 'M18 37Q21 24 33 21'} stroke="var(--tt-shine,#fff)" fill="none" opacity=".85" strokeLinecap="round" strokeWidth="3" />
        <g transform={cloche ? 'translate(0 6)' : undefined}>
          <path d="M8 42Q40 40 72 42L74 46H6Z" stroke="#111923" strokeWidth="1.5" fill={band} />
          <path d="M9 42H71" stroke={edge} strokeWidth="2.4" />
        </g>
      </g>
    </g>
  );
}

function Dial({ action, id, state, seconds, duration }) {
  const stop = action === 'tournament-clock' || action === 'shot-clock';
  const timed = ['running', 'paused', 'expired'].includes(state) && Number.isFinite(seconds);
  const remaining = timed && duration > 0 ? Math.max(0, Math.min(1, seconds / duration)) : null;
  const band = `url(#${id}-band)`;
  const edge = `url(#${id}-edge)`;
  const bright = `url(#${id}-light)`;
  return (
    <g transform={stop ? 'translate(40 37) scale(.9)' : 'translate(40 32)'}>
      {stop && <g fill={band} stroke={edge}>
        <path d="M-3-27V-36H3V-27ZM-8-34V-39H8V-34Z" />
        <path d="M16-21L21-27 25-23 20-17ZM17-28L20-31 29-22 26-19Z" />
      </g>}
      <circle r="27" stroke={band} strokeWidth="4" fill="var(--tt-ink,#111923)" />
      <circle r="27.5" stroke={bright} strokeWidth="2" fill="none" />
      <circle r="24" stroke={edge} strokeWidth=".9" fill="none" />
      {Array.from({ length:12 }, (_, i) => (
        <path key={i} d={i%3 ? 'M0 -22V-20' : 'M0 -22V-18'} transform={`rotate(${i*30})`} stroke="var(--tt-bright,#F2F7FF)" strokeWidth="1.5" opacity={i%3 ? .48 : .88} />
      ))}
      {remaining !== null && <circle r="23" pathLength="100" transform="rotate(-90)" strokeDasharray={`${remaining*100} 100`} stroke="var(--tt-signal)" strokeWidth="3" fill="none"/>}
      {action === 'shot-clock' ? (
        <path d="M5-17L-12 3H-2L-5 17 12-4H3Z" fill="var(--tt-signal)" />
      ) : (
        <g stroke="var(--tt-bright,#F2F7FF)" strokeWidth="3.5" strokeLinecap="round">
          {!stop && <path d="M0 0L12 7"/>}
          <path className={timed ? undefined : 'tt-icon-hand'} transform={timed ? `rotate(${seconds * 6})` : undefined} d="M0 2V-17"/>
          <circle r="1.7" fill={band}/>
        </g>
      )}
      {action === 'time-collect' && <g transform="translate(22 15)">
        <circle r="13" fill={band} stroke={edge} strokeWidth="2"/>
        <circle r="9" fill={bright}/><path d="M-5 0H5M0-5V5" stroke="#111923" strokeWidth="3"/>
      </g>}
    </g>
  );
}

function Status({ state }) {
  if (!['busy','pending','acknowledged','en_route','paused','expired'].includes(state)) return null;
  return (
    <g transform="translate(68 12)" stroke="var(--tt-signal)" fill="#040D18" strokeWidth="2">
      <circle r="10" />
      <g strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none">
        {state === 'paused' ? <path d="M-3-4V4M3-4V4"/>
          : state === 'expired' ? <path d="M0-5V1M0 5H.01"/>
          : state === 'busy' || state === 'pending' ? <path className="tt-icon-spinner" d="M0-6A6 6 0 1 1-6 0"/>
          : state === 'en_route' ? <path d="M-5 0H5L1-4M5 0L1 4"/>
          : <path d="M-5 0L-1 4 5-4"/>}
      </g>
    </g>
  );
}

// Read the same request/clock state as the action label. The clock hand follows
// the supplied seconds, never a second interval competing with the real timer.
export const TabletActionIcon = memo(function TabletActionIcon({ action, state = 'idle', seconds, duration }) {
  const id = 'tt-' + useId().replace(/:/g, '');
  return (
    <svg viewBox="0 0 80 64" width="32" height="26" className="tt-action-icon" data-icon={action} data-state={state} aria-hidden="true" focusable="false">
      <Finish id={id} />
      {action === 'floor' || action === 'food' ? <Bell id={id} cloche={action === 'food'} />
        : action === 'chips' || action === 'update-stacks' ? <ChipStacks id={id} update={action === 'update-stacks'} />
        : action === 'high-hand' ? <HighHand id={id} />
        : action === 'drink' ? <g fill={`url(#${id}-band)`} stroke={`url(#${id}-light)`} strokeWidth="2">
            <path d="M12 8H68L42 35V54L55 57V59H25V57L38 54V35Z"/><path d="M20 12H60L55 17H25Z" fill="#111923" />
          </g>
        : action === 'service' ? <g fill={`url(#${id}-light)`}>
            {[6,35].flatMap(y => [14,43].map(x => <rect key={x+'-'+y} x={x} y={y} width="23" height="23" rx="5" />))}
          </g>
        : <Dial id={id} action={action} state={state} seconds={seconds} duration={duration} />}
      <Status state={state}/>
    </svg>
  );
});
function ChipStacks({ id, update }) {
  const ink = 'var(--tt-ink,#111923)';
  const light = 'var(--tt-shine,#fff)';
  const band = `url(#${id}-band)`;
  const edge = `url(#${id}-edge)`;
  const disc = `#${id}-chip-side`;
  const top = `#${id}-chip-top`;
  return (
    <g>
      <defs>
        <g id={`${id}-chip-side`}>
          <path d="M-20 0H20V6C20 15 -20 15 -20 6Z" stroke={ink} strokeWidth="1.1" fill={band} />
          <path display="var(--tt-inlay,inline)" fill={ink} opacity=".76" d="M-14 4l5 1v6l-5-1zM9 5l5-1v6l-5 1z" />
          <path d="M-20 2C-18 10 18 10 20 2" fill="none" stroke={light} strokeOpacity=".72" />
          <path d="M-20 5C-18 13 18 13 20 5" fill="none" stroke={ink} strokeOpacity=".34" strokeWidth="2" />
          <ellipse rx="20" ry="7" fill={ink} />
        </g>
        <g id={`${id}-chip-top`}>
          <ellipse rx="20" ry="7" fill={band} stroke={edge} />
          <g display="var(--tt-inlay,inline)" fill={ink}>
            <path d="M-14 5l5 1.5 4-4h-4zM9 6.5l5-1.5-5-3h-4zM-20-1v2h7v-2zM13-1v2h7v-2zM-3-7h6v4h-6z" />
            <ellipse rx="14" ry="5.4" opacity=".82" />
          </g>
          <ellipse rx="12.1" ry="4.4" fill={`url(#${id}-light)`} />
          <ellipse cx="0" cy="-1" rx="12" ry="4" fill={light} opacity=".51" />
        </g>
      </defs>
      <g transform="translate(52 12)">
        {[28, 21, 14, 7, 0].map(y => <use key={y} y={y} href={disc} />)}
        <use href={top} />
      </g>
      <g transform="translate(27 30)">
        <use href={disc} y="14" />
        <use href={disc} y="7" />
        <g className="tt-icon-lift">
          <use href={disc} />
          <use href={top} />
        </g>
      </g>
      {update && (
        <g transform="translate(59 44)">
          <circle r="15" fill={ink} stroke={band} strokeWidth="3" />
          <path d="M-7 0H7M0-7V7" stroke="var(--tt-signal,#69eaff)" strokeWidth="4" strokeLinecap="round" />
        </g>
      )}
    </g>
  );
}

function HighHand({ id }) {
  const ink = 'var(--tt-ink,#111923)';
  const edge = `url(#${id}-edge)`;
  const band = `url(#${id}-band)`;
  const card = `#${id}-ace`;
  return (
    <g>
      <defs>
        <g id={`${id}-ace`} fill={`var(--tt-pip,${ink})`}>
          <rect x="-19" y="-23" width="38" height="51" rx="5" fill={ink} opacity=".9" />
          <rect x="-18" y="-24" width="36" height="49" rx="4" fill={`var(--tt-card,url(#${id}-light))`} stroke={edge} strokeWidth="1.6" />
          <path display="var(--tt-rank,inline)" d="M0-12C-4-7-11-3-11 2C-11 8-5 10-1 6Q-2 10-5 12H5Q2 10 1 6C5 10 11 8 11 2C11-3 4-7 0-12Z" stroke="var(--tt-shine,#fff)" strokeOpacity=".45" strokeWidth=".8" />
          <path id={`${id}-index`} fillRule="evenodd" d="M-15-15l2-6h2l2 6h-1.6l-.4-1.2h-2l-.4 1.2ZM-12.65-17.3h1.3l-.65-2.3ZM-12-14C-18-10-14-8-12-9L-13-7H-11L-12-9C-10-8-6-10-12-14Z" />
          <use href={`#${id}-index`} transform="rotate(180)" />
        </g>
      </defs>
      <g className="tt-icon-aces">
        <use className="tt-icon-third" href={card} transform="translate(25 34) rotate(-15)" />
        <use className="tt-icon-back" href={card} transform="translate(32 32) rotate(-10)" />
        <g className="tt-icon-lift">
          <use href={card} transform="translate(51 31) rotate(14)" />
        </g>
      </g>
      <g className="tt-icon-prize" transform="translate(62 15) scale(.92 1)">
        <path d="M-9 2H-17Q-17 16-6 18M9 2H17Q17 16 6 18" stroke={edge} strokeWidth="2.3" strokeLinejoin="round" fill="none" />
        <path d="M-11 0H11Q10 21 2 22V24H4V27H2Q2 31 8 32V34H-8V32Q-2 31-2 27H-4V24H-2V22Q-10 21-11 0Z" fill={band} stroke={edge} />
        <rect x="-10" y="34" width="20" height="4" rx="1.5" fill={`url(#${id}-silver)`} stroke={edge} />
      </g>
    </g>
  );
}
