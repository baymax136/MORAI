"""Smoke test a real local WAV and two verified dropout cases in the preview worker."""
from pathlib import Path
import json
import subprocess
import sys
import tempfile
import wave

from bench17 import letters,read
from score17 import align


def run(work,out):
    with tempfile.TemporaryDirectory(dir=work) as scratch:
        def encode(name,path):
            file=Path(scratch)/(name+'.wav')
            with wave.open(str(file),'wb') as f:
                f.setparams((1,2,16000,0,'NONE','NONE'))
                f.writeframes(path.read_bytes())
            return str(file)

        root=work/'holdout'
        results=read(root/'1.7.json')['results']
        tests={}
        for i in range(4):
            folder=root/str(i)/'session17'
            for j,(r,ev) in enumerate(zip(read(folder/'manifest.json'),read(folder/'evidence.json'),strict=True)):
                x=ev['truncated']['text']
                loss=ev['truncated']['condition']
                edits=results[24*i+j]
                y=edits['additional']
                ref=letters(r['expected'])
                if (loss not in tests and len(letters(x))>=6 and len(letters(y))>=len(letters(x))+2
                        and letters(y)!=letters(edits['1.7+marked']) and align(ref,letters(y))[0]==0):
                    file=encode(loss,folder/(r['code']+'.pcm'))
                    tests[loss]=(dict(draft=x,wave=file,loss=loss,verbatim=True),y)
        assert len(tests)==2
        a,b=tests.values()
        jobs=[a[0],b[0],dict(a[0],draft='ABCDEFGH XYZ'),dict(b[0],explicit=True),
              dict(wave=a[0]['wave'],verbatim=True),dict(wave=str(Path(scratch)/'missing.wav')),
              dict(draft='我们准备去博参观',verbatim=True)]
        r=subprocess.run([sys.executable,'-B','-X','utf8','local.py','--preview'],cwd=out,
                         input=''.join(json.dumps(item)+'\n' for item in jobs).encode(),
                         capture_output=True,timeout=210,check=True)
        replies=[json.loads(line) for line in r.stdout.splitlines()]
        ready,*answers=[v for v in replies if not v.get('progress')]
        assert ready['device']=='cuda' and len(answers)==len(jobs)
        for response,(job,expected) in zip(answers[:2],(a,b)):
            assert response['draft']==job['draft'] and response['text']==expected
            assert not response['fallback'] and response['recovered']>=2 and response['spans']
            print(job['loss'],'restored',response['recovered'],'characters')
        assert answers[2]['error'] and answers[3]['error'] and answers[5]['error']
        assert answers[4]['draft'] and answers[4]['text'] and not answers[4]['fallback']
        assert '博物馆' in answers[6]['text']
        print('Local WAV, mismatch, explicit mode, missing file and subsequent recovery passed')


if __name__=='__main__':
    run(*map(Path,sys.argv[1:]))
