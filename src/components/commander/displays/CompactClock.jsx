import board from '../../../../styles/TournamentClockBoard.module.css';
import cc from '../../../../styles/ClockCompact.module.css';
import { formatCompactCountdown } from '../../../lib/commander/compactClock';
import { clockThemeStyle } from './TournamentClockBoard';

// Width of the countdown in em: tabular digits and narrow colons.
const timerUnits = text => [...String(text)].reduce((w, ch) => w + (ch === ':' ? 0.35 : 0.62), 0);

/**
 * A compact tournament clock in the board's own frame (bevelled steel border,
 * accent glow, inset highlight, cast shadow) and its preset's colours.
 * variant "split": one half of the Split Clock, with up to three stat tiles.
 * variant "dealer": the Dealer And Floor View, level, time, blinds and ante only.
 * Presentation only: the owning screen supplies confirmed values.
 */
export default function CompactClock({ variant = 'split', theme, title, level, countdown, status, pauseReason = null,
  etaSecondsLeft = null, finalHands = null, controls = null, blinds, ante,
  next, nextTitle = 'Next Level', progress = 0, stats = [], tr = s => s, testId }) {
  const shown = variant === 'dealer' ? [] : stats.slice(0, 3);
  // Size by at least a four digit time, so two halves showing 12:34 and 1:39 match.
  const fit = Math.min(100 / Math.max(timerUnits('00:00'), timerUnits(countdown)), 46);
  const hasEta = etaSecondsLeft !== null && etaSecondsLeft !== undefined && Number.isFinite(Number(etaSecondsLeft));
  return <section className={`${board.frame} ${cc.pane}`} data-compact-clock={variant} data-testid={testId}
    aria-label={title || tr('Tournament Clock')} style={clockThemeStyle(theme || {})}>
    <header className={cc.head} style={controls ? { flexWrap: 'wrap' } : undefined}>
      <h2 className={cc.title}>{title || tr('Tournament')}</h2>
      <span className={`${board.level} ${cc.level}`}>{tr(`Level ${level}`)}</span>
      {controls && <div data-testid="compact-clock-controls" style={{ width: '100%', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4 }}>{controls}</div>}
    </header>
    <div className={`${board.timeFrame} ${cc.time}`} data-clock-section="timer">
      {(status || pauseReason) && (
        <div className={`${board.status} ${cc.status}`}>
          {status ? tr(status) : ''}{status && pauseReason ? ` · ${pauseReason}` : (!status && pauseReason ? pauseReason : '')}
        </div>
      )}
      {hasEta && (
        <div className={`${board.status} ${cc.status}`} data-testid="compact-clock-eta">
          {Number(etaSecondsLeft) > 0 ? `${tr('Resumes In')} ${formatCompactCountdown(etaSecondsLeft)}` : tr('Awaiting TD Resume')}
        </div>
      )}
      {finalHands?.active && (
        <div className={`${board.status} ${cc.status}`} data-testid="compact-clock-final-hands">
          {`Final ${finalHands.total} Hands · Hand ${finalHands.current} Of ${finalHands.total}`}
        </div>
      )}
      <div className={cc.timerWindow}>
        <div role="timer" aria-label="Tournament Countdown" className={cc.timer} style={{ fontSize: `min(${fit.toFixed(2)}cqw, 94cqh)` }}>{countdown}</div>
      </div>
      <div className={board.progress} role="progressbar" aria-label="Level Progress" aria-valuenow={Math.round(progress)}>
        <span style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} />
      </div>
    </div>
    <div className={`${board.blindsFrame} ${cc.blinds}`} data-clock-section="blinds">
      <h2>{tr('Current Blinds')}</h2>
      <strong className={board.blinds} style={String(blinds).length > 11 ? { fontSize: `min(${(70 / String(blinds).length).toFixed(2)}em, 36cqh)` } : undefined}>{blinds}</strong>
      {ante ? <div className={board.ante}>{ante}</div> : null}
      {next ? <div className={board.nextRound} data-compact-next=""><h3>{tr(nextTitle)}</h3>{next}</div> : null}
    </div>
    {shown.length > 0 && <div className={cc.stats} style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}>
      {shown.map(s => <div className={`${board.stat} ${cc.stat}`} key={s.id || s.label} data-compact-stat={s.id}>
        <span>{tr(s.label)}</span>
        <strong style={{ fontSize: `min(${Math.min(3.6, 24 / Math.max(1, String(s.value).length)).toFixed(2)}em, calc((100cqh - 2.28em) / 1.02))` }}>{s.value}</strong>
      </div>)}
    </div>}
  </section>;
}
