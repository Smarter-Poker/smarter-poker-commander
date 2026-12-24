/**
 * 30-Foot / 50-Foot TV Distance-Legibility Preview Simulator Modal (Lazy-Loaded)
 *
 * Uses optical angular-height math (src/lib/commander/tvLegibility.js) so poker
 * room operators can preview headline & body typography across 55" / 65" / 75" /
 * 85" wall TVs at 20 / 30 / 50 ft before publishing to the floor.
 */
import { useState, useMemo } from 'react';
import { Eye, X, Monitor } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import {
  TV_SCREEN_SIZES_INCHES,
  TV_VIEWING_DISTANCES_FEET,
  evaluateTvViewingLegibility,
  legibilityRatingLabel,
} from '../../../lib/commander/tvLegibility';

const BOARD_SAMPLES = [
  {
    id: 'waitlist',
    label: 'Waitlist Board',
    headline: '1/3 NLH · 4 Waiting · Est 12 Min',
    body: 'Table 4 Seat Open · Alex M. Called To Brush Desk',
    headlinePx: 72,
    bodyPx: 36,
  },
  {
    id: 'clock',
    label: 'Tournament Clock',
    headline: 'Level 8 · 1,000 / 2,000 · 14:32',
    body: '42 Players Remaining · Avg Stack 48,500 Chips',
    headlinePx: 96,
    bodyPx: 42,
  },
  {
    id: 'promotions',
    label: 'High Hand Promo',
    headline: '$500 High Hand · Quad Aces',
    body: 'Current Leader: Jordan K. At Table 7 · Pays Every 30 Min',
    headlinePx: 84,
    bodyPx: 38,
  },
  {
    id: 'l_bar',
    label: 'Sports L-Bar Rail',
    headline: 'Bad Beat Jackpot $142,850',
    body: '2/5 NLH: 3 Open Seats · 5/10 PLO: 2 Waiting',
    headlinePx: 54,
    bodyPx: 28,
  },
];

export default function TvDistanceSimulatorModal({ open = true, onClose }) {
  const [screenInches, setScreenInches] = useState(65);
  const [distanceFeet, setDistanceFeet] = useState(30);
  const [sampleId, setSampleId] = useState('waitlist');
  const [headlineText, setHeadlineText] = useState(BOARD_SAMPLES[0].headline);
  const [bodyText, setBodyText] = useState(BOARD_SAMPLES[0].body);
  const [headlinePx, setHeadlinePx] = useState(BOARD_SAMPLES[0].headlinePx);
  const [bodyPx, setBodyPx] = useState(BOARD_SAMPLES[0].bodyPx);

  const headlineMetrics = useMemo(
    () => evaluateTvViewingLegibility({ screenInches, distanceFeet, fontPx: headlinePx }),
    [screenInches, distanceFeet, headlinePx]
  );
  const bodyMetrics = useMemo(
    () => evaluateTvViewingLegibility({ screenInches, distanceFeet, fontPx: bodyPx }),
    [screenInches, distanceFeet, bodyPx]
  );

  const selectSample = (sample) => {
    setSampleId(sample.id);
    setHeadlineText(sample.headline);
    setBodyText(sample.body);
    setHeadlinePx(sample.headlinePx);
    setBodyPx(sample.bodyPx);
  };

  if (!open) return null;

  const badgeTone = (rating) => {
    if (rating === 'excellent') return 'bg-[#1054AE]/25 border-[#1054AE] text-[#FFFFFF]';
    if (rating === 'readable') return 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]';
    return 'bg-[#2A0A0A] border-[#EF4444] text-[#EF4444]';
  };

  return (
    <SatinDialog
      id="tv-distance-simulator"
      open
      onDismiss={onClose}
      labelledBy="tv-distance-sim-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      sheetClassName="w-full sm:max-w-4xl max-h-[90vh] rounded-t-2xl sm:rounded-2xl border border-[#445E77] flex flex-col overflow-hidden"
      style={{ background: '#0A1829' }}
    >
      <div className="px-4 py-3.5 border-b border-[#2A4560] bg-[#040D18] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Eye className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 id="tv-distance-sim-title" className="text-base font-bold text-[#FFFFFF] truncate">
              30-Foot / 50-Foot TV Distance Legibility Simulator
            </h2>
            <p className="text-xs text-[#BDD0E2]">
              Test Real Angular Readability Across Wall TV Sizes And Room Viewing Distances Before Publishing
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          onClick={onClose}
          aria-label="Close Distance Legibility Simulator"
          className="min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Controls Row: TV Size, Viewing Distance, Board Preset */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <SatinPanel depth="inset" className="rounded-xl p-3 space-y-2">
            <p className="text-xs font-bold text-[#BDD0E2] flex items-center gap-1.5">
              <Monitor className="w-3.5 h-3.5" aria-hidden="true" />
              TV Diagonal Size
            </p>
            <div className="flex flex-wrap gap-1.5">
              {TV_SCREEN_SIZES_INCHES.map((size) => (
                <SatinChip
                  key={size}
                  selected={screenInches === size}
                  data-testid={`sim-size-${size}`}
                  onClick={() => setScreenInches(size)}
                  className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
                >
                  {size}&quot; TV
                </SatinChip>
              ))}
            </div>
          </SatinPanel>

          <SatinPanel depth="inset" className="rounded-xl p-3 space-y-2">
            <p className="text-xs font-bold text-[#BDD0E2]">Viewing Distance</p>
            <div className="flex flex-wrap gap-1.5">
              {TV_VIEWING_DISTANCES_FEET.map((dist) => (
                <SatinChip
                  key={dist}
                  selected={distanceFeet === dist}
                  data-testid={`sim-distance-${dist}`}
                  onClick={() => setDistanceFeet(dist)}
                  className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
                >
                  {dist} Ft
                </SatinChip>
              ))}
            </div>
          </SatinPanel>

          <SatinPanel depth="inset" className="rounded-xl p-3 space-y-2">
            <p className="text-xs font-bold text-[#BDD0E2]">Board Sample</p>
            <div className="flex flex-wrap gap-1.5">
              {BOARD_SAMPLES.map((s) => (
                <SatinChip
                  key={s.id}
                  selected={sampleId === s.id}
                  onClick={() => selectSample(s)}
                  className="min-h-[44px] sm:min-h-[36px] px-2.5 text-[11px] font-bold"
                >
                  {s.label}
                </SatinChip>
              ))}
            </div>
          </SatinPanel>
        </div>

        {/* Custom Copy & Font Sliders */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="sim-headline-input" className="text-xs font-semibold text-[#BDD0E2]">
                Headline Text
              </label>
              <span className="text-xs font-mono font-bold text-[#F2F7FF]">{headlinePx}px</span>
            </div>
            <input
              id="sim-headline-input"
              type="text"
              maxLength={120}
              value={headlineText}
              onChange={(e) => setHeadlineText(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#FFFFFF]"
            />
            <input
              type="range"
              aria-label="Headline Font Size Pixels"
              min={24}
              max={140}
              value={headlinePx}
              onChange={(e) => setHeadlinePx(Number(e.target.value))}
              className="w-full"
            />
          </div>

          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="sim-body-input" className="text-xs font-semibold text-[#BDD0E2]">
                Body / Subtext
              </label>
              <span className="text-xs font-mono font-bold text-[#F2F7FF]">{bodyPx}px</span>
            </div>
            <input
              id="sim-body-input"
              type="text"
              maxLength={160}
              value={bodyText}
              onChange={(e) => setBodyText(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#FFFFFF]"
            />
            <input
              type="range"
              aria-label="Body Font Size Pixels"
              min={16}
              max={84}
              value={bodyPx}
              onChange={(e) => setBodyPx(Number(e.target.value))}
              className="w-full"
            />
          </div>
        </div>

        {/* Optical Score Readouts */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div
            data-testid="sim-headline-score"
            className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 flex items-center justify-between gap-3"
          >
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">Headline At {distanceFeet} Ft</p>
              <p className="text-sm font-extrabold text-[#FFFFFF] tabular-nums mt-0.5">
                {headlineMetrics.charHeightInches}&quot; Tall · {headlineMetrics.arcminutes} Arcmin
              </p>
              <p className="text-[11px] text-[#BDD0E2]">
                Min Readable At {distanceFeet} Ft: {headlineMetrics.recommendedMinFontPx}px
              </p>
            </div>
            <span className={`px-3 py-1.5 rounded-full border text-xs font-extrabold ${badgeTone(headlineMetrics.rating)}`}>
              {legibilityRatingLabel(headlineMetrics.rating)}
            </span>
          </div>

          <div
            data-testid="sim-body-score"
            className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 flex items-center justify-between gap-3"
          >
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">Body Copy At {distanceFeet} Ft</p>
              <p className="text-sm font-extrabold text-[#FFFFFF] tabular-nums mt-0.5">
                {bodyMetrics.charHeightInches}&quot; Tall · {bodyMetrics.arcminutes} Arcmin
              </p>
              <p className="text-[11px] text-[#BDD0E2]">
                Min Readable At {distanceFeet} Ft: {bodyMetrics.recommendedMinFontPx}px
              </p>
            </div>
            <span className={`px-3 py-1.5 rounded-full border text-xs font-extrabold ${badgeTone(bodyMetrics.rating)}`}>
              {legibilityRatingLabel(bodyMetrics.rating)}
            </span>
          </div>
        </div>

        {/* Simulated Distance Wall Stage Preview */}
        <div
          data-testid="sim-preview-stage"
          className="rounded-2xl border-2 border-[#445E77] bg-[#040D18] p-6 flex flex-col items-center justify-center min-h-[220px] overflow-hidden"
        >
          <div
            style={{
              width: `${Math.round(headlineMetrics.visualScale * 100)}%`,
              maxWidth: '100%',
              minWidth: '28%',
              aspectRatio: '16 / 9',
              background: '#0A1829',
              border: '3px solid #1054AE',
              borderRadius: 14,
              padding: '16px 20px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              gap: 10,
              boxSizing: 'border-box',
            }}
          >
            <p
              style={{
                margin: 0,
                fontSize: `${Math.max(10, Math.round((headlinePx / 1080) * 320 * headlineMetrics.visualScale))}px`,
                fontWeight: 900,
                color: '#FFFFFF',
                lineHeight: 1.12,
              }}
            >
              {headlineText || 'Live Poker Room Board'}
            </p>
            <p
              style={{
                margin: 0,
                fontSize: `${Math.max(8, Math.round((bodyPx / 1080) * 320 * headlineMetrics.visualScale))}px`,
                fontWeight: 600,
                color: '#DCE8F5',
                lineHeight: 1.3,
              }}
            >
              {bodyText || 'Waiting Players And Active Tables'}
            </p>
          </div>
          <p className="text-[11px] text-[#9FB3C8] mt-3">
            Simulated Perceived Scale For A {screenInches}&quot; 16:9 Wall TV Viewed From {distanceFeet} Feet
          </p>
        </div>
      </div>
    </SatinDialog>
  );
}
