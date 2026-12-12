// Asset metadata for the approved World Hub Global Header (1:1 parity with
// Smarter.Poker World Hub). Static CSS rules live in styles/approved-global-header.css
// so zero CSS text is shipped in First-Load JS bundles.
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

export const approvedHeaderAssets = {
  icons: {
    avif: `${ASSET_PREFIX}/images/global-header/right-icons-atlas.a496f231f1.avif`,
    webp: `${ASSET_PREFIX}/images/global-header/right-icons-atlas.636628fb65.webp`,
  },
  leather: {
    avif: `${ASSET_PREFIX}/images/global-header/quilted-leather.810f7aa62d.avif`,
    webp: `${ASSET_PREFIX}/images/global-header/quilted-leather.370c7d78b5.webp`,
  },
  navigation: {
    avif: `${ASSET_PREFIX}/images/global-header/left-controls-atlas.47901110d3.avif`,
    webp: `${ASSET_PREFIX}/images/global-header/left-controls-atlas.5e029390d4.webp`,
  },
};

export const HEADER_DEFAULT_AVATAR = `${ASSET_PREFIX}/images/global-header/header-default-avatar-192.62d36efb33.png`;

// Exact World Hub global header height at every responsive width.
export const approvedHeaderSurfaceHeight = 'clamp(58px, 10.2vw, 168px)';

const imageSet = (asset) => `image-set(url("${asset.avif}") type("image/avif"), url("${asset.webp}") type("image/webp"))`;

// Inline CSS variable override ONLY when proxied / cross-origin assetPrefix is active.
export const approvedHeaderAssetVars = ASSET_PREFIX
  ? {
      '--sp-hdr-leather-webp': `url("${approvedHeaderAssets.leather.webp}")`,
      '--sp-hdr-leather-set': imageSet(approvedHeaderAssets.leather),
      '--sp-hdr-nav-webp': `url("${approvedHeaderAssets.navigation.webp}")`,
      '--sp-hdr-nav-set': imageSet(approvedHeaderAssets.navigation),
      '--sp-hdr-icons-webp': `url("${approvedHeaderAssets.icons.webp}")`,
      '--sp-hdr-icons-set': imageSet(approvedHeaderAssets.icons),
    }
  : undefined;

/** Deterministic pixel height matching clamp(58px, 10.2vw, 168px) to prevent CLS. */
export function estimateApprovedHeaderHeight(viewportWidth) {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 58;
  return Math.min(168, Math.max(58, Math.round(viewportWidth * 0.102)));
}
