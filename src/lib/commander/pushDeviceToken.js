/**
 * commander_push_subscriptions.device_token is NOT NULL with no default: it was
 * made for native push tokens. A browser subscription has no such token, only
 * an endpoint, and every browser insert left the column out, so production
 * refused all of them (2026-12-23: the table had no rows at all).
 *
 * The token is a digest of the endpoint: the same browser always gets the same
 * one, and a 2,048 character endpoint still fits the unique index.
 */
import crypto from 'crypto';

export function pushDeviceToken(endpoint) {
  const value = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (!value) throw new Error('A Push Endpoint Is Required');
  return `endpoint:${crypto.createHash('sha256').update(value).digest('hex')}`;
}
