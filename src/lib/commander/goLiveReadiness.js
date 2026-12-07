/**
 * Is this room ready to run a real night?
 *
 * The hardware checkup on System Info answers "do the devices work". This
 * answers the other half: is the room set up. Each item is a fact read from
 * the database or the server's configuration, never a guess, with the screen
 * that fixes it.
 */
export function buildGoLiveReadiness(facts) {
  const f = facts || {};
  const items = [
    {
      key: 'tables', required: true, label: 'Tables Set Up',
      ok: (f.tables || 0) > 0,
      detail: (f.tables || 0) > 0 ? `${f.tables} Tables` : 'No Tables Yet',
      href: '/commander/poker-room',
    },
    {
      // Optional: a room can open a game by typing its stakes (the review room
      // ran three games with none listed), so this must not block going live.
      key: 'game_types', required: false, label: 'Games And Stakes Listed',
      ok: (f.gameTypes || 0) > 0,
      detail: (f.gameTypes || 0) > 0 ? `${f.gameTypes} Games` : 'No Games Listed Yet',
      href: '/commander/game-types',
    },
    {
      key: 'manager_pin', required: true, label: 'A Manager Or Owner Has A PIN',
      ok: (f.managersWithPin || 0) > 0,
      detail: (f.managersWithPin || 0) > 0 ? `${f.managersWithPin} With A PIN` : 'Nobody Can Approve Sensitive Actions Yet',
      href: '/commander/staff',
    },
    {
      key: 'floor_staff', required: true, label: 'Floor Staff Added',
      ok: (f.activeStaff || 0) > 1,
      detail: `${f.activeStaff || 0} Active Staff`,
      href: '/commander/staff',
    },
    {
      key: 'day_run', required: true, label: 'A Practice Day Opened And Closed',
      ok: (f.daysClosed || 0) > 0,
      detail: (f.daysClosed || 0) > 0 ? `${f.daysClosed} Days Closed` : 'Open A Day, Run A Table, Then Close Day Once Before Going Live',
      href: '/commander/close-day',
    },
    {
      key: 'displays', required: false, label: 'A TV Or Tablet Registered',
      ok: (f.displays || 0) > 0,
      detail: (f.displays || 0) > 0 ? `${f.displays} Registered` : 'None Registered',
      href: '/commander/displays',
    },
    {
      key: 'texts', required: false, label: 'Text Messages To Players',
      ok: Boolean(f.textsConfigured),
      detail: f.textsConfigured ? 'Connected' : 'Not Connected: Players Are Called By Screen And Voice Only',
      href: null,
    },
    {
      key: 'cards', required: false, label: 'Card Payments',
      ok: Boolean(f.cardsConfigured),
      detail: f.cardsConfigured ? 'Connected' : 'Not Connected: Cash Only',
      href: null,
    },
    {
      key: 'email', required: false, label: 'Email To Players And Owners',
      ok: Boolean(f.emailConfigured),
      detail: f.emailConfigured ? 'Connected' : 'Not Connected',
      href: null,
    },
    {
      key: 'push', required: false, label: 'Phone Notifications',
      ok: Boolean(f.pushConfigured),
      detail: f.pushConfigured ? 'Connected' : 'Not Connected',
      href: null,
    },
  ];
  const required = items.filter((i) => i.required);
  const blocking = required.filter((i) => !i.ok);
  return {
    ready: blocking.length === 0,
    score: Math.round((required.filter((i) => i.ok).length / required.length) * 100),
    blocking: blocking.map((i) => i.label),
    items,
  };
}
