import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pause, Play, RotateCcw, X } from 'lucide-react';
import TournamentClockBoard, {
  ClockChipDenominations, ClockDisplayHeader, clockAccessibleTheme, clockBackdropStyle, clockLogoPosition, clockThemeStyle,
} from './TournamentClockBoard';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import board from '../../../../styles/TournamentClockBoard.module.css';
import rh from '../../../../styles/ClockRehearsal.module.css';
import {
  REHEARSAL_MOMENTS, REHEARSAL_SPEEDS, REHEARSAL_TOTAL_SECONDS, advanceRehearsal, rehearsalBoardProps, simulateRehearsal,
} from '../../../lib/commander/clockRehearsalSim';
import { clockScreenView, hasClockScreens, resolveClockScreen } from '../../../lib/commander/clockScreens';
import { clockMomentSettings, clockMomentSnapshot, createClockMomentLedger, stepClockMoments } from '../../../lib/commander/clockMoments';
import ClockMomentLayer from './ClockMomentLayer';

const hms = s => {
  const v = Math.floor(s), h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}`;
};

/**
 * Rehearsal Mode (2026-12-13): plays a preset against a whole sample
 * tournament in the browser at 1x, 10x or 60x. Every tile and Show When rule
 * reacts through the live clock's own board. Nothing is read or written, no
 * sound plays and no usage is counted: this component makes no requests.
 */
// `slideImages` is the room's display image library the page already read, for a background picture.
export default function ClockRehearsal({ preset, venueName, venueLogo, venueFallbackLogo, slideImages, onClose }) {
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(60);
  const last = useRef(null);
  const theme = preset?.theme || {};
  const options = useMemo(() => preset?.display_options || {}, [preset]);

  useEffect(() => {
    if (!playing) { last.current = null; return undefined; }
    const timer = setInterval(() => {
      const now = performance.now();
      const real = last.current === null ? 0 : now - last.current;
      last.current = now;
      setElapsed(prev => {
        const next = advanceRehearsal(prev, real, speed);
        if (next >= REHEARSAL_TOTAL_SECONDS) setPlaying(false);
        return next;
      });
    }, 100);
    return () => clearInterval(timer);
  }, [playing, speed]);

  const state = simulateRehearsal(elapsed);

  // Moment animations play through the sample event like on a TV, from memory only
  // (no storage, no sound). Restart and Jump To Moment start a fresh ledger so they replay.
  const [moments, setMoments] = useState([]);
  const momentLedger = useRef(createClockMomentLedger(null, 'rehearsal'));
  const momentSnap = useRef(null);
  const row = state.row || {};
  const snap = clockMomentSnapshot({
    levelIndex: state.levelIndex, levelNumber: state.levelNumber,
    blindsText: row.is_break ? null : `${Number(row.small_blind || 0).toLocaleString()} / ${Number(row.big_blind || 0).toLocaleString()}`,
    onBreak: state.onBreak, breakMinutes: row.is_break ? Number(row.duration ?? row.duration_minutes ?? 0) : null,
    colorUp: row.is_break && row.color_up ? `Color Up The ${row.color_up} Chips` : null,
    handForHand: state.handForHand, finalTable: state.finalTable, playersRemaining: state.players,
    placesPaid: state.payouts?.length || null, playersEliminated: state.eliminated,
    lastEliminated: state.eliminated > 0 ? `Sample Player ${state.eliminated}` : null, started: true, atMs: 0,
  });
  const snapKey = JSON.stringify(snap);
  useEffect(() => {
    const next = JSON.parse(snapKey);
    const play = stepClockMoments(momentLedger.current, momentSnap.current, next, clockMomentSettings(options));
    momentSnap.current = next;
    if (play.length) setMoments(queue => [...queue, ...play].slice(-2));
  }, [snapKey, options]);
  const freshMoments = () => { momentLedger.current = createClockMomentLedger(null, 'rehearsal'); setMoments([]); };
  const nowMs = Date.now();
  const base = rehearsalBoardProps(state, options, nowMs);
  // Clock Builder Phase 4: a multi-screen preset switches screens through the sample event
  // by the same rules as the TV; rotation turns follow the sample clock.
  const pick = hasClockScreens(options) ? resolveClockScreen(options, base.facts, { nowMs: state.elapsed * 1000 }) : null;
  const view = pick ? clockScreenView(options, pick.screen.id) : options;
  const { board: props, facts: simulated } = pick ? rehearsalBoardProps(state, view, nowMs) : base;
  const facts = slideImages ? { ...simulated, slideImages } : simulated;
  const backdrop = clockBackdropStyle(view.layout, facts.slideImages);
  const jump = moment => { last.current = null; freshMoments(); setElapsed(moment.at); };
  const reached = REHEARSAL_MOMENTS.filter(m => m.at <= state.elapsed).pop();
  const image = options.background_image_url;

  return createPortal(
    <SatinDialog id="clock-rehearsal" label="Rehearsal Mode" onDismiss={onClose} className={rh.scrim} sheetClassName={rh.sheet}>
      <div className={rh.bar}>
        <h2 className={rh.title}>Rehearsal · {preset?.name || 'Original Clock'}</h2>
        <span className={rh.sample} data-testid="rehearsal-sample-badge">Sample Data</span>
        <SatinButton size="sm" onClick={onClose} aria-label="Close Rehearsal"><X size={16} /> Close</SatinButton>
      </div>
      <div className={rh.stage}>
        <div className={board.preview} role="group" aria-label="Rehearsal Clock" data-rehearsal-moment={reached?.id}
          style={{ position: 'relative', ...clockThemeStyle(clockAccessibleTheme(theme, options.layout)), ...(backdrop || (image ? { backgroundImage: `url(${image})`, backgroundSize: 'cover' } : {})) }}>
          <ClockDisplayHeader venueName={venueName} title="Sample Tournament" logo={venueLogo} fallbackLogo={venueFallbackLogo}
            logoPosition={clockLogoPosition(view.layout)} />
          <TournamentClockBoard {...props} facts={facts} screen={pick?.screen.id}
            denominations={view.show_chip_colors === true && Array.isArray(options.chip_denominations) && options.chip_denominations.length
              ? <ClockChipDenominations chips={options.chip_denominations} /> : null} />
          <div className={board.previewFooter}>Sample Data · Rehearsal <span>Powered By Smarter Poker</span></div>
          {moments[0] && <ClockMomentLayer moment={moments[0]} intensity={clockMomentSettings(options).intensity}
            onDone={key => setMoments(queue => queue.filter(item => item.key !== key))} />}
        </div>
      </div>
      <div className={rh.controls} role="group" aria-label="Rehearsal Controls">
        <div className={rh.row}>
          <SatinButton variant="primary" data-testid="rehearsal-play" onClick={() => {
            if (!playing && elapsed >= REHEARSAL_TOTAL_SECONDS) setElapsed(0);
            setPlaying(p => !p);
          }}>
            {playing ? <><Pause size={16} /> Pause</> : <><Play size={16} /> Play</>}
          </SatinButton>
          <SatinButton onClick={() => { last.current = null; freshMoments(); momentSnap.current = null; setElapsed(0); }}><RotateCcw size={16} /> Restart</SatinButton>
          <div className={rh.speeds} role="group" aria-label="Speed">
            {REHEARSAL_SPEEDS.map(s => <SatinChip key={s} className={rh.chip} selected={speed === s} onClick={() => setSpeed(s)}>{s}x</SatinChip>)}
          </div>
          <span className={rh.elapsed} data-testid="rehearsal-elapsed" aria-label="Sample Time Elapsed">{hms(state.elapsed)} / {hms(REHEARSAL_TOTAL_SECONDS)}</span>
        </div>
        <div className={rh.row} role="group" aria-label="Jump To Moment">
          {REHEARSAL_MOMENTS.map(m => <SatinChip key={m.id} className={rh.chip} selected={reached?.id === m.id} onClick={() => jump(m)}>{m.label}</SatinChip>)}
        </div>
      </div>
    </SatinDialog>, document.body);
}
