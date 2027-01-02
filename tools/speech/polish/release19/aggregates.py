"""Export verified aggregates. Source WAVs, transcripts and identities stay private."""
from pathlib import Path
import argparse
import sys
import re
import math

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from distribute import encode,pack,require
from protocol import checked,VERSION,NAMES,D,LOCK

ONLY=('Qwen','1.8','4B','text','auto','preview','perSegment4B','whole')
AUDITS=('priors','plans','stresss','reproofs','echoctrls','nounctrls','farctrls','groundctrls',
        'estimatectrls','termchecks','selects','flows','passages','rentrys','folds','breathchecks')


def pick(src,*keys):
    return {k:src[k] for k in keys if k in src}


def panel(s):
    m=s['metrics']
    base=m['Qwen']
    for name,item in m.items():
        require(name in ONLY and item['n']==base['n'] and item['characters']==base['characters'],name)
        require(item['edits']==item['insertions']+item['deleted']+item['substitutions'],name)
        require(abs(item['cer']-100*item['edits']/item['characters'])<=.00051,name)
        require(0<=item['damage']<=base['clean']<=item['n'],name)
    t=pick(s,'metrics','audit','detection','risk','notation','pairedRowCounts','actualInsertions',
           'strict','capped4B','capped','counts')
    if 'grouped' in s:
        t['clustered']=pick(s['grouped'],'values','groups')
    if 'withoutCapped4B' in s:
        t['withoutCapped4B']=pick(s['withoutCapped4B'],'metrics','n')
    return t


def public_turn(t):
    for key,item in t['systems'].items():
        require(item['repairs']==t['counts'].get('repair',0),key)
        require(item['resolved']<=item['required']<=item['repairs'],key)
        require(item['holdUnchanged']<=item['hold'],key)
    return pick(t,'counts','systems')


def panels(t):
    out=dict(panels={k:panel(v) for k,v in t['panels'].items()})
    if 'turns' in t:out['oral']=public_turn(t['turns'])
    if 'ears' in t:out['listening']=pick(t['ears'],'groups','assistantOnly','manifest','notes','bindings')
    out.update(pick(t,'repeats','seed','blockMs','minimumMs','synthetic','recordingsMayOverlap',
                    'assistantOnly','repeatedCondition'))
    return out


def view_support(work,records):
    """After scoring, measure visibility of each aligned gap in two full re-decodes.

    References are read only here. No view selection, fusion, or replay decisions
    are changed. Local excerpts and the main transcript are deliberately excluded.
    """
    from collections import Counter
    from field19 import letters
    from record19 import load_run
    from score19 import paired_data,HAN
    from score17 import align,omissions,exact_span

    result={}
    keys='n rows spans atLeastOnce both fewerErrors inTriggered inDisplayed'.split()
    for name in NAMES:
        rows,info=paired_data(work,VERSION,name)
        expected=records['sources'][name]
        require(all(info[k]==expected[k] for k in ('n','observations','audio','inputs','labels','outputs','files')),name)
        stats=records['panels'][name]
        packet=load_run(work,name,'whole')
        counts=Counter({k:0 for k in keys})
        for row,item in zip(rows,packet['rows'],strict=True):
            first,*secondary=item['heard']
            require(first==row['input'] and len(secondary)==2,'Re-decode count or input')
            ref=letters(row['expected'])
            cost,index,_=align(ref,letters(first))
            gaps=[(a,b) for a,b in omissions(index) if HAN.fullmatch(ref[a:b])]
            counts.update(n=1,rows=int(bool(gaps)))
            if not gaps:continue
            alternatives=[align(ref,letters(text)) for text in secondary]
            flags=row['audit']
            triggered=bool(flags.get('possibleMulti'))
            displayed=bool(flags.get('manual') and (flags.get('reviewMs') or flags.get('timeMarked')))
            for a,b in gaps:
                matches=[d for d,pos,_ in alternatives if exact_span(pos,a,b)]
                counts.update(spans=1,atLeastOnce=int(bool(matches)),both=int(len(matches)==2),
                              fewerErrors=int(any(d<cost for d in matches)),
                              inTriggered=int(triggered and bool(matches)),
                              inDisplayed=int(displayed and bool(matches)))
        require(counts['spans']==stats['metrics']['Qwen']['hanSpans'] and
                counts['rows']==stats['audit']['hasHanGap'] and counts['n']==expected['n'],name+' gaps')
        result[name]=dict(counts)
    result['all']={key:sum(item[key] for item in result.values()) for key in keys}
    return result


def draft_delay(points):
    """Measure the extra wait per clip, never a difference of marginal quantiles."""
    from statistics import median
    values=sorted(row['final']-row['first'] for row in points)
    require(len(values)>0 and values[0]>=0 and all(row['first']>0 for row in points),'Inconsistent timing')
    total=sum(row['final'] for row in points)
    return dict(n=len(values),medianMs=round(median(values),2),
                p95Ms=round(values[math.ceil(.95*len(values))-1],2),
                totalSeconds=round(sum(values)/1000,3),share=round(sum(values)/total,5),
                overOneSecond=sum(v>1000 for v in values))


class Audit:
    def __init__(self,a):
        self.a=a
        self.core=getattr(a,'core',False)
        self.rooms=getattr(a,'rooms',False)
        if self.rooms:require(self.core,'Rooms supplement requires --core')
        self.w=a.work
        self.book=checked(a.work,a.root)
        self.key=pack.digest(a.work/LOCK)
        self.proof={}
        require(self.book['version']==VERSION,'Pipeline version')
        require(pack.digest(a.dest/'evaluation/lock.json')==self.key,'Archived lock')
        self.code=self.book['files']

    def read(self,name):
        path=self.w/(name+'.json')
        self.proof[name]=pack.digest(path)
        return pack.read(path)

    def paired(self,name,prior=False):
        z=self.read(('final-' if prior else 'tuned-')+name)
        require(z['lock']==(D['previous'] if prior else self.key),name)
        expected=pack.read(self.w/'final-lock.json') if prior else self.book
        if 'files'in z:require(z['files']==expected['files'],name+' scripts')
        if 'version'in z:require(z['version']==expected['version'],name+' version')
        return z

    def export(self,key,result):
        assert self.proof
        record=dict(scope='core' if self.core else 'full',lock=self.key,version=VERSION,model=self.book['model'],bytes=self.book['bytes'],
                    runtime=self.code,script=pack.digest(Path(__file__)),artifacts=self.proof,**result)
        payload=encode(record)
        # No row-level text or local file names in the aggregate dossiers.
        def inspect(x):
            if isinstance(x,dict):
                assert not set(x).intersection(('expected','draft','transcript','recordingPath','filePath','pcm'))
                for k,v in x.items():inspect(k);inspect(v)
            elif isinstance(x,(list,tuple)):
                for v in x:inspect(v)
            elif isinstance(x,str):
                assert not re.search(r'(?:[A-Za-z]:[\\/]|\.(?:wav|flac|mp3)\b|[一-鿿]{5})',x,re.I),x[:16]
            elif isinstance(x,float):assert math.isfinite(x)
        inspect(record)
        target=self.a.dest/'evaluation'/(key+'.json')
        pack.write_checked(target,payload)
        print(key,len(payload),pack.digest(target),flush=True)
        self.proof={}

    def voice(self):
        fresh=self.paired('voice')
        require(fresh['labels']==pack.digest(self.w/'tuned-codes.json'),'Listening selection')
        for key in NAMES:
            item=fresh['sources'][key]
            for k in ('observations','audio','inputs','labels','n'):
                require(item[k]==self.book['audio'][key][k],key+' '+k)
        prior={}
        groups=('rooms','desktop','development','third','archive','history','prior','combined','blocks','previous-split')
        if self.core:groups=('archive','rooms') if self.rooms else ('archive',)
        for name in groups:
            result=self.paired(name)
            record=panels(result)
            if name in ('rooms','desktop','development','third','archive'):
                old=self.paired('voice' if name=='rooms' else name,True)
                if name!='archive':
                    require(result['labels']==old['labels'],name+' ratings')
                    require(result['ears']['bindings']==old['ears']['bindings'],name+' words')
                require(set(old['panels'])==set(result['panels']),name+' groups')
                for key,g in result['panels'].items():
                    for engine in ('Qwen','1.8','4B'):
                        require(g['metrics'][engine]==old['panels'][key]['metrics'][engine],key+' '+engine)
                record['predecessor']=panels(old)
            if name=='history':
                quantity={k:g['metrics']['Qwen']['n'] for k,g in result['panels'].items()}
                require(quantity['all']==quantity['recorded']+quantity['synthetic'],'Old voice totals')
                require(quantity['all']==sum(v for k,v in quantity.items() if k not in
                                               ('all','recorded','synthetic')),'Old voice grouping')
                record['evaluations']=quantity['all']
            prior[name]=record
        if not self.core:
            prior['continuous']=panel(self.paired('continuous'))
            prior['oral']={k:public_turn(t) for k,t in self.paired('oral')['panels'].items()}
        freshGroup=panels(fresh)
        freshGroup['postHocViews']=view_support(self.w,fresh)
        freshGroup['sources']={k:pick(d,'n','seconds','manifest','audio','labels','inputs','sessions')
                               for k,d in self.book['audio'].items()}
        self.export('voice',dict(independent=freshGroup,development=prior,
                                 bindings=fresh['labels'],trainingUsedForNewSpeech=False))


    def written(self):
        doc=self.paired('core-written' if self.core else 'written')
        groups={}
        for name,t in doc['panels'].items():
            last=t['runs'][VERSION]
            info=last['proof']['1.9']['info']
            require(info['scripts']==self.code and info['checkpoint']==self.book['model'],name)
            require(t['heldOut']==(name==D['written']),name)
            groups[name]=dict(primary=t['heldOut'],input=last['proof']['inputs'],
                              scores=last['metrics'],previous=t['runs'][D['base']]['metrics'])
        hints=self.paired('core-hints' if self.core else 'hints')
        if self.core:
            require(doc['script']==hints['script']==pack.digest(HERE.parent/'tuning19/core_text.py'),'Core text validators')
            require(set(groups)=={D['written'],D['extra']},'New speech-to-text panels')
            for k in groups:
                proof=doc['panels'][k]['runs'][VERSION]['proof']
                h=hints['panels'][k]
                source=pack.read(self.w/'tuned19/written'/VERSION/(k+'-1.9.json'))
                require(h['data']==proof['content']==source['data'] and h['outputs']==source['outputs'],'Input changed')
        require(hints['engine']['scripts']==self.code,'Read-only candidate generation')
        require(set(groups)==set(hints['panels']),'Guidance tests')
        for name,record in groups.items():
            hint=hints['panels'][name]
            require(hint['counts']['n']==record['scores']['all']['1.9']['n'],name)
            record['offers']=hint['counts']
        for name,proof in ((D['written'],'textInputs'),(D['extra'],'extraInputs')):
            stamp=self.w/'tuned19'/'written'/(name+'.lock.json')
            require(groups[name]['scores']['all']['1.9']['n']==pack.read(stamp)['n']>=300,name+' size')
            require(pack.digest(stamp)==self.book[proof],name+' lock')
            require(groups[name]['input']==pack.read(stamp)['inputs'],name+' inputs')
        clauses={}
        if getattr(self.a,'clauses',False):
            import clause_probe
            rows=clause_probe.cases(self.w,self.book)
            signature=clause_probe.fingerprint(rows)
            for version in ('1.8','1.9'):
                sub=self.paired('clause-'+version)
                require(sub['postHoc'] and sub['n']==len(rows) and sub['rows']==signature,'Split input')
                require(sub['script']==pack.digest(HERE.parent/'tuning19/clause_probe.py'),'Split check')
                require(sub['rule']==pack.digest(HERE.parent/'v19/followtest19.py'),'Split rule')
                for name in (D['written'],D['extra']):
                    match=doc['panels'][name]['runs'][VERSION]['proof'][version]['info']
                    require(sub['engine']==match,'Split model identity')
                require(set(sub['groups'])=={'gap','safe','semantic'},'Split groups')
                for key,v in sub['groups'].items():
                    require(v['n']==sum(item[2]==key for item in rows),key)
                    require(0<=v['context']==v['solo']+v['gained']-v['lost']<=v['n'],key)
                    require(0<=v['wrong']<=v['n']-v['context'],key)
                clauses[version]=pick(sub,'n','groups','rule','script','rows','results','postHoc')
        self.export('written',dict(heldOut=D['written'],extra=D['extra'],panels=groups,clauses=clauses))

    def timing(self):
        out={}
        samples=(('g',300),('f',160),('e',120),('d',360))
        for stage,m in (samples[:1] if self.core else samples):
            logs={}
            series=None
            for name,tag in (('1.8','18'),('4B','4B'),('1.9','19')):
                prefix='tuned-'
                row=self.read(prefix+'wall-'+stage+tag)
                require(row['n']==m==len(row['points']) and row['sameDraft'] and row['sameTranscript'],name)
                if tag=='19':
                    require(row['engine']['files']==self.code and not row['profile'],name+' runtime')
                    require(row['script']==self.book['code']['timing.py'],name+' validator')
                    stats=row['summary']['all']
                else:
                    require(row['engine']==name and row['script']==self.book['code']['pair_timing.py'],name+' processor')
                    require(row['lock']==self.key,name+' timing lock')
                    stats=row['summary']
                order=[(r['set'],r['position'],round(r['sec'],2)) for r in row['points']]
                if series is None:series=order
                require(series==order and len(set(order))==m,name+' timing order')
                item=pick(row,'n','inputs','results','source','method','startup','asr','realTimeFactor',
                          'gpu','torchAllocatedPeak','audioSeconds','capped','panels','sameDraft','sameTranscript')
                item['summary']=stats
                if tag=='19':
                    item['afterDraft']=draft_delay(row['points'])
                    for flag,subgroup in ((True,'review'),(False,'ordinary')):
                        part=[p for p in row['points'] if p['review']==flag]
                        if part:
                            split=row['summary'][subgroup]['final']
                            require(split['n']==len(part) and abs(split['totalSeconds']-sum(
                                p['final'] for p in part)/1000)<.002,subgroup)
                            item['afterDraft'][subgroup]=pick(split,'n','medianMs','p95Ms')
                require(stats['final']['n']==m and 0<stats['final']['medianMs']<=stats['final']['p95Ms'],name)
                logs[name]=item
            for col in ('inputs','source','audioSeconds','asr'):
                require(len({t[col] for t in logs.values()})==1,stage+' '+col)
            out[stage]=logs
        if not self.core:
            brief=self.read('tuned-timing-text')
            require(brief['identity']['scripts']==self.code,'Text timing')
        response={}
        sequence=set()
        for edition in ('1.8','4B','1.9'):
            trial=self.read('tuned-response-'+edition)
            require(trial['code']==self.book['code']['textspeed.py'] and trial['edition']==edition,'Text controls')
            require(trial['lock']==self.key and trial['runtime']==self.code and trial['verified'],'Text invocation')
            require(len(trial['groups'])==6 and set(trial['groups'].values())=={40},'Text coverage')
            sequence.add(trial['sequence'])
            for prefix in (('on','off')if edition=='1.9'else ('on',)):
                scores=trial['scores']
                require(scores[prefix]['n']==240,'Text sample')
                for name,n in trial['groups'].items():
                    entry=scores[prefix+'-'+name]
                    require(entry['n']==n and 0<entry['medianMs']<=entry['p95Ms'],'Text timing')
            response[edition]=trial['scores']
        require(len(sequence)==1,'Different text order')
        import statistics
        import hashlib
        import wave
        cold=self.read('cold'+self.a.tag)
        require(cold['runtime']==pack.digest(self.a.root/'local.py'),'Cold launch entrypoint')
        with wave.open(str(self.w/'desktop-audio-2048.wav'),'rb') as f:
            require((f.getframerate(),f.getsampwidth(),f.getnchannels())==(16000,2,1),'Fixture format')
            pcm=f.readframes(f.getnframes())
        require(hashlib.sha256(pcm).hexdigest()==cold['pcm'] and len(pcm)/32==cold['ms'],'Cold audio')
        repeats=cold['rounds']
        require(repeats>=3 and len(cold['tests'])==repeats*3,'Cold launches')
        require(len(set(r['check'] for r in cold['tests']))==1,'Different cold-launch result')
        summary={}
        modes=('off','instant','during')
        for pos,row in enumerate(cold['tests']):
            require(row['mode']==modes[(pos+pos//3)%3],'Unpaired startup')
            require(0<row['draftMs']<=row['doneMs'] and row['openMs']>0,'Invalid startup')
            expected=cold['ms'] if row['mode']=='during' else 0
            require(abs(row['overlapMs']-expected)<=250,'Unexpected delay')
        for mode in modes:
            summary[mode]={key:statistics.median(t[key] for t in cold['tests'] if t['mode']==mode)
                           for key in ('openMs','overlapMs','draftMs','doneMs')}
        require(summary==cold['median'],'Cold timings')
        if self.core:
            self.export('timing',dict(speech=out,text={},response=response,
                        cold=dict(ms=cold['ms'],rounds=repeats,median=summary,matched=True)))
            return
        paired=self.read('open'+self.a.tag)
        require(paired['script']==self.book['code']['startpair.py']
                and paired['pcm']==cold['pcm']
                and paired['code']=={s:pack.digest(self.a.root/s)for s in ('local.py','polish19.py')},
                'Startup revision')
        tests=paired['tests']
        require(len(tests)==8 and {t['check']for t in tests}=={cold['tests'][0]['check']},'Startup outputs')
        for j,s in enumerate(tests):
            require(s['index']==j//2 and s['concurrent']==(j+j//2)%2 and s['mode']=='off'
                    and s['openMs']>0 and 0<s['draftMs']<=s['doneMs'],'Unpaired startup order')
        init={k:{label:statistics.median(r[label]for r in tests if r['concurrent']==v)
                 for label in ('openMs','draftMs','doneMs')}
              for v,k in enumerate(('serial','parallel'))}
        require(init==paired['median'],'Load timing')
        self.export('timing',dict(speech=out,startup=dict(rounds=4,median=init,matched=True),text=brief['latency'],response=response,guard=brief['guard']['summary']['all'],
                                  cold=dict(ms=cold['ms'],rounds=repeats,median=summary,matched=True)))


    def checks(self):
        key=self.a.tag
        # The short run includes only the six completed, independently recorded suites.
        subset=AUDITS[:6] if self.core else AUDITS
        files={'terms':'termchecked'+key,'surface':'guarded'+key,'acoustic':'negative'+key,
               'counter':'countere'+key+'all','preserve':'preservee'+key,
               **{k:k+'e'+key for k in subset}}
        groups={}
        for label,name in files.items():
            t=self.read(name)
            assert t['runtime']==self.code,name
            for k in ('issues','errors','failed','bad','wrong'):
                assert not t.get(k),name
            summary={k:v for k,v in t.items() if type(v) in (int,bool)}
            if label in ('terms','surface','acoustic','counter','preserve'):
                summary.update({k:v for k,v in t.items() if k in ('counts','groups') and
                                isinstance(v,dict) and all(type(x)==int for x in v.values())})
            groups[label]=summary
        p=self.read('pipeline'+key)
        require(p['files']==self.code and p['verified'],'Live transcript replay')
        groups['live']=p['stats']
        for name,bound in (('stress',2674),('protect',1302),('negative',16084)):
            entry=self.read(name+key+('full' if name=='negative' else ''))
            require(entry['n']==bound and entry['failed']==0,name)
            groups[name]=pick(entry,'n','manualChecks','suffix','subject','names','secondary','bounds','counts','failed')
        edition=self.read('safety'+key)
        require(edition['failed']==0 and not edition['errors'] and edition['part']=='engine','Full protection checks')
        require(edition['suite']==self.book['code']['safety.py'],'Changed test source')
        require(edition['engine']==pack.digest(self.a.root/'polish19.py'),'Protection check entry point')
        require(edition['n']==sum(edition['counts'].values())>=3600,'Missing safety items')
        groups['statements']=pick(edition,'n','failed','counts','source')
        roles=self.read('roles'+key)
        require(roles['script']==self.book['code']['rolecheck.py']
                and roles['engine']==self.book['code']['repeatedslot19.py'],'Role tests changed')
        require(not roles['failed'] and not roles['details'] and not roles['layer']
                and roles['n']==sum(roles['counts'].values())>=750
                and roles['exact']+roles['deferred']==roles['positive']>=90
                and roles['intactSequences']+roles['repairedSequences']==roles['counts']['sequence'],
                'Incomplete assignment and sequence checks')
        groups['roles']=pick(roles,'n','counts','source','exact','positive','deferred','failed',
                             'intactSequences','repairedSequences')
        native=self.read('actual'+key)
        require(native['verified'] and not native['problems'] and native['runtime']==self.code,'Native replay')
        require(native['script']==self.book['code']['exercise.py'],'Live probe revision')
        cases=native['cases']
        require(len(cases)==native['n'] and len(cases)>=26 and sum(t['verified'] for t in cases)>=2,'Direct audio cases')
        groups['requests']=dict(n=len(cases),unique=len({(t['name'],t['id'])for t in cases}),
                                changed=sum(t['changed'] for t in cases),marked=sum(t['manual'] for t in cases),
                                replayEqual=True,maskConfirmed=sum(t['verified'] for t in cases),
                                compressed=sum(t['compressed'] for t in cases),
                                ending=sum(t['ending'] for t in cases))
        require(groups['requests']['ending']>=3,'Missing doubtful ending checks')
        import statistics
        before=self.read('actualCrop2254')
        after=self.read('actualCrop'+key)
        require(before['runtime']=='05d8b14c455108bfd854b598bf98a6109e751886e244cd1e7c2fd58475502f7f'
                and after['runtime']==self.code and before['order']==after['order'],'Early stop inputs')
        for block in (before,after):
            require(block['verified'] and block['n']==len(block['cases'])==17 and not block['problems']
                    and block['script']==native['script'],'Early stop control')
        wanted={(t['name'],t['id']):t for t in cases if t.get('crops')}
        require(len(wanted)==17,'Missing examples')
        def comparison(t):
            return {k:v for k,v in t.items() if k not in ('ms','windows')}
        for a,b in zip(before['cases'],after['cases'],strict=True):
            key2=b['name'],b['id']
            require(comparison(a)==comparison(b)==comparison(wanted[key2])
                    and 0<=b['windows']<=a['windows'] and min(a['ms'],b['ms'])>0,'Changed outcome')
        def timing(block):
            times=[t['ms']for t in block['cases']]
            return dict(n=len(times),medianMs=statistics.median(times),
                        warmMedianMs=statistics.median(times[1:]),sumMs=round(sum(times),2))
        groups['crops']=dict(n=after['n'],matched=True,before=timing(before),after=timing(after),
                             fewer=sum(a['windows']>b['windows'] for a,b in zip(before['cases'],after['cases'])))
        qa={}
        tests=['assemble'+key,'quick'+key,'gui'+key,'math'+key]
        if self.core:
            qa['completedAudits']=list(subset)
        else:
            tests.append('qa'+key+'audit')
        for name in tests:
            log=self.w/(name+'.log')
            err=self.w/(name+'.err')
            t=log.read_text('utf8')+'\n'+err.read_text('utf8')
            require(not any(s in t for s in ('Traceback','NativeCommandExitException','FAILED','AssertionError')),name)
            if name=='assemble'+key:
                n=int(re.search(r'Ran (\d+) tests',t)[1])
                require('OK' in t and n>=97 and '本机窗口自检通过' in t,name)
                qa['portable']=n
            elif name.endswith('audit'):
                require('stressbreath19' in t and 'Capture protocol 39 passed' in t,name)
                qa['audit']=len(AUDITS)
                qa['capture']=39
            elif name=='quick'+key:
                require('n 108' in t,name)
                qa['quick']=108
            elif name=='gui'+key:
                require(len(re.findall(r'verification \d+ ms',t))==3,name)
                qa['desktop']=3
            else:
                require('prefixes 8192 ' in t and 'ctc 2048 ' in t and 'masks 75 cuda' in t,name)
                qa.update(prefix=8192,ctc=2048,masks=75)
            for v in (log,err):self.proof[v.name]=pack.digest(v)
        self.export('checks',dict(suites=groups,verification=qa))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Enable assertions')
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('work','root','dest'):
        p.add_argument(key,type=Path)
    p.add_argument('tag')
    p.add_argument('--core',action='store_true',help='Use only the new trials, archive and completed safety suites')
    p.add_argument('--rooms',action='store_true',help='Add the finished meeting regression to the core comparison')
    p.add_argument('--clauses',action='store_true',help='Include the paired read-only context diagnostic')
    p.add_argument('groups',nargs='+',choices=['voice','written','timing','checks'])
    a=p.parse_args()
    audit=Audit(a)
    for key in a.groups:getattr(audit,key)()
