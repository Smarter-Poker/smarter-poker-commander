# The tournament clock runs smoothly on a Fire TV

The clock TV in Club JAQK reported 0.8 to 1.1 frames a second. The Waiting List TV reported 64 to 66 at the same time.

The chip leader strip moves on every frame, and three rounded cuts sat around it: the whole board, the strip's own tile, and the stage. Each makes the graphics chip redraw a full screen through a mask per frame. In a desktop measurement of the live page the cuts were about four fifths of the cost of a frame (2.04 ms before, 0.43 ms after). The waiting list draws only when something changes, so the same cut did not show there.

- On room TVs the board is no longer cut round, so its outer corners are square. The strip is cut by its own straight-edged viewport on every screen. The waiting list board drops its cut on room TVs too.
- The burn-in shift moves in steps on room TVs instead of gliding, which redrew the whole stage for most of every twelve minutes.
- A room TV measures its own frame rate while something scrolls. One that stays under 18 frames a second for two windows in a row changes page every six seconds, on whole names, instead of gliding. Nothing is drawn between pages, so the countdown keeps its second.

The desktop measurement is not a Fire TV measurement. The TV's own reported frame rate after release is the evidence that counts.
