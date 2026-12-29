# Player page probe deadlines

Run 52480276278 exhausted the 30-minute census budget during a page navigation
after 52 screenshots. Each navigation now has 30 seconds and other Playwright
actions such as screenshots have 20 seconds. The failure annotation identifies
the route template, viewport, operation, elapsed viewport time and completed
route count. The probe propagates the original error without retrying.
Successful runs still require every route at both widths with writes blocked.

The HTTP and both browser jobs now share the same production wait. A push
that Vercel intentionally ignores can probe immediately when the production
health check identifies a healthy ancestor and the existing Vercel classifier
confirms that every change since that ancestor leaves runtime inputs unchanged.
Unknown ancestry, unhealthy service and pending application changes still wait.

The player checkout in run 52483766085 took 678 seconds. Each checkout is now
limited to five minutes and requests only the inputs needed by its probe.
Pushes keep 25 commits for deployment ancestry. Other events need only one.
