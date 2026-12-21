"""Reproducible overlay. Input is an intact 1.9 portable deployment."""
from pathlib import Path
import hashlib,json,shutil,sys
HERE=Path(__file__).resolve().parent
def patch(body,old,new):
    assert body.count(old)==1,old
    return body.replace(old,new)

def build(parent,out):
    parent=parent.resolve();out=out.resolve()
    if out==parent or out in parent.parents or parent in out.parents:raise ValueError('Separate directories required')
    lock=json.loads((parent/'evaluation/deployment.json').read_text('utf8'))
    if out.exists() and not (out/'meaning20.py').is_file():raise FileExistsError(out)
    for n,expect in lock['entries'].items():
        f=parent/n
        if not f.resolve().is_relative_to(parent) or not (out/n).resolve().is_relative_to(out):raise ValueError(n)
        if hashlib.sha256(f.read_bytes()).hexdigest()!=expect:raise ValueError('Invalid 1.9 input '+n)
        if n in ('preview.png','MORAI-Polish.exe','verify19.py'):continue
        t=out/n
        t.parent.mkdir(parents=True,exist_ok=True)
        if n in ('local.py','Preview.cs'):
            s=f.read_text('utf8').replace('1.9','2.0')
            if n=='local.py':
                s=patch(s,'        if changed_terms(text,result,terms):',
                        "        if self.mode not in ('faithful','explicit'):\n"
                        "            import notation20\n"
                        "            result,stats=notation20.finish(text,(result,stats),terms)\n"
                        "        if changed_terms(text,result,terms):")
            t.write_text(s,'utf8',newline='\n')
        elif n=='polish19.py':
            s=f.read_text('utf8').replace("edition='1.9'","edition='2.0'").replace('Local 1.9','Local 2.0')
            s=patch(s,'import replay19\n','import replay19\nimport notation20\n')
            s=patch(s,'    @replay19.request()\n    def analyze(',
                    '    @notation20.written\n    @replay19.request()\n    def analyze(')
            s=patch(s,'@replay19.request()\ndef revise(',
                    '@notation20.written\n@replay19.request()\ndef revise(')
            s=patch(s,'            if terms and term_change(text,checked[0],terms):',
                     '            import meaning20,safety20\n            checked = safety20.faithful(text,meaning20.review(self,text,context,terms,result,checked))\n'
                     '            if terms and term_change(text,checked[0],terms):')
            s=patch(s,'        return resolvefields19.review(editor,text,result,context=context,terms=terms,audit=audit)',
                     '        result=resolvefields19.review(editor,text,result,context=context,terms=terms,audit=audit)\n'
                     '        import turn20,safety20\n        return safety20.preview(text,turn20.review(editor,text,result,context=context,terms=terms,audit=audit))')
            t.write_text(s,'utf8',newline='\n')
        elif n=='model/generator.json':
            meta=json.loads(f.read_text('utf8'))
            assert meta['version']=='1.9' and meta['variant']=='1.9'
            meta['version']='2.0'
            t.write_text(json.dumps(meta,separators=(',',':'),ensure_ascii=False),'utf8',newline='\n')
        elif n=='model/text17.py':
            s=patch(f.read_text('utf8'),"edition='1.9'","edition='2.0'")
            t.write_text(s,'utf8',newline='\n')
        elif n=='model/pipeline19.py':
            s=patch(f.read_text('utf8'),'        options=dict(listener=listener)',
                     '        options=dict(listener=listener)\n        if not full:return x,meta,options')
            t.write_text(s,'utf8',newline='\n')
        elif n=='audio19.py':
            s=patch(f.read_text('utf8'),'    value,trace=request(editor,x,raw,recognizer,initial=x,terms=terms,full=full,context=context,**options)',
                     '    import sound20\n    value,trace=sound20.dispatch(editor,x,raw,recognizer,terms=terms,full=full,context=context,**options)')
            s=patch(s,'@ahead19.scoped\ndef recognize(',
                    'import notation20\n\n@notation20.spoken\n@ahead19.scoped\ndef recognize(')
            t.write_text(s,'utf8',newline='\n')
        elif not t.exists() or hashlib.sha256(t.read_bytes()).hexdigest()!=expect:
            shutil.copy2(f,t)
    for n in ['meaning20.py','turn20.py','sound20.py','safety20.py','notation20.py']:
        shutil.copy2(HERE/n,out/n)
    shutil.copy2(parent/'NOTICE.txt',out/'NOTICE.txt')
    assert all(hashlib.sha256((out/n).read_bytes()).hexdigest()==h for n,h in lock['entries'].items()
               if n.startswith('model/') and n not in ('model/generator.json','model/pipeline19.py','model/text17.py'))
    for path in out.glob('*.py'):compile(path.read_text('utf8'),str(path),'exec')
    print(out,lock['bytes'],len(lock['entries']),flush=True)

if __name__=='__main__':build(*map(Path,sys.argv[1:3]))
