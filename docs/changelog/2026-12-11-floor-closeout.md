# Tables And Floor Close-Out

Found by an independent audit of the Tables and Floor to-do list against main.

- **Dealer Rotation had two different ways to advance the dealer string.** They ordered the tables differently but shared one retry key, so a retry after using one could replay the other's request. There is now one advance path in the server's order, and its retry key covers the exact request including the push interval. The page-level local order editor, which only that duplicate path used, is removed.
- **Blocked actions say how to fix them.** A disabled advance now offers the page that resolves it (Open A Game, View Tables, Open Dealer Roster, Assign Dealers, or Refresh). Open Cash Game lists each unavailable table with its reason beside it instead of in a collapsed list.
- **Needs Attention and shift handoff** now include dealers due a push (30 minutes, the same point Dealer Rotation uses) and paired tablets on open tables that have not checked in for 5 minutes. The tablet feed is shown only to staff who can read Tables. Raw call priorities and reasons are shown in Title Case.
- **Floor Map seats** are distinguishable without color or hover: each state has its own shape and letter, an accessible label, and a legend.
- **Bulk assignment** previews in plain Title Case, skips tables that would not change, and names the table when another operator changed it first.
- **Same table in every tool:** Dealer Rotation joins Table Assignment and Table Tablet in the table links, and arriving with a table highlights it.
- **Table Tablets:** a tablet that never connected reads "Never Connected" instead of 1970, the panel opens itself for a table link, and small controls are 44px.
