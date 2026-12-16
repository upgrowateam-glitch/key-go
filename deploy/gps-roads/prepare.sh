#!/usr/bin/env bash
# Makes the files for KeyGo's route history, on the VPS, from free OpenStreetMap data:
#   data/osrm/kerala.osrm.*   roads of Kerala (+ about 50 km around it) for road snapping (OSRM)
#   data/maps/kerala.pmtiles  KeyGo's own map of the same area for the admin maps
#
# Run it at a quiet hour:  cd /opt/keygo/deploy && bash gps-roads/prepare.sh
# It takes about 15-40 minutes. Every heavy step runs in a temporary container that is limited to 2 GB of memory and
# 1 CPU at the lowest priority, and is removed afterwards. Nothing is installed on the VPS itself, no other app or
# container is touched, and the downloaded files are deleted at the end. Run it again later to update the roads/map.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="$HERE/data"
WORK="$DATA/work"
# Kerala and about 50 km around it: west, south, east, north
BBOX="74.4,7.7,77.9,13.25"
SOURCE="https://download.geofabrik.de/asia/india/southern-zone-latest.osm.pbf"
OSRM_IMAGE="ghcr.io/project-osrm/osrm-backend:v6.0.0"
PMTILES_IMAGE="protomaps/go-pmtiles:v1.31.2"
CAP=(--memory 2g --memory-swap 2g --cpus 1)
LOW=(nice -n 19 ionice -c3)

say() { printf '\n== %s\n' "$*"; }

say "Checking space and memory first"
free_gb=$(df -BG --output=avail "$HERE" | tail -1 | tr -dc '0-9')
avail_mb=$(free -m | awk '/^Mem:/ {print $7}')
echo "Free disk: ${free_gb} GB (need 8)   Available memory: ${avail_mb} MB (need 2600)"
if [ "$free_gb" -lt 8 ]; then echo "Not enough free disk. Stopped; nothing was changed."; exit 1; fi
if [ "$avail_mb" -lt 2600 ]; then echo "Not enough free memory right now. Try again at a quieter time. Stopped; nothing was changed."; exit 1; fi

mkdir -p "$WORK" "$DATA/osrm" "$DATA/maps"

say "1/5 Downloading OpenStreetMap data for South India (about 560 MB, from Geofabrik)"
"${LOW[@]}" curl -fL --retry 3 -o "$WORK/south.osm.pbf" "$SOURCE"
"${LOW[@]}" curl -fsL -o "$WORK/south.osm.pbf.md5" "$SOURCE.md5"
( cd "$WORK" && sed 's/southern-zone-latest.osm.pbf/south.osm.pbf/' south.osm.pbf.md5 | md5sum -c - )

say "2/5 Cutting out Kerala (+50 km)"
"${LOW[@]}" docker run --rm "${CAP[@]}" -v "$WORK:/w" debian:bookworm-slim bash -c \
  "apt-get update -qq >/dev/null && apt-get install -y -qq osmium-tool >/dev/null && osmium extract -b $BBOX /w/south.osm.pbf -o /w/kerala.osm.pbf --overwrite"
rm -f "$WORK/south.osm.pbf"

say "3/5 Preparing the roads for road snapping (OSRM)"
"${LOW[@]}" docker run --rm "${CAP[@]}" -v "$WORK:/data" "$OSRM_IMAGE" osrm-extract -p /opt/car.lua /data/kerala.osm.pbf
"${LOW[@]}" docker run --rm "${CAP[@]}" -v "$WORK:/data" "$OSRM_IMAGE" osrm-partition /data/kerala.osrm
"${LOW[@]}" docker run --rm "${CAP[@]}" -v "$WORK:/data" "$OSRM_IMAGE" osrm-customize /data/kerala.osrm
rm -f "$DATA/osrm"/kerala.osrm*
mv "$WORK"/kerala.osrm* "$DATA/osrm/"

say "4/5 Making KeyGo's own map of the same area (Protomaps build of OpenStreetMap, up to street level)"
made=""
for back in 1 2 3 4 5 6 7; do
  day=$(date -u -d "-$back day" +%Y%m%d)
  if "${LOW[@]}" docker run --rm "${CAP[@]}" -v "$WORK:/w" "$PMTILES_IMAGE" extract "https://build.protomaps.com/$day.pmtiles" /w/kerala.pmtiles --bbox="$BBOX" --maxzoom=15; then
    made="$day"
    break
  fi
done
if [ -z "$made" ]; then echo "Could not get a map build. The roads are ready; the admin keeps using the public map. Run this again later."; else
  mv -f "$WORK/kerala.pmtiles" "$DATA/maps/kerala.pmtiles"
  echo "Map build used: $made"
fi

say "5/5 Removing the downloaded files"
rm -rf "$WORK"

say "Done"
du -sh "$DATA/osrm" "$DATA/maps" 2>/dev/null || true
echo
echo "Next (see gps-roads/README.md):"
echo "  1. Start road snapping:   docker compose --profile roads up -d osrm"
echo "  2. Add OSRM_URL=http://127.0.0.1:4190 to .env, then:   docker compose up -d api"
