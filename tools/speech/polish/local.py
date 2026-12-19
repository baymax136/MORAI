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
sys.path[:0] = [str(model), str(runtime)]
from polish import Editor


def preview(editor):
    """One JSON string per request from the local desktop. All state stays in memory."""
    from difflib import SequenceMatcher
    from time import perf_counter
    print('{"ready":true}',flush=True)
    for raw in sys.stdin.buffer:
        try:
            text=json.loads(raw).replace("\r\n","\n").replace("\r","\n")
            start=perf_counter()
            out=editor.polish(text)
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
            reply=dict(text=out,ms=elapsed,spans=spans)
        except (ValueError,TypeError,AttributeError,RuntimeError):
            reply=dict(error=True)
        print(json.dumps(reply),flush=True)


def main():
    # The local Windows preview favors low latency on larger desktop CPUs.
    # The reusable editor API keeps its four-thread default.
    threads = 6 if os.name == "nt" and (os.cpu_count() or 1) >= 16 else 4
    editor = Editor(model, threads=threads)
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
