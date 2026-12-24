import { useEffect, useLayoutEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { ArrowLeft, Bell, Building2, ChevronDown, Crown, Ellipsis, Menu, MessageCircle } from 'lucide-react';
import styles from './CommanderHeader.module.css';
import { approvedHeaderAssets, approvedHeaderAssetVars, HEADER_DEFAULT_AVATAR } from './approvedHeaderSkin';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const HUB = 'https://smarter.poker';
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

/**
 * Commander staff navigation uses its independent Cobalt header. Existing
 * account destinations and the Commander layout drawer remain wired.
 * Non-display public player screens/kiosks render branding only; TV displays
 * and display pages never mount this header.
 */
export default function ApprovedWorldHubHeader({
  profileAvatar,
  onOpenMenu,
  publicScreen = false,
  dashboardVenueName,
  dashboardHelp,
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

  const dashboard = router.pathname === '/commander/dashboard';
  const popup = dashboard && ['waitlist','tournaments','floor','staff','displays','reports'].includes(router.query.card);
  const landing = dashboard && !popup;
  return (
    <header className={`approved-global-header ${styles.header}`} data-artwork="approved-global-header" data-cobalt-global-header="" data-commander-header={landing ? 'landing' : popup ? 'popup' : 'subpage'} style={landing ? { '--commander-masthead-chrome': `url("${ASSET_PREFIX}/images/commander/cobalt-edge/masthead-chrome-approved.webp")` } : undefined}>
      <div className={styles.frame}>
        <button type="button" className={styles.icon} onClick={onOpenMenu} aria-label="Open Menu"><Menu aria-hidden="true" size={24} /></button>
        {landing ? <a className={styles.hub} href={`${HUB}/hub`} aria-label="Smarter.Poker" title="Go To The Hub"><span>Smarter.Poker</span></a> : !popup && <button type="button" className={styles.icon} onClick={() => router.back()} aria-label="Go Back"><ArrowLeft aria-hidden="true" size={22} /></button>}
        <a href="/commander/dashboard" className={styles.brand} aria-label="Club Commander Dashboard">Club Commander</a>
        {dashboard && dashboardVenueName && <div className={styles.venueGroup} data-cobalt-page-header=""><h1><button className={styles.venue} type="button" aria-label={`Change Club: ${dashboardVenueName}`} onClick={onOpenMenu}><Building2 size={19} aria-hidden="true" /><span>{dashboardVenueName}</span><ChevronDown size={18} aria-hidden="true" /></button></h1><a className={styles.icon} href={`${HUB}/hub/notifications`} aria-label="Notifications"><Bell size={21} aria-hidden="true" /></a>{dashboardHelp && <span className={styles.help} data-dashboard-help="">{dashboardHelp}</span>}</div>}
        {!landing && <details className={styles.extras}><summary aria-label="Account Tools"><Ellipsis size={18} aria-hidden="true" /></summary><div>{isVip && <a href={`${HUB}/hub/vip-membership`} aria-label="VIP Membership Active"><Crown size={18} />VIP Membership</a>}<a href={`${HUB}/hub/messenger`} aria-label="Messages"><MessageCircle size={18} />Messages</a></div></details>}
        {!dashboard && <a className={styles.icon} href={`${HUB}/hub/notifications`} aria-label="Notifications"><Bell size={21} aria-hidden="true" /></a>}
        <a className={styles.profile} href={`${HUB}/hub/profile`} aria-label="My Profile"><img src={avatarSrc} alt="" width="36" height="36" onError={event => { if (event.currentTarget.getAttribute('src') !== HEADER_DEFAULT_AVATAR) event.currentTarget.src = HEADER_DEFAULT_AVATAR; }} /></a>
      </div>
    </header>
  );
}
