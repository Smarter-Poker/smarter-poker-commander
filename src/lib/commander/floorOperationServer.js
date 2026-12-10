import { randomUUID } from 'node:crypto';

// Legacy API callers without a request ID still receive the same transaction guarantees.
export async function floorTransaction(res, key, execute, status = 200) {
  if (key && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST_ID', message: 'Invalid Operation ID.' } });
  }
  const { data, error } = await execute(key || randomUUID());
  if (error) {
    if (/^P04(00|03|04|09)$/.test(error.code)) {
      return res.status(Number(error.code.slice(2))).json({ success: false, error: { code: error.details || 'FLOOR_OPERATION_REJECTED', message: error.message } });
    }
    throw error;
  }
  return res.status(status).json({ success: true, data });
}
