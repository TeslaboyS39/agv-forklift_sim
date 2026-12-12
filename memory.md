# Project memory: roadmap & progress

Work log and TODO checklist for the AGV Forklift Sim, kept up to date by Claude Code and the user.
Tick items as they land. Order of the TODO list = recommended build order.

## Done

- [x] CLAUDE.md for future Claude sessions
- [x] Autodesk-style view cube (faces/edges/corners, home, step arrows, drag orbit, compass)
- [x] Controls panel show/hide
- [x] Duration, distance and energy per task + summary (per routing mode when both are used)
- [x] Two languages: English default, Indonesian optional (`js/i18n.js`)
- [x] README in English
- [x] Routing mode: shortcut vs strict aisles (setup form + live toggle)
- [x] Live 2D layout preview in the setup form
- [x] Charging stations placed on the preview (wall pile + parking bay, real obstacle)
- [x] Wheel z-fighting / shadow-acne glitch fix
- [x] Battery model: SOC, SOH, capacity, voltage, power draw (aux + traction + lift), CC-CV charging, limp mode
- [x] Auto-charge: hold task at threshold → nearest charger → resume at threshold; manual "Go to charger"; live thresholds
- [x] Simulation speed 1×–50× + pause
- [x] Docked-workspace UI (icon rail + dock panels, inspector, viewport, map overlay, status bar)
- [x] Shift sim details: inbound trucks / outbound orders / outbound trucks / re-slotting on timers with jitter; 5 flows (IN→STG→storage, storage→storage, storage→STG→OUT); oldest-work-first dispatcher; dock doors animate; recovery task for a pallet left on the forks; report with KPI tiles + 5 charts + heatmap + tables; CSV; default zones on row A; speeds up to 200×; CVD-validated zone/flow colors
- [x] Staging packing/unpacking: human work time per pallet, limited workers, progress bar + stretch wrap, one pallet per staging slot, worker utilization in the report
- [x] Fixes: status bar route label now syncs; task inputs use short placeholders (full hint on hover)

## TODO

- [x] **1. Pallet types:** 2-way (stringer) and 4-way (block) pallets, 3/4/5 stringers or block rows; tines must fit the pallet openings; fork spread adapts to the pallet; 4-way side entry (manual)
- [x] **2. Zones on the 2D map:** inbound docks, outbound docks, staging areas (human ↔ robot hand-off), painted onto slots; zone codes (IN-01…); zone-only tasks (`IN → B-07`, `A-05 → OUT`); automatic dock doors
- [x] **3. Storage formats:** ground / selective rack / hybrid (rack rows picked in the preview); beams + uprights are physical obstacles; one pallet per rack level; autopilot places on the lowest free level
- [x] **4. Shift simulation + analytics:** run from time X to Y non-stop (sped up), tasks generated from inbound/outbound flows, report with charts (throughput/hour, utilization, idle/driving/charging, SOC curve, lead times, aisle heatmap), CSV export
- [ ] **4b. Flexible layout** (asked 2026-12-12, waiting for the user's choice): islands (extra cross-aisles splitting long rows) and/or no-go areas for people, or random layout generation
- [ ] **5. Multiple AGVs:** concurrent operation, AGV-vs-AGV collision, traffic management / deadlock handling, task dispatcher, with a cap on AGV count and warehouse size for browser performance
- [ ] Ideas: nearest charger by route length, vendor AGV presets, safety-scanner fields, DXF layout import, save/load scenarios
- [ ] **Last:** retake `docs/screenshot.png` for the README
