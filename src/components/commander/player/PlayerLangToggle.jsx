/**
 * Explicit EN/ES toggle for player rewards screens (Phase 4, 2026-12-14).
 * The choice is remembered on the device by the caller (savePlayerRewardsLang).
 */
import { SatinChip } from '../shared/Satin';
import { PLAYER_REWARD_LANGS, rt } from '../../../lib/commander/playerRewardsI18n';

export default function PlayerLangToggle({ lang = 'en', onChange, className = '' }) {
  return (
    <div role="group" aria-label={rt(lang, 'language')} className={`inline-flex items-center gap-1.5 ${className}`} data-testid="player-lang-toggle">
      {PLAYER_REWARD_LANGS.map((code) => (
        <SatinChip
          key={code}
          selected={lang === code}
          onClick={() => onChange?.(code)}
          lang={code}
          className="min-h-[44px] min-w-[44px] px-3 text-sm font-bold"
        >
          {code.toUpperCase()}
        </SatinChip>
      ))}
    </div>
  );
}
