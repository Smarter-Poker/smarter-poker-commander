# The clock does less work every second

After the first repair of the day the Club JAQK clock TV still reported about 1 frame a second, with the new version confirmed on the TV. That repair cut the cost of moving the ticker; it did not reach the cause on that stick.

On a processor slowed ten times the clock page kept it 58% busy and the waiting list 23%. The largest single cost was the ticker measuring itself on every render, twice a second, which forces a full layout of the board.

- The ticker measures when a size, the number of names or the manual page changes. Observers already watched the sizes.
- A change inside a tile is laid out inside that tile.
- A TV that measures itself too slow also draws flat faces: the same tiles and frame, without shadows and layered gradients.
- The reported frame rate is now a settled two-second window. It had started on the first frame after a config update, so it measured that update. The TV also reports its longest wait between frames, whether it is drawing the light version, and the name of its graphics driver.
- An unpaired Fire TV whose board is loading fine is left alone. Since earlier the same day one refused request could move a working public clock to the pairing screen.

## Titles stay readable in the light version

The first draft of the light version painted the title bands and the progress bar with the plain accent colour. A clock whose words use that colour lost "Prize Pool", "Payouts", "Next Break" and "Top 10 Chip Leaders", and a High Contrast clock lost its progress bar. The bands now keep their own faces, High Contrast and Black Chrome tiles keep theirs, and tiles use the room's own background. A browser test compares every band in both versions, for standard and High Contrast clocks.
