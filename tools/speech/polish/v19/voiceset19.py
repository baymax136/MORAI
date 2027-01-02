"""Training-only two-voice mixtures; no ASR/LLM or field labels in the optimizer."""
from collections import Counter,defaultdict
from pathlib import Path
import sys
from field19 import fingerprint,load,save,digest,raw,h,data

TAGS=('conference19','aishelltrain','speech19')


def prepare(work):
    folder=work/'voiceset'
    folder.mkdir(exist_ok=True)
    index=folder/'manifest.json'
    audio=folder/'train.pcm'
    anchor=work/'dual15'/'registry.json'
    registry=load(anchor)
    if index.is_file() and audio.is_file():
        meta=load(index)
        assert meta['registry']==digest(anchor) and meta['pcm']==digest(audio)
        assert fingerprint(meta['rows'])==meta['source']
        return
    split={k:label for label,items in registry.items() for k in items}
    assert len(split)==sum(map(len,registry.values()))
    people=defaultdict(set)
    counts=Counter()
    rows=[]
    used=set()
    with audio.open('wb') as stream:
        for name in TAGS:
            for root in (work,work/'extension'):
                if not (root/name/'manifest.json').is_file():
                    continue
                for item in data(root,name):
                    key=h(item['expected'])
                    if key not in split or item['seconds']<1.72:
                        continue
                    phase=split[key]
                    if name=='conference19':
                        assert item['split']==phase
                    speaker=name+'_'+str(item['speaker'])
                    pcm=raw(root,item)
                    if item['sha256'] in used:
                        continue
                    people[phase].add(speaker)
                    used.add(item['sha256'])
                    rows.append(dict(tag=name,phase=phase,speaker=speaker,start=stream.tell()//2,
                                  samples=len(pcm)//2,key=key,pcm=item['sha256']))
                    stream.write(pcm)
                    counts[phase+'/'+name]+=1
                print(root.name,name,len(rows),stream.tell(),flush=True)
    assert not people['train']&people['validation']
    meta=dict(rows=rows,counts=dict(counts),speakers={k:len(v) for k,v in people.items()},
              source=fingerprint(rows),pcm=digest(audio),registry=digest(anchor))
    save(index,meta)
    print('ready',meta['speakers'],counts,meta['pcm'],flush=True)


if __name__=='__main__':
    assert __debug__
    prepare(Path(sys.argv[1]))
