"""Derive the final runtime from the sealed fourth trial, preserving all weights."""
from pathlib import Path
import argparse
import hashlib
import shutil

HERE = Path(__file__).resolve().parent
ORIGINAL = {
    'model/linking19.py': 'c58c1ded9bc1071f5c8520e3222782b134501a194816a9eede42abbfa308ff97',
    'model/polish.py': '8cb8436580aaa343677b0293232efa7ad0cbebed16f47e3c1fff9af309392b14',
    'model/recovery16.py': '16455eeed75cfe403dc17acb0ce0b16a02eb320fcf260fecbcbbbd8de1d10007',
    'model/span_text.py': 'fa99352a299ba1fb08be2f83c6f092077d23a41c6e9f9d88cf2db3780f1642aa',
    'model/pipeline19.py': '4baa8261cb595b71af05ca9b8d06dc389ee792044fccfeebf52ec7f949619a21',
    'model/clockgate19.py': '7a11542a740c760336ba1730a3cabd64dd06d7413472da68723a4fc87c4a4838',
    'model/soundbridge19.py': 'e662d706f9d9262b053c75d4ec255387066836748c956f845ffaeeef4c303b7c',
    'polish19.py': '58492cc03a5b50e07026e951f8f07f79cd3068491fd03ffd8dd245108b3aa87c',
    'audio19.py': '2bcd2f0357eee951de99191082791738d319036f1d49d7a1668da2c49a655be9',
    'model/fluent19.py': 'f972e1ddc7ca2324ceecef97baff1c41c7ced1249e924651972cf2925224aa24',
    'model/termreview19.py': '2764047700e4f64182895bf40e35c3d3f925c8337d2f271037480d026f400d90',
    'local.py': '7702331bcf1eff93eb3589ebbe63b065694f2b034a65943a82c47c6b08823c24',
    'Preview.cs': 'b36089495e49c8fea89ea26565c7ad1d28c9383748d9d9eb133af77cdbe52985',
}


def change(source, before, after):
    if source.count(before) != 1:
        raise RuntimeError('Expected a unique anchor: '+before[:64])
    return source.replace(before, after)


def contents(name):
    return (HERE / name).read_text('utf8').rstrip()


def console(source):
    source = change(source, '        self.editor=Editor(folder,threads=args.threads,backend=args.backend,faithful=True)',
        '''        # Choose a supported device up front. A real backend failure after
        # selection still disables all optional suggestions and is reported.
        if args.preview and args.backend=='auto':
            try:
                import torch
                if not torch.cuda.is_available():
                    args.backend='cpu'
            except (ImportError,OSError):
                pass
        self.editor=Editor(folder,threads=args.threads,backend=args.backend,faithful=True)''')
    source = change(source, '            result,stats=session.revise(session.editor,text)',
        '            result,stats=session.revise(session.editor,text,context=self.context,terms=terms,audit=audit)')
    source = change(source, 'class Turn:', contents('early.py')+'\n\n\nclass Turn:')
    source = change(source, '            emit(session.request(payload,progress))',
        '''            tap = progress
            if preview and isinstance(payload, dict) and payload.get('firstDraft') is True:
                tap = FirstDraft(emit)
            emit(session.request(payload, tap))''')
    source = change(source,
        '''            draft,out,stats=audio19.transcribe_pcm(self.editor,pcm,self.asr(),progress,full=full,
                                                    terms=turn.terms,context=turn.context)''',
        '''            rec=self.asr()
            tap = progress if self.args.preview and not text and loss is None else None
            import os
            ahead=(isinstance(tap,FirstDraft) and self.device=='cuda'
                   and 'Vulkan' in getattr(rec,'backend','')
                   and os.environ.get('MORAI_POLISH_LOOKAHEAD')!='0'
                   and os.environ.get('MORAI_POLISH_OVERLAP')!='0')
            with early_read(rec,pcm,tap,ahead=ahead):
                draft,out,stats=audio19.transcribe_pcm(self.editor,pcm,rec,progress,full=full,
                                                        terms=turn.terms,context=turn.context)''')
    return source


def view(source):
    source = change(source, '    sealed class Reply {',
        contents('quickview.cs.in')+'\n\n    sealed class Reply {\n        public string interim { get; set; }')
    source = change(source, '        block.Controls.Add(edit,0,1);',
        '''        if(original) {
            var surface=new Panel { BackColor=Color.White, Dock=DockStyle.Fill, Margin=edit.Margin };
            interimView=Caption("",12,Muted,false);
            interimView.TextAlign=ContentAlignment.TopLeft;
            interimView.Dock=DockStyle.Fill;
            interimView.Visible=false;
            interimView.AccessibleName="待核验的语音初稿";
            surface.Controls.Add(edit);
            surface.Controls.Add(interimView);
            block.Controls.Add(surface,0,1);
        } else block.Controls.Add(edit,0,1);''')
    source = change(source, '        var inline=samples!=null?',
        '''        int token=importing;
        bool receive=String.IsNullOrEmpty(draft) && basis==null && loss==null && (samples!=null || wave!=null);
        firstLines=0;
        var inline=samples!=null?''')
    source = change(source, 'new { samples16Bytes=inline==null?0:inline.Length,',
                    'new { firstDraft=receive, samples16Bytes=inline==null?0:inline.Length,')
    source = change(source,
        '''            string note="正在复听第 "+r.progress+" / "+r.count+" 段。录音只在本机处理。";
            if(!IsDisposed) BeginInvoke((Action)(()=>info.Text=note));''',
        '''            int section=r.progress, total=r.count;
            string partial=r.interim;
            if(partial!=null) {
                if(!receive || section>total || partial.Length>3072) throw new IOException("Invalid interim reply");
                firstLines++;
            }
            if(!IsDisposed && (token&1)!=0)
                BeginInvoke((Action)(()=>ShowInterim(token,partial,section,total)));''')
    source = change(source, '        info.Text="正在本机转写和复听，请稍候…";',
        '        ++importing;\n        info.Text="正在本机转写和复听，请稍候…";')
    source = change(source, '            if(!IsDisposed) {input.ReadOnly=false;Sync();}',
                    '            if(!IsDisposed) {StopInterim();input.ReadOnly=false;Sync();}')
    source = change(source, '                    if(args.Length==4) {\n                        var live=window.Request("",args[3]);',
        '''                    window.input.Clear();
                    window.CheckInterim();
                    if(args.Length==4) {
                        var live=window.Request("",args[3]);
                        if(window.firstLines==0) throw new Exception("Missing interim result");''')
    return change(source,'            if(kind=="gap") name="可能有漏字，请回听";',
        '''            if(kind=="gap") name="可能有漏字，请回听";
            if(kind=="polarity") name="请回听，确认是否在提问";
            if(kind=="ending") name="请回听句尾";
            if(kind=="unclearStart") name="请回听开头";''')


ENGINE = ('anchors19.py','lastchoice19.py','windows19.py','boundaries19.py','decide.py','spokenretry19.py','linkednames19.py','soundcheck19.py','notice19.py','economy19.py','ahead19.py')


def polish(source):
    source = change(source, '            checked = wordedge19.review(self,text,context,checked)',
        '''            checked = wordedge19.review(self,text,context,checked)
            import linkednames19
            checked = linkednames19.check(self,text,context,terms,checked)''')
    source = change(source, 'def revise(editor,text):',
                    "def revise(editor,text,*,context='',terms=(),audit=None):")
    return change(source, '        return spanrepair19.review(editor,text,middle)',
        '''        result=spanrepair19.review(editor,text,middle)
        from decide import RevisionFilter
        import spokenretry19
        result=RevisionFilter.preview(editor,text,result,context=context,terms=terms,audit=audit)
        result=spokenretry19.review(editor,text,result,context=context,terms=terms,audit=audit)
        import lastchoice19
        return lastchoice19.review(editor,text,result,context=context,terms=terms,audit=audit)''')


def readable(source):
    return change(source, '    y,meta=revise(editor,text)',
        '    y,meta=revise(editor,text,context=context,terms=terms,audit=audit)')


def term_review(source):
    return change(source, "def inspect(editor,text,history='',terms=()):",
        """def inspect(editor,text,history='',terms=()):
    from linkednames19 import inspect as verify
    base = _earlier_inspect(editor,text,history,terms)
    return verify(editor,text,history,terms,base)


def _earlier_inspect(editor,text,history='',terms=()):""")


def coverage(source):
    return change(source,
        "        if opportunity(track,text,x,p,info.get('windows'),full):regions.append(p)",
        "        if opportunity(track,text,x,p,info.get('windows') or info.get('focusSkipped'),full):regions.append(p)")


def pipeline(source):
    source = change(source,
        """Only the isolated native recognizer performs IO on the helper thread.
The editor, including all CUDA state, stays on the calling thread. The
join precedes any decision. No partial drafts are displayed or cached.""",
        """The decision stays on the caller. IO uses the isolated native worker.
Additional evidence may be computed concurrently with the editor, with a
mandatory join before the primary result or any edit is accepted.""")
    return change(source,
        """        if x and valid(x) and likely(track,raw,x,full):
            check=pool.submit(review,rec,raw,initial=x)
            options['draft']=editor.analyze(x,context=context,terms=())
            options['packet']=check.result()""",
        """        if x and valid(x):
            import ahead19
            need=likely(track,raw,x,full) or ahead19.more(track,x,raw,full)
            task=pool.submit(review,rec,raw,initial=x) if need else None
            ahead19.prepare(editor,raw,rec,x,track,tape,context,full,need,options)
            if task is not None:
                options['packet']=task.result()""")


def clock(source):
    return change(source,'    ev=inspect(net,[frames],[text])[0]',
        '''    import ahead19
    ev=ahead19.observed(tap,frames,text,pcm,inspect)''')


def audio(source):
    source = change(source, 'def recognize(editor,pcm,recognizer,',
                    'import ahead19\n\n\n@ahead19.scoped\ndef recognize(editor,pcm,recognizer,')
    source = change(source, '            others=editor.shifted(recognizer.models,clips)',
                    '            others=ahead19.shifted(editor,recognizer.models,clips,track,text,raw)')
    source = change(source, "    return value,details(info,len(observations['pcm']))",
        """    if (initial==text and loss is None and not terms and not context and
            info.get('review') and info.get('possibleMulti') and not info.get('reviewMs')):
        import notice19
        note=notice19.alert(text,value,observations,info)
        if note:info=note
    return value,details(info,len(observations['pcm']))""")
    source = change(source, 'def tag(trace):',
        """def tag(trace):
    if trace.get('polarityCheck'):return 'polarity'
    if trace.get('uncertainSpan')=='unclearStart':return 'unclearStart'
    if trace.get('uncertainSpan')=='end':return 'ending'""")
    source = change(source, '@once19.scoped\ndef request(',
        'import economy19\n\n\n@once19.scoped\n@economy19.scoped\ndef request(')
    source = change(source,
        '''        near=[(key,recognizer.decode(wave)) for key,wave in focused(track,raw,regions)]
        trace['windows']=len(near)''',
        '''        near,omitted=economy19.focus(track,text,raw,regions,scripts,recognizer,focused)
        trace['windows']=len(near)
        if omitted:
            trace['focusSkipped']=omitted''')
    return change(source, '''                verified=soundend19.review(recognizer,text,observations,info)
                if verified:value,info=verified''',
        '''                verified=soundend19.review(recognizer,text,observations,info)
                if verified:value,info=verified
            if (value==text and not info.get('accepted') and not terms
                    and not context and loss is None and initial==text):
                import soundcheck19
                extra=soundcheck19.review(editor,recognizer,text,observations,info)
                if extra:value,info=extra''')


def recovery(source):
    source = change(source, '    def hidden(self,rows):',
                    '    @staticmethod\n    def _validated(rows):')
    source = change(source, '        logits,*states=self.load().model.run(ids)',
        '''        return ids

    def hidden(self,rows):
        ids=self._validated(rows)
        logits,*states=self.load().model.run(ids)''')
    return change(source,
        '''        logits,features=self.hidden(rows)
        indices=tuple(zip(*[(r,i+1+j) for r,(i,n) in enumerate(spans) for j in range(n)]))''',
        '''        from windows19 import window
        start = min(i for i,n in spans)+1
        stop = max(i+n for i,n in spans)+1
        logits,features=window(self,rows,start,stop,True)
        indices=tuple(zip(*[(r,i+1+j-start) for r,(i,n) in enumerate(spans) for j in range(n)]))''')


def spans(source):
    source = change(source,'from recovery16 import probabilities',
        'from recovery16 import probabilities\nfrom windows19 import window')
    source = change(source,'model.hidden([t[2] for t in trials])',
        'window(model,[t[2] for t in trials],i+1,i+6)')
    source = change(source,'scores[k,i+1+pos]', 'scores[k,pos]')
    source = change(source,'model.hidden([rows[t] for t in active])',
        'window(model,[rows[t] for t in active],i+1,i+1+max(sizes))')
    source = change(source,'logits[j,i+1:i+1+n]', 'logits[j,:n]')
    source = change(source,'model.hidden(rows[a:a+8])',
        'window(model,rows[a:a+8],i,1+max(t for _,t,_ in task[a:a+8]))')
    return change(source,'v=probabilities(logit[t])','v=probabilities(logit[t-i])')


def paired(source):
    source = change(source,'        opts = ort.SessionOptions()',
        '''        import os
        self.dual = (2<=threads<=8 and (os.cpu_count() or 1)>=max(12,3*threads)
                     and os.environ.get('MORAI_POLISH_SCHEDULE')!='0')
        opts = ort.SessionOptions()''')
    source = change(source,'    def predict(self, words, marks, *, constrain=False):',
        '''    def pair(self,feed):
        # The CPU graphs are independent. Share a read-only feed and join
        # both sessions before touching the outputs. No worker outlives the
        # call. The number of threads per session and all kernels stay fixed.
        if self.dual:
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(1,thread_name_prefix='morai-anchor') as workers:
                try:
                    future=workers.submit(self.session.run,None,feed)
                except (RuntimeError,OSError):
                    self.dual=False
                else:
                    previous=self.anchor.run(None,feed)[0]
                    return future.result()[0],previous
        return self.session.run(None,feed)[0],self.anchor.run(None,feed)[0]

    def predict(self, words, marks, *, constrain=False):''')
    source = change(source,
        '''            out=self.session.run(None,feed)[0]
            if self.anchor is not None and constrain:
                prev=self.anchor.run(None,feed)[0]''',
        '''            if self.anchor is not None and constrain:
                out,prev=self.pair(feed)''')
    return change(source,
        '            rows.extend(out[i,l:r] for i,(_,_,l,r) in enumerate(group))',
        '''            else:
                out=self.session.run(None,feed)[0]
            rows.extend(out[i,l:r] for i,(_,_,l,r) in enumerate(group))''')


def linked(source):
    return change(source,
        """    left=[rec.decode(t) for t in pre[:4]]
    trace['windows']=trace.get('windows',0)+4
    if sum(c.left+c.word in clean(s) for s in left)<3:
        return
    sides=[*left,*[rec.decode(t)for t in pre[4:]]]
    both=[rec.decode(t)for t in near]
    trace['windows']+=16
    evidence=vote(c,sides,both)
    if not evidence:
        return
    center=(lo+hi)//2
    start=max(lo+35,center-270)
    end=min(hi-25,center+300)
    if not 140<=end-start<=600:
        return
    scores=editor.attribution(rec.models,pcm,text,c.out,start,end,phases=True)""",
        """    center=(lo+hi)//2
    start=max(lo+35,center-270)
    end=min(hi-25,center+300)
    if not 140<=end-start<=600:
        trace['focusSkipped']=trace.get('focusSkipped',0)+1
        return
    from economy19 import verify_link
    result=verify_link(editor,rec,pcm,text,c,start,end,pre,near,trace,vote)
    if not result:
        return
    evidence,scores=result""")


def projected(base):
    output = {}
    changes = [('model/linking19.py',linked), ('model/polish.py',paired), ('model/recovery16.py',recovery), ('model/span_text.py',spans),
               ('Preview.cs',view), ('local.py',console), ('polish19.py',polish),
               ('audio19.py',audio), ('model/fluent19.py',readable), ('model/termreview19.py',term_review),
               ('model/soundbridge19.py',coverage),('model/pipeline19.py',pipeline),
               ('model/clockgate19.py',clock)]
    for name, process in changes:
        payload = (base / name).read_bytes()
        if hashlib.sha256(payload).hexdigest()!=ORIGINAL[name]:
            raise ValueError('Wrong engine input: '+name)
        text = process(payload.decode('utf8').replace('\r\n', '\n'))
        if name.endswith('.py'):
            compile(text, name, 'exec')
        output[name] = text.encode('utf8')
    for name in ENGINE:
        target = 'model/'+name
        if (base/target).exists():
            raise ValueError('Extension collides with an existing module: '+target)
        source = (HERE/name).read_bytes()
        compile(source,name,'exec')
        output[target] = source
    return output


def build(base, dest):
    changes = projected(base)
    if dest.exists() or dest.resolve().is_relative_to(base.resolve()):
        raise ValueError('Use a fresh, separate output directory')
    if any(p.is_symlink() or (getattr(p.lstat(), 'st_file_attributes', 0) & 1024)
           for p in base.rglob('*')):
        raise ValueError('Deployment input contains links')
    shutil.copytree(base, dest, ignore=shutil.ignore_patterns('__pycache__','*.exe','preview.png'))
    for name, payload in changes.items():
        (dest/name).write_bytes(payload)
    print('Desktop sources', {k:hashlib.sha256(v).hexdigest() for k,v in changes.items()})


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base',type=Path)
    parser.add_argument('destination',type=Path)
    a=parser.parse_args()
    build(a.base,a.destination)

