# Player page probe deadlines

Run 52480276278 exhausted the 30-minute census budget during a page navigation
after 52 screenshots. Each navigation now has 30 seconds and other Playwright
actions such as screenshots have 20 seconds. The failure annotation identifies
the route template, viewport, operation, elapsed viewport time and completed
route count. The probe propagates the original error without retrying.
Successful runs still require every route at both widths with writes blocked.
