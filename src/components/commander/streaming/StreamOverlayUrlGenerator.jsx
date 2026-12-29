/**
 * Lazy-loaded OBS / vMix Tournament Broadcast Overlay URL Generator section.
 */
import { useState } from 'react';
import { Monitor, ExternalLink, Trophy, Check, Copy } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { copyText } from '../../../lib/commander/copyText';

export default function StreamOverlayUrlGenerator({
  title,
  bgOptions,
  tournaments,
  loadingTournaments,
  overlayTournamentId,
  onChangeTournamentId,
  overlayBg,
  onChangeBg,
  overlayPosition,
  onChangePosition,
  tournamentOverlayPath,
  tournamentOverlayFullUrl,
  overlayCopied,
  onCopyUrl,
  venueId: propVenueId = null,
}) {
  const [featureTableRef, setFeatureTableRef] = useState('1');
  const [copiedObsGfx, setCopiedObsGfx] = useState(false);
  const resolvedVenueId = propVenueId || (typeof window !== 'undefined' ? getVenueId() : null);
  const safeTableId = String(featureTableRef || '1').trim() || '1';
  const venueQuery = resolvedVenueId ? `?venue_id=${encodeURIComponent(String(resolvedVenueId))}` : '';
  const commentatorBoothPath = `/commander/streaming/${encodeURIComponent(safeTableId)}/commentator${venueQuery}`;
  const resolvedOrigin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'https://commander.smarter.poker';
  const obsGfxFullUrl = `${resolvedOrigin}/commander/streaming/${encodeURIComponent(safeTableId)}/obs-gfx${venueQuery}`;

  const handleCopyObsGfxUrl = async () => {
    const ok = await copyText(obsGfxFullUrl);
    if (ok) {
      setCopiedObsGfx(true);
      setTimeout(() => setCopiedObsGfx(false), 2000);
    }
  };

  return (
    <SatinPanel as="section" depth="raised" id="broadcast-overlay" className="scroll-mt-24 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[#FFFFFF] flex items-center gap-2">
            <Monitor className="w-5 h-5 text-[#F2F7FF]" />
            {title}
          </h2>
          <p className="text-xs text-[#93A9C0] mt-0.5">
            Transparent 16:9 Tournament Lower-Third Ticker &amp; Prize Pool Bug For OBS Studio And vMix Browser Sources.
          </p>
        </div>
        <a
          href={tournamentOverlayPath}
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-[44px] px-4 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#1054AE] text-[#F2F7FF] hover:text-[#FFFFFF] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
        >
          <ExternalLink className="w-4 h-4" />
          Open Live Overlay
        </a>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
            Active / Upcoming Tournament
          </label>
          <select
            value={tournaments.some((t) => String(t.id) === String(overlayTournamentId)) ? overlayTournamentId : ''}
            onChange={(e) => onChangeTournamentId(e.target.value)}
            aria-label="Select Broadcast Tournament"
            disabled={loadingTournaments}
            className="cmd-input w-full text-sm min-h-[44px]"
          >
            <option value="">
              {loadingTournaments ? 'Loading Venue Tournaments...' : 'Auto-Detect Venue Active Event'}
            </option>
            {tournaments.map((t) => (
              <option key={t.id} value={String(t.id)}>
                {t.name} ({String(t.status || 'Scheduled').replace(/_/g, ' ')})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
            Custom Tournament ID (Optional)
          </label>
          <input
            type="text"
            value={overlayTournamentId}
            onChange={(e) => onChangeTournamentId(e.target.value)}
            placeholder="Enter Tournament ID Or Pick Above"
            aria-label="Tournament ID For Overlay"
            className="cmd-input w-full text-sm font-mono min-h-[44px]"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <span className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
            Canvas Background Mode
          </span>
          <div className="grid grid-cols-2 gap-2">
            {bgOptions.map((opt) => (
              <SatinChip
                key={opt.id}
                selected={overlayBg === opt.id}
                onClick={() => onChangeBg(opt.id)}
                className="min-h-[44px] justify-center text-xs font-semibold"
              >
                {opt.label}
              </SatinChip>
            ))}
          </div>
        </div>

        <div>
          <span className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
            Ticker Bar Position
          </span>
          <div className="grid grid-cols-2 gap-2">
            <SatinChip
              selected={overlayPosition === 'bottom'}
              onClick={() => onChangePosition('bottom')}
              className="min-h-[44px] justify-center text-xs font-semibold"
            >
              Bottom Lower-Third
            </SatinChip>
            <SatinChip
              selected={overlayPosition === 'top'}
              onClick={() => onChangePosition('top')}
              className="min-h-[44px] justify-center text-xs font-semibold"
            >
              Top Bar
            </SatinChip>
          </div>
        </div>
      </div>

      <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wide flex items-center gap-1.5">
            <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" />
            Generated Browser Source URL (1920x1080)
          </span>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={onCopyUrl}
            className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
          >
            {overlayCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {overlayCopied ? 'Copied URL' : 'Copy OBS Browser Source URL'}
          </SatinButton>
        </div>
        <p className="text-xs font-mono text-[#BDD0E2] break-all bg-[#0A1829] p-2.5 rounded-lg border border-[#2A4560]">
          {tournamentOverlayFullUrl}
        </p>
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3.5 space-y-2.5" data-testid="feature-table-booth-gfx-launcher">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-[160px] flex-1">
            <label htmlFor="stream-generator-table-ref" className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1">
              Delay-Locked Feature Table Number Or ID
            </label>
            <input
              id="stream-generator-table-ref"
              type="text"
              value={featureTableRef}
              onChange={(e) => setFeatureTableRef(e.target.value)}
              placeholder="1"
              className="cmd-input w-full text-sm font-mono min-h-[44px]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={commentatorBoothPath}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="generator-open-commentator-booth"
              className="min-h-[44px] px-3.5 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#1054AE] text-[#F2F7FF] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              Open Commentator Booth
            </a>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handleCopyObsGfxUrl}
              data-testid="generator-copy-obs-gfx-url"
              className="min-h-[44px] px-3.5 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              {copiedObsGfx ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
              {copiedObsGfx ? 'Copied 60fps OBS GFX URL' : 'Copy 60fps OBS GFX URL'}
            </SatinButton>
          </div>
        </div>
      </SatinPanel>
    </SatinPanel>
  );
}
