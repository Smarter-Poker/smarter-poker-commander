/**
 * Standardized Satin loading, empty, and error states (2026-12-12):
 * SatinSkeleton, SatinEmptyState, SatinErrorCard.
 */
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { SatinButton, SatinPanel } from './Satin';

function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

export function SatinSkeleton({ rows = 3, label = 'Loading', className }) {
  const count = Math.max(1, Math.min(12, Number(rows) || 3));
  return (
    <div
      className={cx('cmd-satin-skeleton-group', className)}
      role="status"
      aria-busy="true"
      aria-label={label}
      data-satin-skeleton=""
    >
      {Array.from({ length: count }, (_, idx) => (
        <div key={idx} className="cmd-satin-skeleton-row" aria-hidden="true" />
      ))}
    </div>
  );
}

export function SatinEmptyState({
  icon: Icon,
  title = 'Nothing Here Yet',
  description,
  actionLabel,
  onAction,
  className,
  children,
}) {
  return (
    <SatinPanel depth="inset" className={cx('cmd-satin-empty', className)} data-satin-empty="">
      {Icon ? <Icon className="cmd-satin-empty__icon" aria-hidden="true" /> : null}
      <h3 className="cmd-satin-empty__title">{title}</h3>
      {description ? <p className="cmd-satin-empty__desc">{description}</p> : null}
      {actionLabel && typeof onAction === 'function' ? (
        <SatinButton variant="primary" size="md" onClick={onAction} className="mt-4">
          {actionLabel}
        </SatinButton>
      ) : null}
      {children}
    </SatinPanel>
  );
}

export function SatinErrorCard({
  message = 'Could Not Load This Page',
  onRetry,
  retryLabel = 'Try Again',
  className,
  children,
}) {
  return (
    <SatinPanel
      depth="raised"
      role="alert"
      data-load-error=""
      className={cx('cmd-satin-error', className)}
    >
      <AlertTriangle className="cmd-satin-error__icon" aria-hidden="true" />
      <p className="cmd-satin-error__message">{message}</p>
      <div className="cmd-satin-error__actions">
        {typeof onRetry === 'function' ? (
          <SatinButton variant="primary" size="lg" onClick={onRetry} className="gap-2 px-6 py-3 text-base">
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> {retryLabel}
          </SatinButton>
        ) : null}
        {children}
      </div>
    </SatinPanel>
  );
}
