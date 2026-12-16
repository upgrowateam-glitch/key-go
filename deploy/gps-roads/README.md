# Route history: roads and map (free, on KeyGo's VPS)

Admin → Rental Tracking → **Route History** shows where a car went from the points Traccar stored. Two optional parts
make it look right, both open source, both running only on KeyGo's VPS, no paid service and no API key:

| Part | What it does | Without it |
|---|---|---|
| **OSRM** (`keygo-osrm` container) | Draws the drive along the real roads | Lines are drawn straight between the recorded points |
| **Own map file** (`data/maps/kerala.pmtiles`) | The admin maps come from KeyGo's server, not the public OpenStreetMap servers | The admin uses the public OpenStreetMap map, as before |

Area covered: Kerala and about 50 km around it. A car outside it is still shown, drawn as recorded.

## Resources (measured on the VPS before choosing this)

| | Size |
|---|---|
| Road files (`data/osrm`) | about 0.5–1 GB disk |
| Map file (`data/maps`) | about 150–400 MB disk |
| OSRM running | about 300–600 MB memory, capped at 1 GB; almost no CPU when idle |
| Preparing (once, then on each update) | up to 2 GB memory and 1 CPU for 15–40 minutes; about 4 GB temporary disk, deleted at the end |
| Traccar points (6 months kept) | about 15–40 MB per car per month (7 cars: about 0.6–1.7 GB at most) |

No swap file is used. `prepare.sh` stops by itself if there is less than 8 GB free disk or 2.6 GB free memory.

## Turning it on (one step at a time)

1. `cd /opt/keygo && git pull`
2. `cd deploy && docker compose up -d --build api admin customer traccar`
   (Traccar picks up the 6-month history and point filters; the API gets the new route pages.)
3. At a quiet hour: `bash gps-roads/prepare.sh`
4. `docker compose --profile roads up -d osrm`
5. Add this line to `/opt/keygo/deploy/.env`: `OSRM_URL=http://127.0.0.1:4190`
6. `docker compose up -d api`
7. Admin → Settings → Integrations: **Road snapping: running**, **Own map: on server**.

To switch road snapping off again: remove the `OSRM_URL` line, `docker compose up -d api`, then
`docker compose --profile roads stop osrm`. Nothing else changes.

## Updating roads and map (every few months)

Run step 3 again, then `docker compose --profile roads restart osrm`.

## Phone app setting

In Traccar Client set **Frequency** to 10–30 seconds while a car is on rent. With the default 300 seconds the points
are 5 minutes apart and the road between them is the most likely road, not the certain one.
