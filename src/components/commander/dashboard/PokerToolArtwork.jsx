const assetPrefix = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

const approvedPopupArt = new Set(['cashier', 'comps', 'displays', 'displays-announcements', 'displays-combined', 'displays-filter-clock', 'displays-leaderboard', 'displays-promotions', 'displays-waitlist', 'floor', 'floor-calls', 'incidents', 'kiosk', 'leaderboard-builder', 'leagues', 'leagues-tab-freerolls', 'member-import', 'members', 'membership-plans', 'poker-room', 'schedule', 'shift-handoff', 'staff', 'streaming', 'table-assignments', 'tables', 'time-billing', 'time-clock', 'tournament-controls', 'tournament-maintenance', 'tournament-settings', 'tournaments', 'waitlist-desk']);

export default function PokerToolArtwork({ feature, className, popup = false }) {
  const folder = popup && approvedPopupArt.has(feature.art) ? 'cobalt-dashboard-tools' : 'poker-tools';
  return (
    <img
      src={assetPrefix + '/images/commander/' + folder + '/' + feature.art + '.webp'}
      alt="" aria-hidden="true" draggable={false}
      width={160} height={160} className={className}
      data-poker-tool-art={feature.href}
    />
  );
}
