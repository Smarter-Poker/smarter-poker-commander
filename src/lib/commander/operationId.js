/**
 * One id per press, made by the browser and kept until the answer is known
 * (2026-12-23). A retry carries the same id, so the server can tell "again"
 * from "another one".
 */
import crypto from 'node:crypto';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readOperationId(req) {
  const value = String(req?.body?.operation_id || '').trim().toLowerCase();
  return UUID_PATTERN.test(value) ? value : null;
}

/** A second id that always follows from the first, for the step that undoes it. */
export function derivedOperationId(operationId, step) {
  const hex = crypto.createHash('sha256').update(`${operationId}:${step}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
