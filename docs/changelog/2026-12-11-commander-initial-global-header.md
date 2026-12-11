# Commander header during page loading

Twelve staff pages bypassed CommanderLayout during their first render or while waiting for staff and room data. Their initial HTML had no global header even though the final view did.

Render the existing shared layout during these loading states. The same navigation and access controls now mount before the page data arrives. The browser suite checks that each affected route sends exactly one global header in its initial HTML.
