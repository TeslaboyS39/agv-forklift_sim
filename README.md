# AGV Forklift Sim

A single-page 3D simulation of an **AGV forklift in a warehouse**. Enter warehouse, AGV and pallet parameters and the slot and aisle layout is generated automatically. You can then drive the AGV yourself, or queue automatic tasks, to pick, move and stack pallets with consistent kinematics and collision.

Static HTML/CSS/JS (ES modules, Three.js). No build step and no backend. The UI is in English by default, with Indonesian available.

![AGV Forklift Sim screenshot](docs/screenshot.png)

## Features

- **Warehouse layout from parameters.** Area size, aisle width, box gap, maximum stack height and initial fill percentage determine the pallet slots, the aisles, and the cross-aisles at both ends of the warehouse.
- **Live layout preview** in the setup form: the 2D map is redrawn as you change parameters, with live errors and warnings and the AGV's start position.
- **Charging stations.** Click near a wall next to an aisle in the preview to add a station (up to 8). Click a station to remove it. A station is a wall-mounted charging pile plus a parking bay where the AGV parks parallel to the wall (side charging contacts). If the clicked spot doesn't fit, the station slides to the nearest valid position along the wall. Stations that no longer fit after a parameter change turn red and block the start. The pile is a real obstacle for collision and route planning, and the AGV starts parked at station 1.
- **Battery model.** State of charge (SOC), state of health (SOH), nominal capacity and voltage. Power draw is computed every physics step:
  - auxiliary load (controller, sensors) of 250 W
  - traction: rolling resistance plus acceleration of AGV + load mass, with 85% drive efficiency and no regenerative braking
  - lifting: (load + 150 kg carriage) × g × lift speed, with 60% hydraulic efficiency; lowering is free

  Usable energy is capacity × SOH, and SOH fades slowly with equivalent full cycles (about 0.0067% per cycle). Below 5% SOC the BMS limits speed and lift to 30% (limp mode); at 0% the AGV stops. The AGV charges whenever it is parked at a station: full charger power up to 80% SOC, then a tapering (CC-CV) phase, with 93% charging efficiency.
- **Automatic charging.** When SOC drops below *Go to charger below*, a task that is not yet carrying a pallet is **held**, and the AGV drives to the nearest station, parks with two-stage docking, and charges up to *Resume work at*. It then continues the held task. A task already carrying a pallet is finished first. The **Go to charger** button in the Energy panel sends the AGV to charge to 100% at any time. Both thresholds can also be changed live.
- **Energy panel:** SOC with threshold markers, estimated runtime or time to full, power, current, SOH, cycles, energy used and charged, number of charging sessions, time on charger, and average energy per task. Each task also records its own energy use in kWh.
- **Simulation speed** 1×–50× and pause, for long shift simulations. If the PC cannot keep up, the simulation slows down instead of skipping physics steps.
- **Parameter validation.** Impossible values (for example an aisle narrower than the AGV) are errors. Values that make operation difficult (for example an aisle too narrow for a 90° turn into a slot) produce warnings.
- **Forklift-style steering:** steered rear wheels and a fixed front drive axle, with acceleration, braking and rolling friction.
- **Collision detection** between the body, forks and load and the pallets and warehouse walls.
- **Physical picking.** The forks must be aligned with the pallet (±10° tolerance), at pocket height, and inserted at least 60%. Lifting a lower pallet also carries the stack above it.
- **Physical placing.** The load is lowered until it rests on the floor or a stack, then releases. Unstable positions (center of gravity outside the stack below) are rejected.
- **Mass and lift capacity.** Each box has a random mass within the configured range, plus 25 kg for the pallet. Effective capacity drops when the load's center of gravity is farther out than the rated load center (capacity × rated LC / actual LC), and by 5% per meter above a 3 m lift height. Loads over capacity are refused when lifting.
- **Mass-dependent dynamics:** acceleration and braking scale with total mass (AGV + load), lift speed drops by up to 35% at full load, and the stability check uses actual masses.
- **AGV safety features:** speed is limited automatically when the forks are high or carrying a load, and the AGV brakes automatically when a turn risks tipping.
- **Row-Bay-Level addresses** (for example `B-07-2`): lettered rows, numbered bays, levels counted from the floor. Slot codes are painted on the floor in front of each slot, and row letters at both ends of each row.
- **Warehouse map (minimap)** with slots colored by stack height and the AGV's position. Click a slot on the map or in the 3D scene to see its address, per-level contents and weights, total stack weight, and distance from the AGV.
- **Addressed notifications** when a pallet is picked or placed, for example "Pallet picked from A-05-1".
- **Automatic mode (task queue).** Enter tasks as "from address X to slot Y" (for example `A-05-2 → C-10`), or click a slot and use *Set as source/destination*. The AGV plans its own route, picks the pallet, carries it, places it on the next free level of the destination slot, and moves on to the next task.
  - **Hybrid A\*** route planner that respects rear-steer kinematics (forward/reverse, multi-point maneuvers in narrow aisles), with collision checks for the AGV footprint plus forks or load.
  - **Pure pursuit** path following, two-stage docking (approach, check alignment, back up and retry if not straight, then enter), and automatic recovery when bumped (back off a little, then replan).
  - Checks when a task starts: the pallet exists, it is within capacity, and the destination stack stays within the maximum level and lift height.
  - The route is drawn on the 3D floor and on the map, with the source slot (green) and destination (purple). Pressing a drive key pauses automatic mode.
  - **Routing mode:** *Shortcut* (time priority) may cut through empty slots. *Strict aisles* (safety priority) treats every slot area, empty or not, as off-limits, so the AGV only drives on aisles and cross-aisles. Set it in the setup form, or switch it at any time in the task panel; the change applies from the next route plan.
  - **Duration and distance per task**, plus a summary (tasks done, total and average duration, total distance). When finished tasks used both routing modes, the summary also shows the average for each mode so they can be compared. Duration excludes route planning time, because that depends on the speed of the PC.
- **Docking assistant** showing the address of the pallet ahead, the estimated weight that would be lifted versus capacity, angle, lateral offset, fork height, and how far the forks are inserted.
- **Camera follow / free** with mouse controls (orbit, pan, zoom).
- **CAD-style view cube** in the top-right corner. It follows the camera. Click any face, edge or corner to rotate to that view, drag it to orbit, and use the home button for the isometric view. When looking straight at a face, arrows step to the neighboring face. A compass ring shows N/E/S/W (N = top of the map).
- **Two languages:** English by default, switchable to Indonesian with the **EN | ID** buttons (the choice is saved in the browser).
- **Docked workspace UI** (like engineering tools such as FlexSim or VS Code):
  - an icon rail on the left opens one panel at a time: Tasks, Energy, Controls; clicking the active icon hides the panel
  - an AGV inspector on the right with collapsible sections: Drive, Forks, Docking assistant, Selected slot
  - the 3D viewport fills the rest of the window, with the view cube and a toggleable warehouse map as overlays
  - a status bar at the bottom

  Panel choices are saved in the browser.
- **Industrial-style look:** dark theme with safety-yellow accents, a concrete floor with aisle markings, and hazard-striped walls.

## Getting started

Open this folder in VS Code and start **Live Server** (the port is set to 5503 in `.vscode/settings.json`), then open `http://127.0.0.1:5503/index.html` in a modern browser (Chrome, Edge, Firefox). Any other static server works too. The JavaScript is made of ES modules, so `index.html` **cannot** be opened by double-clicking (`file://`), because browsers block modules loaded from `file://`.

There is no build step and nothing to install. An internet connection is needed to load Three.js from a CDN.

1. Fill in the **Simulation Setup** form (sizes in meters, masses in kg). The defaults are ready to use.
2. Click **Start Simulation**.
3. For automatic mode, fill in **From** and **To** in the *Tasks* panel (first icon on the left rail), click **Add**, then **Start auto**. Any number of tasks can be queued.
4. Or drive the AGV with the keyboard (see the table below). The gear icon at the bottom of the rail reopens the form to change the configuration.
5. Use the speed buttons in the top bar (1×–50×) to run long simulations faster, and the Energy panel to watch the battery.

### Controls

| Key | Action |
|---|---|
| `W` / `S` or `↑` / `↓` | Forward / reverse |
| `A` / `D` or `←` / `→` | Steer |
| `Space` | Brake |
| `Shift` (hold) | Precision mode (slow) |
| `R` / `F` | Raise / lower forks |
| `1`–`9` | Forks to level n automatically |
| `C` | Camera follow / free |
| Mouse | Orbit (left), pan (right), zoom (wheel); click a slot to see its contents |

**Pick a pallet:** press the level number (for example `1` for the floor), align the AGV with the pallet until the indicator shows ✓, drive in until the forks are fully inserted, then press `R`.
**Place a pallet:** position the load above an empty floor spot or a stack, hold `F` until the load releases, then back out.

## Parameters

| Parameter | Default | Notes |
|---|---|---|
| Storage area (L × W) | 30 × 20 m | Warehouse bounds, also the collision bounds |
| Aisle width | 4 m | At least AGV width + 0.2 m. Automatic mode needs room to turn the AGV while carrying a pallet (about 3.6 m with the defaults); below that a warning is shown |
| Gap between boxes | 0.3 m | Gap between pallet slots |
| Max stack height | 3 | 1–9 levels; sets the maximum lift height |
| Initial fill | 55 % | Percentage of slots filled at start |
| Routing mode | Shortcut | *Shortcut* may cross empty slots; *Strict* drives on aisles only. Can also be switched live in the task panel |
| AGV dimensions (L × W × H) | 1.8 × 1.0 × 1.4 m | |
| Max speed | 1.5 m/s | Reverse is limited to half |
| AGV mass (unloaded) | 2800 kg | Determines how much a load slows acceleration and braking |
| Lift capacity (rated) | 1500 kg | Valid at the rated load center |
| Load center (rated) | 0.6 m | Distance from the fork face to the load's center of gravity at which the rated capacity applies |
| Pallet size (L × W) | 1.2 × 0.8 m | Forks enter along the long side |
| Pallet height | 0.15 m | At least 0.10 m so the forks have pocket space |
| Box height | 0.9 m | |
| Box mass (min – max) | 150 – 500 kg | Each box gets a random mass in this range; an empty pallet adds 25 kg |
| Charging stations | 1 (west wall, middle) | Placed by clicking in the layout preview; must sit against a wall next to an aisle |
| Battery capacity (nominal) | 20 kWh | Usable energy = capacity × SOH |
| Nominal voltage | 48 V | Used to show battery current |
| Initial SOC | 100 % | State of charge at start |
| State of health (SOH) | 100 % | 50–100 %; fades slowly with use |
| Charger power | 6 kW | Tapers above 80 % SOC |
| Go to charger below | 25 % | Automatic mode holds the task and charges when SOC drops below this; can be changed live |
| Resume work at | 80 % | Charging stops and the held task continues at this SOC; must be higher than the threshold above |

## Limitations

- Physics is a fixed-step (120 Hz) kinematic model, not a full physics engine. Pallets cannot fall or tip over, and unstable placements are rejected.
- Automatic mode is for a single AGV, running tasks one after another. Routes are planned against stationary pallets (no moving obstacles), and pallets placed at an angle (> 4°) must be picked manually.
- Route planning takes about 0.2–0.5 s per route; the AGV pauses briefly while planning.
- The routing mode only affects automatic mode; manual driving is not restricted.
- The battery model is an energy balance (no voltage sag, temperature or cell model). The charging trip uses the nearest station by straight-line distance, not by route length.
- The view cube has no roll arrows, because the main camera always keeps the floor level.
- The layout is floor block stacking only; there are no multi-level racks yet.

## Repository layout

```
index.html               Page markup: setup form, top bar, icon rail + dock panels, viewport, inspector, status bar
css/style.css            All styles (dark industrial theme)
js/main.js               Entry point: form, buttons, main loop (fixed-step physics + render)
js/config.js             Reads and validates parameters, derived AGV/pallet dimensions
js/chargers.js           Charging stations: wall snapping, validation, pile and parking geometry (pure functions)
js/preview.js            Live 2D layout preview and charger placement in the setup form
js/battery.js            Battery model: power draw, charging, SOH fade, BMS limits (pure functions)
js/energy-ui.js          Energy panel, battery chip and inspector battery readout
js/layout.js             Warehouse layout: aisles, rows and pallet slots with their codes (pure functions)
js/address.js            Row-Bay-Level addresses: slot lookup by position, stack contents per slot
js/constants.js          Physics and geometry constants
js/geometry.js           2D geometry: OBB, SAT collision tests, pose transforms (pure functions)
js/physics.js            AGV kinematics, collision, picking/placing pallets (no Three.js)
js/world.js              Builds the scene: floor, walls, markings, initial pallets, AGV
js/agv-model.js          3D model of the AGV forklift
js/view.js               Syncs physics state to meshes every frame
js/hud.js                Telemetry panel, docking assistant, notifications
js/i18n.js               Two-language UI text (en/id) and the language switch
js/viewcube.js           CAD-style camera orientation cube
js/planner.js            Hybrid A* route planner + occupancy grid and distance field (no Three.js)
js/autopilot.js          Task queue, validation, docking state machine, path follower (no Three.js)
js/tasks-ui.js           Automatic tasks panel
js/path-view.js          Route line on the 3D floor
js/minimap.js            2D warehouse map
js/selection.js          Slot picking in the 3D scene, marker, slot info panel
js/camera.js             Camera follow / free
js/input.js              Keyboard input
js/graphics.js           Renderer, scene, camera, orbit controls, lighting
js/scene-utils.js        Three.js helpers and procedural textures (concrete, hazard)
js/utils.js              General helpers
docs/screenshot.png      Screenshot for this README
.vscode/settings.json    Live Server port (5503)
LICENSE                  MIT license
```

## Attribution

- 3D rendering: [Three.js](https://threejs.org) r128 and OrbitControls, MIT license

## License

The application code is licensed under the [MIT](LICENSE) license.
