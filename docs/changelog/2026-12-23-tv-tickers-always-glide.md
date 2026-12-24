# TV tickers always scroll

On the Club JAQK clock TV the payouts and Top 10 Chip Leaders moved "in sections" instead of scrolling, and a reload did not help.

**Why.** #818 let a TV that measured itself under 18 frames a second change page every six seconds instead of gliding, and saved that in the browser session. Nothing ever measured it again, so one slow spell (this TV was slow in a browser window before it went full screen) stayed through every reload. The frame rate it then reported looked healthy because almost nothing was being drawn.

**What changed.**
- Paging is gone. A slow TV loses shadows and layered gradients and keeps scrolling. The reading is not saved, and is taken again when the TV goes full screen.
- The stage and the moving lists no longer carry `will-change: transform`. Chromium kept the 1080p stage at the TV's full pixel ratio (3866x2160) and shrank it on every frame. In desktop Chrome at a Fire TV's screen size, drawing cost fell by about a fifth on the clock and half on the Waiting List, and graphics memory by more than half on both.

A desktop measurement is not a Fire TV measurement. The TV's own `fps` and `frame_gap_ms`, now read while lists are really moving, are the evidence that counts.

**Guard.** A browser test starts a slow Fire TV with the old saved setting and fails if either list stands still or jumps.
