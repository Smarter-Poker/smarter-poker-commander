import Link from 'next/link';
import { useRouter } from 'next/router';
import { ArrowLeft, Bell, ClipboardList, Crown, Globe2, LayoutGrid, Menu, MessageCircle, MoreHorizontal, Table2, Wallet } from 'lucide-react';
import styles from './CobaltDashboardHeader.module.css';

const HUB = 'https://smarter.poker';
const DEFAULT_AVATAR = `${HUB}/default-avatar.png`;
const ACCOUNT_LINKS = [
  { label: 'Go To The Hub', href: '/hub', Icon: Globe2 },
  { label: 'Diamond Wallet', href: '/hub/diamond-store', Icon: Wallet },
  { label: 'VIP', href: '/hub/vip-membership', Icon: Crown },
  { label: 'Messages', href: '/hub/messenger', Icon: MessageCircle },
  { label: 'Notifications', href: '/hub/notifications', Icon: Bell },
];

/** Presentation only. Shared CommanderLayout owns staff access, the menu,
 * portrait, session expiry and sign-out. The page supplies permitted card IDs. */
export default function CobaltDashboardHeader({
  profileAvatar, onOpenMenu, onOpenTools, availableCardIds = [], showDashboardNav = false, publicScreen = false,
}) {
  const router = useRouter();
  const canOpenWaitlist = availableCardIds.includes('waitlist');
  const canOpenFloor = availableCardIds.includes('floor');
  const canOpenReports = availableCardIds.includes('reports');
  const bottomColumns = 2 + Number(canOpenWaitlist) + Number(canOpenFloor);
  const openFromLink = (cardId) => (event) => {
    if (!onOpenTools) return;
    event.preventDefault();
    onOpenTools(cardId);
  };

  const brand = (
    <>
      <span>Smarter<span className={styles.blue}>.Poker</span></span>
      <span className={styles.product}>Club Commander</span>
    </>
  );

  if (publicScreen) return (
    <header className={`${styles.header} approved-global-header`} data-cobalt-global-header="" data-public-commander-header="">
      <div className={styles.inner}><span className={styles.brand}>{brand}</span></div>
    </header>
  );

  return (
    <>
      <header className={`${styles.header} approved-global-header`} data-cobalt-dashboard-header={showDashboardNav ? '' : undefined} data-cobalt-global-header="">
        <div className={styles.inner}>
          <button type="button" className={styles.iconButton} onClick={onOpenMenu} aria-label="Open Menu"><Menu size={21} aria-hidden="true" /></button>
          <Link href="/commander/dashboard" shallow scroll={false} className={styles.brand} aria-label="Smarter.Poker Club Commander Dashboard">
            {brand}
          </Link>
          {showDashboardNav && <nav className={styles.navigation} aria-label="Commander Navigation">
            <Link href="/commander/dashboard" shallow scroll={false} className={styles.navLink} aria-current="page"><LayoutGrid size={16} aria-hidden="true" />Dashboard</Link>
            <button type="button" className={styles.navLink} onClick={onOpenMenu}>Room Tools</button>
            {canOpenReports && <Link href="/commander/dashboard?card=reports" onNavigate={openFromLink('reports')} shallow scroll={false} className={styles.navLink}>Reports</Link>}
          </nav>}
          <div className={styles.utilities}>
            <button type="button" className={`${styles.iconButton} ${styles.desktopUtility}`} onClick={() => router.back()} aria-label="Go Back"><ArrowLeft size={18} aria-hidden="true" /></button>
            {ACCOUNT_LINKS.map(({ label, href, Icon }) => (
              <a key={href} href={`${HUB}${href}`} className={`${styles.iconButton} ${label === 'Notifications' ? '' : styles.desktopUtility}`} aria-label={label} title={label}><Icon size={19} aria-hidden="true" /></a>
            ))}
            <details className={styles.accountMenu}>
              <summary className={styles.iconButton} aria-label="Account Tools"><MoreHorizontal size={22} aria-hidden="true" /></summary>
              <nav className={styles.accountLinks} aria-label="Account Tools">
                <button type="button" onClick={() => router.back()}><ArrowLeft size={17} aria-hidden="true" />Go Back</button>
                {ACCOUNT_LINKS.map(({ label, href, Icon }) => <a key={href} href={`${HUB}${href}`}><Icon size={17} aria-hidden="true" />{label}</a>)}
              </nav>
            </details>
            <a href={`${HUB}/hub/profile`} className={styles.avatar} aria-label="My Profile">
              <img src={profileAvatar || DEFAULT_AVATAR} alt="" width="36" height="36" onError={(event) => { if (event.currentTarget.src !== DEFAULT_AVATAR) event.currentTarget.src = DEFAULT_AVATAR; }} />
            </a>
          </div>
        </div>
      </header>
      {showDashboardNav && <nav className={styles.bottomNav} style={{ '--cobalt-nav-columns': bottomColumns }} aria-label="Mobile Commander Navigation">
        <Link href="/commander/dashboard" shallow scroll={false} className={styles.bottomLink} aria-current="page"><LayoutGrid size={21} aria-hidden="true" /><span>Dashboard</span></Link>
        {canOpenWaitlist && <Link href="/commander/dashboard?card=waitlist" onNavigate={openFromLink('waitlist')} shallow scroll={false} className={styles.bottomLink}><ClipboardList size={21} aria-hidden="true" /><span>Waitlist</span></Link>}
        {canOpenFloor && <Link href="/commander/dashboard?card=floor" onNavigate={openFromLink('floor')} shallow scroll={false} className={styles.bottomLink}><Table2 size={21} aria-hidden="true" /><span>Floor</span></Link>}
        <button type="button" className={styles.bottomLink} onClick={onOpenMenu}><MoreHorizontal size={24} aria-hidden="true" /><span>More</span></button>
      </nav>}
    </>
  );
}
