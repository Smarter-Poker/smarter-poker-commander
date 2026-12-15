export function cleanDisplayNotes(notes) {
  if (!notes || typeof notes !== 'string') return '';
  // Machine tags ([SOURCE:..], [TC:..], arrival-hold and self-action markers)
  // drive badges; the operator sees only the human part of the note.
  // Older test imports stored a batch identifier in the staff note field.
  return notes
    .replace(/\[?\bcommander-test-week(?:-[a-z0-9_]+)*\b\]?/gi, ' ')
    .replace(/\[(SOURCE|TC):[^\]]+\]/gi, '')
    .replace(/\[Table Break\]\s*/gi, 'Table Break: ')
    .replace(/\[PRIORITY\]\s*/gi, '')
    .replace(/\[(Arrival Hold Expired|Player Self-Pass|On My Way[^\]]*)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}
