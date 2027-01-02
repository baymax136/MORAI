"""Apply this source-only update to the pinned 1.9 desktop R6 baseline."""
from pathlib import Path
import argparse
import hashlib
import shutil
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE.parent/'release19'))
from desk import change

ORIGINAL={
    'model/residual19.py':'09a958a7019be498bca42a2b3b20d567e124ae9720891d6510014740cc032fe3',
    'model/seams19.py':'8a165aaebbb672106d35af2e07109417272cfc2cadb204a824af873517f64d59',
    'model/shorten19.py':'54cadc9e9f13cfd24a9a7799158fb33f9790c42a6362799ee6139578b0e3be9c',
    'model/recovery16.py':'31ad29ad33d1dfb2c51ed72e9a26e39a8983b93851985278d38c88ed7bdeb19d',
    'audio19.py':'ff964c6711a08958822346d3083d9e58bea95c52697bc528da730b02cd204757',
    'polish19.py':'c8c71eaf4c03c11744c96a2c79bedaf6b794ec3271bb8e2580256c085581a9ff',
    'model/ahead19.py':'50f594b368697dbbd9c0eda364ae3a6b6681277ea87f6c2ebfb4d9ec03c80c64',
    'model/pipeline19.py':'2062dbf580b38a2c8747a13f8f33de53d565e8e384814929de1282619458cf24',
    'model/termreview19.py':'10ff0f4e36bd9efbc945e8bcc09feff1524993f77ff3a1063ddf95d99b33172b',
    'model/wordedge19.py':'82123be7e945b96a90b583ef2bbd64f06b8e0c0e254c4107ce04f85056af2632',
    'local.py':'2c4453193fc52b763b5786c44a5f6b23d55907dfe53c240aabf257b4205bb11f',
    'Preview.cs':'596e484d587e54330fd0d017242939b9bb71118c85e7117d1652446bd3fe2da4',
    'model/once19.py':'f9536134163f13dbd0b3efe4e30a06aa931e6d0e896bbeec07866924482a5d98',
    'model/phase19.py':'87a5f2bb9322c0663b668d27c4c33c88406d9107baf08063ad751b903006c3c5',
}
ENGINE=('phraseoffer19.py','repeatedslot19.py','endcue19.py','soundlex19.py','referenceoffer19.py','copiedend19.py','echoalert19.py','nativepolicy19.py','sourcedspan19.py','resolvefields19.py','tracewords19.py')


def audio(s):
    end="""    return value,details(info,len(observations['pcm']))"""
    s=change(s,end,'''    if (initial==text and value==text and not terms and not context and loss is None
            and not info.get('reviewMs') and not info.get('accepted')):
        import endcue19
        note=endcue19.review(recognizer,text,observations,info)
        if note:info=note
'''+end)
    s=change(s,'''    if draft is None:
        draft=editor.analyze(text,context=context,terms=terms)''',
             '''    if draft is None:
        if initial==text and loss is None:
            from nativepolicy19 import select
            draft=select(editor,text,track,context,terms,full=full)
        else:
            draft=editor.analyze(text,context=context,terms=terms)''')
    s=change(s,'''        note=unwritten19.review(text,observations,info)''',
             '''        note=unwritten19.review(text,observations,info)
        if not note:
            import echoalert19
            note=echoalert19.review(text,observations,info)''')
    hook='''            if (value==text and not info.get('accepted') and not terms
                    and not context and loss is None and initial==text):
                import soundcheck19'''
    s=change(s,'''                if extra:info=extra
        if value!=text and history_veto(text,value,context):''',
             '''                if extra:info=extra
            if value==text and not terms and not context and not info.get('reviewMs'):
                import soundlex19
                corrected=soundlex19.review(editor,recognizer,text,observations,info)
                if corrected:value,info=corrected
        if value!=text and history_veto(text,value,context):''')
    return change(s,hook,'''            if (value==text and not info.get('accepted') and not terms
                    and not context and loss is None and initial==text):
                import sourcedspan19
                verified=sourcedspan19.review(recognizer,text,observations,info)
                if verified:value,info=verified
'''+hook)


def polish(s):
    s=change(s,'''    def __init__(self,folder=MODEL,threads=4,backend='auto',*,faithful=True):''',
             '''    def __init__(self,folder=MODEL,threads=4,backend='auto',*,faithful=True,parallel_start=False):''')
    s=change(s,'''        self.precomputed=setup(self)''',
             '''        if not parallel_start:
            self.precomputed=setup(self)''')
    s=change(s,'''        self._missing=None''',
             '''        self._missing=None
        if parallel_start:
            # Preview constructs and validates all three graphs before
            # publishing readiness. The independent CPU graphs may be
            # unpacked while the main thread loads the semantic backend.
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(max_workers=2,thread_name_prefix='startup') as jobs:
                fast=jobs.submit(setup,self)
                generator=jobs.submit(self.warm)
                self.semantic.load()
                generator.result()
                self.precomputed=fast.result()''')
    s=change(s,'''            import contrast19
            checked = contrast19.guard''',
             '''            import tracewords19,contrast19
            checked = tracewords19.resolve(self,text,context,terms,checked)
            checked = contrast19.guard''')
    return change(s,'''        return lastpass19.revise(editor,text,result,context=context,terms=terms,audit=audit)''',
                  '''        result=lastpass19.revise(editor,text,result,context=context,terms=terms,audit=audit)
        import resolvefields19
        return resolvefields19.review(editor,text,result,context=context,terms=terms,audit=audit)''')


def offers(s):
    s=change(s,'''    if distinct(text,history):''',
             '''    from tracewords19 import disconnect
    if terms or disconnect(text,history) or distinct(text,history):''')
    return change(s,'''    return suggestion(text,verify(editor,text,history,terms,base))''',
                  '''    previous=verify(editor,text,history,terms,base)
    if not previous and not base:
        from tracewords19 import hint
        previous=hint(editor,text,history,terms)
        if not previous:
            import copiedend19,referenceoffer19,phraseoffer19
            previous=(copiedend19.check(editor,text,history,terms,automatic=False)
                      or referenceoffer19.hint(editor,text,history,terms)
                      or phraseoffer19.hint(editor,text,history,terms))
    return suggestion(text,previous)''')


def ahead(s):
    s=change(s,'import threading\n','import threading\nfrom nativepolicy19 import select as native_draft,early\n')
    s=change(s,'or seams19.regions(track,text,raw,full))',
             'or seams19.regions(track,text,raw,full) or early(track,text,raw,full))')
    old='''editor.analyze(text,context=context,terms=())'''
    if s.count(old)!=5:
        raise RuntimeError('Changed scheduling sites')
    return s.replace(old,'native_draft(editor,text,track,context,full=full)')



def prewarm(s):
    s=change(s,'''        self.recognizer=None
        self.playback=None''',
             '''        self.recognizer=None
        self._speech_jobs=[]
        self.playback=None''')
    s=change(s,'''    def close(self):
        self.playback=None''',
             '''    def prepare_speech(self):
        # Private one-way preview hint. No wave data, draft or input device.
        # Both objects are the same instances used by the first real call.
        import os,threading
        if (self._speech_jobs or self.recognizer is not None or not self.args.preview
                or self.device!='cuda' or os.getenv('MORAI_POLISH_PREPARE')=='0'):
            return
        if _free_gpu()<5*1024**3:
            return

        def listener():
            from audio19 import Listener
            path=self.sayit.resolve(strict=True)
            with self.editor._check_lock:
                if self.editor._listener is None:
                    self.editor._listener=Listener(self.editor,path)
            # The large optional decoder remains lazy.

        def attempt(fn):
            try:
                fn()
            except Exception:
                # Defer failures to normal foreground validation.
                pass

        for fn in (self._recognizer,listener):
            job=threading.Thread(target=attempt,args=(fn,),name='morai-prepare')
            job.start()
            self._speech_jobs.append(job)

    def close(self):
        for job in getattr(self,'_speech_jobs',()):
            job.join()
        self.playback=None''')
    s=change(s,'''    def asr(self):
        if self.recognizer is None:''',
             '''    def asr(self):
        jobs=getattr(self,'_speech_jobs',())
        if jobs:
            # A draft need only wait for the recognizer. Listener publication
            # and foreground use share the editor's original lock.
            jobs[0].join()
        return self._recognizer()

    def _recognizer(self):
        if self.recognizer is None:''')
    return change(s,'''    for line in sys.stdin.buffer:
        payload=None''',
                  '''    for line in sys.stdin.buffer:
        if preview and line==b'{"operation":"prepareSpeech"}\\n':
            try:
                session.prepare_speech()
            except Exception:
                pass
            continue
        payload=None''')


def front(s):
    s=change(s,'''    void BeginRecording() {''',
             r'''    bool speechPrepared;
    void PrepareSpeech() {
        if(speechPrepared || device!="CUDA") return;
        // The microphone remains owned by this window. Send no samples here.
        WriteRequest(Encoding.UTF8.GetBytes("{\"operation\":\"prepareSpeech\"}\n"),null);
        speechPrepared=true;
    }

    void BeginRecording() {''')
    s=change(s,'''            ShowTimer();
            recordingTimer.Start();''',
             '''            ShowTimer();
            recordingTimer.Start();
            try { PrepareSpeech(); } catch(IOException) { } catch(InvalidOperationException) { }''')
    s=change(s,'''            if(dialog.ShowDialog(this)!=DialogResult.OK) return;''',
             '''            try { PrepareSpeech(); } catch(IOException) { } catch(InvalidOperationException) { }
            if(dialog.ShowDialog(this)!=DialogResult.OK) return;''')
    return change(s,'''                        var live=window.Request("",args[3]);''',
                  '''                        window.PrepareSpeech();
                        window.PrepareSpeech();
                        var live=window.Request("",args[3]);''')


def frames(s):
    # Keep validation, logit checks and collection in Recovery intact.
    return change(s,'''        logits,*states=self.load().model.run(ids)''',
                  '''        provider=self.load().model
        f=getattr(self.local,'text_frame',None)
        logits,*states=provider.run(ids) if f is None else f(provider,ids)''')


def front_backend(s):
    s=prewarm(s)
    s=change(s,'''        self.editor=Editor(folder,threads=args.threads,backend=args.backend,faithful=True)''',
             '''        import os
        concurrent=(args.preview and (os.cpu_count() or 1)>=6
                    and os.environ.get('MORAI_POLISH_PARALLEL_START')!='0')
        self.editor=Editor(folder,threads=args.threads,backend=args.backend,faithful=True,
                           parallel_start=concurrent)''')
    s=change(s,'''class Session:''',
             '''def _free_gpu():
    """Conservative free bytes for optional warmup. WDDM can hide Vulkan usage."""
    import torch,subprocess
    try:
        available=torch.cuda.mem_get_info()[0]
        if sys.platform!='win32' or available<5*1024**3:
            return available
        import os
        root=Path(os.environ['SystemRoot'])
        if not root.is_absolute():return 0
        result=subprocess.run([str(root/'System32'/'nvidia-smi.exe'),
                '--query-gpu=memory.free','--format=csv,noheader,nounits'],
                stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,timeout=.65,check=True)
        # Preview and Vulkan may use different adapters. Skip speculative
        # loading when either adapter is busy or a counter is unavailable.
        device_free=min(int(v.strip()) for v in result.stdout.splitlines())*1024**2
        return min(available,device_free)
    except (OSError,KeyError,ValueError,RuntimeError,subprocess.SubprocessError):
        return 0


class TextFrame:
    """Reuse exact semantic tensors inside one text call, never across calls.

    Raw model results only. Candidate selection, stop words, intent scoring,
    previous context checks and term protection run independently on each pass.
    """
    def __init__(self):
        self.engine=None
        self.entries={}
        self.room=12*1024**2

    @staticmethod
    def copy(rows):
        return [a.copy() for a in rows]

    def __call__(self,provider,ids):
        if (ids.size>128 or ids.shape[0]>2 or provider.device not in ('cpu','cuda') or provider.failures
                or provider.engine is None):
            return provider.run(ids)
        # ids is always the validated int64 array including padding and
        # both special tokens. Never reuse a row in a different batch.
        if self.engine is None:
            self.engine=provider.engine
        if provider.engine is not self.engine:
            return provider.run(ids)
        key=ids.shape,ids.tobytes()
        if key in self.entries:
            return self.copy(self.entries[key])
        out=provider.run(ids)
        if (provider.engine is self.engine and not provider.failures and len(self.entries)<12):
            size=sum(a.nbytes for a in out)
            if size<=self.room:
                self.entries[key]=self.copy(out)
                self.room-=size
        return out


def text_request(fn):
    from functools import wraps
    @wraps(fn)
    def run(self,payload,progress=None):
        import os
        local=getattr(getattr(getattr(self,'editor',None),'semantic',None),'local',None)
        if local is None:
            return fn(self,payload,progress)
        previous=getattr(local,'text_frame',None)
        skip=(getattr(self.args,'wav',None)
              or (isinstance(payload,dict) and any(payload.get(k) is not None
                  for k in ('_localAudio','wave','wav','operation')))
              or os.environ.get('MORAI_POLISH_SHARE_TEXT')=='0')
        frame=local.text_frame=None if skip else TextFrame()
        try:
            return fn(self,payload,progress)
        finally:
            local.text_frame=previous
            if frame is not None:
                frame.engine=None
                frame.entries.clear()
    return run


class Session:''')
    return change(s,'''    def request(self,payload,progress=None):''',
                  '''    @text_request
    def request(self,payload,progress=None):''')


def residual(s):
    """Only shorten a review if no possible suffix could affect the decision."""
    bound='''    manual=(persistent and event.score>=(.67 if full else .81)
            or full and count>=5 and extra>=4 and strong>=3 and event.score>=.79)'''
    meta='''    info=dict(detected=1,possibleMulti=1,gapScoreShown=1,gapScore=event.score,
              reviewMs=event.bounds(ms),gapAgreement=extra,gapMulti=multi)'''
    s=change(s,bound+'\n','')
    s=change(s,meta+'\n','')
    return change(s,'''    from shorten19 import residual_reads
    reads=residual_reads(rec,clips,text,heard,trace)''',
                  bound+'\n'+meta+'''
    # The whole-utterance vote for each insertion is independent of every
    # later crop. Local support alone cannot satisfy the two-vote rule.
    veto_only=bool(manual and (terms or event.score<.81 or count<4 or not strong or extra<2
                or not any(total==2 and bounds(tracks[0],text,event,at,word,ms)
                           for at,word,total,_,_ in proposals(text,heard,()))))
    if not manual:
        # bounds uses only len(word). Try every allowed size at every cut,
        # with the original alignment. This never supplies a candidate.
        if not any(bounds(tracks[0],text,event,i,range(n),ms)
                   for i in range(len(clean(text))+1) for n in range(2,8)):
            # Keep the shortest observation for the downstream bridge gate.
            rec.decode(min(clips,key=len))
            trace['windows']=trace.get('windows',0)+1
            return
    from shorten19 import residual_reads
    reads=residual_reads(rec,clips,text,heard,trace,veto_only=veto_only)
    if veto_only and reads is not None:
        return text,dict(info,manual=1,gapReview=1)''')


def shorten(s):
    s=change(s,'def residual_reads(rec,clips,text,heard,trace):',
             'def residual_reads(rec,clips,text,heard,trace,*,veto_only=False):')
    s=change(s,'''    coherent=0
    for idx in sorted(range(len(clips)),key=lambda i:len(clips[i])):''',
             '''    coherent=0
    for done,idx in enumerate(sorted(range(len(clips)),key=lambda i:len(clips[i])),1):''')
    return change(s,'''            if coherent>=len(views)-2:return
    return views''','''            if coherent>=len(views)-2:return
        # Three misses make the six-of-eight veto impossible. The caller
        # has already excluded automatic edits. No partial vote is used.
        if veto_only and (not same or done-coherent>2):
            return ()
    return views''')


def seams(s):
    s=change(s,'''    reads=[clean(net.decode(clip)).casefold() for clip in excerpts(pcm,lo,hi)]''',
             '''    clips=list(excerpts(pcm,lo,hi))
    reads=[]
    for j,clip in enumerate(clips):
        if sum(edge in s for s in reads)+len(clips)-j<5:
            return
        reads.append(clean(net.decode(clip)).casefold())''')
    s=change(s,'''    # Stop if two views cannot agree on both flanks, even in deep mode.
    heard=[clean(net.decode(pcm0)) for pcm0 in excerpts(pcm,lo-270,hi+30)]''',
             '''    clips=list(excerpts(pcm,lo-270,hi+30))
    heard=[]''')
    return change(s,'''    for j,s in enumerate(heard):
        for term in rx.findall(s):''',
                  '''    for j,clip in enumerate(clips):
        # Fail closed only. A possible winner must still face all rivals.
        if max(map(len,bag.values()),default=0)+len(clips)-j<3:
            return
        s=clean(net.decode(clip))
        heard.append(s)
        for term in rx.findall(s):''')


def projected(base):
    changes=[('model/recovery16.py',frames),('local.py',front_backend),('Preview.cs',front),('polish19.py',polish),('audio19.py',audio),('model/ahead19.py',ahead),('model/termreview19.py',offers)]
    changes.extend([('model/residual19.py',residual),('model/shorten19.py',shorten),
                    ('model/seams19.py',seams)])
    result={}
    for name,fn in changes:
        data=(base/name).read_bytes()
        if hashlib.sha256(data).hexdigest()!=ORIGINAL[name]:
            raise ValueError('Unexpected source '+name)
        data=fn(data.decode('utf8').replace('\r\n','\n')).encode('utf8')
        if name.endswith('.py'):
            compile(data,name,'exec')
        result[name]=data
    for k in ENGINE:
        name='model/'+k
        if (base/name).exists():
            raise ValueError('Module collision '+name)
        data=(HERE/k).read_bytes()
        compile(data,name,'exec')
        result[name]=data
    return result


def build(base,dest):
    if not base.is_dir() or dest.exists() or dest.resolve().is_relative_to(base.resolve()):
        raise ValueError('Use a separate, fresh destination')
    if any(p.is_symlink() or getattr(p.lstat(),'st_file_attributes',0)&1024 for p in [base,*base.rglob('*')]):
        raise ValueError('Links in input')
    changes=projected(base)
    shutil.copytree(base,dest,ignore=shutil.ignore_patterns('__pycache__','preview.png','*.exe'))
    for name,content in changes.items():
        (dest/name).write_bytes(content)
    print('Built',len(changes),'modules')


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('base',type=Path)
    p.add_argument('dest',type=Path)
    a=p.parse_args()
    build(a.base,a.dest)
