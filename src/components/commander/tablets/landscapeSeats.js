// Positions are relative to the square Arena artboard. Always keep the dealer
// at bottom center and count clockwise, starting on the dealer's left.
export function computeSeatPositions(count) {
  const total = Math.max(1, Math.trunc(Number(count)) || 9);
  const side = total >= 8 ? 2 : total >= 3 ? 1 : 0;
  const foot = total >= 6 ? 1 : 0;
  const head = total - 2 * (side + foot);
  const position = (x, y) => ({ left: x + '%', top: y + '%' });
  const seats = [];
  if (foot) seats.push(position(26, 69));
  for (let i = 0; i < side; i++) seats.push(position(9, side === 2 ? 59 - i * 18 : 50));
  const step = Math.min(24, 50 / Math.max(1, head - 1));
  for (let i = 0; i < head; i++) seats.push(position(50 + (i - (head - 1) / 2) * step, 30.5));
  for (let i = 0; i < side; i++) seats.push(position(91, side === 2 ? 41 + i * 18 : 50));
  if (foot) seats.push(position(74, 69));
  return { dealerPos: position(50, 69.5), seatPositions: seats };
}
