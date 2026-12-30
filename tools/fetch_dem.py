"""Fetch terrain heights for the map from the Copernicus GLO-30 elevation model (public on AWS).

Usage: python3 tools/fetch_dem.py OUTDIR   ->  OUTDIR/dem.npy (float32 metres) + dem.json (its lon/lat grid)
Copernicus DEM © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under
COPERNICUS by the European Union and ESA.
"""
import sys, json, math
import numpy as np, rasterio
from rasterio.windows import from_bounds
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from geo import BBOX

out = sys.argv[1]
tiles = []
for lat in range(math.floor(BBOX[1]), math.floor(BBOX[3]) + 1):
    for lon in range(math.floor(BBOX[0]), math.floor(BBOX[2]) + 1):
        n = f'Copernicus_DSM_COG_10_N{lat:02d}_00_E{lon:03d}_00_DEM'
        tiles.append(f'/vsicurl/https://copernicus-dem-30m.s3.amazonaws.com/{n}/{n}.tif')
assert len(tiles) == 1, 'bbox spans several DEM tiles; mosaic not implemented'
pad = 0.003
with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', AWS_NO_SIGN_REQUEST='YES'):
    with rasterio.open(tiles[0]) as src:
        win = from_bounds(BBOX[0] - pad, BBOX[1] - pad, BBOX[2] + pad, BBOX[3] + pad, src.transform).round_offsets().round_lengths()
        a = src.read(1, window=win).astype(np.float32)
        tr = src.window_transform(win)
np.save(f'{out}/dem.npy', a)
json.dump({'lon0': tr.c, 'lat0': tr.f, 'dlon': tr.a, 'dlat': tr.e, 'w': a.shape[1], 'h': a.shape[0]}, open(f'{out}/dem.json', 'w'))
print('dem', a.shape, 'min', a.min(), 'max', a.max())
