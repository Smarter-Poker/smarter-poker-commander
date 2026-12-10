/**
 * Seat draws use the platform's cryptographic generator (2026-12-10, security
 * leftovers). `Math.random` is predictable from its own output, and a seat
 * draw decides who sits where for money. Server-side only (node:crypto).
 */
import { randomInt } from 'node:crypto';

/** A new array in uniformly random order (Fisher-Yates over randomInt). */
export function secureShuffle(arr, rand = randomInt) {
  const a = Array.isArray(arr) ? [...arr] : [];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** A uniformly random element, or undefined for an empty list. */
export function securePick(arr, rand = randomInt) {
  if (!Array.isArray(arr) || arr.length === 0) return undefined;
  return arr[rand(arr.length)];
}
