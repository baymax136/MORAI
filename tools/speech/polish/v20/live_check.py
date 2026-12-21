"""Verify local input, unrelated and intersecting terms, ordinary and revised turns."""
from pathlib import Path
import sys,subprocess,json
from field19 import save,load,raw,fingerprint
from time import perf_counter
w,root=map(Path,sys.argv[1:3])
sys.path.insert(0,str(Path(__file__).resolve().parent))
from timing_eval import to_wave
pcm=raw(w,load(w/'audio07/manifest.json')[154])
f=w/'public.wav'
to_wave(f,pcm)
jobs=[
    dict(wave=str(f)),
    dict(wave=str(f),terms=['不会命中的词表条目']),
    dict(wave=str(f),terms=['是很干的']),
    dict(text='学校门口那条路叫银辛路，旁边有棵银杏树。'),
    dict(text='为了避免重复付款，订单金额和卡号都不要动。'),
    dict(text='给外公买帽子，给外婆买手套。外婆的换成围巾。',mode='explicit'),
    dict(text='下周我们不营业，我说反了，下周我们营业。',mode='explicit'),
    dict(text='我想了解低碳务平台的入驻流程。',context='园区刚上线低碳技术成果转化服务平台。'),
    dict(text='我想了解低碳务平台的入驻流程。',context='园区刚上线低碳技术成果转化服务平台。',terms=['低碳务平台']),
]
proc=subprocess.run([sys.executable,'-B','-X','utf8',str(root/'local.py'),'--backend','cuda','--jsonl'],
      cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=112,
      input=''.join(json.dumps(dict(q,id=i))+'\n' for i,q in enumerate(jobs)).encode())
if proc.returncode:raise RuntimeError(proc.stderr.decode(errors='replace')[-600:])
out=[json.loads(s)for s in proc.stdout.decode().splitlines()]
assert len(out)==len(jobs)
for i,a in enumerate(out):
    print(i,a.get('code'),a.get('accepted'),a.get('fallback'),a.get('stats',{}).get('temporalRepair'),flush=True)
    assert a.get('id')==i and not a.get('error') and not a.get('fallback')
assert out[0]['text']==out[1]['text']!=out[0]['draft']
assert out[2]['text']==out[0]['draft']
for i in (3,4,8):assert out[i]['text']==jobs[i]['text'],i
assert '外公' in out[5]['text'] and '围巾' in out[5]['text'] and '手套' not in out[5]['text']
assert not ('不营业' in out[6]['text'] and out[6]['text']!=jobs[6]['text'])
assert '低碳技术成果转化服务平台'in out[7]['text']
save(w/'protocol-test.json',dict(n=len(jobs),fallback=0,terms=3,hash=fingerprint([t['text']for t in out])))
print('protocol ok')
