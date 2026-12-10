// A versioned route boundary keeps an old cashier server from treating a card
// purchase as an ordinary cash receipt during a rolling client deployment.
import cashier from '../cashier';

export default function prepaid(req, res) {
  const body = req.body || {};
  if (req.method === 'POST' && body.type === 'time_purchase' && body.prepaid_card) {
    return cashier(req,res);
  }
  if (req.method === 'PATCH' && body.prepaid_void === true) {
    return cashier(req,res);
  }
  return res.status(400).json({ success:false, error:'Invalid Prepaid Cashier Operation' });
}
