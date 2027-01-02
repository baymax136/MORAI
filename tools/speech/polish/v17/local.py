"""Optional local console for the Windows comparison machine."""
from pathlib import Path
import json
import os
import sys

home = Path(__file__).resolve().parent
runtime = home / "runtime"
if not runtime.is_dir():
    runtime = home.parent / "morai-polish" / "runtime"
model=home/"model" if (home/"model"/"vocab.json").exists() else home
sys.path[:0] = [str(model), str(runtime),str(home)]
from document17 import Editor as Document
from seventeenth import Editor as Turn
from wave17 import transcribe,read_pcm
from recapture17 import analyze as recapture
from phonetic13 import clean
from revision17 import revise,resolve,CUE


class Editor(Document):
    explicit=False

    def analyze(self,text,*,faithful=None,**kwargs):
        # A recording must retain the decoder time axis. Paragraph splitting
        # is reserved for pasted prose in tidy mode.
        if self.explicit and kwargs.get('segments') and CUE.search(text):
            rendered=resolve(text)
            return rendered,dict(explicitRevision=int(rendered!=text))
        if faithful is not None or kwargs:
            return Turn.analyze(self,text,faithful=faithful,**kwargs)
        return super().analyze(text)


def review_gap(editor,text,file,loss,config,progress):
    """Use one complete recording to check an existing, known-broken draft."""
    from difflib import SequenceMatcher
    if (loss not in ('internal','tail') or not 5<=len(text)<=128 or '\n' in text
            or len(read_pcm(file))>16*32000):
        raise ValueError('Invalid review interval')

    class MatchDraft:
        def analyze(self,heard,*,segments,pcm,reviews,faithful):
            # Provide only the two review decodes to the editor. The initial
            # decode here is from the intact source and only gates file mix-ups.
            if len(segments)!=1 or SequenceMatcher(None,clean(text),clean(heard),autojunk=False).ratio()<.45:
                raise ValueError('Check recording and draft')
            part=dict(segments[0],text=text,truncated=True,loss=loss)
            out,stats=recapture(editor,text,part,pcm,reviews)
            if stats.get('recaptured'):
                stats['streamCharacters']=stats['recaptured']
            return out,stats

    _,out,trace=transcribe(MatchDraft(),file,True,config,progress)
    if '\n' in out:
        raise ValueError('Expected a single turn')
    return text,out,trace


def preview(editor):
    """One JSON string per request from the local desktop. All state stays in memory."""
    from difflib import SequenceMatcher
    from time import perf_counter
    editor.warm()
    editor.semantic.load()
    editor.polish("从地站出来再往前走。")
    print(json.dumps(dict(ready=True,device=editor.semantic.provider.device)),flush=True)
    for raw in sys.stdin.buffer:
        try:
            payload=json.loads(raw)
            keep=not isinstance(payload,dict) or payload.get("verbatim") is not False
            editor.explicit=keep and isinstance(payload,dict) and payload.get('explicit') is True
            text=(payload.get("draft","") if isinstance(payload,dict) else payload).replace("\r\n","\n").replace("\r","\n")
            start=perf_counter()
            if isinstance(payload,dict) and payload.get('wave'):
                cfg=json.loads((home/'audio-local.json').read_text('utf-8-sig'))
                def progress(i,n):
                    print(json.dumps(dict(progress=i,count=n)),flush=True)
                if payload.get('loss'):
                    if editor.explicit or not keep:
                        raise ValueError('Use faithful mode for dropout review')
                    text,out,trace=review_gap(editor,text,payload['wave'],payload['loss'],cfg,progress)
                else:
                    text,out,trace=transcribe(editor,payload['wave'],keep,cfg,progress)
            elif editor.explicit:
                out,trace=revise(editor,text)
            elif keep:
                out,trace=Turn.analyze(editor,text,faithful=True)
            else:
                out,trace=editor.analyze(text)
            elapsed=round(1000*(perf_counter()-start))
            spans=[]
            if len(text)<=4000:
                def indices(chars):
                    offsets=[0]
                    for ch in chars:
                        offsets.append(offsets[-1]+1+(ord(ch)>65535))
                    return offsets
                original,offsets=indices(text),indices(out)
                for op,i,j,a,b in SequenceMatcher(None,text,out,autojunk=False).get_opcodes():
                    if op!="equal":
                        spans.append([original[i],original[j],offsets[a],offsets[b]-offsets[a]])
            reply=dict(text=out,draft=text,ms=elapsed,spans=spans,generated=trace.get("generated",0),
                       device=editor.semantic.provider.device,recovered=trace.get("streamCharacters",0),
                       fallback=sum(trace.get(k,0) for k in ("fallback","semanticFallback","proposalFallback","streamFallback")))
        except (ValueError,TypeError,AttributeError,RuntimeError,KeyError,OSError,ImportError):
            reply=dict(error=True)
        print(json.dumps(reply),flush=True)


def main():
    # The local Windows preview favors low latency on larger desktop CPUs.
    # The reusable editor API keeps its four-thread default.
    threads = 6 if os.name == "nt" and (os.cpu_count() or 1) >= 16 else 4
    editor = Editor(model, threads=threads, faithful="--preview" not in sys.argv[1:])
    if "--preview" in sys.argv[1:]:
        return preview(editor)
    if not sys.stdin.isatty():
        text = sys.stdin.buffer.read().decode("utf8").strip()
        sys.stdout.buffer.write((editor.polish(text)+"\n").encode("utf8"))
        return
    print("MORAI-Polish "+editor.edition+"  ·  本机试用")
    print("粘贴一段听写稿，空行开始整理。直接按回车退出。")
    while True:
        lines = []
        while line := input():
            lines.append(line)
        if not lines:
            break
        print("\n整理结果\n" + editor.polish("\n".join(lines)) + "\n")
        print("可继续输入，直接按回车退出。")


if __name__ == "__main__":
    main()
