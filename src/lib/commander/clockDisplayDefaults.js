// Room-independent defaults: a new account needs no preset or per-TV setup.
// Explicit saved room/tournament options are applied after these defaults.
export const DEFAULT_CLOCK_THEME = Object.freeze({
  background: '#0D192E', text: '#FFFFFF', accent: '#1054AE',
  blinds: '#FFFFFF', headerBg: 'rgba(0,0,0,0.3)',
});

export const DEFAULT_CLOCK_DISPLAY_OPTIONS = Object.freeze({
  show_prize_pool: true, show_payouts: true, show_next_round: true,
  show_icm: false, show_chip_chop: false, show_chip_colors: false,
  show_schedule_preview: false, show_seating: false,
  announcer_voice: 'gideon',
});
