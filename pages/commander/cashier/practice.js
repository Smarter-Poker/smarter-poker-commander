/** Practice Cashier: the real Cashier page on an imaginary room. See PracticeCashier.jsx. */
import Cashier from '../cashier';
import PracticeCashier from '../../../src/components/commander/cashier/PracticeCashier';

export default function PracticeCashierPage() {
  return <PracticeCashier Cashier={Cashier} />;
}
