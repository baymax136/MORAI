"""Break down editing effects without exporting recordings or transcripts."""
from pathlib import Path
import sys,re,json,hashlib
from difflib import SequenceMatcher
from collections import Counter
from bench5 import distance
from judge import letters
from sixteenth import Editor
from controls14 import read

def cause(x,y,stats):
    if stats.get('stutter') or stats.get('dropped') or stats.get('confirmedDuplicate'):return 'restart'
    delta=list(SequenceMatcher(None,x,y,autojunk=False).get_opcodes())
    if all(tag=='equal' or (tag=='delete' and re.fullmatch('[嗯啊呃哦唔哎呀嘛哈唉呢啦哼欸噢]+',x[a:b]))
           for tag,a,b,c,d in delta):return 'filler'
    if len(x)==len(y):return 'substitution'
    return 'other'

def run(w,root):
    e=Editor(root/'model',backend='cuda')
    result={}
    for k in ('reserve16','session16','read16','session15','read15'):
        folder=w/k
        inputs=read(w/(k+'-ctrl.json'))
        for origin in ('small','large'):
            rows=read(folder/'manifest.json')
            label=k+'-'+origin
            groups={}
            before=after=0
            for i,(x,r) in enumerate(zip(inputs['drafts'][origin],rows,strict=True)):
                raw=(folder/(r['code']+'.pcm')).read_bytes()
                assert r['sha256']==hashlib.sha256(raw).hexdigest()
                y,stats=e.analyze(x,pcm=raw,segments=[dict(text=x,start=0,end=len(raw)/32)])
                x,y,ref=map(letters,(x,y,r['expected']))
                left,right=distance(x,ref),distance(y,ref)
                before+=left;after+=right
                if x==y:continue
                cat=cause(x,y,stats)
                groups.setdefault(cat,Counter()).update(n=1,delta=right-left,lost=max(0,right-left),saved=max(0,left-right),
                       damage=int(not left and right>0),worse=int(right>left),better=int(left>right))
                if k=='reserve16' and origin=='small' and right>left:
                    edits=[(tag,x[a:b][:10],y[l:t][:10]) for tag,a,b,l,t in SequenceMatcher(None,x,y,autojunk=False).get_opcodes() if tag!='equal']
                    print('case',i,cat,right-left,edits,flush=True)
            target=read(root/(label+'.json'))['summary']['all']
            assert [before,after]==[target[v]['edits'] for v in ('asr','1.6')]
            result[label]=groups
            print(label,before,after,flush=True)
    (root/'breakdown.json').write_text(json.dumps(result,indent=2),'utf8')
if __name__=='__main__':run(*map(Path,sys.argv[1:]))
