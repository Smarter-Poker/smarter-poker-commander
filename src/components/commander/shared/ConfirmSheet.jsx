/**
 * The shared confirmation sheet (ConfirmModal.jsx loads it on demand): a
 * SatinDialog with satin keys, so its raised edge and lower shadow come by
 * construction, not from selectors matching inline colours.
 */
import { AlertTriangle } from 'lucide-react';
import { SatinButton, SatinDialog } from './Satin';

// Semantic icon colour; blue comes from the shared --sd-blue token.
const ICON_COLOR = { danger: '#EF4444', warning: '#F59E0B', info: 'var(--sd-blue)' };

export default function ConfirmSheet({ title, message, confirmLabel, cancelLabel, variant, onConfirm, onCancel }) {
  const tone = variant === 'danger' || variant === 'warning' ? variant : 'info';
  return (
    <SatinDialog
      id="confirm-action"
      tone={tone}
      onDismiss={onCancel}
      label={title || message || 'Confirm This Action'}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 20 }}>
        <AlertTriangle size={20} style={{ color: ICON_COLOR[tone], flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
        <div style={{ flex: 1, minWidth: 0 }}>
          {title ? (
            <h3 style={{ color: '#F2F7FF', fontSize: 15, fontWeight: 700, lineHeight: 1.35, margin: message ? '0 0 6px 0' : 0 }}>
              {title}
            </h3>
          ) : null}
          {message ? (
            <p style={{ color: title ? '#BDD0E2' : '#F2F7FF', fontSize: 14, lineHeight: 1.5, margin: 0 }}>{message}</p>
          ) : null}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 10 }}>
        <SatinButton variant="secondary" onClick={onCancel} style={{ flex: 1, minHeight: 42 }}>
          {cancelLabel}
        </SatinButton>
        <SatinButton variant={tone === 'danger' ? 'danger' : 'primary'} onClick={onConfirm} style={{ flex: 1, minHeight: 42 }}>
          {confirmLabel}
        </SatinButton>
      </div>
    </SatinDialog>
  );
}

