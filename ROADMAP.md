# Roadmap

- **M0 Foundation (done):** shared model, server, auth/roles/2FA, shares, audit, catalog + import, web shell, Docker/CI, Unraid template.
- **M1 Editor core (done):** port v1 drawing (walls, openings, devices, cables, cameras with FOV, labels, dims, underlays) to React/SVG on the record model; undo/redo; save via push ops.
- **M2 Electrical & panels (in progress):** done: panel editor (breakers, slots, wire sizes), device “powered from” circuits, NEC 220 load calc, Panels schedule + CSV. Next: rack and terminal inside views, voltage drop, feeder sizing between panels.
- **M3 Low voltage (done):** cable schedule + CSV, PoE budgets, port counts, NVR channels through switches, Ethernet length limit, voltage drop, DORI bands and distances, bitrate and NVR storage estimates, Checks view in editor and project page.
- **M4 Offline tablets (done):** installable PWA (manifest + service worker), editor copy of each opened project in IndexedDB with an outbox of unsent edits, automatic sync on reconnect, keep-latest conflicts ("N overwritten"). Needs HTTPS for the service worker. Not built: a manual conflict-review screen.
- **M5 Catalog sync (done):** Refresh from source page (price per site, fills empty specs), Refresh prices for all items, price age flags. Vendor feeds and per-vendor camera model packs are not built.
- **M6 Outputs (done):** BOM tab (catalog prices, overrides, slack, markup, labor, CSV), printable client proposal, plan export (SVG/PNG/PDF), multi-sheet PDF set with panel, cable and quantity schedules.

## Canvas & scale (done)
Per-project canvas size (ft), drawing scale (px/ft), grid, and calibration from a Measure line (Editor → "Canvas & scale"). New projects default to a 100×70 ft canvas at 20 px/ft; export can use the whole canvas or crop to the drawing.

## Install tracking (done)
Third editor mode, **Install**: tap devices and cables to mark them landed (or tick them in the checklist). Planned items draw faded/dashed, landed ones solid with a check; progress bars show devices and cables landed. Landing a cable fills its port on both ends — lowest free port in the first compatible group, PoE ports when the far end is a powered device, a port group is added to devices that have none (cameras). Ports set by hand are never touched; un-landing frees the auto-filled ones. "Fill missing ports" tops up landed cables. The cable schedule, CSV and sheet-set PDF carry a Landed column.

## Racks, type swap, landed pins (done)
- **Server rack / wall enclosure:** changing a device to Server Rack (42U) or Wall Enclosure (6U) now adds its rack fields; "Open rack" shows a U-by-U elevation where you add equipment (switches, patch panels, NVR, UPS…), mount existing devices, move/resize by U, and see what is landed. Mounted equipment stays a normal device (ports, cables, PoE checks, cable schedule) and travels with the rack on the plan.
- **Type swap for every device:** changing type re-prefixes automatic tags, resets ports to the new type's layout unless you customised them, resets coverage, clears a label that only repeated the old type name, adds/removes rack fields and takes equipment out of a rack that stops being a rack.
- **Install mode:** 📍 next to Landed (checklist and Inspector) drops a pin where a device/cable was actually landed, with a note; rack-mounted equipment shows its rack and U instead.

## Building lock (done)
Walls, openings, floors and the plan image freeze so Systems and Install can't move them. Automatic by default (locked outside Draw building), or manual per project (Canvas & scale → Building lock); single records can carry their own lock. Enforced in the editor store (edits, deletes, new building records, undo/redo) and, for the manual and per-item locks, on the server push.

## Rack screen (done)
Drag equipment from the Add tab (built-in rack gear, your catalog, devices already on the plan) onto a U, or drag mounted gear to a new U; works with mouse, finger and pencil (on a tablet, drag by the ⠿ handle so the list still scrolls). Catalog products come in with ports from their specs (PoE ports split from plain ports, SFP, PoE watts from the standard), height from their rack-unit spec, watts and PoE budget. UPS, PDU and server presets get real ports. Roomier tabbed layout with a detail card for the selected item (tag, name, U, height, draw, power source, ports).
