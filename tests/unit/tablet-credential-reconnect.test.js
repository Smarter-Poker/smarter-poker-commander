import { afterEach, expect, it, vi } from 'vitest';
import { deviceCredentialFetch, getDeviceCredential } from '../../src/lib/commander/deviceCredentialClient';

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])('only clears the credential actually refused (replacement present: %s)', async replaced => {
  const entries = new Map();
  vi.stubGlobal('window', { localStorage: { getItem: k => entries.get(k), setItem: (k, v) => entries.set(k, v) } });
  const pair = token => entries.set('commander_device_credentials_v1', JSON.stringify({ '12:3': { token } }));
  pair('old');
  const fetcher = vi.fn()
    .mockImplementationOnce(async () => {
      if (replaced) pair('fresh');
      return Response.json({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 });
    })
    .mockResolvedValueOnce(Response.json({ success: true }));
  const res = await deviceCredentialFetch(12, 3, fetcher)('/tablet', { headers: { 'X-Idempotency-Key': 'same' } });
  expect(res.ok).toBe(true);
  expect(getDeviceCredential(12, 3)).toBe(replaced ? 'fresh' : '');
  expect(fetcher.mock.calls[0][1].headers['x-device-credential']).toBe('old');
  expect(fetcher.mock.calls[1][1].headers).toEqual({
    'X-Idempotency-Key': 'same', ...(replaced ? { 'x-device-credential': 'fresh' } : {}),
  });
});
