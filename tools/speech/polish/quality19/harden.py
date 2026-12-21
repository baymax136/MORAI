"""Layer the last checks over the exact, sealed second runtime."""
import argparse
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE.parent/'review19'))
from assemble import digest, tree, write, once, SIZE, MODEL
import json

BASE = "84094be7df4c62b3807e4025e89887a536c057086a2cd00773f07976b62cc3f8"
BODY = "2ffeed9fe624b452cce91e98c52648b00a1cbf647cff7fa5c596056400243114"
MODULES = ("meaning19","retake19","retakecheck19","argument19","amend19","voicealert19","askterm19")
PATCHES = ("polish19.py","audio19.py","model/termreview19.py","Preview.cs")


def patch_editor(source):
    source = once(source, "            checked = textguard19.review(self,text,context,result)",
                  """            checked = textguard19.review(self,text,context,result)
            import meaning19
            checked = meaning19.review(self,text,context,checked)""")
    return once(source,"    return closing19.review(editor,text,_locked_revise(editor,text))",
                """    import argument19
    return argument19.review(editor,text,closing19.review(editor,text,_locked_revise(editor,text)))""")


def patch_audio(source):
    source = once(source, """            if value==text:
                import alertclip19
                audit=alertclip19.review""",
                """            if value==text and not info.get('accepted'):
                import retakecheck19
                verified=retakecheck19.review(recognizer,text,observations,info)
                if verified:value,info=verified
            if value==text:
                import alertclip19
                audit=alertclip19.review""")


    return once(source, """        if value!=text and history_veto(text,value,context):""",
                """            if value==text and not info.get('accepted') and not info.get('reviewMs'):
                import voicealert19
                extra=voicealert19.check(recognizer,text,observations,info)
                if extra:info=extra
        if value!=text and history_veto(text,value,context):""")


def patch_term(source):
    source = once(source, "    import textguard19\n    if (isinstance(text,str)",
                  "    import textguard19,askterm19\n    if (isinstance(text,str)")
    return once(source, "            or textguard19.confirm(editor,text,history,terms))",
                """            or textguard19.confirm(editor,text,history,terms)
            or askterm19.inspect(editor,text,history,terms))""")


def patch_preview(source):
    return once(source,"hint.shorter.Length<4 || hint.longer.Length>14",
                "hint.shorter.Length<3 || hint.longer.Length>14")


def build(base, dest, rebuild=False):
    base, dest = base.resolve(strict=True), dest.resolve()
    if dest.exists() or dest.is_relative_to(base) or dest.is_relative_to(HERE):
        raise ValueError('Choose a new, separate destination')
    before = tree(base)
    local = {'preview.png','MORAI-Polish.exe'}
    if digest(before) != BASE:
        clean = {k:v for k,v in before.items() if k not in local}
        if not rebuild or not local <= before.keys() or digest(clean) != BODY:
            raise ValueError('Second runtime differs')
    budget = json.loads((base/'budget19.json').read_bytes())
    if budget['checkpoint'] != MODEL or sum(budget['sizes'].values()) != SIZE:
        raise ValueError('Different model budget')
    payload = {'model/'+m+'.py':(HERE/(m+'.py')).read_text('utf-8') for m in MODULES}
    if payload.keys() & before.keys():
        raise ValueError('Module already exists')
    for name, patch in zip(PATCHES, (patch_editor,patch_audio,patch_term,patch_preview), strict=True):
        payload[name] = patch((base/name).read_text('utf8'))
    for k,v in payload.items():
        if k.endswith('.py'):
            compile(v,k,'exec')
    shutil.copytree(base,dest,ignore=shutil.ignore_patterns('__pycache__'))
    for k,v in payload.items():
        if k == 'Preview.cs':
            (dest/k).write_text(v,encoding='utf8',newline='\n')
        else:
            write(dest/k,v)
    after = tree(dest)
    if {k for k in before.keys() | after.keys() if before.get(k) != after.get(k)} != payload.keys():
        raise ValueError('Unplanned difference')
    for k,v in budget['sizes'].items():
        if (dest/'model'/k).stat().st_size != v or after['model/'+k] != budget['files'][k]:
            raise ValueError('Changed weight: '+k)
    print('Recompile the updated window with buildPlus19.ps1 before testing or sealing.',file=sys.stderr)
    print(json.dumps(dict(runtime=digest(after),parent=digest(before),count=len(after),model=MODEL,bytes=SIZE)))
    return after


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('base',type=Path)
    p.add_argument('dest',type=Path)
    p.add_argument('--rebuild',action='store_true')
    args = p.parse_args()
    build(args.base,args.dest,args.rebuild)
