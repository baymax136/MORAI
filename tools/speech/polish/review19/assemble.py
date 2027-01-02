"""Build the second 1.9 candidate from the exact first 1.9 runtime.

The first experiment remains reproducible. The second reuses all 18
specialist heads byte for byte, and only changes inference code.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil

HERE = Path(__file__).resolve().parent
BASE = 'd8d101ee09c3ed6ccb093c4d2854766190c95dd5fae522985db70ed44423a5b9'
MODEL = 'f392c1698b9b74bee5e9627cbccf48e8d5fafa7f21808663e73364f647c64372'
SIZE = 244_927_404
MODULES = ('textguard19', 'closing19', 'hearagain19', 'alertclip19', 'restatement19', 'junctionproof19', 'finalphone19')
PATCHES = ('polish19.py', 'audio19.py', 'model/termreview19.py')


def sha(file):
    with file.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def digest(files):
    return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def tree(root):
    result = {}
    for path in sorted(root.rglob('*')):
        name = path.relative_to(root)
        if path.is_symlink() or getattr(path.lstat(), 'st_file_attributes', 0) & 1024:
            raise ValueError(f'Not a regular path: {name}')
        if path.is_file() and '__pycache__' not in name.parts:
            result[name.as_posix()] = sha(path)
    return result


def once(source, old, new):
    if source.count(old) != 1:
        raise ValueError('Unexpected source for ' + old[:72])
    return source.replace(old, new)


def patch_editor(source):
    # Recursion is used by some of the long-context heads to compare
    # two excerpts. Gate the final edit, never the intermediate votes.
    anchor = '    @replay19.request()\n    def analyze(self,text,*,context='
    code = """    _inner = ContextVar('morai_review_depth', default=False)

    @replay19.request()
    def analyze(self,text,*,context='',terms=None,faithful=None,segments=None,pcm=None,reviews=None):
        active = self._inner.get()
        token = self._inner.set(True)
        try:
            result = self._locked_analyze(text,context=context,terms=terms,faithful=faithful,
                                          segments=segments,pcm=pcm,reviews=reviews)
            if (active or not isinstance(text,str) or not (self.faithful if faithful is None else faithful)
                    or any(v is not None for v in (segments,pcm,reviews))):
                return result
            import textguard19
            checked = textguard19.review(self,text,context,result)
            if terms and term_change(text,checked[0],terms):
                return text,dict(keepTerm=1)
            return checked
        finally:
            self._inner.reset(token)

    def _locked_analyze(self,text,*,context="""
    source = once(source, anchor, code)
    anchor = '@replay19.request()\ndef revise(editor,text):'
    return once(source, anchor, anchor + '''
    import closing19
    return closing19.review(editor,text,_locked_revise(editor,text))


def _locked_revise(editor,text):''')


def patch_terms(source):
    anchor = "def inspect(editor,text,history='',terms=()):"
    return once(source, anchor, anchor + """
    import textguard19
    if (isinstance(text,str) and isinstance(history,str)
            and any(p.search(history[-384:]+'。'+text) for p in
                (textguard19.NO_EDIT,textguard19.DISCONNECT,textguard19.SUGGEST_VETO,textguard19.TITLE))):
        return
    return (_locked_inspect(editor,text,history,terms)
            or textguard19.confirm(editor,text,history,terms))


def _locked_inspect(editor,text,history='',terms=()):""")


def patch_audio(source):
    title = '            if audit:return text,details(audit,len(raw))'
    source = once(source, title, title + '''
            import alertclip19
            audit=alertclip19.title(editor,recognizer,raw,text,listener,packet,result[1])
            if audit:return text,details(audit,len(raw))''')
    anchor = '        if value!=text and history_veto(text,value,context):'
    source = once(source, anchor, '''        if value==text and not info.get('accepted') and initial==text and loss is None:
            import hearagain19
            value,info=hearagain19.review(editor,recognizer,text,observations,info)
            if value==text:
                import finalphone19
                extra=finalphone19.review(recognizer,text,observations,info)
                if extra:value,info=extra
            if value==text:
                import alertclip19
                audit=alertclip19.review(recognizer,text,observations,info)
                if audit:info=audit
''' + anchor)
    anchor = '        if proof:\n            value,trace=proof\n    if not trace.get(\'accepted\'):'
    return once(source, anchor, """        if not proof:
            import junctionproof19
            proof=junctionproof19.check(editor,recognizer,pcm,listener,text,packet['heard'],trace)
""" + anchor)


def write(path, source):
    compile(source, str(path.name), 'exec')
    path.write_text(source.rstrip() + '\n', encoding='utf-8', newline='\n')


def build(base, dest, rebuild=False):
    base, dest = base.resolve(strict=True), dest.resolve()
    if dest.exists() or dest.is_relative_to(base) or dest.is_relative_to(HERE):
        raise ValueError('Use a fresh, separate destination')
    files = tree(base)
    parent = digest(files)
    if parent != BASE:
        # A local rebuild of the managed launcher may have a different
        # PE timestamp and preview rendering. Never relax model, script,
        # recipe or source checks. Require both launcher artifacts.
        artifacts = {'preview.png', 'MORAI-Polish.exe'}
        body = {k: v for k, v in files.items() if k not in artifacts}
        if (not rebuild or not artifacts <= files.keys() or
                digest(body) != '9abe43767aec49d1439006dd619b74235f73b318ccecce2806cd9bc48409847d'):
            raise ValueError('The first experiment runtime has changed')
    budget = json.loads((base / 'budget19.json').read_bytes())
    if budget['checkpoint'] != MODEL or sum(budget['sizes'].values()) != SIZE:
        raise ValueError('Different model or size')
    for mod in MODULES:
        file = HERE / (mod + '.py')
        compile(file.read_text('utf8'), file.name, 'exec')
    shutil.copytree(base, dest, ignore=shutil.ignore_patterns('__pycache__'))
    for name, patch in zip(PATCHES, (patch_editor, patch_audio, patch_terms), strict=True):
        write(dest / name, patch((base / name).read_text('utf8')))
    allowed = set(PATCHES)
    for mod in MODULES:
        name = mod + '.py'
        if (dest / 'model' / name).exists():
            raise ValueError('Existing module ' + name)
        write(dest / 'model' / name, (HERE / name).read_text('utf-8'))
        allowed.add('model/' + name)
    result = tree(dest)
    changes = {k for k in set(result) | set(files) if result.get(k) != files.get(k)}
    if changes != allowed:
        raise ValueError('Unexpected changes ' + repr(changes ^ allowed))
    for name, size in budget['sizes'].items():
        if (dest / 'model' / name).stat().st_size != size or result['model/' + name] != budget['files'][name]:
            raise ValueError('Weight mismatch for ' + name)
    print(json.dumps(dict(runtime=digest(result), parent=parent, files=len(result),
                          model=MODEL, bytes=SIZE), ensure_ascii=False))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base', type=Path)
    parser.add_argument('dest', type=Path)
    parser.add_argument('--rebuild', action='store_true',
                        help='Allow only a locally recompiled launcher and preview image')
    args = parser.parse_args()
    build(args.base, args.dest, args.rebuild)

