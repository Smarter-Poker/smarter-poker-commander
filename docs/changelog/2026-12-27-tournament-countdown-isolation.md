# Keep tournament streams independent of the running countdown

The server-aligned tick updates the digits, progress and next break directly. Standard running clocks no longer rerender the whole screen on two independent second timers. Custom time tiles, expiry, milestones and level boundaries still receive their own updates. Timer and scrolling viewports isolate paint damage.
