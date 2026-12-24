/**
 * Clock Tiles Overlay link builder (Tournament Clock Builder, Phase 5, 2026-12-13).
 * Builds the /commander/displays/stream-overlay?mode=clock URL a room pastes into
 * an OBS or vMix 1920 x 1080 browser source: tournament, a clock preset or a
 * chosen set of tiles, placement and background.
 */
import { useEffect, useMemo, useState } from 'react';
import { Copy, ExternalLink, LayoutTemplate } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { buildClockOverlayPath, OVERLAY_POSITIONS, OVERLAY_CORNERS, OVERLAY_TILE_CHOICES } from '../../../lib/commander/clockPublicView';

const CORNER_LABELS = { top_right: 'Top Right', top_left: 'Top Left', bottom_right: 'Bottom Right', bottom_left: 'Bottom Left' };
const STREAM_DELAY_CHOICES = [
  { sec: 0, label: 'Live (0s)' },
  { sec: 300, label: '5 Min' },
  { sec: 900, label: '15 Min' },
  { sec: 1800, label: '30 Min' },
];

export default function ClockOverlayLinkPanel({ tournaments = [], tournamentId = '', onChangeTournament, origin = '', onNotify }) {
  const [presets, setPresets] = useState([]);
  const [source, setSource] = useState('preset');
  const [presetId, setPresetId] = useState('');
  const [tiles, setTiles] = useState(['next_blinds', 'players_remaining', 'average_stack', 'prize_pool']);
  const [position, setPosition] = useState('lower_third');
  const [corner, setCorner] = useState('top_right');
  const [bg, setBg] = useState('transparent');
  const [delaySec, setDelaySec] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    commanderFetchJSON('/api/commander/clock-presets', { signal: controller.signal })
      .then(json => {
        if (!json?.success) return;
        const list = Array.isArray(json.data) ? json.data : asArray(apiData(json).presets);
        setPresets(list.filter(p => p && typeof p.id === 'string').map(p => ({ id: p.id, name: p.name || 'Preset' })));
      })
      .catch(err => { if (err?.name !== 'AbortError') console.warn('[clock overlay] presets unavailable:', err?.message || err); });
    return () => controller.abort();
  }, []);

  const path = useMemo(() => buildClockOverlayPath({
    tournamentId, position, corner, bg, delaySec,
    presetId: source === 'preset' ? presetId : '',
    tiles: source === 'tiles' ? tiles : [],
  }), [tournamentId, position, corner, bg, delaySec, source, presetId, tiles]);
  const fullUrl = `${origin || 'https://commander.smarter.poker'}${path}`;

  const toggleTile = id => setTiles(list => (list.includes(id) ? list.filter(t => t !== id) : [...list, id].slice(0, 8)));
  const copy = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) { onNotify?.({ type: 'error', text: 'Clipboard Unavailable In This Browser' }); return; }
    navigator.clipboard.writeText(fullUrl)
      .then(() => onNotify?.({ type: 'success', text: 'Clock Overlay URL Copied' }))
      .catch(() => onNotify?.({ type: 'error', text: 'Could Not Copy URL To Clipboard' }));
  };

  return (
    <SatinPanel as="section" depth="raised" id="clock-overlay" data-testid="clock-overlay-link-panel" className="scroll-mt-24 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-[#FFFFFF] flex items-center gap-2">
          <LayoutTemplate className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          Clock Tiles Overlay
        </h2>
        <a
          href={path}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="open-clock-overlay"
          className="cmd-satin-btn min-h-[44px] px-4 rounded-lg text-[#F2F7FF] text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <ExternalLink className="w-4 h-4" aria-hidden="true" />
          Open Overlay
        </a>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="block text-xs font-semibold text-[#BDD0E2]">
          Tournament
          <select
            value={tournaments.some(t => String(t.id) === String(tournamentId)) ? tournamentId : ''}
            onChange={e => onChangeTournament?.(e.target.value)}
            aria-label="Clock Overlay Tournament"
            className="cmd-input w-full text-sm min-h-[44px] mt-1.5"
          >
            <option value="">Live Event In This Room</option>
            {tournaments.map(t => <option key={t.id} value={String(t.id)}>{t.name}</option>)}
          </select>
        </label>
        <div className="text-xs font-semibold text-[#BDD0E2]">
          Tiles From
          <div className="flex flex-wrap gap-2 mt-1.5" role="group" aria-label="Tiles From">
            <SatinChip selected={source === 'preset'} onClick={() => setSource('preset')} className="min-h-[44px] px-4 text-xs font-bold">Clock Preset</SatinChip>
            <SatinChip selected={source === 'tiles'} onClick={() => setSource('tiles')} className="min-h-[44px] px-4 text-xs font-bold">Choose Tiles</SatinChip>
          </div>
        </div>
      </div>

      {source === 'preset' ? (
        <label className="block text-xs font-semibold text-[#BDD0E2]">
          Clock Preset
          <select value={presetId} onChange={e => setPresetId(e.target.value)} aria-label="Clock Overlay Preset" className="cmd-input w-full text-sm min-h-[44px] mt-1.5">
            <option value="">The Event Clock Preset</option>
            {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      ) : (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Overlay Tiles" data-testid="clock-overlay-tiles">
          {OVERLAY_TILE_CHOICES.map(t => (
            <SatinChip key={t.id} selected={tiles.includes(t.id)} onClick={() => toggleTile(t.id)} className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold">
              {t.label}
            </SatinChip>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="text-xs font-semibold text-[#BDD0E2]">
          Placement
          <div className="flex flex-wrap gap-2 mt-1.5" role="group" aria-label="Overlay Placement">
            {OVERLAY_POSITIONS.map(p => (
              <SatinChip key={p.id} selected={position === p.id} onClick={() => setPosition(p.id)} className="min-h-[44px] px-4 text-xs font-bold">{p.label}</SatinChip>
            ))}
          </div>
          {position === 'corner' && (
            <div className="flex flex-wrap gap-2 mt-2" role="group" aria-label="Overlay Corner">
              {OVERLAY_CORNERS.map(c => (
                <SatinChip key={c} selected={corner === c} onClick={() => setCorner(c)} className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold">{CORNER_LABELS[c]}</SatinChip>
              ))}
            </div>
          )}
        </div>
        <div className="text-xs font-semibold text-[#BDD0E2]">
          Background
          <div className="flex flex-wrap gap-2 mt-1.5" role="group" aria-label="Overlay Background">
            <SatinChip selected={bg === 'transparent'} onClick={() => setBg('transparent')} className="min-h-[44px] px-4 text-xs font-bold">Transparent</SatinChip>
            <SatinChip selected={bg === 'chroma'} onClick={() => setBg('chroma')} className="min-h-[44px] px-4 text-xs font-bold">Chroma Blue</SatinChip>
          </div>
        </div>
      </div>

      <div className="text-xs font-semibold text-[#BDD0E2]">
        Stream Delay
        <div className="flex flex-wrap gap-2 mt-1.5" role="group" aria-label="Stream Delay" data-testid="clock-overlay-delay">
          {STREAM_DELAY_CHOICES.map(choice => (
            <SatinChip
              key={choice.sec}
              selected={delaySec === choice.sec}
              onClick={() => setDelaySec(choice.sec)}
              className="min-h-[44px] px-4 text-xs font-bold"
            >
              {choice.label}
            </SatinChip>
          ))}
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <input readOnly value={fullUrl} aria-label="Clock Overlay URL" data-testid="clock-overlay-url" className="cmd-input flex-1 min-w-0 text-xs font-mono min-h-[44px]" />
        <SatinButton variant="primary" onClick={copy} data-testid="copy-clock-overlay-url" className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center justify-center gap-1.5">
          <Copy className="w-4 h-4" aria-hidden="true" />
          Copy Overlay URL
        </SatinButton>
      </div>
    </SatinPanel>
  );
}
