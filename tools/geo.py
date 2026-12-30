"""Shared map extent and projection for the build tools (keep in sync with GameMap.proj in shared/map.js)."""
import math
# xmin ymin xmax ymax: Västerås centrum, Gideonsberg / Kristiansborg to the north, Östermalm,
# Kopparlunden and Malmaberg to the east (east third and the far north trimmed: ~3.1 x 3.2 km)
BBOX = (16.526, 59.600, 16.5811, 59.6293)
LAT0 = (BBOX[1] + BBOX[3]) / 2
MX = 111320 * math.cos(math.radians(LAT0))
MY = 110574

def proj(lon, lat):
    return (lon - BBOX[0]) * MX, (BBOX[3] - lat) * MY
