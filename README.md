# <img src="docs/logo.svg" width="36" alt=""> Forkcast

**Forkcast** (formerly *AGV Forklift Sim*) is a single-page 3D simulation of **AGV forklifts in a warehouse**: plan the layout, run a fleet through a full shift, and see the throughput, the bottlenecks and the cost per pallet before buying anything. Enter warehouse, AGV and pallet parameters and the slot and aisle layout is generated automatically. You can then drive the AGV yourself, or queue automatic tasks, to pick, move and stack pallets with consistent kinematics and collision.

Static HTML/CSS/JS (ES modules, Three.js). No build step and no backend. The UI is in English by default, with Indonesian available.

![Forkcast screenshot](docs/screenshot.jpg)

## Features

- **Home page.** The app opens on a start screen, like a desktop design tool: **New project** (default warehouse), **Open file** (an exported setup `.json`), three **templates** (starter warehouse, two-AGV fleet, rack warehouse), **Recent projects** with a layout thumbnail and the last shift's KPIs (open in the setup form, or ▶ run directly), and **About**. Projects are saved in the browser when a simulation starts; there is no account or server. The house icon on the rail (or **Home** in the setup form) goes back; the running session is paused and **Back to simulation** resumes it. The project name is edited at the top of the setup form and shown in the top bar.
- **Warehouse layout from parameters.** Area size, aisle width, box gap, maximum stack height and initial fill percentage determine the pallet slots, the aisles, and the cross-aisles at both ends of the warehouse.
- **Live layout preview** in the setup form: the 2D map is redrawn as you change parameters, with live errors and warnings and the AGV's start position.
- **Charging stations.** Click near a wall next to an aisle in the preview to add a station (up to 8). Click a station to remove it. A station is a wall-mounted charging pile plus a parking bay where the AGV parks parallel to the wall (side charging contacts). If the clicked spot doesn't fit, the station slides to the nearest valid position along the wall. Stations that no longer fit after a parameter change turn red and block the start. The pile is a real obstacle for collision and route planning, and the AGV starts parked at station 1.
- **Flexible layout** in the preview:
  - The **Aisle** tool: drag over bays to turn them into a cross-aisle that splits rows into islands. It covers the bay columns and rows you touch, widened to at least one aisle width, so it can cut through all rows or only some of them. The other bay numbers stay the same. Click an aisle to remove it.
  - The **Storage** tool: drag a box over cells. Starting on a storage slot removes the slots under the box (open floor the AGVs may drive on); starting on an empty cell adds removed slots back; starting on a zone slot turns zone slots back into storage. Use it to shape C- or U-shaped storage blocks. Removed cells show as faint dashed outlines while the tool is active.
  - The **No-go** tool: drag a rectangle for a people-only area (packing benches, walkways). In 3D it is a red hatched floor with a yellow fence. The fence is a physical obstacle, so the planner routes around it and manual driving is blocked too. Slots under it are removed. Click an area to remove it.
  - **Random layout** draws a new warehouse size, island lengths (some aisles cut only half of the rows) and 0–2 no-go areas, and retries until the layout is valid. Zones and chargers go back to their defaults. **Clear** removes the extra aisles, no-go areas and removed storage cells.
  - **Undo** (or Ctrl+Z) reverts the last layout change: chargers, zones, racks, aisles, no-go areas, storage cells, random layout and imports.
  - A warning lists the slots whose access aisle is blocked by a no-go area.
- **AGV fleet (1–6 AGVs).** Set *Number of AGVs* in the setup form. Each AGV needs its own charging station: it starts there and parks there when idle, so idle AGVs don't block aisles. While parked it also tops up its battery (opportunity charging); a parked AGV leaves as soon as work comes in and its SOC is at least 10 points above the charge threshold.
  - All AGVs share one task queue: a free AGV takes the next waiting task. The shift dispatcher takes the most urgent work (longest wait) and gives it to the free AGV that can reach it first: the score is the waiting time minus the AGV's travel time to the pallet (aisle distance |dx| + |dz| at 0.8 m/s, an estimate rather than a planned route). An AGV below the charge threshold gets no new work and goes to charge. A task booked for one AGV that is not picked up within 20 s is released to the whole fleet. Slots used by an active task are reserved, so two AGVs never work on the same slot.
  - **Route claims:** a new route may not cross another AGV's body, the rest of a moving AGV's route, or the back-out space of an AGV that is docking. If no such route exists, the AGV waits where it is and tries again every 4 s (up to about a minute).
  - Bays next to a slot that an active task uses are also reserved, because a docking AGV blocks the front of the neighbouring bays.
  - Other AGVs are physical obstacles. Each AGV has a safety field along the next stretch of its own route (stopping distance + 0.7 m) and stops when another AGV is in it.
  - Traffic rules with a fixed priority: a loaded AGV outranks an empty one, then the lower number wins. When two AGVs wait for each other, the lower-priority one gives way after 3 s by pulling aside to a free spot off the other's route, then replans its task. A one-sided wait (the AGV ahead is docking, for example) ends after 10 s with a detour that treats the other AGVs and their remaining routes as obstacles. If both still wait after 25 s, the higher-priority AGV also gives way, so a deadlock cannot last.
  - **Recovery.** **Recover AGV** in the task panel handles a stuck AGV the way fleet software does: stop, back out of the contact (or creep forward if the space behind is blocked), return the job to the queue (a pallet already on the forks keeps going to its destination), and continue in automatic mode. During a shift a **watchdog** does the same on its own when an AGV with a job has not moved (body or forks) for 90 s, so a shift no longer stalls until someone steps in.
  - After a failure next to a slot, the AGV backs out straight before taking new work, and gets a 15 s cool-down.
  - The chips in the top bar show every AGV with its number, status color and SOC bar. Click one (or press `[` / `]`) to select it: the HUD, energy panel, camera, route display and keyboard driving follow the selected AGV. In 3D each AGV carries a number plate. The map shows all of them, with the selected one outlined in white.
  - The shift report has an **AGV filter** (All, AGV 1, AGV 2, ...) for the AGV metrics: tasks, utilization, distance, energy, traffic, the throughput and AGV-state charts, battery SOC, the heatmap and the ABC / per-flow tables. Warehouse metrics (pallets, orders, lead times, capacity) stay site-wide. A per-AGV table lists tasks, work / charge / idle share, distance, traffic wait, yields and charger queue time. The task list shows which AGV ran each task.
  - Fleet KPIs: **fleet utilization**, **traffic delay** (time spent waiting for other AGVs: safety-field stops, route-claim retries, pulling aside; also as a share of working time, with the number of yields), **charger queue** (time an AGV needed to charge while every station was taken) and the number of recoveries.
  - A warning appears when there is less than 80 m² of floor per AGV.
- **Export / import setup.** **Export setup** in the setup form saves every parameter, the whole layout and the shift settings to a JSON file. **Import setup** loads it back. Settings kept only in the browser are lost when its cache or site data is cleared, so keep an exported file for long-lived scenarios.
- **Storage formats:** *ground stacking* (block stack), *selective pallet rack*, or *hybrid* (click a slot with the **Rack** tool in the preview to turn its block into a rack: the unbroken run of slots in that row, so a rack never runs across an aisle or removed cells, and two blocks of one row can differ).
  - In a rack, level 1 is on the floor and every higher level sits on a pair of beams. The level pitch is load height + 12 cm beam + 15 cm clearance, so the maximum lift height grows accordingly.
  - Each level holds one pallet, and any level can be picked or filled independently.
  - Uprights (every 3 pallets, in the gaps between slots) and beams are physical obstacles: forks or a load hitting them is a collision.
  - Automatic mode puts a pallet on the lowest free level, or the level you give (`B-07-3`).
  - Rack blocks are never crossed by routes, in either routing mode.
  - Zone slots in a rack row stay floor positions.
- **Operational zones.** In the layout preview, pick a zone tool and click or drag over slots to turn them into:
  - **Inbound** dock lanes: pallets arriving from trucks; these start filled with one level
  - **Outbound** dock lanes: pallets ready to load; these start empty
  - **Staging** areas: the hand-off between people and robots, for packing and recording, or unpacking before putaway; hatched on the floor, start empty

  A new layout starts with default zones on the first row (inbound at the start, staging in the middle, outbound at the end) so the shift simulation works out of the box. The **Storage** tool turns slots back. Zone slots work like any slot (docking, stacking, routing) and get zone codes such as `IN-03-1`, `OUT-01` and `STG-05`; storage slots keep their row-bay codes. A dock door is added automatically on the nearest wall for each group of inbound or outbound slots. In a task, a zone code alone (`IN`, `OUT`, `STG`) lets the AGV choose the nearest loaded slot (source) or the lowest free stack (destination) of that zone when the task starts, for example `IN → B-07` or `A-05-2 → OUT`.
- **Battery model.** State of charge (SOC), state of health (SOH), nominal capacity and voltage. Power draw is computed every physics step:
  - auxiliary load (controller, sensors) of 250 W
  - traction: rolling resistance plus acceleration of AGV + load mass, with 85% drive efficiency and no regenerative braking
  - lifting: (load + 150 kg carriage) × g × lift speed, with 60% hydraulic efficiency; lowering is free

  Usable energy is capacity × SOH, and SOH fades slowly with equivalent full cycles (about 0.0067% per cycle). Below 5% SOC the BMS limits speed and lift to 30% (limp mode); at 0% the AGV stops. The AGV charges whenever it is parked at a station: full charger power up to 80% SOC, then a tapering (CC-CV) phase, with 93% charging efficiency.
- **Automatic charging.** When SOC drops below *Go to charger below*, a task that is not yet carrying a pallet is **held**, and the AGV drives to the nearest station, parks with two-stage docking, and charges up to *Resume work at*. It then continues the held task. A task already carrying a pallet is finished first. The **Go to charger** button in the Energy panel sends the AGV to charge to 100% at any time. Both thresholds can also be changed live.
- **Energy panel:** SOC with threshold markers, estimated runtime or time to full, power, current, SOH, cycles, energy used and charged, number of charging sessions, time on charger, and average energy per task. Each task also records its own energy use in kWh.
- **Shift simulation** (clock icon in the rail). Runs a warehouse shift from a start to an end time without stopping:
  - **Inbound trucks** arrive every *N* minutes with a set number of pallets. The dock door opens and the pallets appear in free inbound slots; if inbound is full, the pallets wait on the truck.
  - **Outbound orders** arrive every *N* minutes for a set number of pallets. **Outbound trucks** come every *N* minutes, open the door and take every finished pallet from the outbound slots.
  - **Re-slotting** (clustering) moves one storage pallet to another location every *N* minutes, when the AGV has nothing else to do.
  - **Staging is a people area.** A pallet unloaded from inbound must be **unpacked**, and a picked order pallet must be **packed**, before the AGV may move it on. Each staging slot holds one pallet. A limited number of staging workers handle pallets in arrival order. A bar above the box shows progress (gray while waiting for a worker), and packed pallets get a transparent stretch wrap. Clicking the slot shows the work status.
  - **Fast / medium / slow moving (ABC).** Every pallet has a class: A (20% of pallets, picked 8× as often), B (30%, 3×) or C (50%, 1×). Storage locations are ranked by distance to the nearest staging or outbound slot; the closest 20% are A locations, the next 30% B, the rest C. The *Putaway slotting* setting chooses where putaway goes:
    - *ABC*: the pallet's own class of location, falling back to the nearest class. Re-slotting moves the most misplaced pallet, for example A stock sitting in a C location. The starting stock is already mostly in place (80%).
    - *Nearest free slot*
    - *Random slot*

    In a 3-hour test, ABC cut the average pick-task distance from 42.8 m (random) to 35.0 m.
  - A ±% random variation is applied to every interval and work time.
  - The AGV is dispatched one task at a time across five flows: unload (IN→STG), putaway (STG→storage), pick (storage→STG), load (STG→OUT) and re-slotting (storage→storage). The work that has waited longest goes first, staging is cleared with priority, and battery charging still happens automatically.
  - A failed task is logged and the shift continues. Its pallet and slots are skipped for a while (30 min, 5 min with a fleet) and then tried again: the card shows **Retry** with the attempt number and the time of the next try, and the new task replaces it in the list (no pile of duplicate failures). After 3 failed tries the pallet is marked as needing attention: it stays under **Failed** (red edge) until you release it with ↻. The report shows failed attempts, how many succeeded on a retry and how many need attention. A pallet left on the forks is put down by a recovery task.
  - When a fleet route is blocked, the AGV waits and replans up to 15 times; every third retry uses the smaller planning margin again, so a narrow route is found once the blocking AGV has left.
  - **Pause / Resume** freezes the shift (same as the top-bar pause). **Stop** ends it early. **Reset** puts pallets, the AGV and the battery back to the moment the shift started. The next start then uses the same random seed, so trucks, orders, ABC classes and work times follow the same pattern. Change a parameter, start again, and the report adds a **comparison with the previous run**: the main KPIs with deltas, and which shift parameters changed.
  - The panel shows live KPIs. The **report** has its own view (chart icon on the rail): it covers the workspace instead of a modal, refreshes while the shift runs, and opens by itself at the end of the shift. Before any shift it shows an empty state with a shortcut to the shift panel. It contains:
    - a **cost & ROI estimate** at the top, which turns the technical results into money for finance readers: cost per pallet move for the AGV fleet versus a manual forklift team sized for the same throughput, savings per shift, month and year, and payback. Edit the assumptions in place (currency, electricity per kWh, AGV lease + upkeep per AGV per shift, fleet supervision FTE, operator wage per hour, manual moves per operator-hour, manual forklift cost per shift, shifts per month, one-time AGV setup cost). AGV electricity is the battery energy used during the shift ÷ 90% charger efficiency. The assumptions are saved in the browser and in exported setups.
    - KPI tiles: tasks/hour, AGV utilization, pallets in and shipped, orders ready, dock-to-stock and order-ready lead times (average and p90), distance, energy per task, failures, staging worker utilization and wait for a worker
    - charts: tasks per hour by flow, AGV working/charging/idle time per hour, battery SOC, pallets per zone, waiting work, and a traffic heatmap
    - storage utilization over time, and a capacity table (pallets / positions for storage, IN, STG and OUT at the start and at the end, plus the share of stock in the wrong ABC location) to spot whether the parameters fill or drain the warehouse
    - picks and average pick distance per ABC class
    - per-flow and lead-time tables
    - CSV export of the time series (with SOC and state per AGV for a fleet) and the task log (with the AGV number). The files carry a UTF-8 BOM so Excel shows the → arrows correctly.
- **Simulation speed** 1×–200× and pause, for long shift simulations. If the PC cannot keep up, the simulation slows down instead of skipping physics steps.
- **Parameter validation.** Impossible values (for example an aisle narrower than the AGV) are errors. Values that make operation difficult (for example an aisle too narrow for a 90° turn into a slot) produce warnings.
- **Forklift-style steering:** steered rear wheels and a fixed front drive axle, with acceleration, braking and rolling friction.
- **Collision detection** between the body, forks and load and the pallets and warehouse walls.
- **Pallet types.** *2-way* stringer pallets (forks enter from the two ends only) or *4-way* block pallets (forks also enter from the sides between the block columns), with 3, 4 or 5 stringers / block rows. The forks must fit the openings between stringers or blocks: a tine that hits one is a collision. The fork spread adjusts automatically to center both tines in two symmetric openings, as a fork positioner would. If no opening is wide enough the setup form shows an error. When the clearance is tight, automatic docking uses a stricter alignment tolerance, and the form warns that it may need several tries.
- **Physical picking.** The forks must be aligned with an entry side of the pallet (±10° tolerance), inside the pallet openings, at pocket height, and inserted at least 60%. Lifting a lower pallet also carries the stack above it.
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
  - **Task list filter** (All / Active / Done / Failed, with counts). Active tasks are listed first, then finished ones newest first. A failed or cancelled task has a retry button (↻), and **Retry failed** puts all of them back in the queue. Shift tasks waiting for an automatic retry count as Active; only shift pallets that gave up count as Failed, and ↻ releases them to the dispatcher.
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

1. On the home page, click **New project** (or a template, or a recent project). Fill in the **Simulation Setup** form (sizes in meters, masses in kg). The defaults are ready to use.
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
| `[` / `]` | Previous / next AGV (fleet) |
| Mouse | Orbit (left), pan (right), zoom (wheel); click a slot to see its contents |

**Pick a pallet:** press the level number (for example `1` for the floor), align the AGV with the pallet until the indicator shows ✓, drive in until the forks are fully inserted, then press `R`.
**Place a pallet:** position the load above an empty floor spot or a stack, hold `F` until the load releases, then back out.

## Parameters

| Parameter | Default | Notes |
|---|---|---|
| Storage area (L × W) | 30 × 20 m | Warehouse bounds, also the collision bounds |
| Aisle width | 4 m | At least AGV width + 0.2 m. Automatic mode needs room to turn the AGV while carrying a pallet (about 3.6 m with the defaults); below that a warning is shown |
| Gap between boxes | 0.3 m | Gap between pallet slots |
| Max stack height | 3 | 1–9 levels (stack height, or rack levels); sets the maximum lift height |
| Initial fill | 55 % | Percentage of slots filled at start |
| Routing mode | Shortcut | *Shortcut* may cross empty slots; *Strict* drives on aisles only. Can also be switched live in the task panel |
| AGV dimensions (L × W × H) | 1.8 × 1.0 × 1.4 m | |
| Max speed | 1.5 m/s | Reverse is limited to half |
| AGV mass (unloaded) | 2800 kg | Determines how much a load slows acceleration and braking |
| Lift capacity (rated) | 1500 kg | Valid at the rated load center |
| Load center (rated) | 0.6 m | Distance from the fork face to the load's center of gravity at which the rated capacity applies |
| Number of AGVs | 1 | 1–6. Needs at least as many charging stations. All AGVs share the AGV and battery parameters |
| Pallet size (L × W) | 1.2 × 0.8 m | Forks enter along the long side |
| Pallet type | 2-way (stringer) | 2-way: forks enter from the ends only. 4-way (block): forks can also enter from the sides |
| Stringers / block rows | 3 | 3, 4 or 5. More stringers mean narrower openings; the fork spread follows the openings |
| Pallet height | 0.15 m | At least 0.10 m so the forks have pocket space |
| Box height | 0.9 m | |
| Box mass (min – max) | 150 – 500 kg | Each box gets a random mass in this range; an empty pallet adds 25 kg |
| Storage format | Ground stacking | Ground / Selective rack / Hybrid (rack blocks chosen in the preview). Racks need at least 0.19 m between boxes for the uprights |
| Zones | none | Inbound / Outbound / Staging, painted onto slots in the layout preview |
| Charging stations | 1 (west wall, middle) | Placed by clicking in the layout preview; must sit against a wall next to an aisle |
| Battery capacity (nominal) | 20 kWh | Usable energy = capacity × SOH |
| Nominal voltage | 48 V | Used to show battery current |
| Initial SOC | 100 % | State of charge at start |
| State of health (SOH) | 100 % | 50–100 %; fades slowly with use |
| Charger power | 6 kW | Tapers above 80 % SOC |
| Go to charger below | 25 % | Automatic mode holds the task and charges when SOC drops below this; can be changed live |
| Resume work at | 80 % | Charging stops and the held task continues at this SOC; must be higher than the threshold above |

Shift simulation (Shift panel, saved in the browser):

| Parameter | Default | Notes |
|---|---|---|
| Shift start – end | 08:00 – 16:00 | Shift clock time; an end before the start runs past midnight |
| Inbound truck every | 20 min | Pallets per truck: 2 |
| Outbound order every | 20 min | Pallets per order: 2 |
| Outbound truck pickup every | 30 min | Takes all finished pallets in the outbound slots |
| Re-slotting move every | 30 min | One storage → storage move, done when the AGV is free |
| Unpacking time per pallet | 6 min | Inbound pallet at staging, before putaway |
| Packing time per pallet | 8 min | Order pallet at staging, before loading to outbound |
| Staging workers | 2 | Pallets wait for a free worker; worker utilization is in the report |
| Putaway slotting | ABC | ABC / Nearest free slot / Random slot |
| Random variation | ±20 % | Applied to every interval |

## Limitations

- Physics is a fixed-step (120 Hz) kinematic model, not a full physics engine. Pallets cannot fall or tip over, and unstable placements are rejected.
- Each AGV runs its tasks one after another. Route claims are spatial, not time-based: a claimed route blocks its whole remaining length, so AGVs often wait for each other in shared aisles. Small dock zones limit how many AGVs can be useful: in the test layout (40×26 m, 4 slots per zone, high demand) 1 AGV did 34 tasks/h, 2 AGVs 53/h and 3 AGVs 49–54/h, so the 3rd AGV adds little. Pallets placed at an angle (> 4°) must be picked manually.
- All AGVs in a fleet are identical (same dimensions, speed, capacity and battery).
- Route planning takes about 0.2–0.5 s per route; the AGV pauses briefly while planning.
- The routing mode only affects automatic mode; manual driving is not restricted.
- The battery model is an energy balance (no voltage sag, temperature or cell model). The charging trip uses the nearest station by straight-line distance, not by route length, and the dispatcher weighs AGV distance by aisle distance (|dx| + |dz|), not by a planned route.
- The cost & ROI estimate is a first-order model: per-shift lease and labour costs, electricity from battery energy, and a manual team sized by throughput. It ignores maintenance downtime, damage, safety incidents, shift premiums and financing. With demand far below fleet capacity (low utilization) or low wages, it can honestly show that AGVs cost more than manual forklifts.
- The view cube has no roll arrows, because the main camera always keeps the floor level.
- With the same seed, arrivals and orders repeat exactly. The AGV's timing can still differ slightly between runs, because route planning is spread over frames.
- The shift simulation models pallets only (no SKUs or order lines). Picking chooses a random stock pallet near the AGV, and trucks are instant: no truck dwell or dock scheduling. Staging workers are not animated: their work shows only as progress bars.
- Racks are single-deep selective racks with a fixed beam profile and 3 pallets per bay; no drive-in, push-back or double-deep racks.

## Repository layout

```
index.html               Page markup: setup form, top bar, icon rail + dock panels, viewport, inspector, status bar
css/style.css            All styles (dark industrial theme)
js/main.js               Entry point: form, buttons, main loop (fixed-step physics + render)
js/config.js             Reads and validates parameters, derived AGV/pallet dimensions
js/chargers.js           Charging stations: wall snapping, validation, pile and parking geometry (pure functions)
js/preview.js            Live 2D layout preview and charger placement in the setup form
js/rack.js               Selective pallet racks: rack blocks, level pitch, upright and beam positions (pure functions)
js/zones.js              Operational zones: zone codes, automatic slot choice for zone tasks, dock door placement (pure functions)
js/pallet.js             Pallet types: stringer/block layout, openings, automatic fork spread (pure functions)
js/fleet.js              AGV fleet: per-AGV state swap, other-AGV shapes, safety field, give-way spots (pure functions)
js/shift.js              Shift simulation: truck/order events, dispatcher over the five flows, statistics (pure functions)
js/scenario.js           Export / import of the full setup as JSON (also used by projects and templates)
js/projects.js           Recent projects (localStorage, thumbnails, last-shift KPIs) and built-in templates
js/welcome.js            Home page: new / open / templates / recent / about
js/shift-ui.js           Shift panel, live KPIs, report view (AGV filter, cost & ROI) and CSV export
js/cost.js               Cost & ROI estimate: AGV fleet vs manual forklift baseline (pure functions)
js/charts.js             Small canvas charts for the report (stacked bars, lines, heatmap) with hover tooltips
js/battery.js            Battery model: power draw, charging, SOH fade, BMS limits (pure functions)
js/energy-ui.js          Energy panel, battery chip and inspector battery readout
js/layout.js             Warehouse layout: aisles, rows, pallet slots with their codes, removed storage cells (pure functions)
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
docs/screenshot.jpg      Screenshot for this README
docs/logo.svg            Logo (also the favicon)
.vscode/settings.json    Live Server port (5503)
LICENSE                  MIT license
```

## Attribution

- 3D rendering: [Three.js](https://threejs.org) r128 and OrbitControls, MIT license

## License

The application code is licensed under the [MIT](LICENSE) license.
