import styles from './CommanderEntryShell.module.css';

// Raw public assets need the same origin as Next chunks when World Hub proxies
// /commander/*. Keep the artwork and CSS button skin on the Commander origin.
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const ENTRY_ASSETS = `${ASSET_PREFIX}/images/commander/entry`;

/** Presentation only. Each page retains ownership of its existing auth flow. */
export default function CommanderEntryShell({
  children,
  variant = 'status',
  title,
  description = 'Tables. Tournaments. Players. All In One Place.',
  belowHero,
  footer = true,
}) {
  return (
    <div
      className={styles.shell}
      data-variant={variant}
      style={{ '--entry-cta-image': `url("${ENTRY_ASSETS}/electric-blue-cta-skin.webp")` }}
    >
      <main>
        <section className={styles.hero} aria-labelledby="commander-entry-title">
          <div className={styles.intro}>
            <p className={styles.eyebrow}>Club Commander</p>
            <h1 id="commander-entry-title" className={styles.headline}>
              {title || <>Your Poker Room,<span>Connected</span></>}
            </h1>
            {description && <p className={styles.description}>{description}</p>}
            {children && <div className={styles.content}>{children}</div>}
          </div>
          <picture className={styles.scenery} aria-hidden="true">
            <source
              media="(max-width: 820px)"
              srcSet={`${ENTRY_ASSETS}/glass-bridge-scene-620.webp 620w, ${ENTRY_ASSETS}/glass-bridge-scene-992.webp 992w`}
              sizes="100vw"
            />
            <img
              className={styles.art}
              src={`${ENTRY_ASSETS}/glass-bridge-scene-992.webp`}
              width={992}
              height={912}
              alt=""
              loading="eager"
              decoding="async"
              fetchPriority="high"
            />
          </picture>
        </section>
        {belowHero && <div className={styles.belowHero}>{belowHero}</div>}
      </main>
      {footer && (
        <footer className={styles.footer}>
          <span>Club Commander By Smarter.Poker</span>
          <a href="https://smarter.poker/terms" referrerPolicy="no-referrer" rel="noreferrer">Terms</a>
          <a href="https://smarter.poker/privacy" referrerPolicy="no-referrer" rel="noreferrer">Privacy</a>
        </footer>
      )}
    </div>
  );
}
