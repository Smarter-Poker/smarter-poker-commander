/**
 * The name a member of the public sees for a tournament player: first name and
 * last initial. One copy, used by the entries list and the chip history, so a
 * public screen can never show a full name one route redacts.
 */
export function publicAlias(name) {
  const n = (name || '').trim();
  if (!n) return 'Player';
  const parts = n.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0];
  const lastInitial = parts[parts.length - 1][0];
  return `${parts[0]} ${lastInitial.toUpperCase()}.`;
}
