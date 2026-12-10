// A direct bookmark can open in a fresh tab with no previous history entry.
export function returnToPreviousPage(router, fallback) {
  if (window.history.length > 1) router.back();
  else router.replace(fallback);
}
