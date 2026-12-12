# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Running

Static HTML/CSS/JS with ES modules and Three.js r128 from a CDN (import map in `index.html`). No build step, no package manager, no test suite, no linter.

- Serve the folder with any static server (VS Code Live Server is configured for port 5503 in `.vscode/settings.json`), then open `http://127.0.0.1:5503/index.html`. Opening via `file://` does not work (ES modules are blocked).
- Example without VS Code: `python -m http.server 5503`.
- Needs internet access for the Three.js CDN.

### Testing / debugging hook

`main.js` exposes `window.__agvSim` for console or headless-browser testing: `S` (live state), `keys`, `step(dt)` (one fixed sim step), `addTask(from, to)`, `startAuto()`, `pauseAuto()`, `requestCharge()`, `setSimSpeed(v)`, `findCollision(pose, forkY)`, `agvShapes(pose, forkY)`, `selectSlot(slot)`. Use this to drive the sim deterministically instead of simulating keystrokes. The sim only runs after the setup form is submitted (**Mulai Simulasi**).

## Conventions

- **All user-facing text goes through `js/i18n.js`**: add a key to both the `en` and `id` dictionaries and call `tr('key', { param })` (`{param}` placeholders). Static markup uses `data-i18n` (innerHTML), `data-i18n-ph` (placeholder) and `data-i18n-title`. English is the default; the choice is stored in `localStorage` (`agvSim.lang`). Text built at runtime must be refreshed in the `onLangChange` handler in `main.js`. The function is named `tr`, not `t`, because `t` is a common local name (tasks, tines, time).
- Code comments are in Indonesian; README.md is in English.
- Units are SI (m, s, rad, kg). Tunable physics constants live in `js/constants.js`; autopilot and planner tuning constants are at the top of `autopilot.js` / `planner.js`.
- 4-space indentation, plain ES modules, no framework.
- README.md documents features, parameters, and controls. Update it when behavior or parameters change.

## Architecture

**One mutable state object `S`** is created by `world.js:buildWorld(cfg, layout)` and passed to every subsystem. It holds `cfg`, `layout`, `dim` (derived dimensions from `config.js:deriveDims`), `agv` (pose `x,z,yaw`, `v`, `steer`, `forkY`), `loads[]`, `carried[]`, `events[]`, `auto` (autopilot), `ctrl`, `forkTarget`, and more. Changing parameters rebuilds `S` from scratch.

**Pure simulation vs. rendering split.** `physics.js`, `planner.js`, `autopilot.js`, `geometry.js`, `layout.js`, `address.js` do not import Three.js and only read and mutate `S`. Three.js lives in `graphics.js`, `world.js`, `agv-model.js`, `view.js`, `path-view.js`, `selection.js`, `scene-utils.js`. Keep the pure modules Three.js-free.
- Physics marks loads `L.dirty = true` (through `settleLoad`) when they move; `view.js:syncVisuals` copies state to meshes once per frame.
- Physics pushes pick/place events into `S.events` as plain data; `main.js:drainEvents` turns them into addressed notifications. Physics does not format UI text for these events.

**Main loop (`main.js`).** Fixed timestep `DT = 1/120` with an accumulator. Each step runs `tickAuto(S, dt)`, then `step(S, keys, dt)`. Render, minimap and path view update every frame. HUD, slot info and task UI update every 5th frame.

**Control flow between autopilot and physics.** The autopilot never moves the AGV directly. It writes `S.ctrl = { steer, speed }` and `S.forkTarget`. When `S.ctrl` is set, `physics.step` ignores the keyboard and tracks those targets with the same kinematics, collision, and pick/place rules as manual driving. A manual key press calls `pauseAuto`. Anything the AGV can do in auto mode must therefore also be physically valid in manual mode.

**Coordinates (`geometry.js`).** World plane is XZ, `rotation.y = yaw`. Local forward +X maps to world `(cos yaw, -sin yaw)` and local right +Z to `(sin yaw, cos yaw)`. Use `toWorld` and `obb` rather than hand-rolled trig. Collision is 2D OBB/SAT plus a Y-interval overlap check per part (body+mast, two tines, carried loads). Aligned tines (within `ALIGN_TOL`) may enter the pallet pocket below `pocketTop`. The AGV pose is the **front (drive) axle**; the rear wheels steer.

**Loads and stacking.** Each pallet+box is one `load` with a `bottom` height and a `supportedBy` link to the load below. Picking up a lower load carries the chain above it (`collectChain`). Lift capacity is derated by load center and lift height (`effectiveCapacity`).

**Charging stations (`chargers.js`, `preview.js`).** Stored as `{ wall: 'N'|'S'|'W'|'E', t }` (position along the wall, N = -Z). `chargerGeom` derives the pile OBB and the parking pose (AGV parallel to the wall, `PARK_GAP` from the pile; keep it above the planner margin or planning from the parked pose fails). Placed in the setup-form preview, passed in as `cfg.chargers` and validated in `validate()`. `buildWorld` turns them into `S.chargers` and `S.obstacles` (pile OBB + height). Static obstacles are checked in `physics.findCollision` and stamped into `planner.buildOccupancy` like pallets. The AGV starts at charger 1's parking pose.

**Battery (`battery.js`, `energy-ui.js`).** `S.batt` is created in `buildWorld`; `tickBattery` runs in `simStep` after `physics.step` and derives power from the change in `v` and `forkY` since the last step. It charges whenever `chargerAt(S)` finds the AGV parked at a station. `physics.stepDrive`/`forkVelocity` multiply their limits by `S.batt.speedFactor`/`liftFactor` (BMS limp mode / empty).

Charging in auto mode lives in `autopilot.js` as a separate job `S.auto.charge` (phases `lower → plan → go → dock → settle → charging`), run by `tickCharge` before the task job.
- Below `cfg.chargeAt`, a task in a `HOLDABLE` phase moves to `S.auto.held` (status `'hold'`) and is restored when the charge job ends.
- A task already carrying a pallet finishes first.
- Docking is two-stage: plan to a pose `CHARGE_PRE` along the wall from the parking pose, then `lineTick` straight in.

**Main loop sim speed.** `main.js` multiplies frame time by `simSpeed` (1–50×) and caps physics work at `STEP_BUDGET_MS` per frame, dropping the rest.

**UI layout.** Docked workspace in `index.html`:
- `#topbar`
- `#rail` (icon buttons with `data-pane`)
- `#dock` with one `.pane.on`
- `#viewport` with `#container`, view cube, `#mapOverlay`, toast/notice
- `#inspector` (`<details>` sections)
- `#statusbar`

The renderer sizes itself to `#container` with a ResizeObserver, not to the window. Rail/dock/map state is in `localStorage` (`agvSim.ui`).

**Layout and addressing.** `layout.js:computeLayout(cfg)` is pure and produces aisles and slots with row letters and bay numbers. `address.js` maps positions to `Row-Bay-Level` codes (e.g. `B-07-2`) and gives stack contents per slot. `config.js:validate` returns `{ errors, warnings, layout }`; errors block the start, warnings are shown as notices.

**Autopilot (`autopilot.js`).** A task queue; each job is a phase state machine (`plan-pick → go-pick → … insert/lift/retract → plan-place → go-place → … place → retract`). It resolves addresses and checks capacity and stack limits up front, then uses two-stage docking (approach, check alignment, back up and retry, insert) and replans when bumped (`MAX_REPLAN`). Path following is pure pursuit.

**Planner (`planner.js`).** Hybrid A* over (front-axle x, z, yaw) with forward/reverse primitives and rear-steer kinematics. It uses an occupancy grid with a distance field and a footprint checked against sampled points (body plus forks or carried load). `planPath` is a **generator**. `tickAuto` advances it for about 6 ms per frame so the UI never freezes, and retries with a smaller margin and larger expansion budget (`PLAN_TRIES`) when the first attempt fails. It plans against static pallets only. Routing mode `S.cfg.routeMode` (`'shortcut'` | `'strict'`) is applied inside `buildOccupancy`: in strict mode `blockStorage` marks every slot area as occupied, except slots the AGV currently overlaps so it can back out after docking. It can be switched live from the task panel and takes effect at the next plan.
