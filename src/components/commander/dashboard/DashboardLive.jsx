// Both dashboard enhancements render together. Share their deferred entry so
// adding desk artwork does not grow the chunk registry fetched by every page.
export { default as DashboardPulseBar } from './DashboardPulseBar';
export { default as VenueDeskArtwork } from './VenueDeskArtwork';
export { computeHardStopCountdown } from '../../../lib/commander/hardStopCountdown';
