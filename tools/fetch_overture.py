"""Fetch Overture Maps (OSM-derived) data for a bbox. Usage: python3 fetch_overture.py OUTDIR"""
import pyarrow.fs as fs, pyarrow.parquet as pq, pyarrow as pa, sys, json
from concurrent.futures import ThreadPoolExecutor
REL = 'overturemaps-us-west-2/release/2026-11-18.0'
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from geo import BBOX  # xmin ymin xmax ymax
THEMES = {'building': 'theme=buildings/type=building', 'segment': 'theme=transportation/type=segment',
          'land_use': 'theme=base/type=land_use', 'water': 'theme=base/type=water', 'land': 'theme=base/type=land',
          'place': 'theme=places/type=place', 'building_part': 'theme=buildings/type=building_part',
          'division': 'theme=divisions/type=division', 'division_area': 'theme=divisions/type=division_area', 'address': 'theme=addresses/type=address'}
import os
if os.environ.get('BBOX'): BBOX = tuple(map(float, os.environ['BBOX'].split(',')))
s3 = fs.S3FileSystem(anonymous=True, region='us-west-2')
out = sys.argv[1]

def stats(md, rg, name):
    for c in range(md.num_columns):
        col = md.row_group(rg).column(c)
        if col.path_in_schema == name and col.statistics and col.statistics.has_min_max:
            return col.statistics.min, col.statistics.max
    return None

def scan(path):
    f = pq.ParquetFile(path, filesystem=s3)
    md = f.metadata; hits = []
    for rg in range(md.num_row_groups):
        xmin = stats(md, rg, 'bbox.xmin'); xmax = stats(md, rg, 'bbox.xmax')
        ymin = stats(md, rg, 'bbox.ymin'); ymax = stats(md, rg, 'bbox.ymax')
        if not all([xmin, xmax, ymin, ymax]): continue
        if xmin[0] > BBOX[2] or xmax[1] < BBOX[0] or ymin[0] > BBOX[3] or ymax[1] < BBOX[1]: continue
        hits.append(rg)
    return path, hits

def fetch(name, prefix):
    files = [i.path for i in s3.get_file_info(fs.FileSelector(f'{REL}/{prefix}/')) if i.path.endswith('.parquet')]
    with ThreadPoolExecutor(32) as ex: res = list(ex.map(scan, files))
    tables = []
    for path, rgs in res:
        if not rgs: continue
        f = pq.ParquetFile(path, filesystem=s3)
        t = f.read_row_groups(rgs)
        b = t.column('bbox').combine_chunks()
        import pyarrow.compute as pc
        m = pc.and_(pc.and_(pc.less_equal(b.field('xmin'), BBOX[2]), pc.greater_equal(b.field('xmax'), BBOX[0])),
                    pc.and_(pc.less_equal(b.field('ymin'), BBOX[3]), pc.greater_equal(b.field('ymax'), BBOX[1])))
        tables.append(t.filter(m))
    t = pa.concat_tables(tables) if tables else None
    print(name, sum(len(r[1]) for r in res), 'row groups ->', t.num_rows if t else 0, 'features', flush=True)
    if t: pq.write_table(t, f'{out}/{name}.parquet')

only = sys.argv[2:]
for n, p in THEMES.items():
    if not only or n in only: fetch(n, p)
