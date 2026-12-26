// One deadline per running level. Network latency varies between reads.
// Small sampling differences must not move the visible second boundary.
export function countdownDeadline(previous, level, remainingMs, receivedAt, oneWayMs) {
  const deadline = receivedAt + remainingMs - oneWayMs;
  if (previous?.level === level && Math.abs(previous.deadline - deadline) < 500) return previous;
  return { level, deadline };
}

export function countdownTick(deadline, now) {
  const remaining = Math.max(0, deadline - now);
  const seconds = Math.ceil(remaining / 1000);
  return { seconds, delay: seconds ? remaining - (seconds - 1) * 1000 : 1000 };
}
