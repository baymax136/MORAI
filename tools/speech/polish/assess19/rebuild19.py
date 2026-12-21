"""Apply this source-only update to the pinned 1.9 desktop baseline."""
from pathlib import Path
import argparse
import hashlib
import shutil
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE.parent/'release19'))
from desk import change

ORIGINAL={
    'model/residual19.py':'b71acb0d431c56981980b8ad0cf153c6e116bf4d63c1ee63002f58fe5e24c950',
    'model/voicealert19.py':'ea1063a4cbbc6312940092dad9206e72df061996efa8944143747902836395b4',
    'model/wings19.py':'1f0f44d4870da438e0ba9ae3483d66edf67dd8f521565b43e6599b73a3d197f3',
    'model/compression19.py':'8ca6902c1bad40326a1a4726a2bc6fc343d440efa70c3cf0562250196771a746',
    'model/rhotic19.py':'578c343c68235ed4034a9bcfe64d9f5ae2dbf0b112fce0a36de6fb98d811e80b',
    'model/agreement19.py':'015699da8074dcf803f23f21b01d023eac36a9b5127b2c8559571ebe2cf92b28',
    'polish19.py': '3ea7bfb093652ffc6356685be3a4c37c152b75b67da876d62d0a2ebf5014af42',
    'audio19.py': '1266be82255572f0dc43c1c0221b30b19386f606d28f555261794675fb5a896c',
    'Preview.cs': 'cfbcf2ad56700ebe8cfa5c4fd910b394ba9831553162a080fb4f23ab49c94ecf',
    'model/termreview19.py': '6d6c9f4b43224fab454a0ee027687f66c94fa37b778e98bd94e5c51f12fef52c',
    'model/linkednames19.py': '783a444c9681dc378d8318875680370cbe292a1fb8fb407012c873108db51a6a',
    'model/weakword19.py': '21d938245756da5de5e43ba8b866e213647348ddd2d831c30c37b9f83a0f7460',
    'model/pipeline19.py': '2062dbf580b38a2c8747a13f8f33de53d565e8e384814929de1282619458cf24',
    'model/clockgate19.py': '412c9f57b82aedd1d2aa8aad98752ef45a421a0f9b347fd54456857e71d48e47',
    'model/spot19.py': '69391c21f25b43125b2a01350c76704100df31f1fc7dcbf4acf590e2ea520b4d',
    'model/tempo19.py': 'd79e402a59bf0d921f8df78b58c1c497319931aa44919b67c23024bcea647edb',
    'local.py': '2c4453193fc52b763b5786c44a5f6b23d55907dfe53c240aabf257b4205bb11f',
}
ENGINE=('contrast19.py','shorten19.py','sourceword19.py','choiceaudio19.py','lastpass19.py','pairedchange19.py','restartcheck19.py','closingcheck19.py','unwritten19.py')


def offers(s):
    s=change(s,'    return verify(editor,text,history,terms,base)',
             '    from contrast19 import suggestion\n    return suggestion(text,verify(editor,text,history,terms,base))')
    return change(s,"    from linkednames19 import inspect as verify",
        """    from contrast19 import distinct
    if distinct(text,history):
        return
    from linkednames19 import inspect as verify""")


def polish(s):
    s=change(s,"            checked = linkednames19.check(self,text,context,terms,checked)",
        """            checked = linkednames19.check(self,text,context,terms,checked)
            import contrast19
            checked = contrast19.guard(self,text,context,terms,checked)""")
    return change(s,'        return lastchoice19.review(editor,text,result,context=context,terms=terms,audit=audit)',
        '''        result=lastchoice19.review(editor,text,result,context=context,terms=terms,audit=audit)
        import lastpass19
        return lastpass19.revise(editor,text,result,context=context,terms=terms,audit=audit)''')


def audio(s):
    # The broad overlap gate must still veto *every* new edit. It may
    # have fired in another part of the same recording. A single, isolated
    # disagreement can still be bookmarked, with no words exposed.
    s=change(s,'''    if not observations:
        if (observations is not None''',
        '''    region=observations.pop('listenOnly',None) if observations else None
    if (region and not observations and result[0]==text and not context and not terms
            and not result[1].get('protected') and not result[1].get('reviewMs')):
        import unwritten19
        mark=unwritten19.review(text,region,result[1])
        if mark:
            return text,details(dict(mark,listenOnly=1),len(raw))
    if not observations:
        if (observations is not None''')
    s=change(s,'''    if initial is not None and initial!=scripts[0]:
        return text,dict(staleAudio=1)''',
        '''    if initial is not None and initial!=scripts[0]:
        return text,dict(staleAudio=1)
    if (observations is not None and not observations and primary and initial==text and not context
            and not terms and not lost and crowded and not side and fallback[0]==text):
        observations['listenOnly']=dict(pcm=raw,track=track,packet=packet,guarded=True)''')
    s=change(s,'''    if value==text and not info.get('accepted') and not history_veto(text,text,context):
        before=(value,info)''',
        '''    if (value!=text and info.get('accepted') and info.get('sourceWord')
            and history_veto(text,value,context)):
        return text,dict(keepHistory=1)
    if value==text and not info.get('accepted') and not history_veto(text,text,context):
        before=(value,info)''')
    s=change(s,'''    return value,details(info,len(observations['pcm']))''',
        '''    if (initial==text and value==text and not terms and not context and loss is None
            and info.get('review') and not info.get('reviewMs') and not info.get('accepted')):
        import unwritten19
        note=unwritten19.review(text,observations,info)
        if note:info=note
    return value,details(info,len(observations['pcm']))''')
    s=change(s,'            marks.append(marker(len(output),a//32,trace,terms))',
        '''            import choiceaudio19
            marks.append(choiceaudio19.point(marker(len(output),a//32,trace,terms),trace,terms,text,y))''')
    return s


def compress(s):
    return change(s,'''        lines=[clean(rec.decode(w))for w in views]
        stats['windows']=stats.get('windows',0)+len(lines)''',
        '''        from shorten19 import compression_reads
        lines=compression_reads(rec,views,shift,p.word,phrase,stats)
        if lines is None:return''')


def word(s):
    s=change(s,'''    if packet is None:
        from audio18 import review
        packet=review(rec,pcm,initial=text)
    if packet['heard'][0]!=text:
        return result
    peers=state.get('views')
    if peers:
        peers=[track,*peers[1:]]
    stats=dict(audit)
    import compression19''',
        '''    peers=state.get('views')
    if peers:
        peers=[track,*peers[1:]]
    import compression19
    if packet is None:
        if (audit.get('important') or audit.get('manual')
                or not compression19.eligible(track,text,p,())):
            import sys,shorten19
            peers=shorten19.compatible(sys.modules[__name__],editor,rec,track,text,pcm,p,peers)
            if not peers:
                return result
        from audio18 import review
        packet=review(rec,pcm,initial=text)
        state['packet']=packet
    if packet['heard'][0]!=text:
        return result
    stats=dict(audit)''')
    return change(s,
        '''    if not (strong and a+b+both>=2 and permitted(text,placed,p)):
        return text,info''',
        '''    if not (strong and a+b+both>=2 and permitted(text,placed,p)):
        import sourceword19
        verified=sourceword19.confirm(editor,rec,track,pcm,text,p,other,trace,scores,info,local,short)
        return verified or (text,info)''')


def residual(s):
    return change(s,'''    reads=[rec.decode(b) for b in clips]
    trace['windows']=trace.get('windows',0)+len(reads)
    if coherent(text,heard,reads):''',
    '''    from shorten19 import residual_reads
    reads=residual_reads(rec,clips,text,heard,trace)
    if reads is None or coherent(text,heard,reads):''')


def voice(s):
    return change(s,'''        plans=(rt.GAIN,rt.UP,rt.RISE,rt.SLOW,rt.WIDE,rt.RELAX)
        for plan in plans:
            sample=rt.render(pcm,plan)''',
        '''        plans=(rt.GAIN,rt.UP,rt.RISE,rt.SLOW,rt.WIDE,rt.RELAX)
        from shorten19 import can_win
        for i,plan in enumerate(plans):
            if not can_win(votes,len(plans)-i,3):return
            sample=rt.render(pcm,plan)''')


def wings(s):
    return change(s,'''    views=[compact(rec.decode(w))for _,w in windows[:4]]
    trace['windows']=trace.get('windows',0)+len(views)
    if not list(proposals(x,j,views,kind)):
        return
    views.extend(compact(rec.decode(w))for _,w in windows[4:])
    trace['windows']+=8
    proof=supported(x,j,views,kind)''',
        '''    from shorten19 import wing_reads
    proof=wing_reads(rec,windows,trace,x,j,kind)''')


def rhotic(s):
    # Optional suffixes on minimizers can obscure a perfectly good negative idiom.
    s=change(s,"    if a.endswith('一点') and re.search(",
        """    if a.endswith(('一点','一块','一会','一下')) and re.match('(?:也|都|还|并|全|竟|根本){0,2}(?:没|不|无|别|未|休|莫)',b):
        return
    if a.endswith('一点') and re.search(""")
    s=change(s,'''    packet=state.get('packet') or review(rec,pcm,initial=text)''',
        '''    gain=[q[4]for q in rows if q]
    if median(gain)<1.5 and min(gain)<.4:
        return result
    packet=state.get('packet') or review(rec,pcm,initial=text)
    state['packet']=packet''')
    return change(s,'''    views=[rec.decode(z) for z in clips]
    log=dict(info,windows=info.get('windows',0)+len(views))''',
        '''    from shorten19 import corners
    views,count=corners(rec,s,packet['heard'][1:],gain,clips)
    log=dict(info,windows=info.get('windows',0)+count)
    if count!=8:
        return text,log''')


def spot(s):
    return change(s,'''    answers=[rec.decode(v) for v in crops]
    trace['windows']=trace.get('windows',0)+len(crops)
    evidence=dissent(primary.x,j,heard,answers)
    if not evidence:
        return''',
        '''    if (primary.posterior and not full and (quality<1.40 or q<.75 and other<.81)
            and not (initial>=.67 and q>=.82 and other>=.39 and quality>=1.29)):
        return
    from shorten19 import local_disagreement
    vote=local_disagreement(rec,trace,crops,primary.x,j,heard)
    if not vote:return
    answers,evidence=vote''')


def agreement(s):
    return change(s,'''        return True
    return False


def deltas''',
        '''        from shorten19 import rhotic_alone
        if rhotic_alone(track,text,units,i,p,j,q):
            continue
        return True
    return False


def deltas''')


def view(s):
    s=change(s,'''                        if(live.markers!=null) {
                            foreach(var p in live.markers) {
                                if(Comparison(p)) {''',
        '''                        bool hasCue=false;
                        if(live.markers!=null) {
                            foreach(var p in live.markers) {
                                if(CanLocate(p)) {
                                    window.points.SelectedItem=p;
                                    var audioPart=window.Fragment(p);
                                    if(audioPart.Length<=44 || Encoding.ASCII.GetString(audioPart,0,4)!="RIFF")
                                        throw new Exception("Missing review audio");
                                    Array.Clear(audioPart,0,audioPart.Length);
                                    if(window.CueSpan(p)!=null || window.InsertCue(p))
                                        throw new Exception("Cue not played");
                                    window.heardCue=p;
                                    window.Sync();
                                    int[] span=window.CueSpan(p);
                                    if(span==null || !window.sample.Enabled || !window.InsertCue(p))
                                        throw new Exception("Unbound cue");
                                    if(window.input.Text!=live.draft || window.verified!=live.verified ||
                                       window.output.Text!=live.text.Insert(span[2],p.listenFor) ||
                                       window.shown.spans.Length!=live.spans.Length+1)
                                        throw new Exception("Real audio cue placement");
                                    window.RestoreChange();
                                    if(window.output.Text!=live.text || window.verified!=live.verified)
                                        throw new Exception("Real audio cue undo");
                                    hasCue=true;
                                }
                                if(Comparison(p)) {''')
    s=change(s,'                        var originalLive=window.verified;', '''                        if(!hasCue && Environment.GetEnvironmentVariable("MORAI_TEST_EXPECT_CUE")=="1")
                            throw new Exception("Expected a live audio cue");
                        var originalLive=window.verified;''')
    s=change(s,'        public string listenFor {get;set;}','''        public string listenFor {get;set;}
        public string sourceCue {get;set;}
        public int cueOffset {get;set;}''')
    s=change(s,'    void CheckPair() {',(HERE/'listen.cs.in').read_text('utf8').rstrip()+'\n\n    void CheckPair() {')
    s=change(s,'            window.CheckPair();','            window.CheckPair();\n            window.CheckCue();') if '\n            window.CheckPair();' in s else change(s,'window.CheckPair();','window.CheckPair();\n                window.CheckCue();')
    s=s.replace('heardPair=null;', 'heardPair=null; heardCue=null;')
    s=change(s,'        if(Comparison(point) || point.kind=="earlier") {',
        '''        if(CanLocate(point)) {
            int at=WordPosition(point.segment,point.sourceCue);
            if(at>=0) selected=new[]{at,point.sourceCue.Length};
        }
        if(Comparison(point) || point.kind=="earlier") {''')
    s=change(s,'            if(heardPair!=null) {ConfirmPair();return;}',
        '''            if(heardCue!=null) {AskCue();return;}
            if(heardPair!=null) {ConfirmPair();return;}''')
    s=change(s,'            if(e.KeyCode==Keys.F9 && !e.Alt && !e.Control && !e.Shift && heardPair!=null) {',
        '''            if(e.KeyCode==Keys.F9 && !e.Alt && !e.Control && !e.Shift && heardCue!=null) {
                e.SuppressKeyPress=true;
                AskCue();
                return;
            }
            if(e.KeyCode==Keys.F9 && !e.Alt && !e.Control && !e.Shift && heardPair!=null) {''')
    s=change(s,'        bool hasTerm=Offer()!=null;', '''        bool cueReady=CueSpan(heardCue)!=null;
        bool hasTerm=Offer()!=null;''')
    s=change(s,'sample.Text=pairReady?', 'sample.Text=cueReady?"补字 F9":pairReady?')
    s=change(s,'(pairReady || hasTerm || input.TextLength==0)', '(cueReady || pairReady || hasTerm || input.TextLength==0)')
    s=change(s,'sample.AccessibleDescription=pairReady?', 'sample.AccessibleDescription=cueReady?"听完后按 F9，确认补入听到的词。":pairReady?')
    s=change(s,'            if(!IsDisposed && sequence.Length==2 && !stopPlayback.Task.IsCompleted)',
        '''            if(!IsDisposed && sequence.Length==1 && CanLocate(point) && !stopPlayback.Task.IsCompleted)
                heardCue=point;
            if(!IsDisposed && sequence.Length==2 && !stopPlayback.Task.IsCompleted)''')
    s=change(s,'                Reusable(heardPair)!=null?', '''                CueSpan(heardCue)!=null?"听清“"+heardCue.listenFor+"”了吗？F9 核对补字，F8 重听。原稿保持不变。":
                Reusable(heardPair)!=null?''')
    s=change(s,'            if(!busy && Comparison(points.SelectedItem as PointOfInterest))',
        '''            if(!busy && CanLocate(points.SelectedItem as PointOfInterest))
                info.Text="这里可能有漏字。按 F8 听完原声后，可按 F9 核对是否补入。";
            if(!busy && Comparison(points.SelectedItem as PointOfInterest))''')
    return s


def projected(base):
    changes=[('model/residual19.py',residual),('model/voicealert19.py',voice),('model/wings19.py',wings),
             ('polish19.py',polish),('audio19.py',audio),('model/termreview19.py',offers),('Preview.cs',view),('model/weakword19.py',word),
             ('model/rhotic19.py',rhotic),('model/spot19.py',spot),('model/compression19.py',compress),('model/agreement19.py',agreement)]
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

