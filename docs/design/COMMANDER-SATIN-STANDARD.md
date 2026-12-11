# Commander satin standard

The written rule for how a Club Commander staff surface looks, which files implement it, which checks prove it and how a change to it ships. It describes the skin that is in production; it does not add a programme. When this file and the stylesheet disagree, the stylesheet and its law tests are the truth and this file is corrected.

## 1. The approved reference: Members

`pages/commander/members.js` is the approved reference page. Compare any staff page with it at 390px and 1440px:

- One image masthead at the top (section 2), nothing boxed around it.
- Page body on the deep ink ground (`--sd-ink`), never a flat grey.
- Panels and the member table on the satin face: the `--sd-navy` material (satin weave grain plus a lit upper-left and a shaded lower-right) with a raised edge and a lower cast shadow (section 3).
- Keys (Add Member, Scan, Import, Export, Full Profile) on the `--sd-control` face with `--sd-key-depth`; the one primary action may use `--sd-cobalt`.
- Quick filter chips are keys too: raised, and the selected one turns cobalt while staying raised; never flat.
- Table rows (`.cmd-satin-table`) each carry `--sd-row-depth`, so a row reads as a strip laid on the panel, not a ruled line.
- Search and text fields are sunk (`--sd-field-depth`): inset first, a thin lit lip below.
- Status and membership pills keep their category colour; the satin rules add depth, never repaint the meaning.

`.cmd-members` scopes the few Members-only adjustments in `styles/commander-smarterdesign.css` (filter key size and padding at 768px and up).

## 2. The masthead: one bezel

Every staff route with an entry in `src/components/commander/shared/pageHeaders.js` gets exactly one masthead, rendered once by `CommanderImageHeader.jsx` (through `CommanderLayout`'s `PageHeaderSlot`, or by `pages/_app.js` on standalone staff routes).

- One frame owns the raised edge: the `::after` of `.cmd-sd-header` paints `materials/satin-bezel.webp` as a border image plus the inset highlight. The host has no border and no inset shadow, only the lower cast shadow. A second outline (host border, wrapper frame, page bar frame) is the defect reported on Staff and is refused by the census.
- Left: the page seal in its circular chrome frame. Then the page name in bold italic Arial with the silver gradient fill. Right: the scene, `object-fit: contain` and `mix-blend-mode: screen`, never cropped or masked, kept inside the bezel.
- The painted "?" in the upper right is the page's only help key (`PageHelp embedded`). No return link inside the frame.
- The title shows the page name alone (no venue or section prefix unless the registry gives a `parent`).
- Title size: long names step down so they fit one line at 360 to 430px, never below 1.05rem and never truncated (`headerTitleFit.js`, `--cmd-title-em`, container query units on `.cmd-sd-header__copy`; PR #380). Desktop keeps the normal size.
- The masthead wrap is at most 1600px wide with the `--cmd-sd-gutter` side padding, and the page content frame below it takes the same outer edges.

## 3. Raised edge and lower cast shadow

Every satin surface is lit from above: a light inset line on its top edge (the raised edge) and a dark shadow falling below it (the cast shadow). Both are required. An inset-only outline or a soft haze is not the Members look.

| Surface | Face | Depth | Notes |
| --- | --- | --- | --- |
| Panels, cards, page bars, toolbars | `--sd-navy` | `--sd-panel-depth` | `bg-[#0A1829]` and `.cmd-card` containers with a border or radius pick this up from the skin. |
| Dialogs and sheets | `--sd-navy` | `--sd-panel-depth` plus a deeper drop (`0 16px 42px`) | Covers `dialog`, `[role="dialog"]`, and the first child of a full-screen `[role="dialog"].inset-0` backdrop. The backdrop itself stays flat. |
| Menus (global menu panel, standalone approved menu) | `--sd-navy` | `--sd-panel-depth` plus a side drop on the drawer | Each menu item is a key (`--sd-key-depth`). |
| Keys and buttons | `--sd-control`, primary `--sd-cobalt`, danger `--sd-danger-key` | `--sd-key-depth` | Selected tabs, chips and `aria-pressed`/`aria-current` keys turn `--sd-cobalt` and stay raised. A key while it is being pressed (`:active`) sinks to inset only (`inset 0 2px 5px`). |
| Chips and pills | category colour kept | `--sd-row-depth` (shallower than keys) | Applied by the staff-relief sheet inside the staff workspace. |
| Table rows and header cells | row strip | `--sd-row-depth` | `.cmd-sd[data-staff-workspace] table` and `.cmd-satin-table`. |
| Fields | dark well | `--sd-field-depth` | Focus adds the ice ring `0 0 0 2px #86daff88`. |

Pages that paint with inline `style={{ background: ... }}` are matched by their serialised colour in `commander-smarterdesign.css` and get the material with `!important` on the material only, never on layout.

Print is the exception to all of the above: under `@media print` every satin face, bezel, shadow, glow and dark fill drops and staff pages print black on white (`styles/commander-print.css`; PR #382).

## 4. Files and variables

| File | Owns |
| --- | --- |
| `styles/smarterdesign.css` | The shared primitives and tokens: `--sd-ink`, `--sd-surface`, `--sd-text`, `--sd-silver`, `--sd-ice`, `--sd-line`, `--sd-type`; `.sd-masthead`, `.sd-panel`, `.sd-button`, `.sd-tabs`, `.sd-metric`; the painted help key and its `@layer sd-header-help`. |
| `styles/commander-smarterdesign.css` | The Commander skin: materials `--sd-grain` (`materials/satin-weave.webp`), `--sd-navy`, `--sd-control`, `--sd-cobalt`; depths `--sd-panel-depth`, `--sd-key-depth`, `--sd-row-depth`, `--sd-field-depth`; the masthead (`.cmd-sd-header*`, bezel, scene, seal, title); panels, keys, fields, dialogs, menus, tables, the inline-colour bridge, the content frame. |
| `styles/commander-staff-relief.css` | Staff-workspace-only relief (`.cmd-sd[data-staff-workspace]`): chips, dialog keys, camera and scanner actions, confirm modal faces. Screen only. |
| `styles/commander-device-materials.css` | Device surfaces (TV, tablets, kiosk bands and sheets), standalone material (`[data-standalone-material]`) and the `--sd-danger-key` face. Mostly screen only; its few unconditional staff rules are reset for print. |
| `styles/commander-print.css` | The print reset (layered, imported last). |
| `styles/materials/` | `satin-face.webp` (masthead face), `satin-bezel.webp` (the one bezel), `satin-weave.webp` (grain), `satin-toolbar.webp`, `satin-row.webp`. |
| `src/components/commander/shared/CommanderImageHeader.jsx`, `pageHeaders.js`, `headerSceneVariants.js`, `headerTitleFit.js` | Masthead markup, the route registry (title, art, seal, parent), responsive scene sizes, title fit. |
| `public/images/smarterdesign/headers/` | `<art>-seal.webp`, `<art>-scene.webp`, `<art>-scene-640.webp`. |

`pages/_app.js` imports the sheets in this order: `globals.css`, `single-field-focus.css`, `smarterdesign.css`, `commander-smarterdesign.css`, `commander-staff-relief.css`, `commander-device-materials.css`, `commander-print.css`.

## 5. Shared satin components and the flat-button ratchet (Lane B)

> **Reserved for Lane B.** Lane B is adding shared satin components in `src/components/commander/shared` (and migrating ConfirmModal, PageHelp, dashboard, tables, waitlist desk, floor, tournaments and members onto them), a flat-button lint ratchet, and a route/popup registry. Their API, usage rules and the ratchet's command and allowlist are documented here by that lane when it merges. Until then this section intentionally names no component or prop: do not invent one from this file.
>
> - Components and props: _to be filled by Lane B_
> - When to use a component instead of the skin's class rules: _to be filled by Lane B_
> - Flat-button ratchet (command, allowlist, how it may only shrink): _to be filled by Lane B_
> - Route/popup registry: _to be filled by Lane B_

## 6. Required checks

A change to a satin surface is not done until these pass on the exact candidate and, after deploy, in production.

- **Unit and law tests** (`npm test`, required `build` check): `tests/unit/smarterdesign.law.test.js` (skin loaded, materials present, no chrome border images, one painted "?", no return link in the frame), `smarterdesignPolish.law.test.js` (Title Case, content frame equals masthead frame, minimum text size on dense pages), `headerLayoutTitle.law.test.js` (page name alone), `headerTitleFit.law.test.js` (title fit, PR #380), `printPlain.law.test.js` (print, PR #382), `staffScreensSpeed.law.test.js` (asset prefix, first-load budget wiring), `staffHeadersCensus.law.test.js` (the census is wired, blocking and covers every route).
- **Staff census** (`tests/e2e/staff-headers.spec.ts`, run by the Login Bridge Probe workflow against production, signed in as the probe account): every non-redirect staff route shows its masthead or its PIN/admin gate, no application or page errors, and:
  - `expectRaisedEdge`: the surface (masthead, menu control, menu panel and items, help sheet and its keys, club page reminder) has at least one inset shadow with y >= 1 (the raised edge) and one outer shadow with y >= 2 (the cast shadow). For the masthead the inset is read from the bezel `::after`.
  - `expectWholeHeaderScene`: scene loaded, `object-fit: contain`, no mask, no host border, no host inset, the bezel is `satin-bezel`, it sits on the outer edge, the scene stays inside it, and the header does not overflow the viewport.
  - Screenshots `<route>-header-390.png` / `-1440.png` (plus help and menu shots) in the `staff-header-screenshots` artifact.
- **Local prechecks before push**: `npm test`, `NEXT_TELEMETRY_DISABLED=1 npm run build`, `node scripts/check-first-load-budget.mjs`, `npx eslint -c eslint.undef.config.mjs src pages`, and the pre-push hook.

## 7. Delivery rule

Follow `PUBLISHING.md`. A satin change ships as: owned branch, one changelog file in `docs/changelog/`, local prechecks, PR, required `build` green on the exact head, protected squash merge, Vercel production deployment READY for the merge commit (or a later main commit that contains it), `https://commander.smarter.poker/api/health` reporting that commit, then the live census: download `staff-header-screenshots` from the Login Bridge Probe run on the merge commit (`gh run list -R Smarter-Poker/smarter-poker-commander --workflow=login-bridge-probe.yml`, `gh run download <id> -n staff-header-screenshots`) and look at the 390px and 1440px shots of every affected route. A green build or a merged PR is not the finished change; the live census is.
