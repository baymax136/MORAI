"""Offline quality only. Use the same freshly decoded drafts for both editors."""
from pathlib import Path
import sys,time,json,hashlib
sys.path.insert(0,str(Path(__file__).resolve().parent))
from recognize import SRC, rows, resume, digest
from model import Decoder, SAYIT
from editor import Editor

HEAD=("<|im_start|>system\n你是听写整理引擎：把语音识别的口述原文整理成用户真正想输出的文本，"
      "只输出整理结果。<|im_end|>\n<|im_start|>user\n<scene>assistant</scene>\n"
      "<target_lang>中文</target_lang>\n<text>")
TAIL="</text><|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n<dictate>"


def baseline(model, source):
    if not source.strip():
        return dict(mode='empty',text='',editMs=0)
    try:
        s,info=model.completion(HEAD+source+TAIL,['</dictate>','<|im_end|>','<|im_start|>'],max(176,len(source)*2))
        return dict(mode='sayit',text=s,editMs=info['ms'])
    except (ValueError,OSError,RuntimeError):
        return dict(mode='failed',text='',editMs=-1)


def build_id(label):
    if label=='sayit':
        return digest(HEAD+TAIL+SAYIT[2]+(SRC/'model.py').read_text('utf8')+(SRC/'qa/compare.py').read_text('utf8'))
    return digest('\n'.join(f.read_text('utf8') for f in sorted(SRC.glob('*.py'))))


def quality(work,root,label,keys):
    stamp=build_id(label)
    print('profile',label,'id',stamp,flush=True)
    with (Decoder(root,SAYIT,verify=True) if label=='sayit' else Decoder(root,verify=True)) as model:
        editor=Editor(model)
        if label=='sayit':
            assert baseline(model,'这次测试的是语音输入。')['mode']=='sayit'
        else:
            editor.warm()
        for key in keys:
            originals=rows(work,key)
            path=work/('spoken-'+key+'.jsonl')
            stop=time.monotonic()+2400
            while True:
                if path.exists() and len(path.read_bytes().splitlines())==len(originals):break
                if time.monotonic()>stop:raise TimeoutError('missing drafts '+key)
                time.sleep(3)
            inputs=resume(path)
            assert all(a['sha256']==b['sha256'] for a,b in zip(originals,inputs,strict=True))
            output=work/(label+'-'+key+'.jsonl')
            done=resume(output)
            assert len(done)<=len(inputs)
            assert all(c['build']==stamp and c['key']==digest(x['text']) for x,c in zip(inputs,done))
            started=time.monotonic()
            with output.open('a',encoding='utf8') as f:
                for i,row in enumerate(inputs[len(done):],len(done)+1):
                    src=row['text']
                    result=baseline(model,src) if label=='sayit' else (
                        editor.write(src,speech=True) if src.strip() else dict(text='',mode='empty',editMs=0))
                    result.update(key=digest(src),build=stamp)
                    print(json.dumps(result,ensure_ascii=False),file=f,flush=True)
                    if i%100==0 or i==len(inputs):
                        print(label,key,i,len(inputs),round(time.monotonic()-started,2),flush=True)


if __name__=='__main__':
    quality(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3],sys.argv[4:])
