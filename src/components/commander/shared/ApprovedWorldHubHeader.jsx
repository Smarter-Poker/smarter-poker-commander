import { useEffect, useLayoutEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { approvedHeaderAssets, approvedHeaderAssetVars, HEADER_DEFAULT_AVATAR } from './approvedHeaderSkin';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const HUB = 'https://smarter.poker';

/**
 * World Hub Global Header rendered across Club Commander staff pages and
 * sub-pages. Matches World Hub's ApprovedHeaderSurface pixel-for-pixel while
 * wiring the Menu button to Commander's layout drawer, Back to router.back(),
 * and Hub/Profile/Wallet/VIP/Messages/Notifications to Smarter.Poker World Hub.
 * Non-display public player screens/kiosks render branding only; TV displays
 * and display pages never mount this header.
 */
export default function ApprovedWorldHubHeader({
  profileAvatar,
  onOpenMenu,
  publicScreen = false,
}) {
  const router = useRouter();
  const [isVip, setIsVip] = useState(false);

  // Hydrate cached VIP entitlement synchronously before browser paint so VIP
  // users never see the 4->5 action button grid shift after first paint.
  useIsomorphicLayoutEffect(() => {
    if (publicScreen) return;
    try {
      if (localStorage.getItem('sp-profile-vip') === 'true') setIsVip(true);
    } catch { /* storage unavailable */ }
  }, [publicScreen]);

  useEffect(() => {
    if (publicScreen) return undefined;
    let alive = true;

    (async () => {
      try {
        const { supabase } = await import('../../../lib/supabase');
        if (!alive || !supabase) return;
        const { data } = await supabase.auth.getSession();
        const userId = data?.session?.user?.id;
        if (!userId || !alive) return;
        const { data: profile } = await supabase
          .from('profiles')
          .select('is_vip')
          .eq('id', userId)
          .maybeSingle();
        if (!alive || !profile) return;
        const vip = Boolean(profile.is_vip);
        setIsVip(vip);
        try { localStorage.setItem('sp-profile-vip', vip ? 'true' : 'false'); } catch { /* ignore */ }
      } catch { /* non-blocking entitlement lookup */ }
    })();

    return () => { alive = false; };
  }, [publicScreen]);

  const prefix = 'approved-global-header';
  const buttonClass = (name) => `${prefix}__button ${prefix}__${name} sp-header-button`;
  const avatarSrc = profileAvatar || HEADER_DEFAULT_AVATAR;

  if (publicScreen) {
    return (
      <header
        className="approved-global-header"
        data-artwork="approved-global-header"
        data-public-commander-header=""
        style={approvedHeaderAssetVars}
      >
        {Object.entries(approvedHeaderAssets).map(([name, asset]) => (
          <link key={name} rel="preload" as="image" href={asset.avif} type="image/avif" fetchPriority="high" />
        ))}
        <div className="sp-header-frame sp-header-frame--public" data-membership="standard">
          <div className="sp-header-brand" role="img" aria-label="Smarter.Poker">
            <span className="sp-header-brand-art" aria-hidden="true" />
          </div>
        </div>
      </header>
    );
  }

  return (
    <header
      className="approved-global-header"
      data-artwork="approved-global-header"
      style={approvedHeaderAssetVars}
    >
      {Object.entries(approvedHeaderAssets).map(([name, asset]) => (
        <link key={name} rel="preload" as="image" href={asset.avif} type="image/avif" fetchPriority="high" />
      ))}
      <div className="sp-header-frame" data-membership={isVip ? 'vip' : 'standard'}>
        <div className="sp-header-left">
          <button
            type="button"
            data-compact="true"
            className={buttonClass('menu')}
            onClick={onOpenMenu}
            aria-label="Open Menu"
          >
            <span className="sp-header-nav-art sp-header-nav-art--menu" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-compact="true"
            className={buttonClass('back')}
            onClick={() => router.back()}
            aria-label="Go Back"
          >
            <span className="sp-header-nav-art sp-header-nav-art--back" aria-hidden="true" />
          </button>
          <a
            data-compact="true"
            href={`${HUB}/hub`}
            className={buttonClass('hub')}
            aria-label="Go To The Hub"
            title="Go To The Hub"
          >
            <span className="sp-header-nav-art sp-header-nav-art--hub" aria-hidden="true" />
          </a>
        </div>

        <div className="sp-header-brand" role="img" aria-label="Smarter.Poker">
          <span className="sp-header-brand-art" aria-hidden="true" />
        </div>

        <div className="sp-header-actions">
          <a
            data-compact="true"
            href={`${HUB}/hub/profile`}
            className={buttonClass('profile')}
            aria-label="My Profile"
            title="My Profile"
          >
            <span className={`${prefix}__avatar-slot sp-header-avatar-slot`} aria-hidden="true">
              <img
                src={avatarSrc}
                alt=""
                width="64"
                height="64"
                decoding="async"
                className={`${prefix}__avatar sp-header-avatar`}
                onError={(event) => {
                  if (event.currentTarget.src !== HEADER_DEFAULT_AVATAR) {
                    event.currentTarget.src = HEADER_DEFAULT_AVATAR;
                  }
                }}
              />
            </span>
          </a>
          <a
            data-compact="true"
            href={`${HUB}/hub/diamond-store`}
            className={buttonClass('wallet')}
            aria-label="Diamond Wallet"
            title="Diamond Wallet"
          >
            <span className="sp-header-icon sp-header-icon--wallet" aria-hidden="true" />
          </a>
          {isVip && (
            <a
              data-compact="true"
              href={`${HUB}/hub/vip-membership`}
              className={`${buttonClass('vip')} ${prefix}__vip--active`}
              aria-label="VIP Membership Active"
              title="VIP Membership"
              data-vip-active="true"
            >
              <span className="sp-header-icon sp-header-icon--vip" aria-hidden="true" />
            </a>
          )}
          <a
            data-compact="true"
            href={`${HUB}/hub/messenger`}
            className={buttonClass('messenger')}
            aria-label="Messages"
            title="Messages"
          >
            <span className="sp-header-icon sp-header-icon--messages" aria-hidden="true" />
          </a>
          <a
            data-compact="true"
            href={`${HUB}/hub/notifications`}
            className={buttonClass('notifications')}
            aria-label="Notifications"
            title="Notifications"
          >
            <span className="sp-header-icon sp-header-icon--alerts" aria-hidden="true" />
          </a>
        </div>
      </div>
    </header>
  );
}
