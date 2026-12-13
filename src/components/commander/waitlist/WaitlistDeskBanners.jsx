/**
 * Lazy-Loaded Conditional Load Error & SMS Action Status Banners for /commander/waitlist/desk
 *
 * Extracted via next/dynamic({ ssr: false }) so healthy initial loads do not
 * pay for error/status banner icons or SatinButton in First-Load JS.
 */
import { AlertTriangle, MessageSquare, Phone, RefreshCw } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

export default function WaitlistDeskBanners({
  loadError,
  smsStatus,
  custom: c,
  actionLock,
  onRetry,
  onUndoNoShow,
}) {
  return (
    <>
      {loadError && (
        <div style={{
          margin: '8px 16px 0',
          padding: '10px 14px',
          borderRadius: '8px',
          background: 'rgba(239,68,68,0.14)',
          border: '1px solid rgba(239,68,68,0.4)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#F87171', fontSize: '13px', fontWeight: 700 }}>
            <AlertTriangle size={15} />
            <span>{loadError}</span>
          </div>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={onRetry}
            style={{
              padding: '6px 12px',
              color: '#FFFFFF',
              fontSize: '12px',
              fontWeight: 700,
              gap: '4px',
            }}
          >
            <RefreshCw size={12} /> Retry
          </SatinButton>
        </div>
      )}

      {smsStatus && (
        <div style={{
          margin: '6px 16px 0',
          padding: '8px 12px',
          fontSize: '13px',
          fontWeight: 700,
          color: c.accentColor,
          background: '#0A1829',
          border: `1px solid ${c.borderColor}`,
          borderRadius: '6px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {smsStatus.type === 'sent' ? <MessageSquare size={14} /> : <Phone size={14} />}
            {smsStatus.text}
          </span>
          {smsStatus.undoEntry && (
            <SatinButton
              variant="primary"
              size="sm"
              disabled={Boolean(actionLock)}
              onClick={() => onUndoNoShow(smsStatus.undoEntry)}
              style={{
                padding: '4px 10px',
                color: '#FFFFFF',
                fontSize: '12px',
                fontWeight: 700,
              }}
            >
              Undo No-Show
            </SatinButton>
          )}
        </div>
      )}
    </>
  );
}
