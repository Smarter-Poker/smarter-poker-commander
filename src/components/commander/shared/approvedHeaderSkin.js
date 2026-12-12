// Presentation shared verbatim with Smarter.Poker World Hub (src/components/ui/approvedHeaderSkin.js).
// Asset URLs are immutable and honour NEXT_PUBLIC_COMMANDER_ASSET_PREFIX so proxied
// smarter.poker/commander/* routes and direct commander.smarter.poker routes both load cleanly.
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

const imageSet = (asset) => `image-set(url("${asset.avif}") type("image/avif"), url("${asset.webp}") type("image/webp"))`;

// Exact World Hub global header height at every responsive width.
export const approvedHeaderSurfaceHeight = 'clamp(58px, 10.2vw, 168px)';

export const approvedHeaderCss = `
.approved-global-header,
.approved-global-header__clearance {
  --approved-header-surface-height: ${approvedHeaderSurfaceHeight};
  --approved-header-safe-top: env(safe-area-inset-top, 0px);
}
.approved-global-header {
  position: sticky;
  top: 0;
  z-index: 50;
  width: 100%;
  box-sizing: border-box;
  padding-top: var(--approved-header-safe-top);
  padding-inline: env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px);
  overflow: hidden;
  background: #000000;
  line-height: 0;
  isolation: isolate;
}
.sp-header-frame {
  --sp-header-action-count: 4;
  --sp-header-surface-height: ${approvedHeaderSurfaceHeight};
  position: relative;
  display: grid;
  /* Equal side tracks keep Smarter.Poker dead center at every width. */
  grid-template-columns: minmax(calc(var(--sp-header-action-count) * 44px + 16px), 100fr) minmax(0, 78fr) minmax(calc(var(--sp-header-action-count) * 44px + 16px), 100fr);
  grid-template-rows: minmax(44px, 1fr);
  align-items: center;
  width: 100%;
  height: var(--sp-header-surface-height);
  padding: 4px 1.15%;
  box-sizing: border-box;
  overflow: hidden;
  isolation: isolate;
  --sp-header-rim: linear-gradient(180deg, #292929, #131313 18%, #090909 82%, #3b3b3a);
  border: 3px solid transparent;
  border-radius: clamp(14px, 2vw, 30px);
  background: url('${approvedHeaderAssets.leather.webp}') center / 360px 360px padding-box,
    var(--sp-header-rim) border-box;
  box-shadow: inset 0 0 0 1px #484848, inset 0 0 0 3px #131313, inset 0 0 0 4px #000;
  background-image: ${imageSet(approvedHeaderAssets.leather)},
    var(--sp-header-rim);
  color: #fff;
  line-height: 1;
}
.sp-header-frame[data-membership='vip'] { --sp-header-action-count: 5; }
.sp-header-frame::before,
.sp-header-frame::after {
  content: '';
  position: absolute;
  z-index: 2;
  grid-column: 2 / 3;
  left: 50%;
  width: 40%;
  transform: translateX(-50%);
  height: 2px;
  background: linear-gradient(90deg, transparent, #008aff 35%, #d7faff 50%, #008aff 65%, transparent);
  filter: drop-shadow(0 0 3px #008dff);
  pointer-events: none;
}
.sp-header-frame::before { top: 1px; }
.sp-header-frame::after { bottom: 1px; }
.sp-header-left,
.sp-header-actions {
  display: grid;
  align-items: center;
  height: 100%;
  min-width: 0;
}
.sp-header-left {
  grid-column: 1;
  grid-row: 1;
  grid-template-columns: minmax(44px, .68fr) minmax(44px, 1.14fr) minmax(44px, 1.2fr);
  gap: 3%;
  padding-right: 4%;
}
.sp-header-actions {
  grid-column: 3;
  grid-row: 1;
  grid-template-columns: repeat(var(--sp-header-action-count), minmax(0, 1fr));
  padding-left: 2%;
  gap: clamp(1px, .3vw, 6px);
}
.sp-header-frame .sp-header-button {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 44px;
  margin: 0;
  padding: 0;
  appearance: none;
  border: 0;
  border-radius: 8px;
  background: transparent;
  box-shadow: none;
  color: inherit;
  text-decoration: none;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
.sp-header-frame .sp-header-button:focus,
.sp-header-frame .sp-header-button:focus-visible { outline: none; box-shadow: none; }
.sp-header-frame .sp-header-button:focus-visible {
  background: radial-gradient(closest-side, rgba(54, 186, 255, .34), transparent 82%);
}
.sp-header-frame .sp-header-button:active { opacity: .76; }
.sp-header-nav-art,
.sp-header-brand-art,
.sp-header-nav-art--menu { aspect-ratio: 204 / 177; background-size: 1064.705882% 409.039548%; background-position: 7.876016% 52.285192%; }
.sp-header-nav-art--back { aspect-ratio: 398 / 223; background-size: 545.728643% 324.663677%; background-position: 31.454340% 53.892216%; }
.sp-header-nav-art--hub { aspect-ratio: 428 / 223; background-size: 507.476636% 324.663677%; background-position: 61.410550% 53.892216%; }
.sp-header-brand-art { aspect-ratio: 605 / 115; background-size: 359.008264% 629.565217%; background-position: 98.915124% 50.903120%; }
.sp-header-icon { display: block; pointer-events: none; user-select: none; background-repeat: no-repeat; }
.sp-header-nav-art { width: 100%; height: auto; background-image: url('${approvedHeaderAssets.navigation.webp}'); background-image: ${imageSet(approvedHeaderAssets.navigation)}; }
.sp-header-brand {
  position: relative;
  display: grid;
  grid-column: 2;
  grid-row: 1;
  place-items: center;
  height: 94%;
  padding: 0 10%;
  min-width: 0;
}
.sp-header-brand::before,
.sp-header-brand::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  width: clamp(4px, .65vw, 11px);
  border: 1px solid #a2a7aa;
  background: linear-gradient(90deg, #1e2326, #e6e9ea 35%, #737a7f 62%, #151a1d);
  pointer-events: none;
}
.sp-header-brand::before { left: 2%; transform: skewX(23deg); }
.sp-header-brand::after { right: 2%; transform: skewX(-23deg); }
.sp-header-brand-art { width: 100%; height: auto; background-image: url('${approvedHeaderAssets.navigation.webp}'); background-image: ${imageSet(approvedHeaderAssets.navigation)}; }
.sp-header-nav-art--menu { max-width: 160px; }
.sp-header-nav-art--back { max-width: 248px; }
.sp-header-nav-art--hub { max-width: 267px; }
.sp-header-brand-art { max-width: 700px; }
.sp-header-icon {
  width: min(100%, calc(var(--sp-header-surface-height) - 18px));
  max-width: 112px;
  aspect-ratio: 1;
  background-image: url('${approvedHeaderAssets.icons.webp}');
  background-image: ${imageSet(approvedHeaderAssets.icons)};
  background-size: 266.666667% 266.666667%;
}
.sp-header-icon--wallet { background-position: 13.125% 10%; }
.sp-header-icon--vip { background-position: 88.125% 9.6875%; }
.sp-header-icon--messages { background-position: 10.3125% 90.625%; }
.sp-header-icon--alerts { background-position: 88.125% 90%; }
.sp-header-frame .sp-header-avatar-slot {
  display: block;
  position: relative;
  width: min(90%, calc((var(--sp-header-surface-height) - 18px) * .9));
  max-width: 101px;
  height: auto;
  aspect-ratio: 1;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid #c6cbd0;
  border-radius: 50%;
  background: #050708;
  pointer-events: none;
}
.sp-header-frame .sp-header-avatar {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: 1;
  border: 0;
  border-radius: 50%;
  object-fit: cover;
  object-position: center;
  pointer-events: none;
}
.sp-header-frame .sp-header-badge {
  position: absolute;
  top: 12%;
  right: 0;
  display: grid;
  place-items: center;
  min-width: 18px;
  min-height: 18px;
  padding: 1px 4px;
  box-sizing: border-box;
  border: 1px solid #050505;
  border-radius: 999px;
  background: #d91136;
  color: #fff;
  font: 800 11px/1 system-ui, sans-serif;
}
@media (max-width: 599px) {
  .sp-header-frame {
    grid-template-columns: minmax(calc(var(--sp-header-action-count) * 24px + 6px), 100fr) minmax(0, 63fr) minmax(calc(var(--sp-header-action-count) * 24px + 6px), 100fr);
    border-radius: 14px;
    background-size: 240px 240px, auto;
  }
  .sp-header-left {
    grid-template-columns: minmax(24px, .68fr) minmax(24px, 1.14fr) minmax(24px, 1.2fr);
    padding-right: 2px;
    gap: 1px;
  }
  .sp-header-brand { padding: 0 7%; height: 72%; }
  .sp-header-brand::before { width: 3px; left: 2%; }
  .sp-header-brand::after { width: 3px; right: 2%; }
  .sp-header-actions { padding-left: 2px; gap: 1px; }
  .sp-header-frame .sp-header-button { min-width: 24px; min-height: 44px; }
  .sp-header-frame .sp-header-badge { top: 0; right: 3px; }
}
`;
