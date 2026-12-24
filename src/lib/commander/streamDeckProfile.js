/**
 * Stream Deck / Bitfocus Companion Profile Builder
 *
 * Builds a clean, JSON-serializable profile with 8 pre-wired HTTP POST buttons
 * targeting the tournament's Stream Deck webhook endpoint.
 */

const STREAM_DECK_BUTTON_SPECS = Object.freeze([
  {
    id: 'pause_clock',
    label: 'Pause Clock',
    shortLabel: 'PAUSE',
    color: '#DC2626',
    body: { action: 'pause' },
  },
  {
    id: 'resume_clock',
    label: 'Resume Clock',
    shortLabel: 'RESUME',
    color: '#1054AE',
    body: { action: 'resume' },
  },
  {
    id: 'add_one_minute',
    label: '+1 Minute',
    shortLabel: '+1 MIN',
    color: '#2563EB',
    body: { action: 'add_time', seconds: 60 },
  },
  {
    id: 'subtract_one_minute',
    label: '-1 Minute',
    shortLabel: '-1 MIN',
    color: '#1D4ED8',
    body: { action: 'subtract_time', seconds: 60 },
  },
  {
    id: 'next_level',
    label: 'Next Level',
    shortLabel: 'NEXT LVL',
    color: '#1054AE',
    body: { action: 'next_level' },
  },
  {
    id: 'hand_for_hand',
    label: 'Hand-For-Hand',
    shortLabel: 'H4H',
    color: '#1054AE',
    body: { action: 'hand_for_hand' },
  },
  {
    id: 'final_hands',
    label: 'Final Hands',
    shortLabel: 'FINAL 3-7',
    color: '#EA580C',
    body: { action: 'start_final_hands', draw_random: true },
  },
  {
    id: 'soundcheck',
    label: 'Soundcheck',
    shortLabel: 'PA TEST',
    color: '#0891B2',
    body: {
      action: 'announce_clip',
      clip_key: 'soundcheck',
      message: 'Tournament PA Soundcheck',
    },
  },
]);

export function buildStreamDeckProfile({
  baseUrl = 'https://commander.smarter.poker',
  tournamentId = '',
  tournamentName = 'Tournament Clock',
  token = '',
} = {}) {
  const cleanBaseUrl = String(baseUrl || 'https://commander.smarter.poker')
    .trim()
    .replace(/\/+$/, '');
  const cleanTournamentId = String(tournamentId || '').trim();
  const cleanTournamentName = String(tournamentName || 'Tournament Clock')
    .trim()
    .slice(0, 120);
  const cleanToken = String(token || '').trim();

  const endpoint = `${cleanBaseUrl}/api/commander/tournaments/${encodeURIComponent(cleanTournamentId)}/stream-deck`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cleanToken}`,
  };

  const buttons = STREAM_DECK_BUTTON_SPECS.map((spec, index) => ({
    slot: index + 1,
    row: Math.floor(index / 4),
    column: index % 4,
    id: spec.id,
    label: spec.label,
    shortLabel: spec.shortLabel,
    color: spec.color,
    method: 'POST',
    url: endpoint,
    headers: { ...headers },
    body: { ...spec.body },
  }));

  return {
    schemaVersion: 1,
    format: 'commander-companion-profile',
    generatedAt: new Date().toISOString(),
    tournamentId: cleanTournamentId,
    tournamentName: cleanTournamentName,
    endpoint,
    buttonCount: buttons.length,
    buttons,
  };
}
