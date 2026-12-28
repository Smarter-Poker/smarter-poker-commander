/** A short page must not claim a second viewport below the in-flow
 * headers. Exercise real direction changes and restore the original
 * position before the staff census photographs the masthead. */
export async function measurePageScroll(shell: Element) {
  const start = window.scrollY;
  const range = () => document.documentElement.scrollHeight - innerHeight;
  for (const fraction of [1, 0.25, 1]) {
    window.scrollTo({ top: range() * fraction, behavior: 'instant' });
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }
  const roots = shell.querySelectorAll(':scope > *, :scope > div > *, [data-cobalt-content] > *');
  const oversized = [...roots].filter(el => {
    const style = getComputedStyle(el);
    return el.getBoundingClientRect().height && style.position !== 'fixed' &&
      !el.matches('[role="dialog"], :fullscreen') &&
      parseFloat(style.minHeight) >= innerHeight - 0.5;
  });
  const result = { extraScreens: oversized.length, range: range() };
  window.scrollTo({ top: start, behavior: 'instant' });
  return result;
}
