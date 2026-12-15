import { useCommanderSync } from '../../../lib/commander/useCommanderSync';

export { broadcastChange } from '../../../lib/commander/useCommanderSync';

/** Passive cross-tab sync starts while the tablet's immediate fetch is loading. */
export default function TabletSyncBridge({ venueId, onRefetch, options }) {
  useCommanderSync(venueId, onRefetch, options);
  return null;
}
