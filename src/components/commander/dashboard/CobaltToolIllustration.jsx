import { useId } from 'react';

// Exact destinations keep related tools visually distinct, including query views.
// These illustrations are decorative; the action's visible label supplies its name.
export const COBALT_TOOL_ARTWORK = Object.freeze({
  '/commander/waitlist/desk': ['clipboard', 'queue'],
  '/commander/members': ['identity', 'player'],
  '/commander/kiosk': ['kiosk', 'player'],
  '/commander/member-import': ['transfer', 'members'],
  '/commander/membership-plans': ['shield', 'member'],
  '/commander/displays/waitlist': ['screen', 'queue'],
  '/commander/tournaments': ['trophy', 'manager'],
  '/commander/tournament-settings': ['templates', 'tournament'],
  '/commander/displays?filter=clock': ['screen', 'clock'],
  '/commander/leagues': ['medal', 'league'],
  '/commander/clock-setup': ['clock', 'stopwatch'],
  '/commander/leagues?tab=freerolls': ['tickets', 'freeroll'],
  '/commander/tournament-maintenance': ['calendar', 'tournament'],
  '/commander/tournament-controls': ['gavel', 'director'],
  '/commander/tables': ['table', 'floor'],
  '/commander/table-assignments': ['assignment', 'tables'],
  '/commander/floor': ['floorplan', 'room'],
  '/commander/open-game': ['chips', 'open'],
  '/commander/must-move': ['table', 'move'],
  '/commander/floor-calls': ['headset', 'floor'],
  '/commander/dealer-rotation': ['rotation', 'dealer'],
  '/commander/table-tablets': ['tablet', 'table'],
  '/commander/cashier': ['register', 'cashier'],
  '/commander/staff': ['identity', 'staff'],
  '/commander/time-clock': ['clock', 'attendance'],
  '/commander/poker-room': ['building', 'room'],
  '/commander/schedule': ['calendar', 'staff'],
  '/commander/shift-handoff': ['handoff', 'shift'],
  '/commander/time-billing': ['hourglass', 'billing'],
  '/commander/incidents': ['shield', 'incident'],
  '/commander/room-presets': ['controls', 'presets'],
  '/commander/displays': ['screen', 'tv'],
  '/commander/comps': ['gift', 'comp'],
  '/commander/displays/announcements': ['megaphone', 'display'],
  '/commander/displays/promotions': ['screen', 'promotion'],
  '/commander/displays/leaderboard': ['screen', 'leaderboard'],
  '/commander/leaderboard-builder': ['podium', 'builder'],
  '/commander/displays/combined': ['screen', 'combined'],
  '/commander/streaming': ['camera', 'live'],
  '/commander/notifications': ['bell', 'notification'],
  '/commander/promotions': ['tag', 'promotion'],
  '/commander/displays/dealers': ['screen', 'dealer'],
  '/commander/high-hands': ['cards', 'highhand'],
  '/commander/reports': ['folder', 'reports'],
  '/commander/reports/tournament-results': ['trophy', 'results'],
  '/commander/reports/daily-summary': ['document', 'summary'],
  '/commander/reports/revenue': ['coins', 'revenue'],
  '/commander/reports/staff-activity': ['people-chart', 'staff'],
  '/commander/reports/player-activity': ['people-chart', 'player'],
  '/commander/analytics': ['chart', 'bars'],
  '/commander/reports/analytics-daily': ['chart', 'daily'],
  '/commander/reports/table-utilization': ['chart', 'pie'],
  '/commander/reports/waitlist-metrics': ['gauge', 'waitlist'],
  '/commander/reports/tax-compliance': ['document', 'tax'],
  '/commander/activity': ['feed', 'activity'],
  '/commander/churn-prediction': ['people-chart', 'forecast'],
  '/commander/settings': ['gear', 'settings'],
  '/commander/system-info': ['server', 'system'],
  '/commander/close-day': ['moon', 'close'],
  '/commander/exports': ['transfer', 'export'],
  '/commander/downloads': ['drive', 'download'],
  '/commander/responsible-gaming': ['shield', 'care'],
  '/commander/marketplace': ['store', 'market'],
  '/commander/reputation': ['medal', 'reputation'],
});

const CATEGORY_ARTWORK = {
  waitlist: ['clipboard', 'queue'],
  tournaments: ['trophy', 'manager'],
  floor: ['table', 'floor'],
  staff: ['identity', 'staff'],
  displays: ['screen', 'tv'],
  reports: ['folder', 'reports'],
};

export function resolveCobaltToolArtwork(href, category) {
  const destination = typeof href === 'string' ? href.split('#')[0] : '';
  if (Object.hasOwn(COBALT_TOOL_ARTWORK, destination)) return COBALT_TOOL_ARTWORK[destination];
  const [pathname, query = ''] = destination.split('?');
  const params = new URLSearchParams(query);
  if (pathname === '/commander/displays' && params.get('filter') === 'clock') {
    return COBALT_TOOL_ARTWORK['/commander/displays?filter=clock'];
  }
  if (pathname === '/commander/leagues' && params.get('tab') === 'freerolls') {
    return COBALT_TOOL_ARTWORK['/commander/leagues?tab=freerolls'];
  }
  if (Object.hasOwn(COBALT_TOOL_ARTWORK, pathname)) return COBALT_TOOL_ARTWORK[pathname];
  return Object.hasOwn(CATEGORY_ARTWORK, category) ? CATEGORY_ARTWORK[category] : CATEGORY_ARTWORK.reports;
}

function Person({ p, x = 48, y = 32, scale = 1, staff = false }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path d="M-17 28C-17 15-10 10 0 10S17 15 17 28V31H-17Z" fill={p.blue} />
      <path d="M0 11C10 11 17 16 17 28V31H7C9 20 5 15 0 11Z" fill="#204998" />
      <circle cx="1" cy="0" r="10" fill="#46617f" />
      <circle cy="-2" r="10" fill={p.silver} />
      {staff && <path d="M-5 11L0 18L5 11L3 30H-3Z" fill="#deedff" />}
      <path d="M-11 20C-8 16-5 15-2 15" fill="none" stroke="#acd8ff" strokeWidth="2" strokeLinecap="round" opacity=".6" />
    </g>
  );
}

function Paper({ p, children }) {
  return (
    <g>
      <path d="M29 18H61L77 33V78C77 82 74 84 70 84H29Z" fill="#183a64" />
      <path d="M25 13H57L72 28V73C72 77 69 79 65 79H25C21 79 19 76 19 72V20C19 16 21 13 25 13Z" fill={p.silver} />
      <path d="M57 13V23C57 27 59 28 63 28H72Z" fill="#7898b9" />
      <path d="M25 17H52" stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity=".65" />
      {children}
    </g>
  );
}

function Chip({ p, x = 48, y = 49, scale = 1, silver = false }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path d="M-17 0V7C-17 18 17 18 17 7V0Z" fill={silver ? '#536f91' : '#103a83'} />
      <path d="M-17 7C-17 16 17 16 17 7" fill="none" stroke={silver ? '#b0c7dc' : '#3d80db'} strokeWidth="1.5" />
      <ellipse rx="17" ry="8" fill={silver ? p.silver : p.blue} />
      <ellipse rx="10" ry="4.7" fill={silver ? '#718eab' : '#174c9c'} />
      <path d="M-2-7H2V-4H-2ZM-2 4H2V7H-2ZM-16-1H-12V1H-16ZM12-1H16V1H12Z" fill="#dceaff" />
      <ellipse cy="-1" rx="6.5" ry="2.6" fill={silver ? '#d8e7f2' : '#6baaff'} />
    </g>
  );
}

function Screen({ p, children }) {
  return (
    <g>
      <path d="M45 59H58V76H45Z" fill="#284968" />
      <path d="M34 75H63L70 81H27Z" fill={p.silver} />
      <path d="M27 81H70V84H27Z" fill="#3b5775" />
      <rect x="16" y="19" width="70" height="48" rx="6" fill="#18365b" />
      <rect x="11" y="15" width="70" height="48" rx="6" fill={p.silver} />
      <rect x="16" y="20" width="60" height="36" rx="2" fill={p.dark} />
      <path d="M18 17H74" stroke="#f4fbff" strokeWidth="1.4" opacity=".7" />
      <rect x="40" y="59" width="12" height="1.8" rx=".9" fill="#647d98" />
      {children}
    </g>
  );
}

function Tablet({ p, children }) {
  return (
    <g>
      <rect x="30" y="15" width="44" height="68" rx="8" fill="#183a64" />
      <rect x="24" y="11" width="44" height="68" rx="7" fill={p.silver} />
      <rect x="29" y="17" width="34" height="49" rx="3" fill={p.dark} />
      <circle cx="46" cy="72" r="2.5" fill="#56738f" />
      <rect x="41" y="13" width="10" height="1.4" rx=".7" fill="#627f9e" />
      {children}
    </g>
  );
}

function Calendar({ p, children }) {
  return (
    <g>
      <path d="M26 26H81V78L76 83H26Z" fill="#183a64" />
      <rect x="18" y="21" width="57" height="57" rx="5" fill={p.silver} />
      <path d="M23 21H70C73 21 75 23 75 26V38H18V26C18 23 20 21 23 21Z" fill={p.blue} />
      <path d="M32 14V26M61 14V26" stroke="#192e4e" strokeWidth="7" strokeLinecap="round" />
      <path d="M30 14V24M59 14V24" stroke="#c8dcee" strokeWidth="3" strokeLinecap="round" />
      <path d="M24 33H68" stroke="#91c9ff" strokeWidth="1.5" opacity=".6" />
      {children}
    </g>
  );
}

function Clock({ p, compact = false }) {
  return (
    <g transform={compact ? 'translate(21 12) scale(.54)' : undefined}>
      <circle cx="51" cy="50" r="31" fill="#17345a" />
      <circle cx="47" cy="46" r="31" fill={p.blue} />
      <circle cx="47" cy="46" r="24" fill={p.dark} />
      <path d="M47 25V29M47 63V67M26 46H30M64 46H68" stroke="#9ab9d9" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M47 33V46L59 52" fill="none" stroke="#e5f3ff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="47" cy="46" r="3.5" fill="#75baff" />
      <path d="M26 28C31 21 38 18 46 18" fill="none" stroke="#a7d8ff" strokeWidth="2" strokeLinecap="round" opacity=".8" />
    </g>
  );
}

function Arrow({ p, direction = 'right', x = 48, y = 48, scale = 1 }) {
  const rotation = { right: 0, down: 90, left: 180, up: 270 }[direction];
  return (
    <g transform={`translate(${x} ${y}) rotate(${rotation}) scale(${scale})`}>
      <path d="M-17-5H3V-14L20 2L3 18V9H-17Z" fill="#173b76" transform="translate(2 3)" />
      <path d="M-17-5H3V-14L20 2L3 18V9H-17Z" fill={p.blue} />
      <path d="M-14-3H5V-9" fill="none" stroke="#a0d4ff" strokeWidth="1.8" strokeLinecap="round" />
    </g>
  );
}

function Star({ p, x = 48, y = 46, scale = 1, silver = false }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path d="M0-21L7-7L23-5L11 6L14 22L0 14L-14 22L-11 6L-23-5L-7-7Z" fill={silver ? '#577795' : '#8a5c23'} transform="translate(2 3)" />
      <path d="M0-21L7-7L23-5L11 6L14 22L0 14L-14 22L-11 6L-23-5L-7-7Z" fill={silver ? p.silver : p.gold} />
      <path d="M0-17V0L-17-4L-6-5Z" fill={silver ? '#fff' : '#fff1b3'} opacity=".55" />
    </g>
  );
}

function Trophy({ p }) {
  return (
    <g>
      <path d="M28 23H15V32C15 44 24 49 35 49V42C26 42 22 38 22 30H29ZM65 23H80V32C80 44 71 49 60 49V42C69 42 73 38 73 30H65Z" fill={p.gold} />
      <path d="M30 19H70V34C70 50 63 58 53 62V69H65V77H34V69H46V62C35 58 30 48 30 34Z" fill="#8f6026" />
      <path d="M26 16H66V31C66 47 59 55 49 59V67H61V75H30V67H42V59C31 55 26 45 26 31Z" fill={p.gold} />
      <path d="M52 19H63V32C63 44 58 51 50 55C54 44 55 31 52 19Z" fill="#ac762b" opacity=".65" />
      <path d="M31 22V33C31 40 33 44 36 47" fill="none" stroke="#fff0bc" strokeWidth="3" strokeLinecap="round" opacity=".8" />
      <path d="M28 74H65L70 80H25Z" fill={p.dark} />
      <path d="M25 80H70V85H25Z" fill="#0c1c33" />
      <rect x="38" y="77" width="17" height="4" rx="1" fill={p.gold} />
    </g>
  );
}

function Table({ p }) {
  return (
    <g>
      <path d="M26 50H34V77L27 80ZM65 50H73V77L66 80Z" fill={p.silver} />
      <path d="M32 51H37V76L34 77ZM71 51H76V76L73 77Z" fill="#385575" />
      <path d="M13 38V46C13 58 28 67 48 67S83 58 83 46V38Z" fill="#12316b" />
      <ellipse cx="48" cy="38" rx="35" ry="21" fill={p.blue} />
      <ellipse cx="48" cy="38" rx="27" ry="14.5" fill="#142b43" />
      <ellipse cx="48" cy="36" rx="24" ry="11" fill="#19384e" />
      <path d="M18 35C20 27 32 21 47 21" fill="none" stroke="#a3d5ff" strokeWidth="1.8" strokeLinecap="round" opacity=".7" />
      <path d="M37 30L47 31L44 42L34 41Z" fill="#ecf5ff" />
      <path d="M48 31L58 30L61 41L51 42Z" fill="#bed6eb" />
      <circle cx="54" cy="36" r="2" fill="#3177db" />
      <Chip p={p} x={66} y={43} scale={.38} />
    </g>
  );
}

function Bars({ p, x = 19, y = 28, scale = 1 }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path d="M0 38L5 34H64L69 39L63 43H5Z" fill="#1a3352" />
      {[[4, 19], [24, 6], [44, -8]].map(([left, top]) => (
        <g key={left}>
          <path d={`M${left} ${top}L${left + 5} ${top - 4}H${left + 17}L${left + 12} ${top}Z`} fill="#acd8ff" />
          <path d={`M${left + 12} ${top}L${left + 17} ${top - 4}V35L${left + 12} 39Z`} fill="#174287" />
          <path d={`M${left} ${top}H${left + 12}V39H${left}Z`} fill={p.blue} />
          <path d={`M${left + 2} ${top + 2}V35`} stroke="#91caff" strokeWidth="1" opacity=".5" />
        </g>
      ))}
    </g>
  );
}

function Gear({ p, x = 48, y = 46, scale = 1 }) {
  const teeth = 'M-8-32H8L11-24L18-20L26-23L34-9L28-3V5L34 11L26 25L18 22L11 26L8 34H-8L-11 26L-18 22L-26 25L-34 11L-28 5V-3L-34-9L-26-23L-18-20L-11-24Z';
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path d={teeth} fill="#173a6b" transform="translate(4 4)" />
      <path d={teeth} fill={p.blue} />
      <circle cy="1" r="17" fill="#183753" />
      <circle cy="1" r="10" fill={p.silver} />
      <circle cx="1" cy="2" r="5" fill="#2a4664" />
      <path d="M-21-13L-16-17L-8-21L-6-28H5" fill="none" stroke="#aedcff" strokeWidth="2" strokeLinecap="round" opacity=".7" />
    </g>
  );
}

function Artwork({ p, kind, variant }) {
  switch (kind) {
    case 'clipboard':
      return <g>
        <rect x="27" y="19" width="48" height="64" rx="6" fill="#14386d" />
        <rect x="20" y="14" width="48" height="64" rx="6" fill={p.blue} />
        <rect x="25" y="23" width="38" height="49" rx="3" fill={p.silver} />
        <path d="M35 12H40C40 7 49 7 49 12H54V23H35Z" fill="#354f6b" />
        <path d="M34 10H39C39 5 48 5 48 10H53V21H34Z" fill={p.silver} />
        {[34, 46, 58].map(y => <g key={y}><rect x="31" y={y} width="6" height="6" rx="1.3" fill="#387bcd" /><rect x="42" y={y + 1} width="15" height="3" rx="1.5" fill="#607f9c" /></g>)}
        <path d="M63 49L70 53L57 76L50 79L50 71Z" fill="#102747" />
        <path d="M61 46L68 50L55 73L48 76L48 68Z" fill={p.blue} /><path d="M48 68L55 73L48 76Z" fill="#e8f3ff" />
      </g>;
    case 'identity':
      return <g>
        {variant === 'staff' && <path d="M36 24V13H58V24" fill="none" stroke="#7b9fbe" strokeWidth="6" />}
        <rect x="15" y="29" width="71" height="48" rx="7" fill="#173865" />
        <rect x="10" y="24" width="71" height="48" rx="7" fill={p.silver} />
        <rect x="16" y="31" width="29" height="34" rx="4" fill="#193954" />
        <Person p={p} x={30} y={41} scale={.65} staff={variant === 'staff'} />
        <rect x="52" y="35" width="21" height="5" rx="2" fill="#2f73c9" />
        <rect x="52" y="46" width="16" height="3" rx="1.5" fill="#7894ae" />
        <rect x="52" y="54" width="21" height="3" rx="1.5" fill="#7894ae" />
        {variant === 'player' ? <Star p={p} x={68} y={68} scale={.42} silver /> : <path d="M60 64L65 69L76 57" fill="none" stroke="#3f88e1" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />}
      </g>;
    case 'kiosk':
      return <g>
        <path d="M39 54H60L63 76L75 83H22L35 76Z" fill={p.silver} />
        <path d="M54 56H61L64 76L75 83H65L54 77Z" fill="#4c7098" />
        <path d="M26 12H76L70 58H17Z" fill="#234165" />
        <path d="M21 8H71L65 54H12Z" fill={p.silver} />
        <path d="M26 14H64L59 46H20Z" fill={p.dark} />
        <Person p={p} x={42} y={25} scale={.48} />
        <path d="M27 43H52" stroke="#73b6ff" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M33 80H64" stroke="#edf7ff" strokeWidth="1.7" opacity=".7" />
      </g>;
    case 'transfer':
      return <g>
        <g transform="translate(-4 -5) scale(.9)"><Paper p={p} />{variant === 'members' ? <Person p={p} x={46} y={38} scale={.65} /> : <g><rect x="30" y="36" width="30" height="5" rx="2" fill="#6a8aa7" /><rect x="30" y="47" width="23" height="4" rx="2" fill="#8aa6bd" /><rect x="30" y="57" width="30" height="4" rx="2" fill="#8aa6bd" /></g>}</g>
        <path d="M45 71H80V82H45Z" fill="#183860" /><path d="M42 67H77V78H42Z" fill={p.silver} />
        <Arrow p={p} x={59} y={54} direction={variant === 'members' ? 'down' : 'up'} scale={.85} />
      </g>;
    case 'shield':
      return <g>
        <path d="M51 16L80 27V48C80 66 65 80 51 86C37 80 22 66 22 48V27Z" fill="#173d76" />
        <path d="M46 11L75 22V43C75 61 60 75 46 81C32 75 17 61 17 43V22Z" fill={p.blue} />
        <path d="M46 18L68 27V43C68 56 57 68 46 73C35 68 24 56 24 43V27Z" fill={p.dark} />
        <path d="M22 24L45 15" stroke="#a8d8ff" strokeWidth="2" strokeLinecap="round" opacity=".7" />
        {variant === 'member' && <path d="M31 44L41 54L61 33" fill="none" stroke="#dceeff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />}
        {variant === 'incident' && <g><rect x="42" y="30" width="8" height="22" rx="3" fill={p.silver} /><circle cx="46" cy="61" r="4.3" fill="#dceeff" /></g>}
        {variant === 'care' && <path d="M46 34C34 20 18 40 46 62C74 40 58 20 46 34Z" fill={p.silver} />}
      </g>;
    case 'screen':
      return <Screen p={p}>
        {variant === 'queue' && <g>{[28, 38, 48].map((y, i) => <g key={y}><circle cx="25" cy={y} r="2.5" fill="#9bc9fa" /><rect x="33" y={y - 2} width={32 - i * 6} height="4" rx="2" fill={i ? '#426c9c' : '#70aeff'} /></g>)}</g>}
        {variant === 'clock' && <g transform="translate(19 12) scale(.57)"><Clock p={p} /></g>}
        {variant === 'tv' && <g><path d="M20 25H72V52H20Z" fill="#1c4a7d" /><path d="M39 28L55 38L39 48Z" fill={p.silver} /><rect x="21" y="50" width="49" height="2" rx="1" fill="#468bdd" /></g>}
        {variant === 'promotion' && <g><path d="M22 29H47V44H22Z" fill={p.blue} /><path d="M25 33H42M25 38H35" stroke="#c4e3ff" strokeWidth="2" strokeLinecap="round" /><Star p={p} x={60} y={37} scale={.46} silver /></g>}
        {variant === 'leaderboard' && <g><path d="M23 43H37V53H23ZM39 31H53V53H39ZM55 38H69V53H55Z" fill={p.blue} /><Star p={p} x={46} y={28} scale={.25} /></g>}
        {variant === 'combined' && <g><rect x="22" y="25" width="27" height="24" rx="2" fill={p.blue} /><rect x="53" y="25" width="17" height="9" rx="2" fill="#8bbdf1" /><rect x="53" y="39" width="17" height="10" rx="2" fill="#316ba9" /><path d="M31 31L41 37L31 44Z" fill="#e2f1ff" /></g>}
        {variant === 'dealer' && <g><Person p={p} x={34} y={32} scale={.55} staff /><rect x="50" y="29" width="19" height="4" rx="2" fill="#83b9ee" /><rect x="50" y="38" width="15" height="3" rx="1.5" fill="#4c749b" /><rect x="50" y="46" width="19" height="3" rx="1.5" fill="#4c749b" /></g>}
      </Screen>;
    case 'trophy':
      return <g><Trophy p={p} />{variant === 'results' && <g transform="translate(44 41) scale(.5)"><Paper p={p}><path d="M31 47L41 57L60 36" fill="none" stroke="#3578be" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" /></Paper></g>}</g>;
    case 'templates':
      return <g>
        <rect x="29" y="13" width="51" height="60" rx="5" fill="#173966" /><rect x="22" y="9" width="51" height="60" rx="5" fill={p.silver} />
        <rect x="15" y="24" width="51" height="60" rx="5" fill="#173966" /><rect x="10" y="20" width="51" height="60" rx="5" fill={p.blue} />
        <rect x="17" y="27" width="37" height="11" rx="2" fill="#c2e0ff" /><rect x="17" y="44" width="16" height="26" rx="2" fill="#2356a3" /><rect x="39" y="44" width="15" height="10" rx="2" fill="#8bbcf1" /><rect x="39" y="60" width="15" height="10" rx="2" fill="#8bbcf1" />
      </g>;
    case 'medal':
      return <g>
        <path d="M24 10H40L56 48L39 55Z" fill={p.blue} /><path d="M55 10H72L54 55L38 48Z" fill="#245baf" /><path d="M59 13H66L52 46H45Z" fill="#99cbff" />
        <circle cx="50" cy="60" r="25" fill="#8e6027" /><circle cx="46" cy="56" r="25" fill={p.gold} /><circle cx="46" cy="56" r="18" fill="#bd872f" />
        <Star p={p} x={46} y={55} scale={.63} />
        {variant === 'reputation' && <g><Star p={p} x={19} y={71} scale={.29} /><Star p={p} x={77} y={62} scale={.29} /></g>}
      </g>;
    case 'clock':
      return <g>
        {variant === 'stopwatch' && <g><rect x="40" y="9" width="16" height="9" rx="2" fill="#6888aa" /><rect x="37" y="6" width="19" height="6" rx="2" fill={p.silver} /><path d="M69 17L76 24" stroke="#8eafd0" strokeWidth="6" strokeLinecap="round" /></g>}
        <Clock p={p} />
        {variant === 'attendance' && <g><rect x="59" y="57" width="24" height="28" rx="4" fill="#1c3b64" /><rect x="55" y="53" width="24" height="28" rx="4" fill={p.silver} /><path d="M60 68L65 73L74 62" fill="none" stroke="#397fd2" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" /></g>}
      </g>;
    case 'tickets':
      return <g>
        <path d="M14 29L67 15L74 39C65 42 68 53 77 51L82 68L29 82L24 65C33 62 30 51 21 53Z" fill="#1a3a62" />
        <path d="M10 24L63 10L70 34C61 37 64 48 73 46L78 63L25 77L20 60C29 57 26 46 17 48Z" fill={p.silver} />
        <path d="M22 25L58 15L70 58L34 68Z" fill={p.blue} />
        <Star p={p} x={46} y={41} scale={.61} silver />
        <path d="M23 32L25 39M31 60L33 67" stroke="#7898b8" strokeWidth="2" strokeLinecap="round" />
      </g>;
    case 'calendar':
      return <Calendar p={p}>
        {variant === 'tournament' ? <g><rect x="27" y="46" width="8" height="8" rx="1.5" fill="#91aec8" /><rect x="41" y="46" width="8" height="8" rx="1.5" fill="#91aec8" /><rect x="27" y="61" width="8" height="8" rx="1.5" fill="#91aec8" /><Star p={p} x={58} y={60} scale={.53} /></g> : <g><path d="M28 47H42M28 57H37M28 67H37" stroke="#7899b6" strokeWidth="4" strokeLinecap="round" /><g transform="translate(36 40) scale(.6)"><Clock p={p} /></g></g>}
      </Calendar>;
    case 'gavel':
      return <g>
        <path d="M22 70H69L77 79H14Z" fill={p.silver} /><path d="M14 79H77V84H14Z" fill="#3a5776" />
        <g transform="rotate(-35 47 43)"><path d="M45 32H54V74H45Z" fill="#193c74" /><rect x="41" y="29" width="10" height="43" rx="3" fill={p.blue} /><rect x="25" y="15" width="43" height="23" rx="5" fill="#23466f" /><rect x="21" y="11" width="43" height="23" rx="5" fill={p.silver} /><path d="M27 12V33M58 12V33" stroke="#6e9bc6" strokeWidth="3" /><path d="M33 15H52" stroke="#fff" strokeWidth="1.5" opacity=".65" /></g>
      </g>;
    case 'table':
      return <g><Table p={p} />{variant === 'move' && <Arrow p={p} x={58} y={68} scale={.75} />}</g>;
    case 'assignment':
      return <g>
        <g transform="translate(-3 -1) scale(.64)"><Table p={p} /></g><g transform="translate(32 37) scale(.64)"><Table p={p} /></g>
        <Arrow p={p} x={66} y={25} scale={.7} /><Arrow p={p} x={28} y={71} direction="left" scale={.7} />
      </g>;
    case 'floorplan':
      return <g>
        <path d="M10 48L46 24L86 43V68L50 87L10 67Z" fill="#15305a" />
        <path d="M10 42L46 20L86 38L50 61Z" fill={p.silver} /><path d="M10 42V62L50 82V61Z" fill="#668bad" /><path d="M50 61L86 38V58L50 82Z" fill="#325779" />
        <path d="M15 41L46 24L79 39L50 56Z" fill={p.dark} />
        <path d="M17 40V31L46 15L76 29V38L46 24Z" fill={p.blue} /><path d="M17 31L21 29L46 42V51L42 49V45Z" fill="#7ab7f1" />
        <path d="M34 32L42 28L51 32L43 37Z" fill="#a6c9e5" /><path d="M51 39L60 34L69 38L60 44Z" fill="#a6c9e5" />
        <path d="M32 43L39 39L48 43L41 48Z" fill="#558dcb" />
      </g>;
    case 'chips':
      return <g>
        {[65, 56, 47].map(y => <Chip key={y} p={p} x={34} y={y} />)}
        {[64, 55, 46, 37, 28].map(y => <Chip key={y} p={p} x={63} y={y} silver />)}
        <path d="M68 59V79M58 69H78" stroke="#12356b" strokeWidth="9" strokeLinecap="round" /><path d="M66 56V76M56 66H76" stroke="#77bbff" strokeWidth="7" strokeLinecap="round" />
      </g>;
    case 'headset':
      return <g>
        <path d="M21 51V39C21 5 76 5 76 39V54" fill="none" stroke="#183a65" strokeWidth="12" />
        <path d="M17 47V35C17 1 72 1 72 35V50" fill="none" stroke={p.silver} strokeWidth="10" />
        <path d="M23 35C23 9 66 9 66 35" fill="none" stroke="#315f9c" strokeWidth="5" />
        <rect x="13" y="36" width="17" height="28" rx="7" fill={p.blue} /><rect x="65" y="36" width="17" height="28" rx="7" fill="#173c7b" /><rect x="61" y="33" width="17" height="28" rx="7" fill={p.blue} />
        <path d="M71 60V66C71 74 63 77 52 77" fill="none" stroke="#a1bdd6" strokeWidth="4" strokeLinecap="round" /><rect x="41" y="71" width="16" height="10" rx="5" fill={p.silver} />
      </g>;
    case 'rotation':
      return <g>
        <Person p={p} x={46} y={37} scale={.9} staff />
        <path d="M20 43C18 22 39 9 57 17L58 9L75 25L54 30L56 23C40 15 26 27 26 41Z" fill={p.blue} />
        <path d="M75 49C78 70 57 85 39 77L38 85L21 69L42 64L40 71C56 78 71 65 69 51Z" fill={p.silver} />
      </g>;
    case 'tablet':
      return <Tablet p={p}><g transform="translate(24 17) scale(.46)"><Table p={p} /></g><rect x="34" y="57" width="24" height="4" rx="2" fill="#75b6f6" /></Tablet>;
    case 'register':
      return <g>
        <path d="M21 43H76L86 71V83H16V72Z" fill="#1c3b63" /><path d="M16 38H71L81 66V78H11V67Z" fill={p.silver} /><path d="M16 38H71L78 59H14Z" fill={p.blue} />
        <path d="M52 19H60V38H52Z" fill="#789bbb" /><rect x="39" y="9" width="33" height="20" rx="3" fill="#2a4d72" /><rect x="35" y="6" width="33" height="20" rx="3" fill={p.silver} /><rect x="40" y="11" width="23" height="10" rx="1.5" fill={p.dark} /><path d="M45 15H58M52 18H58" stroke="#82bdff" strokeWidth="2" strokeLinecap="round" />
        {[27, 39, 51].map(x => <g key={x}><path d={`M${x} 44H${x + 7}L${x + 8} 48H${x - 1}Z`} fill="#c7e2fb" /><path d={`M${x - 2} 51H${x + 8}L${x + 9} 55H${x - 3}Z`} fill="#c7e2fb" /></g>)}
        <rect x="19" y="65" width="54" height="7" rx="2" fill="#243e59" /><rect x="38" y="65" width="16" height="3" rx="1" fill="#9dbbd7" />
      </g>;
    case 'building':
      return <g>
        <path d="M22 25L54 13L79 27V78L49 87L22 73Z" fill="#153357" /><path d="M17 20L49 8L74 22L42 34Z" fill={p.silver} /><path d="M17 20L42 34V82L17 68Z" fill="#456e99" /><path d="M42 34L74 22V72L42 82Z" fill={p.blue} />
        {[39, 52, 65].map(y => <g key={y}><path d={`M48 ${y}L56 ${y - 3}V${y + 5}L48 ${y + 8}Z`} fill="#c7e7ff" /><path d={`M62 ${y - 5}L69 ${y - 8}V${y}L62 ${y + 3}Z`} fill="#93c4f1" /></g>)}
        <path d="M23 33L35 40V49L23 42ZM23 49L35 56V65L23 58Z" fill="#1a3653" />
      </g>;
    case 'handoff':
      return <g>
        <g transform="translate(-8 -1) scale(.7)"><Paper p={p}><path d="M30 39H57M30 50H52M30 61H57" stroke="#7895b0" strokeWidth="4" strokeLinecap="round" /></Paper></g>
        <g transform="translate(38 26) scale(.65)"><Paper p={p}><path d="M30 45L39 54L59 34" fill="none" stroke="#387bc7" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" /></Paper></g>
        <Arrow p={p} x={62} y={25} scale={.65} /><Arrow p={p} x={30} y={71} direction="left" scale={.65} />
      </g>;
    case 'hourglass':
      return <g>
        <path d="M30 19H72V29C72 40 61 45 56 49C61 53 72 58 72 69V78H30V69C30 58 41 53 46 49C41 45 30 40 30 29Z" fill="#173959" />
        <path d="M24 15H66V25C66 36 55 41 50 45C55 49 66 54 66 65V74H24V65C24 54 35 49 40 45C35 41 24 36 24 25Z" fill={p.silver} />
        <path d="M30 25H60C60 34 50 38 45 42C40 38 30 34 30 25ZM31 67C31 58 41 54 45 50C49 54 59 58 59 67Z" fill={p.blue} /><rect x="43" y="41" width="4" height="13" rx="2" fill="#68adff" />
        <rect x="19" y="9" width="52" height="9" rx="3" fill={p.blue} /><rect x="19" y="73" width="52" height="9" rx="3" fill={p.blue} /><path d="M24 11H65" stroke="#a4d5ff" strokeWidth="1.5" opacity=".8" />
      </g>;
    case 'controls':
      return <g>
        <rect x="20" y="18" width="62" height="65" rx="7" fill="#143466" /><rect x="14" y="12" width="62" height="65" rx="7" fill={p.dark} /><path d="M21 14H69" stroke="#6d91b8" strokeWidth="1.5" opacity=".7" />
        {[[29, 38], [45, 54], [61, 31]].map(([x, y]) => <g key={x}><rect x={x - 2} y="24" width="4" height="42" rx="2" fill="#09192d" /><rect x={x - 2} y={y} width="4" height={66 - y} rx="2" fill="#3273ce" /><rect x={x - 7} y={y - 4} width="14" height="11" rx="3" fill="#183b69" /><rect x={x - 7} y={y - 7} width="14" height="11" rx="3" fill={p.silver} /><path d={`M${x - 3} ${y - 3}H${x + 3}`} stroke="#7c9ab6" strokeWidth="1.5" /></g>)}
      </g>;
    case 'gift':
      return <g>
        <path d="M19 42L49 31L80 44V74L49 85L19 72Z" fill="#183c72" /><path d="M14 36L44 25L75 38L44 49Z" fill={p.silver} /><path d="M14 36L44 49V80L14 67Z" fill={p.blue} /><path d="M44 49L75 38V69L44 80Z" fill="#2861b4" />
        <path d="M8 29L43 16L81 32L45 45Z" fill={p.silver} /><path d="M8 29V40L45 56V45Z" fill="#9dbad5" /><path d="M45 45L81 32V43L45 56Z" fill="#5e81a5" />
        <path d="M32 20L41 17L78 32L70 35Z" fill={p.blue} /><path d="M34 40L44 44V80L34 76Z" fill="#b8dcff" /><path d="M21 24L30 21L66 36L57 39Z" fill="#5e9ae0" />
        <path d="M43 24C20 24 23 7 34 11C40 13 43 19 43 24ZM43 24C61 9 69 19 62 25C57 29 49 27 43 24Z" fill="none" stroke="#80b7f1" strokeWidth="5" strokeLinejoin="round" />
      </g>;
    case 'megaphone':
      return <g>
        <path d="M34 51L46 53L41 80H31Z" fill="#17396a" /><path d="M29 47L41 49L36 76H26Z" fill={p.blue} />
        <path d="M15 36L46 28L74 15V66L46 56L15 51Z" fill="#27496d" /><path d="M10 31L41 23L69 10V61L41 51L10 46Z" fill={p.silver} /><path d="M41 23L69 10V61L41 51Z" fill={p.blue} /><ellipse cx="69" cy="35" rx="7" ry="26" fill="#244b81" /><ellipse cx="69" cy="35" rx="3" ry="19" fill="#0d233e" />
        <path d="M14 35L34 30" stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity=".7" /><path d="M81 26C86 31 86 41 81 46" fill="none" stroke="#85bfff" strokeWidth="3" strokeLinecap="round" />
      </g>;
    case 'podium':
      return <g>
        <path d="M13 51H33V77H13ZM34 34H58V77H34ZM59 59H79V77H59Z" fill={p.blue} /><path d="M13 51L19 46H39L33 51ZM34 34L40 29H64L58 34ZM59 59L65 54H85L79 59Z" fill="#acd4f5" /><path d="M33 51L39 46V72L33 77ZM58 34L64 29V72L58 77ZM79 59L85 54V72L79 77Z" fill="#163c7b" />
        <Star p={p} x={47} y={16} scale={.42} />
        <path d="M65 13C56 10 50 19 55 25L35 47L42 54L62 31C72 34 79 25 74 18L68 24L63 19Z" fill={p.silver} />
      </g>;
    case 'camera':
      return <g>
        <path d="M44 60L31 81M44 60L59 81" stroke="#476c91" strokeWidth="5" strokeLinecap="round" /><path d="M42 56V81" stroke="#adcae2" strokeWidth="5" strokeLinecap="round" />
        <rect x="16" y="31" width="51" height="35" rx="6" fill="#18375f" /><rect x="11" y="26" width="51" height="35" rx="6" fill={p.blue} /><path d="M62 36L83 26V62L62 52Z" fill={p.silver} /><path d="M77 30L83 26V62L77 59Z" fill="#5e7f9d" />
        <circle cx="26" cy="18" r="12" fill="#21416c" /><circle cx="23" cy="15" r="12" fill={p.silver} /><circle cx="23" cy="15" r="5" fill="#355c86" /><circle cx="48" cy="18" r="10" fill={p.silver} /><circle cx="48" cy="18" r="4" fill="#355c86" /><rect x="19" y="35" width="26" height="3" rx="1.5" fill="#92c9ff" />
      </g>;
    case 'bell':
      return <g>
        <ellipse cx="51" cy="77" rx="11" ry="8" fill="#31567c" /><ellipse cx="47" cy="72" rx="11" ry="8" fill={p.silver} /><rect x="43" y="10" width="11" height="14" rx="5.5" fill={p.silver} />
        <path d="M51 21C34 21 27 34 27 50V61L18 71C34 82 68 82 84 71L75 61V50C75 34 68 21 51 21Z" fill="#173969" />
        <path d="M46 16C29 16 22 29 22 45V56L13 66C29 77 63 77 79 66L70 56V45C70 29 63 16 46 16Z" fill={p.blue} /><path d="M50 20C64 25 65 36 65 48V58L72 65C63 69 59 69 53 70C58 53 58 35 50 20Z" fill="#2759a8" /><path d="M30 42C30 30 35 25 41 23" fill="none" stroke="#b4dfff" strokeWidth="3" strokeLinecap="round" opacity=".75" />
      </g>;
    case 'tag':
      return <g>
        <path d="M19 30L42 13L81 50L51 83L15 47Z" fill="#18386a" /><path d="M14 25L37 8L76 45L46 78L10 42Z" fill={p.blue} /><path d="M37 8L76 45L70 51L31 13Z" fill="#83baff" /><circle cx="28" cy="28" r="6" fill="#16365c" /><path d="M27 25C20 11 9 19 13 31" fill="none" stroke="#c2d9ed" strokeWidth="3" strokeLinecap="round" /><Star p={p} x={47} y={48} scale={.59} silver />
      </g>;
    case 'cards':
      return <g>
        <path d="M14 26L45 16L61 70L30 81Z" fill="#24466b" /><path d="M10 21L41 11L57 65L26 76Z" fill={p.blue} /><path d="M42 18H77V78H42Z" fill="#355471" /><rect x="36" y="13" width="35" height="60" rx="4" fill={p.silver} />
        <path d="M53 28C51 34 40 40 43 47C45 52 50 51 52 48L49 58H59L56 48C58 51 64 52 66 47C69 40 57 34 53 28Z" fill="#235c9f" /><path d="M42 20H47V25H42ZM60 62H65V67H60Z" fill="#3975b8" />
        <Star p={p} x={74} y={71} scale={.44} />
      </g>;
    case 'folder':
      return <g>
        <path d="M13 27H34L42 20H76V76H13Z" fill="#527ca4" /><path d="M9 22H30L38 15H72V71H9Z" fill={p.silver} /><path d="M15 34H82L73 80H15Z" fill="#123367" /><path d="M9 29H76L67 75H9Z" fill={p.blue} /><path d="M14 32H69" stroke="#a3d2ff" strokeWidth="1.6" opacity=".75" />
        <path d="M25 57H33V66H25ZM38 48H46V66H38ZM51 39H59V66H51Z" fill="#cce4fb" />
      </g>;
    case 'document':
      return <Paper p={p}>
        <rect x="29" y="33" width="28" height="5" rx="2" fill="#387dc8" /><path d="M29 46H61M29 55H54M29 64H46" stroke="#7895b0" strokeWidth="4" strokeLinecap="round" />
        {variant === 'tax' && <g><path d="M57 55L69 51L81 55V64C81 73 75 78 69 81C63 78 57 73 57 64Z" fill={p.blue} /><path d="M62 64L67 69L76 60" fill="none" stroke="#d9eeff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></g>}
        {variant === 'summary' && <path d="M56 67L63 74L76 59" fill="none" stroke="#3579cc" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />}
      </Paper>;
    case 'coins':
      return <g>
        <g transform="translate(-6 -4) scale(.82)"><Paper p={p}><path d="M30 44L40 49L50 34L61 29" fill="none" stroke="#427ebb" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /><path d="M53 29H61V37" fill="none" stroke="#427ebb" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /></Paper></g>
        {[70, 61, 52].map(y => <Chip key={y} p={p} x={65} y={y} silver />)}<Chip p={p} x={39} y={73} scale={.8} />
      </g>;
    case 'people-chart':
      return <g>
        <g transform="translate(-8 -4) scale(.85)"><Person p={p} x={46} y={31} scale={1.25} staff={variant === 'staff'} /></g>
        <rect x="43" y="41" width="42" height="39" rx="4" fill="#17375f" /><rect x="39" y="37" width="42" height="39" rx="4" fill={p.silver} />
        {variant === 'staff' ? <g><path d="M47 65H52V58H47ZM57 65H62V49H57ZM67 65H72V44H67Z" fill={p.blue} /></g> : <path d={variant === 'forecast' ? 'M46 48L54 51L61 60L73 65M66 65H73V58' : 'M46 59H52L57 46L63 66L68 55H74'} fill="none" stroke="#3578bf" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />}
      </g>;
    case 'chart':
      if (variant === 'bars') return <Bars p={p} x={13} y={34} />;
      if (variant === 'pie') return <g>
        <path d="M46 29V53L71 67C60 86 24 80 15 59C8 41 20 23 46 24Z" fill="#163b73" /><path d="M43 20V48L68 62C57 81 21 75 12 54C5 36 17 18 43 20Z" fill={p.blue} /><path d="M52 18V44L77 57C89 37 78 20 52 18Z" fill={p.silver} /><path d="M52 44V51L77 64V57Z" fill="#7599bd" /><path d="M18 36C23 27 30 24 37 24" fill="none" stroke="#a6d7ff" strokeWidth="2" strokeLinecap="round" opacity=".7" />
      </g>;
      return <g>
        <Screen p={p}><path d="M23 49H70M23 39H70M23 29H70" stroke="#284c70" strokeWidth="1" /><path d="M23 48L34 42L43 45L55 31L68 26V52H23Z" fill="#265ca2" opacity=".55" /><path d="M23 48L34 42L43 45L55 31L68 26" fill="none" stroke="#8dc6ff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /><circle cx="68" cy="26" r="3" fill="#e2f4ff" /></Screen>
      </g>;
    case 'gauge':
      return <g>
        <path d="M17 76V53C17 7 87 7 87 53V76Z" fill="#17355c" /><path d="M11 71V48C11 2 81 2 81 48V71Z" fill={p.silver} /><path d="M17 66V48C17 11 75 11 75 48V66Z" fill={p.dark} />
        <path d="M25 51C25 20 67 20 67 51" fill="none" stroke="#2f64a6" strokeWidth="6" strokeLinecap="round" /><path d="M25 51C25 35 37 28 47 28" fill="none" stroke="#75b6ff" strokeWidth="6" strokeLinecap="round" /><path d="M47 52L63 32" stroke="#e1f1ff" strokeWidth="4" strokeLinecap="round" /><circle cx="47" cy="52" r="5" fill={p.blue} />
        <rect x="35" y="63" width="24" height="5" rx="2" fill="#74a8dd" />
      </g>;
    case 'feed':
      return <g>
        {[0, 1, 2].map(i => <g key={i} transform={`translate(0 ${i * 23})`}><rect x="18" y="17" width="64" height="20" rx="5" fill="#183961" /><rect x="13" y="13" width="64" height="20" rx="5" fill={i === 0 ? p.blue : p.silver} /><circle cx="25" cy="23" r="4" fill={i === 0 ? '#d7edff' : '#3975b8'} /><rect x="37" y="19" width="29" height="3" rx="1.5" fill={i === 0 ? '#c7e3ff' : '#567b9e'} /><rect x="37" y="25" width="19" height="2.5" rx="1" fill={i === 0 ? '#91bff0' : '#8aa6bd'} /></g>)}
      </g>;
    case 'gear':
      return <Gear p={p} />;
    case 'server':
      return <g>
        {[0, 1, 2].map(i => <g key={i} transform={`translate(0 ${i * 22})`}><path d="M17 22L25 14H80V34L72 41H17Z" fill="#163559" /><path d="M12 17L20 9H75L67 17Z" fill="#b8d0e5" /><rect x="12" y="17" width="55" height="18" rx="3" fill={p.silver} /><path d="M67 17L75 9V27L67 35Z" fill="#547b9e" /><circle cx="23" cy="26" r="3" fill="#3d8ae1" /><path d="M38 23H58M38 28H58" stroke="#6c8ca9" strokeWidth="2" strokeLinecap="round" /></g>)}
      </g>;
    case 'moon':
      return <g>
        <g transform="translate(37 39) scale(.64)"><Calendar p={p}><path d="M29 54L39 64L61 43" fill="none" stroke="#3578c4" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" /></Calendar></g>
        <path d="M59 14C32 13 17 31 19 51C22 75 47 85 65 72C47 70 36 58 38 42C39 31 46 20 59 14Z" fill="#204778" /><path d="M54 9C27 8 12 26 14 46C17 70 42 80 60 67C42 65 31 53 33 37C34 26 41 15 54 9Z" fill={p.blue} /><path d="M26 24C18 35 18 45 23 53" fill="none" stroke="#a5d7ff" strokeWidth="2.5" strokeLinecap="round" opacity=".75" />
      </g>;
    case 'drive':
      return <g>
        <path d="M22 46H74L86 70V83H11V70Z" fill="#17365e" /><path d="M17 41H69L81 65H6Z" fill={p.silver} /><rect x="6" y="65" width="75" height="13" rx="3" fill="#7494b2" /><rect x="13" y="68" width="30" height="5" rx="2" fill="#1b3855" /><circle cx="71" cy="71" r="2.5" fill="#92d5ff" /><Arrow p={p} direction="down" x={45} y={30} scale={1.1} />
      </g>;
    case 'store':
      return <g>
        <path d="M20 35H80V81H20Z" fill="#163962" /><path d="M14 30H74V76H14Z" fill={p.silver} /><path d="M22 47H43V76H22Z" fill={p.dark} /><path d="M49 47H66V65H49Z" fill="#3064a0" /><path d="M56 48V64M50 56H65" stroke="#b4d4ee" strokeWidth="2" /><circle cx="37" cy="61" r="1.8" fill="#a0c7eb" />
        <path d="M18 13H69L81 35H7Z" fill={p.blue} /><path d="M7 35H81V40C81 49 68 49 68 40C68 49 56 49 56 40C56 49 44 49 44 40C44 49 31 49 31 40C31 49 19 49 19 40C19 49 7 49 7 40Z" fill="#4c91e4" /><path d="M30 13H40L38 35H24ZM50 13H60L67 35H53Z" fill="#c0dbf3" /><path d="M21 16H66" stroke="#add9ff" strokeWidth="1.5" opacity=".7" />
      </g>;
    default:
      return <Bars p={p} />;
  }
}

const tournamentIcons = {
  '/commander/tournaments': 'store-rewards',
  '/commander/tournament-settings': 'training-tournament-prep',
  '/commander/displays?filter=clock': 'training-scenario-demo',
  '/commander/leagues': 'series',
  '/commander/leagues?tab=freerolls': 'poker_mtt',
  '/commander/tournament-maintenance': 'tournament-calendar',
  '/commander/tournament-controls': 'commander-td-control',
  '/commander/clock-setup': 'training-goals',
};

export default function CobaltToolIllustration({ href, category, size = 64, className }) {
  const id = `cobalt-tool-${useId().replace(/:/g, '')}`;
  const [kind, variant] = resolveCobaltToolArtwork(href, category);
  const icon = tournamentIcons[href];
  if (category === 'tournaments' && icon) {
    const src = (process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '') + '/images/smarterdesign/headers/' + icon + '-seal.webp';
    return <img src={src} alt="" aria-hidden="true" data-cobalt-tool-illustration={icon} width={size} height={size} className={className} />;
  }
  const paint = name => `url(#${id}-${name})`;
  const p = { blue: paint('blue'), silver: paint('silver'), dark: paint('dark'), gold: paint('gold') };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 96 96"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
      data-cobalt-tool-illustration={`${kind}-${variant}`}
    >
      <defs>
        <linearGradient id={`${id}-blue`} x1="0" y1="0" x2=".8" y2="1">
          <stop stopColor="#93cdff" /><stop offset=".24" stopColor="#5099f3" /><stop offset=".66" stopColor="#2c6bcb" /><stop offset="1" stopColor="#184893" />
        </linearGradient>
        <linearGradient id={`${id}-silver`} x1="0" y1="0" x2=".75" y2="1">
          <stop stopColor="#f0f8ff" /><stop offset=".35" stopColor="#d0e3f3" /><stop offset=".72" stopColor="#a4bfd6" /><stop offset="1" stopColor="#6e93b5" />
        </linearGradient>
        <linearGradient id={`${id}-dark`} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#2b4a68" /><stop offset=".5" stopColor="#172f4c" /><stop offset="1" stopColor="#0b1c33" />
        </linearGradient>
        <linearGradient id={`${id}-gold`} x1="0" y1="0" x2=".8" y2="1">
          <stop stopColor="#fff1b4" /><stop offset=".3" stopColor="#e8c976" /><stop offset=".7" stopColor="#cca24a" /><stop offset="1" stopColor="#9e702d" />
        </linearGradient>
        <radialGradient id={`${id}-shadow`}>
          <stop stopColor="#020812" stopOpacity=".65" /><stop offset="1" stopColor="#020812" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="49" cy="84" rx="39" ry="8" fill={paint('shadow')} />
      <Artwork p={p} kind={kind} variant={variant} />
    </svg>
  );
}
