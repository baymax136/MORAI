"""Keep literal preservation visible alongside punctuation-insensitive CER.

These flags compare strings, never infer harm or measure semantic correctness.
A number can be rewritten correctly or corrected from audio. A negative can
appear in a quoted or discarded clause. Review substantive changes separately.
"""
from pathlib import Path
from collections import Counter
import re,unicodedata,argparse
from field19 import letters,digest,fingerprint
from trialgate19 import paired,guard,once,PANELS,ROOMS,parser
from score19 import paired_data
from score17 import align

CHECKS={
    'digits':re.compile(r'[0-9]+(?:[.][0-9]+)?%?'),
    'polarity':re.compile(r'不|没|未|否|勿|别|无|並非|并非|无需|禁止|禁止使用'),
    'scope':re.compile(r'除非|如果|只要|必须|可能|务必|至少|至多|大概|预计|左右|暂时|取消|作废|同意|撤回|确认'),
    'latin':re.compile(r'[a-z]+'),
    'time':re.compile(r'[上下]午|昨天|今天|明天|后天|上周|本周|下周|周[一二三四五六日天]|凌晨|晚上'),
    'questions':re.compile('[?]'),
    'exclamations':re.compile('[!]'),
    'abbreviation':re.compile(r'(?<![a-z])(?:[a-z][.]){2,}'),
    'numericSeparator':re.compile(r'(?<=[零〇一二三四五六七八九十0-9])[.:/+\-−%](?=[零〇一二三四五六七八九十点0-9])'),
}
CONTENT=('digits','polarity','scope','latin','time')


def normalize(s):
    return unicodedata.normalize('NFKC',s).casefold()


def marks(s):
    z=normalize(s)
    return {name:pattern.findall(z)for name,pattern in CHECKS.items()}


def stats(rows):
    result={}
    for r in rows:
        x=r['input']
        ref=letters(r['expected'])
        base=letters(x)
        original=marks(x)
        first=align(ref,base)[0]
        for k,y in r['output'].items():
            raw=x==y
            z=letters(y)
            same=base==z
            t=result.setdefault(k,Counter())
            t.update(n=1,identical=int(raw),normalized=int(same),
                     surfaceOnly=int(same and not raw),clean=int(not first))
            if raw:continue
            current=marks(y)
            for key in CHECKS:
                if original[key]!=current[key]:
                    t[key]+=1
                    if same:t[key+'SurfaceOnly']+=1
            if any(original[key]!=current[key]for key in CONTENT):
                t['riskChange']+=1
                t['riskClean']+=int(not first)
                t['riskWorse']+=int(align(ref,z)[0]>first)
            if r['audit'].get('manual')and k=='auto':
                t['reviewAndChanged']+=1
    return result


def merge(groups):
    out={}
    for g in groups:
        for k,t in g.items():out.setdefault(k,Counter()).update(t)
    return out


def run(a):
    lock,proof=guard(a)
    inputs={}
    groups={}
    for name in (*PANELS,'archive'):
        if name in PANELS:
            rows,info=paired(a,name,lock,proof)
        else:
            rows,info=paired_data(a.work,a.version,name)
            assert info['model']==lock['model']and info['files']==lock['files']
        inputs[name]=fingerprint(info)
        groups[name]=stats(rows)
    groups['combined']=merge(groups[k]for k in PANELS)
    groups['wenet']=merge(groups[k]for k in ROOMS)
    once(a.output,dict(lock=digest(a.lock),method=digest(Path(__file__)),inputs=inputs,groups=groups))
    print('content',groups['combined']['auto'])


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    run(p.parse_args())

