const AVATARS = ['cowboy', 'fox', 'viking', 'ninja', 'business', 'geisha', 'pirate', 'teacher', 'lion', 'wizard'];
const ROOT = (process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '') + '/images/table-avatars/';
const HUB = process.env.NEXT_PUBLIC_HUB_URL || 'https://smarter.poker';

// The bundled artwork stays underneath the profile until it has loaded.
// Keying the photo by URL prevents showing the prior occupant on a seat change.
export default function SeatPortrait({ player, seat }) {
  const raw = player?.avatar_url;
  const profile = typeof raw === 'string' && (/^https:\/\//i.test(raw) ? raw : /^\/avatars\//.test(raw) ? HUB + raw : null);
  const art = seat ? AVATARS[(seat - 1) % AVATARS.length] : 'space_commander';
  return (
    <span className="tt-portrait" aria-hidden="true">
      <img className="tt-art" src={ROOT + art + '.webp'} alt="" draggable={false} />
      {profile && <img key={profile} className="tt-photo" src={profile} alt="" referrerPolicy="no-referrer"
        draggable={false} onError={e => { e.currentTarget.hidden = true; }} />}
      <span className="tt-number">{seat || 'D'}</span>
    </span>
  );
}
