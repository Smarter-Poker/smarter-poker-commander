# Paired TV waitlist parity and restart guidance

The paired TV waitlist feed omitted the safe game relation that the staff board uses. Tables whose game and stakes were stored on the game row disappeared from the native waiting board. Return the same game label inputs through a strict table/game whitelist, preserving same-room device authentication and excluding contacts, seats and private game settings.

The pairing instructions now tell Fire Stick operators to open Commander TV after restarting. Physical Fire OS 8 testing blocked the boot receiver from starting a background activity; active immersive fullscreen and automatic startup are separate capabilities.

Regression protection: the signed-device room-board test reproduces missing game-only labels and retained table status before the fix, then verifies safe projection and no writes. The Fire TV source contract rejects the prior unconditional startup promise. Local and hosted qualification and live hardware evidence are recorded in the existing delivery checkpoint.
