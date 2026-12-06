import csv,hashlib,json
from pathlib import Path
from datetime import datetime,timedelta,timezone
from zoneinfo import ZoneInfo
import numpy as np
import argparse
parser=argparse.ArgumentParser(description='Import checksum-verified measured Braeuer 2016 manufacturing presets.')
parser.add_argument('source',type=Path)
parser.add_argument('--destination',type=Path,default=Path('backend/profile_data'))
args=parser.parse_args()
p=args.source
assert hashlib.md5(p.read_bytes()).hexdigest()=='9552cb604242bb4aa778c76d574f93e8'
z=ZoneInfo('Europe/Berlin'); observed={};spring=0
with p.open(encoding='utf-8-sig') as f:
 r=csv.reader(f,delimiter=';');next(r);names=next(r)[1:]
 for raw,*v in r:
  t=datetime.strptime(raw.removesuffix(' b'),'%d.%m.%Y %H:%M:%S')-timedelta(minutes=15)
  local=t.replace(tzinfo=z,fold=int(raw.endswith(' b')));u=local.astimezone(timezone.utc)
  if u.astimezone(z).replace(tzinfo=None)!=t:spring+=1;continue
  assert u not in observed
  a=np.array(list(map(float,v)));assert len(a)==20 and np.isfinite(a).all() and (a>=0).all()
  observed[u]=a
start=datetime(2016,1,1,tzinfo=z).astimezone(timezone.utc)
expected=[start+i*timedelta(minutes=15) for i in range(366*96)]
assert set(observed)==set(expected) and spring==4
quarters=np.stack([observed[t] for t in expected]); hourly=quarters.reshape(-1,4,20).mean(axis=1)/1000
for key,site in [('manufacturing-1','LG 1'),('manufacturing-2','LG 6'),('manufacturing-3','LG 8')]:
 pack=dict(sourceYear=2016,startUtc=start.isoformat(),hourly=hourly[:,names.index(site)].tolist(),source=f'Fritz Braeuer, {site}, 2016',site=site,url='https://doi.org/10.5281/zenodo.3899018',license='CC BY 4.0',sourceSha256=hashlib.sha256(p.read_bytes()).hexdigest(),sourceMd5=hashlib.md5(p.read_bytes()).hexdigest(),transformation='15-minute interval-end kW converted to UTC starts; four nonexistent spring labels excluded; both autumn folds retained; four measured quarters averaged to hourly MW. No gap filling, smoothing, clipping or synthetic shifts.',replay='Source 2016 local weekdays retained. Other years select the nearest seasonal source day with the same weekday and local hour; DST missing source hour uses nearest same-weekday/hour observation. No target-holiday flattening. Annual MWh scaled once.')
 (args.destination / f'preset-{key}.json').write_text(json.dumps(pack,separators=(',',':')),encoding='utf-8')
print('Imported all three measured profiles: 35,136 quarters; 8,784 hours; no imputed measurements.')
