/**
 * Client-only dynamic bridge for `useTournamentRealtime` (Phase-5 P5-06).
 * Keeps `@supabase/supabase-js` (~74 kB gzip) out of `/commander/td/[tournamentId]/clock`
 * First-Load JS while preserving identical realtime + poll behavior on mount.
 */
import useTournamentRealtime from '../../../hooks/useTournamentRealtime';

export default function TdTournamentRealtimeBridge({ tournamentId, onUpdate, options }) {
  useTournamentRealtime(tournamentId, onUpdate, options);
  return null;
}
