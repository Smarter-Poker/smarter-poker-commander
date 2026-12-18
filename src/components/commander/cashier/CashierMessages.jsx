/** What the cashier is told, newest first. The stack never blocks the page: only Dismiss takes the pointer. */
import { CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import cashierStyles from './CobaltCashier.module.css';

export default function CashierMessages({ messages, dismissMessage }) {
  return (
    <div className="fixed top-3 inset-x-4 z-[100000] mx-auto max-w-xl flex flex-col gap-2 pointer-events-none" data-testid="cashier-toast">
      {messages.map((item) => (
        <SatinPanel
          key={item.id}
          className={cashierStyles.toast}
          role={item.type === 'success' ? 'status' : 'alert'}
          data-testid="cashier-toast-message"
          data-message-type={item.type}
        >
          <span className={cashierStyles.toastIcon} aria-hidden="true">
            {item.type === 'success'
              ? <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              : <AlertTriangle className="w-4 h-4" aria-hidden="true" />}
          </span>
          <span className={cashierStyles.toastText}>{item.text}</span>
          {item.type !== 'success' && (
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => dismissMessage(item.id)}
              aria-label="Dismiss Message"
              data-testid="cashier-toast-dismiss"
              className={`pointer-events-auto ${cashierStyles.toastDismiss}`}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" /> Dismiss
            </SatinButton>
          )}
        </SatinPanel>
      ))}
    </div>
  );
}
