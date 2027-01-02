"""Derive a new build without changing the two previous frozen candidates."""
from pathlib import Path
import argparse,os,shutil
from field19 import load,digest,save

SRC=Path(__file__).resolve().parent
BASE={'polish19.py':'6e909e8232e9b9ff3b0d505e1dff43f9274aaa9014effd389a058f09296f2ab3',
      'audio19.py':'fb61b0776101934d76c89573f636fbed6efbcc310a234fe6a6fa3b8704763dd7',
      'model/engine.py':'f718d19c8ff3b6aa7658d43ae065d32d35a2ab89a5442885dae0cc724affacff',
      'verify19.py':'d93c0f7c51c2d2083c5e9ad4e4044ca5e35129b8d2f1ca8f69f390694eb8f00e'}


def edit(file,changes):
    s=file.read_text('utf8')
    for old,new in changes:
        if s.count(old)!=1:
            raise RuntimeError((file.name,old[:170]))
        s=s.replace(old,new)
    compile(s,str(file),'exec')
    file.write_text(s,'utf8',newline='\n')


def text_policy(home):
    model=home/'model'
    for name in ('downstream19.py','groundedit19.py','estimate19.py','nounedge19.py','farjoin19.py','senseguard19.py','respect19.py','literalspan19.py','echoform19.py','fracture19.py','carry19.py','guardrail19.py','grammar19.py','keepwords19.py','reported19.py'):
        shutil.copyfile(SRC/name,model/name)
    edit(home/'polish19.py',[(
"""def term_change(text,result,terms):""",
r"""def term_change(text,result,terms):
    if _literal_change(text,result,terms):
        return True
    if not terms or result==text:
        return False
    # ASR may insert a comma in the middle of a protected Chinese phrase.
    # This second veto does not fold symbols, identifiers or numbers.
    chinese=tuple(t for t in terms if re.fullmatch('[一-鿿]{2,}',t))
    if not chinese:
        return False
    gap=r'(?<=[一-鿿])[，,、 \t\u3000\u200b]+(?=[一-鿿])'
    left,right=re.sub(gap,'',text),re.sub(gap,'',result)
    if left==text and right==result:
        return False
    return _literal_change(left,right,chinese)


def _literal_change(text,result,terms):"""),(
"""        if (isinstance(text,str) and text!=value and (self.faithful if faithful is None else faithful)
                and all(v is None for v in (segments,pcm,reviews))
                and (relations19.veto(text,value,context) or
                     lexical19.stable_reading(self,text,context,value,stats))):
            return text,dict(keepRelation=1)
        return value,stats""",
"""        if (isinstance(text,str) and (self.faithful if faithful is None else faithful)
                and all(v is None for v in (segments,pcm,reviews))):
            import echoform19,guardrail19,respect19,senseguard19
            if terms and text!=value and (cause:=senseguard19.reason(self,text,context,value)):
                return text,{cause:1}
            if (text!=value and (relations19.veto(text,value,context) or
                    lexical19.stable_reading(self,text,context,value,stats))):
                if context or not guardrail19.allow_lexeme(self,text,value,stats):
                    held=text,dict(keepRelation=1)
                    if terms:return held
                    spelling=echoform19.review(self,text,context,held)
                    if spelling[0]!=value:return held
                    return respect19.check(self,text,context,spelling)
            if not terms:
                value,stats=guardrail19.check(self,text,context,value,stats)
                if context:
                    import carry19
                    value,stats=carry19.review(self,text,context,value,stats)
                elif len(text)>94:
                    import carry19
                    value,stats=carry19.passage(self,text,value,stats)
                result=echoform19.review(self,text,context,(value,stats))
                if context or len(text)>94:
                    import fracture19
                    result=fracture19.review(self,text,context,result)
                    import nounedge19
                    result=nounedge19.review(self,text,context,result)
                    result=nounedge19.replay(self,text,context,result)
                    import farjoin19
                    result=farjoin19.review(self,text,context,result)
                return respect19.check(self,text,context,result)
        return value,stats""")])


def refinements(src,home,sources,policies):
    from packtime19 import add
    model=home/'model'
    for name in ('framepack19','turnspan19','timehead19','timechoice19','timing19','teacher19',
                 'microasr19','pulse19'):
        shutil.copyfile(SRC/(name+'.py'),model/(name+'.py'))
    early=sources.get('early')
    add(src,home,{k:v for k,v in sources.items() if k!='early'},early=early)
    if early:
        if len(early)==3:
            for name in ('coverhead19','coverage19','coverlisten19'):
                shutil.copyfile(SRC/(name+'.py'),model/(name+'.py'))
        from composelex19 import install
        install(home,edit,policies)
    edit(model/'engine.py',[(
"""        def graph(name):
            if config['files'][name]!=digest(root/name):""",
"""        def graph(name):
            if name=='listen.onnx':
                from framepack19 import graph as unpack
                return ort.InferenceSession(unpack(root,config),opts,providers=['CPUExecutionProvider'])
            if config['files'][name]!=digest(root/name):""")])
    edit(home/'polish19.py',[(
"""        self.heads=Heads(self.folder,self.config)""",
"""        self.heads=Heads(self.folder,self.config)
        import framepack19
        framepack19.bind(self)""")])
    if policies:
        behavior(home,sources)


def behavior(home,sources):
    if all(v in sources for v in ('timing','repeatTiming','candidate')):
        for name in ('clockwave19','clockgate19','grain19','once19','syllable19','anchorcheck19','polarity19'):
            shutil.copyfile(SRC/(name+'.py'),home/'model'/(name+'.py'))
        edit(home/'audio19.py',[(
"""            result=Track(self.alphabet,scores[0].cpu().numpy())""",
"""            result=Track(self.alphabet,scores[0].cpu().numpy())
            once19.remember(self.extract,pcm,features)"""),(
"""def request(editor,text,raw,recognizer,*""",
"""import once19


@once19.scoped
def request(editor,text,raw,recognizer,*"""),(
"""            readings=packet or review(recognizer,raw,initial=initial)
            if readings['heard'][0]!=text:""",
"""            readings=packet or review(recognizer,raw,initial=initial)
            if observations:
                observations['packet']=readings
            if readings['heard'][0]!=text:"""),(
"""        if value!=text and history_veto(text,value,context):
            value,info=before""",
"""        if value==text and not info.get('accepted'):
            import clockgate19
            value,info=clockgate19.recheck(editor,recognizer,observations['pcm'],text,observations,(value,info))
        if value!=text and history_veto(text,value,context):
            value,info=before"""),(
"""    if trace.get('gapReview'):
        return 'gap'""",
"""    if trace.get('gapReview') or trace.get('clockReview'):
        return 'gap'""")])
        shutil.copyfile(SRC/'mixedreview19.py',home/'model/mixedreview19.py')
        edit(home/'audio19.py',[(
"""    if not observations:
        return result
    import weakword19""",
"""    if not observations:
        if (observations is not None and initial==text and result[0]==text and result[1].get('protected')
                and not history_veto(text,text,context)):
            import mixedreview19
            audit=mixedreview19.review(editor,recognizer,raw,text,listener,observations,result[1])
            if audit:return text,details(audit,len(raw))
        return result
    import weakword19"""),(
"""        if value!=text and history_veto(text,value,context):
            value,info=before""",
"""        if value==text:
            import mixedreview19
            audit=mixedreview19.review(editor,recognizer,observations['pcm'],text,listener,observations,info)
            if audit:info=audit
        if value!=text and history_veto(text,value,context):
            value,info=before""")])
        shutil.copyfile(SRC/'pairaudio19.py',home/'model/pairaudio19.py')
        edit(home/'audio19.py',[(
"""import once19
""",
"""import once19
import pairaudio19
"""),(
"""    track=listener(raw) if listener is not None else editor.acoustic(recognizer.models,raw)""",
"""    track=listener(raw) if listener is not None else editor.acoustic(recognizer.models,raw)
    if initial is not None and not loss:
        pairaudio19.capture(raw,track)"""),(
"""    if any(audit.get(k) for k in ('overlap','presence','hiddenSpeech','incompleteCheck','important')):""",
"""    if any(audit.get(k) for k in ('overlap','presence','hiddenSpeech','incompleteCheck','important','pairedReview')):"""),(
"""    parts=[]
    for i,(a,b) in enumerate(sections,1):""",
"""    parts=[]
    paired=pairaudio19.Pairing(len(sections)>1 and not terms and not context)
    for i,(a,b) in enumerate(sections,1):"""),(
"""        text,y,trace=recognize(editor,pcm[a:b],recognizer,terms=terms,full=full,""",
"""        clip=pcm[a:b]
        (text,y,trace),track=paired.recognize(recognize,editor,clip,recognizer,terms=terms,full=full,"""),(
"""        if 'reviewMs' in trace:
            marks.append(marker(len(output),a//32,trace,terms))""",
"""        if 'reviewMs' in trace:
            marks.append(marker(len(output),a//32,trace,terms))
        pair=paired.check(editor,recognizer,clip,a,len(output),track,text,y,trace)
        if pair:
            marks.append(pair)
            stats['pairedReview']+=1
            if not trace.get('manual'):
                stats['manual']+=1""")])
    edit(home/'audio19.py',[(
"""    return value,details(info,len(observations['pcm']))""",
"""    if value!=text and len(clean(text))==len(clean(value)):
        import literalspan19
        tag=literalspan19.reason(text,context,value)
        if tag:return text,{tag:1}
    return value,details(info,len(observations['pcm']))""")])
    if 'fluent' in sources:
        if 'turn' not in sources:
            raise ValueError('Readable preview requires the repair module')
        shutil.copyfile(SRC/'response19.py',home/'model/response19.py')
        shutil.copyfile(SRC/'disputed19.py',home/'model/disputed19.py')
        edit(home/'audio19.py',[(
"""    value,stats=fallback
    return value,details({**trace,**note,**stats},len(raw))""",
"""    value,stats=fallback
    if (primary and not terms and value==text and not stats.get('accepted')
            and not history_veto(text,text,context)):
        import response19
        extra=response19.mark(editor,recognizer,raw,track,text,scripts[1:])
        if extra:
            return text,details({**trace,**stats,**extra},len(raw))
        if crowded and not lost and not note:
            import disputed19
            cue=disputed19.mark(editor,recognizer,raw,track,text,scripts,crowded)
            if cue:
                return text,details({**trace,**stats,**cue},len(raw))
    return value,details({**trace,**note,**stats},len(raw))""")])
        shutil.copyfile(SRC/'pipeline19.py',home/'model/pipeline19.py')
        edit(home/'audio19.py',[(
"""    if hasattr(recognizer,'transcribe'):
        x,meta=recognizer.transcribe(raw)""",
"""    import pipeline19
    options={}
    if pipeline19.use(editor,raw,recognizer,context):
        x,meta,options=pipeline19.prepare(editor,None,raw,recognizer,context=context,full=full,valid=valid)
    elif hasattr(recognizer,'transcribe'):
        x,meta=recognizer.transcribe(raw)"""),(
"""    value,trace=request(editor,x,raw,recognizer,initial=x,terms=terms,full=full,context=context)""",
"""    value,trace=request(editor,x,raw,recognizer,initial=x,terms=terms,full=full,context=context,**options)""")])
        shutil.copyfile(SRC/'stammer19.py',home/'model/stammer19.py')
        edit(home/'audio19.py',[(
"""    if value!=text and len(clean(text))==len(clean(value)):""",
"""    if value!=text and info.get('accepted') and info.get('added')==1:
        import stammer19
        if stammer19.ambiguous(text,value):
            return text,dict(keepRestart=1)
    if value!=text and len(clean(text))==len(clean(value)):""")])
        from present19 import configure
        shutil.copyfile(SRC/'fluent19.py',home/'model/fluent19.py')
        shutil.copyfile(SRC/'passageflow19.py',home/'model/passageflow19.py')
        shutil.copyfile(SRC/'selective19.py',home/'model/selective19.py')
        shutil.copyfile(SRC/'breath19.py',home/'model/breath19.py')
        configure(home,edit)
        import capture19
        capture19.configure(home,edit)
        import expansion19
        expansion19.configure(home,edit)
    if 'turn' in sources:
        shutil.copyfile(SRC/'dialogrule19.py',home/'model/dialogrule19.py')
        shutil.copyfile(SRC/'restated19.py',home/'model/restated19.py')
        shutil.copyfile(SRC/'turnrules19.py',home/'model/turnrules19.py')
        edit(home/'polish19.py',[(
"""        return _preview(editor,text)""",
"""        import turnrules19,reported19,respect19
        if isinstance(text,str) and respect19.EXACT.search(text):
            return text,dict(verbatim=1)
        if reported19.retain(text):
            return text,dict(keepRecord=1,reportedSpeech=1,revisionDeferred=1)
        import downstream19
        if (v:=downstream19.hold(text)):return v
        initial=_preview(editor,text)
        if (v:=downstream19.review(editor,text,initial)):return v
        return turnrules19.refine(editor,text,initial)""")])


def stage(src,home,quick=False,sources=None,policies=True):
    if home.exists() or home.parent.resolve()==src.resolve():
        raise FileExistsError(home)
    for key,hash0 in BASE.items():
        assert digest(src/key)==hash0,(key,hash0)
    config=load(src/'model/generator.json')
    assert config['checkpoint']=='48ef995e0b4e8dc361eb3108df6d19b1f6da4c1cc1d99df35fba0786791f250a'
    assert sum(config['sizes'].values())==config['bytes']==244927404
    def clone(x,y):
        # Local development builds can share immutable tensor files. The
        # installation is always emitted with independent copies.
        if sources and (Path(x).name=='listen.onnx' or 'early' in sources and Path(x).name=='generate.onnx'):
            return
        if quick and Path(x).stat().st_size>=2**20 and Path(x).suffix in ('.onnx','.bin','.npz','.z','.safetensors'):
            os.link(x,y)
        else:
            shutil.copy2(x,y)
    shutil.copytree(src,home,copy_function=clone,ignore=shutil.ignore_patterns('__pycache__','*.pyc','MORAI-Polish-1.9.safetensors','training19.json','preview.png'))
    text_policy(home)
    if sources:
        refinements(src,home,sources,policies)
    if sources and 'early' in sources and len(sources['early'])==3 and policies:
        guard="if __name__=='__main__':"
        checks=(SRC/'contract19.py.in').read_text('utf8')
        edit(home/'verify19.py',[(guard,checks.rstrip()+'\n\n\n'+guard)])
    for code in home.rglob('*.py'):
        compile(code.read_bytes(),str(code),'exec')
    print(home,digest(home/'polish19.py'),flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('src',type=Path)
    p.add_argument('home',type=Path)
    p.add_argument('--quick',action='store_true')
    for key in ('turn','dialog','fluent','timing','repeatTiming','candidate'):
        p.add_argument('--'+key,type=Path)
    p.add_argument('--early',nargs=2,type=Path,metavar=('TRAIN','LABELS'))
    p.add_argument('--coverage',type=Path)
    p.add_argument('--weights-only',action='store_true')
    a=p.parse_args()
    sources={k:getattr(a,k)for k in ('turn','dialog','fluent','timing','repeatTiming','candidate')if getattr(a,k)}
    p0=a.coverage
    if p0:
        if not a.early or not all(k in sources for k in ('timing','repeatTiming','candidate')):
            p.error('Coverage needs both acoustic readers and the timing models')
        a.early.append(p0)
    if a.early:sources['early']=a.early
    stage(a.src,a.home,a.quick,sources,not a.weights_only)
