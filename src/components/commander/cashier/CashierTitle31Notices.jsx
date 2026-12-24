/** What today's cash activity means for this player (Title 31), from card-linked rows only. */
import { ShieldAlert } from 'lucide-react';
import { title31NeedsAlert } from '../../../lib/commander/cashierDialogRules';
import dlg from './CashierDialogs.module.css';

export default function CashierTitle31Notices({ title31Row, title31Unconfirmed, title31UnlinkedTotal }) {
  const showTitle31Alert = title31NeedsAlert(title31Row);
  return (
    <>
      {showTitle31Alert && (
        <div
          role="alert"
          data-testid="cashier-title31-scan-alert"
          className={`${dlg.notice} ${title31Row.tier === 'ctr' ? dlg.noticeDanger : ''}`}
        >
          <ShieldAlert className="w-4 h-4" />
          <div>
            <p className={dlg.noticeTitle}>
              {title31Row.tier === 'ctr'
                ? 'Title 31 CTR Threshold Exceeded ($10,000+)'
                : title31Row.tier === 'mtl'
                  ? 'Title 31 MTL Threshold Reached ($3,000+)'
                  : title31Row.structuring_review
                    ? 'Title 31 Structuring Review Flag'
                    : 'Title 31 Watch Level ($2,000+)'}
            </p>
            <p className={dlg.noticeCopy}>
              Today Cash In: ${Number(title31Row.cash_in || 0).toLocaleString()} · Cash Out: ${Number(title31Row.cash_out || 0).toLocaleString()}
            </p>
            {title31UnlinkedTotal > 0 && (
              <p className={`${dlg.noticeCopy} ${dlg.strong}`} data-testid="cashier-title31-includes-unlinked">
                {`Includes $${title31UnlinkedTotal.toLocaleString()} Of Same-Name Activity Not Linked To A Card - Verify ID`}
              </p>
            )}
          </div>
        </div>
      )}
      {title31Unconfirmed && (
        <div
          role="note"
          data-testid="cashier-title31-unconfirmed"
          className={`${dlg.notice} ${dlg.noticeDashed} ${dlg.noticeColumn}`}
        >
          <p className={dlg.noticeTitle}>Unconfirmed: Same Name, Not Linked To This Card</p>
          <p className={dlg.noticeCopy}>
            Today Cash In: ${Number(title31Unconfirmed.cash_in || 0).toLocaleString()} · Cash Out: ${Number(title31Unconfirmed.cash_out || 0).toLocaleString()}
          </p>
          <p className={dlg.noticeCopy}>
            This May Be Another Person With The Same Name. It Is Not Counted In The Alert For This Member.
          </p>
        </div>
      )}
    </>
  );
}
