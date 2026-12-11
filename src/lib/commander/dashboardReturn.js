// The shared expired-session redirect records the pathname. Recover the category
// only for a same-origin dashboard navigation, retaining other staff return URLs.
export function restoreDashboardCategory(storage, referrer, origin) {
  try {
    if (storage.getItem('commander_return_url') !== '/commander/dashboard') return;
    const previous = new URL(referrer);
    if (previous.origin !== origin || previous.pathname !== '/commander/dashboard') return;
    const category = previous.searchParams.get('card');
    if (category && /^[a-z]{1,32}$/.test(category)) {
      storage.setItem('commander_return_url', '/commander/dashboard?card=' + category);
    }
  } catch { /* Storage or a same-origin referrer can be unavailable. */ }
}

export function dashboardBridgeQuery(storage) {
  try {
    const match = /^\/commander\/dashboard\?card=([a-z]{1,32})$/.exec(storage.getItem('commander_return_url'));
    return match ? '&card=' + match[1] : '';
  } catch { return ''; }
}
