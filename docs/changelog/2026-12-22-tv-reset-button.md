# An unpaired TV has a reset button

The room's two unpaired TVs had no visible way back: the corner note was small and looked like status text. TVs already open also keep the page they loaded, so a release does not reach them until the page is opened again.

- A Fire TV screen that is refused shows a large, focused "Reconnect This TV" button in place of the fullscreen prompt. It opens the pairing screen, which recovers a saved pairing or shows the TV's code. Boards that work without pairing keep the small corner note.
- The automatic change from the error to the code takes about 10 seconds instead of 90.
- Every route to the pairing screen uses `/commander/tv`. `/tv` does not exist on smarter.poker, so recovery there led to a missing page.
- Opening a TV's link on a staff computer no longer records a check-in for that TV. On 2026-12-22 a desktop browser had marked the Waiting List TV connected, which hides a dead TV and blocks its Reconnect for two minutes. A check-in without the TV's own credential now counts only from a Fire TV receiver.
