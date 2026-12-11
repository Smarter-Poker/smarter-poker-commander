const assetPrefix = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

export default function PokerToolArtwork({ feature, className }) {
  return (
    <img
      src={assetPrefix + '/images/commander/poker-tools/' + feature.art + '.webp'}
      alt="" aria-hidden="true" draggable={false}
      width={160} height={160} className={className}
      data-poker-tool-art={feature.href}
    />
  );
}
