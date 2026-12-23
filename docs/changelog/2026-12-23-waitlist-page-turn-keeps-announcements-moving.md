# The announcements keep scrolling when the waiting lists change page

On the Waiting List TV the announcement stopped each time the board turned to its next page of queues.

**Why.** Turning a page removed every game card, built the next ones, measured the board again and repainted it: 32 tiles and about 150 ms of drawing on a fast desktop. The announcement is its own animation, but a Fire TV draws both with one graphics chip, so it had to wait. The TV reported a longest wait of 689 ms between frames.

**What changed.** Every page is drawn ahead of time as its own sheet, stacked with a solid face. Turning the page brings another sheet to the front: 2 tiles and about 1 ms in the same measurement. The other sheets are inert and hidden from screen readers. Row heights are now set once for all pages, so a page with a taller header no longer re-divides the queues as it comes up.

The desktop test machine did not itself freeze, so the cause is measured work, not a recorded freeze. The TV is the final check.

**Guard.** `waitlist-boards.spec.ts` turns the page three times and fails if a card is rebuilt, or the announcement restarts, pauses or loses ground.
