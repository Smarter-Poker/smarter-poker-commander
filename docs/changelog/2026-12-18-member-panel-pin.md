# The member panel's PIN uses the one PIN keyboard (2026-12-18)

- Seen: a card scanned while the Members staff PIN window was open left "1010"
  in the PIN.
- Why: the panel lives in the shared library, where the fix of the same day for
  every other pad could not reach. It had its own copy of the key rules.
- Now: the handler itself lives in commander-shared (PR 213) and Commander's
  `usePinPadKeys`, `pinBurst` and `hardwareWedgeState` point to it. A finished
  scan also clears a focused PIN box it typed into.
- Guard: `memberPanelPin` (the real panel with the real scan detector; 3 of 7
  fail on the old panel), and `pinPads.law` now reads the shared library too.
