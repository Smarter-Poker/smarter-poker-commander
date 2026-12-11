# One Smarter.Poker header across Commander

The dashboard rendered the current Smarter.Poker bar through a layout callback. Other staff screens fell back to either the older artwork in the shared package or a second copy in the app. Public screens intentionally omitted navigation after a kiosk exposed staff controls.

Commander now supplies the dashboard bar to the shared and standalone layouts. Both existing menu owners still handle account switching, session permissions, profile updates and sign-out. The dashboard keeps its own shortcut navigation. Public and room displays use the same brand bar without staff or account controls. Embed and stream outputs, including the Tournament Director clock mirror, preserve their output-only layout.

The staff route census checks exactly one visible global header. A responsive browser regression verifies the shared and standalone menus, the protected report entrance, management preview and locked public screens.

Dashboard startup keeps the featured preview icons. Search results and role-specific previews load the other icons when needed, retaining the same symbols and the existing first-load limits.
