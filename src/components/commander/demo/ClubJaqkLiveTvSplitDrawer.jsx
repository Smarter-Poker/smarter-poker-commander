/**
 * ClubJaqkLiveTvSplitDrawer - Side-By-Side Live Lobby TV & Table iPad Split Preview
 *
 * Dynamically lazy-loaded via `next/dynamic(..., { ssr: false })` inside
 * `ClubJaqkDemoSandboxBar.jsx` ONLY when toggled open (`showLiveTvSplit`),
 * adding 0.00 kB to `/commander/tables` and `/commander/cashier` First-Load JS.
 *
 * Deliberately renders as a non-modal docked `<section>` panel so the floor desk
 * and tournament controls underneath stay 100% interactive side-by-side on one monitor.
 * Zero emojis, zero em/en-dashes, strict #SMARTERDESIGN Cobalt Satin palette.
 */
import { useState, useMemo } from 'react';
import { Tv, Clock, Tablet, RotateCcw, ExternalLink, X } from 'lucide-react';

export function resolveLiveTvSplitTabs(liveTournamentId = '') {
  const cleanTid = typeof liveTournamentId === 'string' ? liveTournamentId.trim() : '';
  const clockHref = cleanTid
    ? `/commander/tournaments/${encodeURIComponent(cleanTid)}/clock-display`
    : '/commander/displays/live-clock?venue_id=1996';

  return [
    {
      id: 'waitlist',
      label: '4K Waitlist TV',
      href: '/commander/displays/waitlist?venue_id=1996',
      Icon: Tv,
    },
    {
      id: 'clock',
      label: '4K Tournament Clock',
      href: clockHref,
      Icon: Clock,
    },
    {
      id: 'tablet',
      label: 'Table 1 iPad',
      href: '/commander/tablet/1',
      Icon: Tablet,
    },
  ];
}

export default function ClubJaqkLiveTvSplitDrawer({
  open = false,
  liveTournamentId = '',
  initialTab = 'waitlist',
  onClose = null,
}) {
  const [activeTabId, setActiveTabId] = useState(initialTab);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const tabs = useMemo(
    () => resolveLiveTvSplitTabs(liveTournamentId),
    [liveTournamentId],
  );

  if (!open) return null;

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const sep = activeTab.href.includes('?') ? '&' : '?';
  const iframeSrc = `${activeTab.href}${sep}_split_preview=${refreshNonce}`;

  return (
    <section
      data-testid="jaqk-live-tv-split-drawer"
      aria-label="Live Lobby TV Side-By-Side Split Preview"
      style={{ width: undefined }}
      className="fixed inset-x-2 bottom-[5.5rem] h-[56vh] sm:inset-x-auto sm:top-16 sm:right-3 sm:bottom-[4.5rem] sm:h-auto sm:w-[min(460px,44vw)] z-[184] flex flex-col rounded-2xl border border-[#445E77] bg-[#0A1829]/98 shadow-2xl backdrop-blur-md text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[#2A4560] px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-[#F2F7FF]">
            <Tv className="h-4 w-4 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
            <span>Live Lobby TV Split Preview</span>
          </div>
          <p className="mt-0.5 text-[11px] font-medium text-[#BDD0E2] truncate">
            Click Desk Controls On Left And Watch Live TV Update Here
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="jaqk-live-tv-split-refresh"
            onClick={() => setRefreshNonce((n) => n + 1)}
            aria-label="Refresh Preview"
            title="Refresh Preview"
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#445E77] bg-[#040D18] px-2.5 py-1.5 text-[11px] font-bold text-[#F2F7FF] hover:border-[#1054AE] transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Refresh Preview</span>
          </button>

          <a
            href={activeTab.href}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="jaqk-live-tv-split-open-tab"
            aria-label={`Open ${activeTab.label} In New Tab`}
            title={`Open ${activeTab.label} In New Tab`}
            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-[#445E77] bg-[#040D18] text-[#F2F7FF] hover:border-[#1054AE] transition-colors"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>

          <button
            type="button"
            data-testid="jaqk-live-tv-split-close"
            onClick={() => onClose?.()}
            aria-label="Close Live TV Split Preview"
            title="Close"
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#445E77] bg-[#040D18] px-2.5 py-1.5 text-[11px] font-bold text-[#F2F7FF] hover:border-[#F2F7FF] transition-colors"
          >
            <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Live TV Preview Screens"
        className="grid grid-cols-3 gap-1.5 border-b border-[#2A4560] bg-[#040D18]/80 px-3 py-2"
      >
        {tabs.map((tab) => {
          const SelectedIcon = tab.Icon;
          const isSelected = tab.id === activeTab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`jaqk-live-tv-tab-${tab.id}`}
              onClick={() => setActiveTabId(tab.id)}
              className={`inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-bold whitespace-nowrap transition-colors ${
                isSelected
                  ? 'border-[#1054AE] bg-[#1054AE] text-[#F2F7FF]'
                  : 'border-[#2A4560] bg-[#0A1829] text-[#BDD0E2] hover:border-[#445E77] hover:text-[#F2F7FF]'
              }`}
            >
              <SelectedIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="relative flex-1 overflow-hidden rounded-b-2xl bg-[#040D18] p-2">
        <iframe
          key={`${activeTab.id}:${refreshNonce}`}
          src={iframeSrc}
          title={activeTab.label}
          data-testid="jaqk-live-tv-split-iframe"
          className="h-full w-full rounded-xl border border-[#2A4560] bg-[#040D18]"
        />
      </div>
    </section>
  );
}
