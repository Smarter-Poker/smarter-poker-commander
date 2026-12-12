/**
 * ReportEmptyState
 *
 * Reusable empty-venue / zero-data onboarding panel for Reports & Systems screens.
 * Uses SatinPanel and SatinButton exclusively (zero raw <button>, zero <h1>) and
 * gives newly opened venues clear next steps instead of blank tables or cryptic zeros.
 */
import { useRouter } from 'next/router';
import { ArrowRight, Compass } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';

export default function ReportEmptyState({
  id = 'report-empty',
  icon: Icon = Compass,
  title = 'No Activity Recorded Yet',
  description = 'Once Your Room Opens And Activity Begins, Figures Will Appear Here Automatically.',
  steps = [],
  actionLabel = '',
  actionHref = '',
  onAction,
  secondaryActionLabel = '',
  secondaryActionHref = '',
  onSecondaryAction,
  headingAs = 'h2',
  compact = false,
  className = '',
}) {
  const router = useRouter();
  const Heading = headingAs === 'h3' ? 'h3' : 'h2';
  const safeSteps = Array.isArray(steps) ? steps.filter(Boolean) : [];

  const handlePrimary = () => {
    if (typeof onAction === 'function') {
      onAction();
    } else if (actionHref) {
      router.push(actionHref);
    }
  };

  const handleSecondary = () => {
    if (typeof onSecondaryAction === 'function') {
      onSecondaryAction();
    } else if (secondaryActionHref) {
      router.push(secondaryActionHref);
    }
  };

  const hasPrimary = Boolean(actionLabel && (typeof onAction === 'function' || actionHref));
  const hasSecondary = Boolean(secondaryActionLabel && (typeof onSecondaryAction === 'function' || secondaryActionHref));

  return (
    <SatinPanel
      as="section"
      depth="raised"
      aria-label={title}
      data-report-empty-state={id}
      className={`${compact ? 'p-5' : 'p-6 sm:p-8'} text-center ${className}`}
    >
      <div className="max-w-md mx-auto flex flex-col items-center">
        <div
          className="w-12 h-12 rounded-xl border border-[#46627D] bg-[#132A42] flex items-center justify-center mb-3"
          aria-hidden="true"
        >
          <Icon className="w-6 h-6 text-[#86DAFF]" aria-hidden="true" />
        </div>

        <Heading className="text-base sm:text-lg font-bold text-[#F2F7FF]">
          {title}
        </Heading>

        {description && (
          <p className="text-sm text-[#BDD0E2] mt-2 leading-relaxed">
            {description}
          </p>
        )}

        {safeSteps.length > 0 && (
          <div className="w-full mt-4 pt-4 border-t border-[#445E77]/60 text-left">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#86DAFF] mb-2">
              How To Populate This Report
            </p>
            <ul className="space-y-1.5 text-sm text-[#BDD0E2]">
              {safeSteps.map((step, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span
                    className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#132A42] border border-[#46627D] text-xs font-bold text-[#86DAFF] shrink-0 mt-0.5"
                    aria-hidden="true"
                  >
                    {idx + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {(hasPrimary || hasSecondary) && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {hasPrimary && (
              <SatinButton
                variant="primary"
                onClick={handlePrimary}
                className="min-h-[44px] px-4 py-2 text-sm font-semibold gap-1.5"
              >
                <span>{actionLabel}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </SatinButton>
            )}
            {hasSecondary && (
              <SatinButton
                variant="secondary"
                onClick={handleSecondary}
                className="min-h-[44px] px-4 py-2 text-sm font-semibold"
              >
                {secondaryActionLabel}
              </SatinButton>
            )}
          </div>
        )}
      </div>
    </SatinPanel>
  );
}
