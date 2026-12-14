/**
 * Read-only recent points activity for a verified player (Phase 4, 2026-12-14).
 * Shared by Check My Rewards and the kiosk rewards view. Items come from
 * src/lib/commander/playerRewardActivity.js; labels from playerRewardsI18n.
 */
import { SatinPanel } from '../shared/Satin';
import { rt, playerRewardsLocale } from '../../../lib/commander/playerRewardsI18n';

function itemLabel(item, lang) {
  if (item.kind === 'session') return rt(lang, 'kindSession');
  if (item.kind === 'tournament') return item.label || rt(lang, 'kindTournament');
  if (item.kind === 'redemption') return item.label ? `${rt(lang, 'kindRedemption')}: ${item.label}` : rt(lang, 'kindRedemption');
  return rt(lang, item.label_key || 'bonusManager');
}

function itemDetail(item, lang) {
  if (item.kind === 'session') {
    return item.in_progress ? rt(lang, 'inProgress') : rt(lang, 'hoursShort', { n: Number(item.hours || 0).toLocaleString(playerRewardsLocale(lang)) });
  }
  if (item.kind === 'tournament') return Number(item.points) > 0 ? `+${Number(item.points).toLocaleString()}` : rt(lang, 'kindTournament');
  if (item.kind === 'redemption' && item.voided) return rt(lang, 'voided');
  const pts = Number(item.points || 0);
  return `${pts > 0 ? '+' : ''}${pts.toLocaleString()}`;
}

export default function RewardActivityList({ items = [], unavailable = [], lang = 'en', className = '' }) {
  const locale = playerRewardsLocale(lang);
  return (
    <SatinPanel depth="inset" className={`rounded-xl p-4 space-y-2 ${className}`} data-testid="reward-activity">
      <h3 className="text-sm font-bold text-white">{rt(lang, 'activityTitle')}</h3>
      {items.length === 0 ? (
        <p className="text-xs text-[#BDD0E2]">{rt(lang, 'activityEmpty')}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.id} data-kind={item.kind} className="flex items-center justify-between gap-3 min-h-[44px] rounded-lg px-3 py-2 bg-[#071420]">
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-[#F2F7FF] truncate">{itemLabel(item, lang)}</span>
                <span className="block text-xs text-[#9FB3C8]">
                  {item.at ? new Date(item.at).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' }) : ''}
                </span>
              </span>
              <span className={`shrink-0 text-sm font-bold ${item.kind === 'redemption' ? 'text-[#BDD0E2]' : 'text-[#F2F7FF]'}`}>
                {itemDetail(item, lang)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {unavailable.length > 0 && <p role="status" className="text-xs text-[#9FB3C8]">{rt(lang, 'activityPartial')}</p>}
    </SatinPanel>
  );
}
