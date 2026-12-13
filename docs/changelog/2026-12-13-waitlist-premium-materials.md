# Waiting List Material And Space Correction

Visible cash game cards now use the full available board width while the existing maximum-column pagination remains unchanged. Game and waiting-count headings are centered on two readable lines. A reflective single outer rim, raised navy glass details and aligned row striping reproduce the approved display treatment without adding players or restoring tournament queues.

The footer is one shared band: real configured announcements and dealer rotation on the left, Powered By Smarter.Poker immediately before Scan To Join and the QR on the right. No welcome placeholder or additional footer is generated.

Existing explicit room colors remain preserved. Rooms without saved colors already receive the maintained ink/navy SmarterDesign standard; the existing Customize Colors standard action can update a selected room's six colors through its normal settings save.

Regression coverage compares three real-sized queues in both saved-black and standard-navy palettes, verifies full width, two-line centered headings, exact row counts, a single footer track, attribution/QR placement and offline QR decoding. Existing ten-name, wrapped-header, privacy, paired read and pagination coverage remains applicable.

The 960px low-DPR browser qualification exposed an unreadable 56px QR raster. The maintained footer now reserves at least 164 layout pixels (about 82 displayed pixels at the scaled 960px stage), preserving the public target, four-module quiet zone and error correction. The original offline decode assertion remains in place alongside ten-name and footer-fit coverage.

Low-DPR WebKit exposed a second renderer boundary: TV-stage scaling reduced 164 layout pixels to 80.86 physical pixels, below two pixels per QR module. The QR now aligns its SVG size to whole physical module pixels on actual resize, fullscreen and stage-fit events. It retains its original target, error correction and quiet zone.

A taller QR footer also exposed a pagination feedback bug with unusually long game headers. Row-capacity changes now retain the visible game and queue-offset anchor instead of reinterpreting a numeric page as a different game. Manual, remote and automatic navigation share that anchor; removed groups fall back to an existing page. Simple queues still fit ten names, while long-header queues preserve readable rows and expose every player through paging.

Visual comparison also found that the legacy row-font cap made default names about 16.3 physical pixels at a 960px viewport, below the approved mockup's roughly 20.5px equivalent. Name and rank sizing now use the actual 1.17 line height, 6px vertical padding and 1px border while respecting the saved preferred font. Hold metadata sits inline beside the same-size name; the previous stacked content overflowed a 54–55px row. A real browser regression fails before the correction for both physical name size and held-row bounds, and preserves ten names, call labels, privacy and footer/QR fit.
