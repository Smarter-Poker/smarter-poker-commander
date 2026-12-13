/**
 * One-Click Editable Poker League Templates Gallery
 * Displays 3 industry-standard poker league archetypes ready for instant
 * one-click setup or full customization before launch.
 */
import { Crown, Users, Crosshair, Zap, Sliders, Calendar, DollarSign, Check, Loader2, Trophy } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { getScoringLabel } from '../../../lib/commander/leagueConfig';

const TEMPLATE_ICONS = {
  card_room_quarterly: Crown,
  bar_pub_social: Users,
  knockout_bounty_series: Crosshair,
};

export default function LeagueTemplatesSection({
  templates,
  launchingId,
  onOneClickLaunch,
  onCustomize,
}) {
  return (
    <section aria-label="One-Click League Templates" data-tour="lg-templates" className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-2">
            <Trophy className="w-4 h-4 text-[#F2F7FF]" />
            One-Click League Templates
          </h2>
          <p className="text-xs text-[#9FB3C8] mt-0.5">
            Launch A Proven Poker League In One Click, Or Customize Any Rule, Point Formula, Or Payout Before Creating.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {templates.map((tpl) => {
          const Icon = TEMPLATE_ICONS[tpl.template_id] || Trophy;
          const isLaunching = launchingId === tpl.template_id;
          const disabled = Boolean(launchingId);
          return (
            <div
              key={tpl.template_id}
              data-template-id={tpl.template_id}
              className="cmd-panel p-4 flex flex-col justify-between gap-3 border border-[#1E3A5F] hover:border-[#1054AE]/60 transition-colors"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="w-9 h-9 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/35 flex items-center justify-center flex-shrink-0">
                    <Icon className="w-4 h-4 text-[#F2F7FF]" />
                  </div>
                  <span className="px-2 py-0.5 rounded text-[11px] font-semibold uppercase tracking-wide bg-[#0C55C0]/20 border border-[#1054AE]/40 text-[#F2F7FF]">
                    {tpl.badge}
                  </span>
                </div>

                <div>
                  <h3 className="text-base font-bold text-white leading-snug">{tpl.name}</h3>
                  <p className="text-xs text-[#9FB3C8] mt-1 leading-relaxed">{tpl.tagline}</p>
                </div>

                <div className="flex items-center gap-2 flex-wrap text-[11px] text-[#BDD0E2]">
                  <span className="px-2 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] font-semibold">
                    {getScoringLabel(tpl.config)}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                    <Calendar className="w-3 h-3 text-[#9FB3C8]" />
                    {tpl.config.planned_events} Events
                  </span>
                  {tpl.prize_pool > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F]">
                      <DollarSign className="w-3 h-3 text-[#9FB3C8]" />
                      ${Number(tpl.prize_pool).toLocaleString()}
                    </span>
                  )}
                </div>

                <ul className="space-y-1.5 pt-1 border-t border-[#1E3A5F]/70">
                  {tpl.highlights.map((h, i) => (
                    <li key={i} className="flex items-start gap-1.5 text-xs text-[#A9BDD1] leading-snug">
                      <Check className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-col gap-2 pt-2 border-t border-[#1E3A5F]/70">
                <SatinButton
                  variant="primary"
                  onClick={() => onOneClickLaunch(tpl)}
                  disabled={disabled}
                  className="w-full py-2 px-3 rounded-lg text-xs font-bold text-white flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {isLaunching ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Setting Up...
                    </>
                  ) : (
                    <>
                      <Zap className="w-3.5 h-3.5" /> One-Click Setup
                    </>
                  )}
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  onClick={() => onCustomize(tpl)}
                  disabled={disabled}
                  className="w-full py-2 px-3 rounded-lg text-xs font-semibold text-[#F2F7FF] flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Sliders className="w-3.5 h-3.5" /> Edit &amp; Customize
                </SatinButton>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
