# TV Header Contrast And Clock QR Legibility

Waiting-list game headings now clear the bright chrome inset without taking height from the ten-name rows. The white type and saved color palette are preserved.

The clock uses the existing lazy-loaded vector QR encoder and physical-module alignment, preserving the public target, error correction and four-module quiet zone. Clock modules have a three-physical-pixel minimum because two-pixel modules reproducibly failed raw screenshot decoding after Chromium stage scaling at 960 by 484. Waiting-list modules retain their existing two-pixel minimum. Integer origins are snapped from the unshifted element on existing fit and immediate-parent resize events, without accumulating translations or adding a timer. A parent layout transition can move an unchanged-size SVG after its prior snap, so its size observer alone was insufficient.

The clock footer accommodates its intrinsic QR size. Statistics, countdown and current/next-blinds typography retain their width-based maximum sizes and cap to their available frame heights, preserving the 66/34 split and every label. QR cards retain the full quiet zone at both quarter-turn rotations.

Regression coverage reads the unmodified whole screenshot and SVG screenshot at both DPRs, across viewport changes, repeated fit events and quarter-turn rotations. Existing pixel-contrast, ten-name typography, hold/call metadata, wrapped-header and waiting-list QR checks remain unchanged. Publication and physical-device verification are tracked in the owning task checkpoint.
