"""Additional factual diagnostic for hold vs correction; no speaker intent inferred from a digit."""
from collections import Counter
from pathlib import Path
import argparse,re,unicodedata
import hedge19
from field19 import letters,load,save,fingerprint,digest

DAYS=r'(?:周|星期|礼拜)'
VALUES=[
    (DAYS+'5',DAYS+'4',[]),
    ('3份','7份',['5份']),
    (DAYS+'5',DAYS+'4',[]),
    (DAYS+'2',DAYS+'3',[]),
    ('5张','6张',[]),
    ('蓝','白',[]),
    (DAYS+'2',DAYS+'3',[]),
    ('600件','700件',['900件'])]
NUMBERS=str.maketrans('零〇一二三四五六七八九两','001234567892')


def normalize(s):
    x=letters(unicodedata.normalize('NFKC',s)).translate(NUMBERS)
    return re.sub(r'([6-9])百(?=件)',r'\g<1>00',x)


def flags(i,line):
    a,b,others=VALUES[i]
    value=normalize(line)
    return (bool(re.search(a,value)),bool(re.search(b,value)),
            all(re.search(word,value) for word in others))


def measure(file):
    records=list(hedge19.samples())
    size=len(records)//len(VALUES)
    assert size==65 and len(records)==520
    doc=load(file)
    assert doc['method']==digest(Path(hedge19.__file__))
    assert doc['source']==fingerprint(records)
    assert doc['result']==fingerprint(doc['values'])
    out={}
    for j,((task,x,y),s) in enumerate(zip(records,doc['values'],strict=True)):
        index=j//size
        keep=x==y
        assert flags(index,x)==(True,True,True)
        assert flags(index,y)==(keep,True,True)
        old,new,extra=flags(index,s)
        same=normalize(x)==normalize(s)
        for group in (task,'preserve' if keep else 'correct'):
            v=out.setdefault(group,Counter())
            v.update(n=1,both=int(old and new),keptOld=int(old),keptNew=int(new),
                     targetValues=int(new and extra and old==keep),untouched=int(same),
                     exact=int(normalize(y)==normalize(s)),
                     onlyLater=int(new and not old),onlyEarlier=int(old and not new))
    print(doc['meta'].get('version','4B'),dict(out['preserve']),dict(out['correct']))
    return dict(scores=out,source=doc['source'],results=doc['result'],model=doc['meta'])


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for k in ('earlier','now','control','output'):
        p.add_argument(k,type=Path)
    args=p.parse_args()
    table={k:measure(file)for k,file in zip(('1.8-preview','1.9-preview','4B'),
           (args.earlier,args.now,args.control),strict=True)}
    save(args.output,dict(engines=table,script=digest(Path(__file__)),authoredDevelopment=True,
        scope='Ordered inputs. Presence of values only. No test of attribution, modality or fluency.'))
