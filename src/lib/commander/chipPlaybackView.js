/** Each player's stack as of a moment, biggest first (players not yet recorded are left out). */
export function stacksAt(series, atMs) {
  const out = [];
  for (const s of series || []) {
    let chips = null;
    for (const p of s.points || []) {
      if (Date.parse(p.at) <= atMs) chips = p.chips;
      else break;
    }
    if (chips !== null) out.push({ entry_id: s.entry_id, name: s.name, chips });
  }
  return out.sort((a, b) => b.chips - a.chips);
}
