# Go-Live Readiness and screen usage

- **Go-Live Readiness** (System Info, managers): a checklist of what the room
  has set up, read from the database and the server's configuration: tables,
  games, a manager PIN, floor staff, one practice day opened and closed, and
  whether texts, cards, email and phone notifications are connected. Each
  unfinished item links to the screen that fixes it. The hardware checkup
  below it is unchanged. `GET /api/commander/readiness`.
- **Screens This Room Uses**: the first time a device opens a screen each day
  is recorded (screen and role only; no player or staff identity) so a room,
  and the platform, can see which screens are actually used.
  `POST/GET /api/commander/usage`.
- **Menu: "Show Essentials Only"** (commander-shared #110, same change in the
  vendored copy): an optional, per-device short menu. Everything is shown by
  default; one tap brings every screen back.
