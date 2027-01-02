"""Ship only an audited 1.9 build, never the experiments or original speech."""
import argparse
from pathlib import Path
import sys
import json

HERE=Path(__file__).resolve().parent
POLISH=HERE.parent
sys.path.extend(str(p) for p in (HERE,POLISH/'tuning19',POLISH/'assess19',POLISH/'advance19',POLISH/'v19'))
import package19 as pack
from certify import summarize,check,require
from protocol import checked as frozen, VERSION, APP, LOCK

ROOT=pack.BASE
BATCHES=(('review19','review-lock.json'),('quality19','quality-lock.json'),
         ('advance19','advance-lock.json'),('release19','desktop-lock.json'),('assess19','final-lock.json'),
         ('tuning19',LOCK))


def encode(value):
    return (json.dumps(value,ensure_ascii=False,sort_keys=True,indent=2)+'\n').encode('utf8')


def collect(a):
    w=a.work.resolve(strict=True)
    run=a.root.resolve(strict=True)
    train=w/'distTrain'
    base=w/'shipLock19.json'
    require(__debug__,'Use an interpreter with assertions')
    lock,_=pack.verify_build(w/'distCore',train,base)
    latest=frozen(w,run)
    require(pack.digest(w/'proof1293.json')==lock['evidence'],'Base input evidence changed')
    require(lock['files']!=latest['files'] and latest['version']==VERSION,'Wrong pipeline')
    stamp=summarize(run)
    for key in ('runtime','files','bytes','model'):
        require(stamp[key]==latest[key],key)
    require(len(stamp['entries'])==latest['count'],'Build file list')
    require(stamp['model']==lock['model'] and stamp['bytes']==lock['bytes'],'Model changed')
    require((train/'budget19.json').read_bytes()==(run/'budget19.json').read_bytes(),'Wrong budget')
    files={k:run/k for k in stamp['entries']}
    require(set(files)=={*pack.FRONT,'preview.png',*(k for k in files if k.startswith('model/'))},'Frontend')
    require(all(p.suffix in pack.MODEL for k,p in files.items() if k.startswith('model/')),'Model extras')
    sources=pack.recipe(train,lock)
    proofs={'base-lock.json':base,'base-protocol.json':pack.HERE/'protocol19.json',
            'input-proof.json':w/'proof1293.json'}
    require(latest['engine']==pack.digest(w/APP),'Engine seal')
    proofs[APP]=w/APP
    proofs['ready-engine.json']=w/'ready-engine.json'
    require(pack.digest(proofs['ready-engine.json'])==pack.read(w/'final-lock.json')['engine'],'Baseline engine')
    proofs['desktop-engine.json']=w/'desktop-engine.json'
    proofs['candidate-engine.json']=w/'final-engine.json'
    require(pack.digest(proofs['candidate-engine.json'])==pack.read(POLISH/'assess19'/'plan19.json')['preflight']['candidate'],'Preflight seal')
    require(pack.digest(proofs['desktop-engine.json'])==pack.read(w/'desktop-lock.json')['engine'],'Previous engine')
    previous=base
    for directory,name in BATCHES:
        p=POLISH/directory
        current=w/name
        book=pack.read(current)
        require(book['previous']==pack.digest(previous),'Seal chain '+name)
        for k,value in book['code'].items():
            require(pack.digest(p/k)==value,k)
        proofs[name if name!=LOCK else 'lock.json']=current
        policy=p/{'review19':'design.json','release19':'validation19.json','assess19':'plan19.json',
                  'tuning19':'trial.json'}.get(directory,'protocol.json')
        require(pack.digest(policy)==book['rules'],'Protocol '+name)
        label=directory[:-2]+'-protocol.json' if directory!='tuning19' else 'protocol.json'
        proofs[label]=policy
        previous=current
    for d in ['review19','quality19','advance19','release19','assess19','tuning19']:
        for p in (POLISH/d).iterdir():
            if not p.is_file() or p.suffix not in pack.SAFE:continue
            require(not p.is_symlink() and p.stat().st_size<2**20,'Bad source '+p.name)
            sources[p.relative_to(ROOT).as_posix()]=p
    for k in pack.DOCS:
        path=pack.HERE/k if k=='NOTICE.txt' else HERE/k
        sources[k]=files[k]=path
    return stamp,files,sources,proofs


def stage(a):
    stamp,files,sources,proofs=collect(a)
    dest=a.dest.resolve()
    require(dest!=a.root.resolve() and not dest.is_relative_to(a.root.resolve()),'Choose separate staging')
    require(dest.is_relative_to(a.work.resolve()) and dest!=a.work.resolve(),'Stage inside QA workspace')
    require(not dest.exists(),'Choose a new staging directory')
    dest.mkdir()
    (dest/'evaluation').mkdir()
    for k,src in files.items():
        path=dest/k
        path.parent.mkdir(parents=True,exist_ok=True)
        pack.write_checked(path,src.read_bytes())
    for k in (pack.WEIGHTS,'training19.json'):
        pack.write_checked(dest/k,(a.work/'distTrain'/k).read_bytes())
    for k,p in proofs.items():
        pack.write_checked(dest/'evaluation'/k,p.read_bytes())
    manifest=dest/'evaluation/deployment.json'
    pack.write_checked(manifest,encode(stamp))
    print('verified',check(a.root,pack.read(manifest)),flush=True)
    for k in [*proofs,'deployment.json']:
        sources['evaluation/'+k]=dest/'evaluation'/k
    pack.zip_checked(dest/pack.SOURCE,sources)
    pack.zip_checked(dest/pack.RUNTIME,files)
    print('staged',len(files),len(sources),stamp['files'],flush=True)


def finish(a):
    home=a.dest
    stamp,files,sources,proofs=collect(a)
    require((home/'evaluation/deployment.json').read_bytes()==encode(stamp),'Deployment manifest')
    for k,p in proofs.items():
        require(pack.digest(home/'evaluation'/k)==pack.digest(p),k)
    for k in [*proofs,'deployment.json']:
        sources['evaluation/'+k]=home/'evaluation'/k
    for k,src in files.items():
        require(pack.digest(src)==pack.digest(home/k),k)
    for k in (pack.WEIGHTS,'training19.json'):
        require(pack.digest(a.work/'distTrain'/k)==pack.digest(home/k),k)
    pack.zip_checked(home/pack.SOURCE,sources)
    pack.zip_checked(home/pack.RUNTIME,files)
    allowed={*files,pack.SOURCE,pack.RUNTIME,pack.WEIGHTS,'training19.json','comparison.html','report.md',
             pack.SEAL,*(Path(n).with_suffix('.sha256').name for n in (pack.SOURCE,pack.RUNTIME)),
             *('evaluation/'+k for k in [*proofs,'deployment.json','voice.json','written.json','timing.json','checks.json'])}
    entries={p.relative_to(home).as_posix() for p in home.rglob('*') if p.is_file()}
    require((entries|{pack.SEAL})==allowed,'Unexpected or missing artifacts '+repr((entries|{pack.SEAL})^allowed))
    for section in ('voice','written','timing','checks'):
        brief=pack.read(home/'evaluation'/(section+'.json'))
        require(brief['runtime']==stamp['files'] and brief['lock']==pack.digest(proofs['lock.json']),section)
    pack.seal(home)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('task',choices=['stage','finish'])
    for k in ('work','root','dest'):
        p.add_argument(k,type=Path)
    a=p.parse_args()
    (stage if a.task=='stage' else finish)(a)
