// Store stable keys only. A missing setting, including a new club, needs no seed write.
export const TABLET_BACKGROUNDS = Object.freeze({
  'black-diamond': 'Black Diamond',
  'royal-blue': 'Royal Blue Speed Cloth',
  emerald: 'Emerald Baize',
  burgundy: 'Burgundy Casino',
  carbon: 'Carbon Black',
  midnight: 'Midnight Spades',
  sapphire: 'Sapphire Stitch',
  'black-tie': 'Black Tie',
  walnut: 'Walnut Club',
  'silver-chip': 'Silver Chip Speed Cloth',
});

export function tabletBackground(key) {
  return typeof key === 'string' && Object.hasOwn(TABLET_BACKGROUNDS, key) ? key : 'black-diamond';
}

export function tabletRoomStyle(key, sample = false) {
  const root = (process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '') + '/images/tablet-backgrounds/';
  const url = root + tabletBackground(key) + (sample ? '-sample' : '') + '.webp';
  return { backgroundImage: 'url(' + url + ')', backgroundPosition: 'center', backgroundSize: 'cover' };
}
