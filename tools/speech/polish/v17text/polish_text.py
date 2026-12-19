"""UTF-8 text-only CLI for the shipped 1.7 release, no ASR input."""
import argparse
import json
from pathlib import Path
import sys

HOME = Path(__file__).resolve().parent
MODEL = HOME/'model' if (HOME/'model'/'generator.json').exists() else HOME
sys.path[:0] = [str(HOME),str(MODEL)]
runtime = HOME.parent/'morai-polish'/'runtime'
if runtime.is_dir():
    sys.path.append(str(runtime))
from release17 import Editor, revise
from document17 import Editor as Document


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend',choices=['cpu','cuda','auto'],default='auto')
    parser.add_argument('--jsonl',action='store_true',help='One UTF-8 JSON string per line, return text and trace')
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument('--explicit',action='store_true',help='Resolve explicit changes of mind')
    mode.add_argument('--tidy',action='store_true',help='Legacy prose editing')
    args=parser.parse_args()
    cls=Document if args.tidy else Editor
    editor=cls(MODEL,threads=4,backend=args.backend,faithful=not args.tidy)
    if args.backend=='cuda':
        editor.semantic.load()
        if editor.semantic.provider.device!='cuda':
            raise RuntimeError('CUDA required')
    def apply(draft):
        if not isinstance(draft,str):
            raise TypeError('Expected a JSON string')
        return revise(editor,draft) if args.explicit else editor.analyze(draft)
    if args.jsonl:
        for line in sys.stdin.buffer:
            try:
                value,trace=apply(json.loads(line))
                record=dict(text=value,trace=trace,device=editor.semantic.provider.device)
            except (ValueError,TypeError) as exc:
                record=dict(error=str(exc))
            sys.stdout.buffer.write((json.dumps(record,ensure_ascii=False)+'\n').encode('utf8'))
            sys.stdout.buffer.flush()
    else:
        data=sys.stdin.buffer.read().decode('utf-8-sig')
        ending='\r\n' if data.endswith('\r\n') else '\n' if data.endswith('\n') else ''
        text,_=apply(data.removesuffix(ending))
        sys.stdout.buffer.write((text+ending).encode('utf-8'))


if __name__=='__main__':
    main()

