/** A walk-up with no member card: name, and a phone if they give one. */
import { SatinInput } from '../shared/SatinForms';
import dlg from './CashierDialogs.module.css';

export default function CashierWalkUpFields({ walkUpName, setWalkUpName, walkUpPhone, setWalkUpPhone }) {
  return (
    <div className={dlg.walkUp} data-testid="cashier-walk-up-panel">
      <p className={dlg.noticeTitle}>Walk-Up (No Member Card)</p>
      <p className={dlg.hint}>
        Registers By Name Only. The Entry Is Not Linked To A Member Account.
      </p>
      <div className={dlg.fieldPair}>
        <div className={dlg.fieldLabel}>
          <label htmlFor="cashier-walk-up-name" className={dlg.labelPlain}>Walk-Up Name (Required)</label>
          <SatinInput
            id="cashier-walk-up-name"
            data-testid="cashier-walk-up-name"
            type="text"
            autoComplete="off"
            maxLength={80}
            value={walkUpName}
            onChange={(e) => setWalkUpName(e.target.value)}
            placeholder="First And Last Name"
            className={dlg.field}
          />
        </div>
        <div className={dlg.fieldLabel}>
          <label htmlFor="cashier-walk-up-phone" className={dlg.labelPlain}>Phone (Optional)</label>
          <SatinInput
            id="cashier-walk-up-phone"
            data-testid="cashier-walk-up-phone"
            type="tel"
            autoComplete="off"
            maxLength={32}
            value={walkUpPhone}
            onChange={(e) => setWalkUpPhone(e.target.value)}
            placeholder="Phone Number"
            className={dlg.field}
          />
        </div>
      </div>
    </div>
  );
}
