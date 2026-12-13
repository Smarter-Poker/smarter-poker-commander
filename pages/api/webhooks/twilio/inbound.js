/** Retired provider endpoint. No player or message state is accepted. */
// Auth: PUBLIC
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
export default function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    return res.status(410).json({ error: 'Provider Endpoint Retired' });
  } catch {
    if (!res.headersSent) return res.status(500).json({ error: 'Retired Endpoint Unavailable' });
  }
}
