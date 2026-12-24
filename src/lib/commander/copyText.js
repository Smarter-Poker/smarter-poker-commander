// A missing clipboard, a denied permission and an interrupted write all
// leave the original text in place. Never log the value (it may be a key).
export async function copyText(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
