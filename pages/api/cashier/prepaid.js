// Separate routing prevents an older cashier deployment from treating this
// request as an ordinary cash receipt during a rolling client deployment.
import cashier from '../cashier';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

export default async function prepaid(req, res) {
  try {
    const body = req.body || {};
    if (req.method === 'POST' && body.type === 'time_purchase' && body.prepaid_card) {
      return await cashier(req, res);
    }
    if (req.method === 'PATCH' && body.prepaid_void === true) {
      return await cashier(req, res);
    }
    if (!['POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', ['POST', 'PATCH']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    return res.status(400).json({ success: false, error: 'Invalid Prepaid Cashier Operation' });
  } catch (error) {
    reportApiError(error, req);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Prepaid Card Operation Unconfirmed' });
  }
}
