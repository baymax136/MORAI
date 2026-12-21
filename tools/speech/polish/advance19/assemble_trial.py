"""Rebuild the fourth speech pipeline from the sealed third trial."""
import argparse
import json
from pathlib import Path
import shutil
import sys
HERE=Path(__file__).resolve().parent
sys.path.extend(str(HERE.parent/k) for k in ('review19','quality19'))
from assemble import tree,digest,once,write,MODEL,SIZE

BASE='54c087a793bd4a264c10f9233037dc3fb3fe77fe8689413b455b201bc1ecc63e'
BODY='eb86244ce915761e255e06b8f7bfcaf5b0a1795c06f32883ca03a00a6cb2cb18'
TOOLING=('soundbridge19','soundend19','crosshear19','wordedge19','adjudicate19','selfrestart19','spanrepair19')


def editor(s):
    s=once(s,'            checked = meaning19.review(self,text,context,checked)',
           '''            checked = meaning19.review(self,text,context,checked)
            import wordedge19
            checked = wordedge19.review(self,text,context,checked)''')
    s=once(s,'''    import closing19
    import argument19
    return argument19.review(editor,text,closing19.review(editor,text,_locked_revise(editor,text)))''',
           '''    import closing19,argument19,adjudicate19
    # Keep the same score arrays through the last preview veto. A
    # second call, a recursive callback or a failed request cannot use them.
    local=(editor,{}, {})
    token=_ACTIVE.set(local)
    try:
        first=_locked_revise(editor,text)
        middle=argument19.review(editor,text,closing19.review(editor,text,first))
        import selfrestart19,spanrepair19
        middle=adjudicate19.review(editor,text,middle)
        middle=selfrestart19.review(editor,text,middle)
        return spanrepair19.review(editor,text,middle)
    finally:
        local[1].clear()
        local[2].clear()
        _ACTIVE.reset(token)''')
    s=once(s,'''    state=(editor,{}, {})
    token=_ACTIVE.set(state)
    try:
        import turnrules19,reported19,respect19''','''    # Standalone calls still own their cache.
    inherited=_ACTIVE.get()
    state=inherited if inherited and inherited[0] is editor else (editor,{}, {})
    token=None if state is inherited else _ACTIVE.set(state)
    try:
        import turnrules19,reported19,respect19''')
    return once(s,'''        state[1].clear()
        state[2].clear()
        _ACTIVE.reset(token)


def _preview''','''        if token is not None:
            state[1].clear()
            state[2].clear()
            _ACTIVE.reset(token)


def _preview''')


def audio(s):
    return once(s,'''                verified=retakecheck19.review(recognizer,text,observations,info)
                if verified:value,info=verified
            if value==text:
                import alertclip19''',
                '''                verified=retakecheck19.review(recognizer,text,observations,info)
                if verified:value,info=verified
            if value==text and not info.get('accepted'):
                import soundbridge19
                verified=soundbridge19.review(recognizer,text,observations,info,full)
                if verified:value,info=verified
            if value==text and not info.get('accepted'):
                import soundend19
                verified=soundend19.review(recognizer,text,observations,info)
                if verified:value,info=verified
            if value==text and not info.get('reviewMs') and not info.get('accepted'):
                import crosshear19
                warning=crosshear19.inspect(text,observations,info)
                if warning:info=warning
            if value==text:
                import alertclip19''')


def build(base,dest,rebuild=False,dialog=None):
    if not __debug__:raise RuntimeError('Assertions required')
    base=base.resolve(strict=True)
    dest=dest.resolve()
    if dest.exists() or dest.is_relative_to(base) or dest.is_relative_to(HERE):
        raise ValueError('Use a new directory')
    before=tree(base)
    local={'MORAI-Polish.exe','preview.png'}
    if digest(before)!=BASE:
        clean={k:v for k,v in before.items() if k not in local}
        if not rebuild or not local<=before.keys() or digest(clean)!=BODY:
            raise ValueError('Unexpected third trial digest')
    read=lambda p:json.loads(p.read_text('utf8'))
    meta=read(base/'budget19.json')
    assert sum(meta['sizes'].values())==SIZE and meta['checkpoint']==MODEL
    payload={'model/'+m+'.py':(HERE/(m+'.py')).read_text('utf8') for m in TOOLING}
    if before.keys() & payload.keys():raise ValueError('Overlapping module')
    for fname,apply in [('polish19.py',editor),('audio19.py',audio)]:
        payload[fname]=apply((base/fname).read_text('utf8'))
    for k,v in payload.items():compile(v,k,'exec')
    shutil.copytree(base,dest,ignore=shutil.ignore_patterns('__pycache__'))
    for k,v in payload.items():write(dest/k,v)
    after=tree(dest)
    assert {k for k in before.keys() | after.keys() if before.get(k)!=after.get(k)}==payload.keys()
    if dialog is not None:
        sys.path.append(str(HERE))
        import renew
        from framepack19 import BANK
        fresh=renew.replace(dest,dialog,'dialog')
        updated=tree(dest)
        assert {k for k in after.keys() | updated.keys() if after.get(k)!=updated.get(k)}=={
            'budget19.json','model/generator.json','model/'+BANK}
        after=updated
    else:fresh=MODEL
    budget=read(dest/'budget19.json')
    assert budget['checkpoint']==fresh and budget['sizes']==meta['sizes']
    assert all((dest/'model'/k).stat().st_size==n and after['model/'+k]==budget['files'][k]
               for k,n in meta['sizes'].items())
    assert tree(base)==before
    print(json.dumps(dict(runtime=digest(after),parent=digest(before),count=len(after),model=fresh,bytes=SIZE)),flush=True)
    return after


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for k in ('base','dest'):p.add_argument(k,type=Path)
    p.add_argument('--rebuild',action='store_true')
    p.add_argument('--dialog',type=Path)
    build(**vars(p.parse_args()))
