"""Pair already verified train-only timing rows with acoustic coverage measurements."""
from pathlib import Path
import argparse,time
from collections import Counter
import numpy as np
from field19 import digest,save,load,letters,fingerprint
from timebank19 import TRAIN,here,INPUTS,CATEGORIES,sources
from clockbank19 import assigned
from clockphones19 import open_tracks
from phonetic13 import Index
from alignment19 import Alphabet
from coverage19 import EXTRA,extra,CONFIG


def build(work,parent,gold,token,root,keys):
    labels=load(token/'labels.json')
    syms='_*'+labels['symbols']
    anchor=load(gold/'data.json')
    base=load(token/'index.json')
    assert anchor['posteriors']==digest(gold/'early.f16')
    assert anchor['features']==digest(token/'index.json') and anchor['folds']==base['proof']['folds']
    assert digest(token/'labels.json')==base['files']['labels.json']
    assert not anchor['intersections'] and fingerprint(labels['splits'])==anchor['folds']
    early=np.memmap(gold/'early.f16',dtype='<f2',mode='r').reshape(*anchor['size'])
    assert early.shape[1]==len(syms)+412
    alphabet=Alphabet(Index(parent/'model/readings.gz'))
    root.mkdir(exist_ok=True)
    script=digest(Path(__file__))
    for key in keys:
        start=time.monotonic()
        _,file,meta=here(work,key)
        doc=load(meta)
        manifest=sources(work,parent,key)
        manifest['labels']=list(manifest['labels'])
        assert doc['config']==manifest and digest(file)==doc['hash']
        dest=root/(key+'.f16')
        record=dest.with_suffix('.json')
        proof=dict(key=key,model=anchor['model'],posterior=digest(gold/'data.json'),
                   script=script,source=digest(meta),shapes=CONFIG,
                   extractor=digest(Path(__file__).with_name('coverage19.py')))
        if record.is_file():
            state=load(record)
            assert proof==state['proof']and digest(dest)==state['hash']
            continue
        _,turns,stamp=assigned(work,parent,key)
        assert stamp==base['proof']['training'][key]
        speech=open_tracks(work,parent,key)
        pair={(z.row,z.view):z for z in turns}
        selected={j:(a,n,party) for j,a,n,party in anchor['registry'][key]}
        memory=np.memmap(file,dtype='<f2',mode='r').reshape(-1,INPUTS+len(CATEGORIES))
        records=[]
        count=Counter()
        offset=0
        last=-1
        tracks={}
        partial=dest.with_suffix('.part')
        print('start',key,len(doc['records']),flush=True)
        with partial.open('wb') as stream:
            for m,(i,view,phase,length) in enumerate(doc['records']):
                original=memory[offset:offset+length]
                offset+=length
                if i not in selected:
                    count['excluded']+=1
                    continue
                draft=pair[i,view]
                assert draft.phase==phase==selected[i][2]
                x=letters(draft.text)
                assert len(x)+1==length
                if phase=='validation':assert key=='conference19'and view==0
                # Rows were sorted inside inference batches. Discard only
                # frames outside the next group's allowed read-ahead.
                while last<i:
                    last+=1
                    tracks[last]=next(speech)
                if len(tracks)>4096:
                    for idx in list(tracks):
                        if idx<last-3000:del tracks[idx]
                late,talk=tracks[i]
                a,n,_=selected[i]
                values=early[a:a+n]
                other=extra(alphabet,x,late,values[:,:412],values[:,412:],talk[:,0],syms)
                packed=np.column_stack((original[:,:INPUTS],other,original[:,INPUTS:])).astype('<f2')
                assert packed.shape==(length,CONFIG['features']+len(CATEGORIES)) and np.isfinite(packed).all()
                packed.tofile(stream)
                records.append([i,view,phase,length])
                kind='synthetic' if view==-1 else 'peer'if view>0 else phase
                count[kind]+=1
                count[kind+'/multi']+=int(packed[:,-9].sum())
                if m%3000==0:print(key,m,round(time.monotonic()-start,1),flush=True)
        assert offset==len(memory)
        for _ in speech:pass
        assert partial.stat().st_size==sum(z[-1] for z in records)*2*(INPUTS+EXTRA+len(CATEGORIES))
        partial.replace(dest)
        save(record,dict(hash=digest(dest),proof=proof,records=records,counts=dict(count)))
        print('done',key,dict(count),round(time.monotonic()-start,1),flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for k in ('work','parent','gold','token','root'):p.add_argument(k,type=Path)
    p.add_argument('keys',choices=TRAIN,nargs='+')
    build(**vars(p.parse_args()))
