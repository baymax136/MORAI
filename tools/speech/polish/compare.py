"""Windows offline comparison using the official local SayIt 2.2.1 workers.

Invoked by replay.mjs. Never gets the reference, and never writes the audio
or the hypotheses. No application is started and no transcript is submitted.
"""
import argparse
import base64
import ctypes as ct
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time

import numpy as np
from polish import Editor

WORKER = "2c13e8d4bad94af13e09ee0d54febbf95e4a4ce33da6adef4f1406115debf7ab"
TRANSCRIBE = "1d4f8d5a6142608823abd63fe027e3198eaba3521224082c569d5c58c1bb0720"
ASR = ("Qwen3-ASR-1.7B-Q5_K_M.gguf", "034c557fe92ff8fcd9a9c041cbdaad347be0a86a58d3a348f63cf3f0180879d0")
PACKS = {
    "1.7B": ("1.7B-Q5_K_M", "ecca85ae428abf7f386ecfbcb949b2991214b425e087822407a8f35e870c86bf"),
    "4B": ("4B-Q4_K_M", "7aff8fb0e89ffd8bfa3797d868bc2cda3e840f839e298cfadb98ed8d1a47292b"),
    "9B": ("9B-Q4_K_M", "64b6c7372da687c4b7a465e95dcb11c4027ea774efd1a100daedbf80fc158346"),
}


def verify(path, sha):
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != sha:
            raise ValueError(f"Digest mismatch for {path.name}")
    return path.resolve()


def transcribe(audio, ranges, args):
    """Call the pinned transcribe.cpp C interface with library defaults."""
    dll = verify(args.bin / "target/release/transcribe.dll", TRANSCRIBE)
    weights = verify(args.sayit / ASR[0], ASR[1])
    p = ct.c_void_p
    with os.add_dll_directory(str(dll.parent)):
        lib = ct.CDLL(str(dll))

        def bind(name, result, *types):
            fn = getattr(lib, "transcribe_" + name)
            fn.restype, fn.argtypes = result, types
            return fn

        def check(status):
            if status:
                raise RuntimeError(f"transcribe.cpp returned {status}")

        check(bind("init_backends_default", ct.c_int)())
        model, session = p(), p()
        load = bind("model_load_file", ct.c_int, ct.c_char_p, p, ct.POINTER(p))
        check(load(str(weights).encode("utf8"), None, ct.byref(model)))
        try:
            backend = bind("model_backend", ct.c_char_p, p)(model).decode()
            check(bind("session_init", ct.c_int, p, p, ct.POINTER(p))(model, None, ct.byref(session)))
            run = bind("run", ct.c_int, p, p, ct.c_int, p)
            get = bind("full_text", ct.c_char_p, p)
            results = {}
            for label, segments in ranges.items():
                texts = []
                for start, end in segments:
                    if not 0 <= start < end <= len(audio):
                        raise ValueError("Invalid audio range")
                    chunk = audio[start:end]
                    check(run(session, chunk.ctypes.data, chunk.size, None))
                    texts.append((get(session) or b"").decode().strip())
                results[label] = " ".join(texts)
            return backend, results
        finally:
            if session.value:
                bind("session_free", None, p)(session)
            bind("model_free", None, p)(model)


def sayit(args, name, drafts, *, target_lang="英文"):
    # Preserve the historical prompt by default for longitudinal comparisons.
    if target_lang not in ("中文", "英文"):
        raise ValueError("Unknown language for dictation control")
    suffix, sha = PACKS[name]
    model = verify(args.sayit / f"SayIt-Polish-v2.2-{suffix}.gguf", sha)
    worker = verify(args.bin / "sayit-llm.exe", WORKER)
    proc = subprocess.Popen([str(worker)], cwd=worker.parent, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        index = 0
        def call(op, **kw):
            nonlocal index
            index += 1
            proc.stdin.write((json.dumps(dict(id=index, op=op, **kw))+"\n").encode())
            proc.stdin.flush()
            line = proc.stdout.readline()
            if not line:
                raise RuntimeError("SayIt process stopped unexpectedly")
            obj = json.loads(line)
            if obj.get("error") or obj.get("id") != index or obj.get("cancelled"):
                raise RuntimeError(f"SayIt failed in {op} (request {index})")
            return obj
        meta = call("load", model=str(model), gpu=True, threads=6, contextTokens=8192, draftTokens=7)
        # Interoperability prompt for the forced dictation mode, no hotword,
        # selection, screen text, examples, earlier answer or manual correction.
        head = ("<|im_start|>system\n你是听写整理引擎：把语音识别的口述原文整理成用户真正想输出的文本，"
                "只输出整理结果。<|im_end|>\n<|im_start|>user\n<scene>assistant</scene>\n"
                f"<target_lang>{target_lang}</target_lang>\n<text>")
        tail = "</text><|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n<dictate>"
        def edit(text):
            result = call("run", head=head, body=text.replace("<|", "< |"), tail=tail,
                          source=text, previous="", maxTokens=len(text)*2+192, speculative=False)
            if ((not result["text"].strip() and not getattr(args, "score_empty", False))
                    or result["outputTokens"] >= len(text)*2+192):
                raise ValueError("Truncated or empty response")
            return result["text"].strip()
        return benchmark(edit, drafts, args.repeat), dict(gpu=meta["gpu"], bytes=model.stat().st_size,
                                                          loadMs=meta["loadMs"])
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=7)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def benchmark(edit, drafts, count):
    edit("帮我查一下明天的车票。")
    rows = {key: {"times": []} for key in drafts}
    for i in range(count):
        for key, draft in drafts.items():
            start = time.perf_counter()
            result = edit(draft)
            row = rows[key]
            row["times"].append(round((time.perf_counter()-start)*1000, 2))
            if i == 0:
                row.update(text=result, stable=True)
            row["stable"] &= row["text"] == result
            row["ms"] = statistics.median(row["times"])
    return rows


def baseline(folder):
    """Use the old release's own Python policy as well as its actual ONNX file."""
    version=json.loads((folder / "vocab.json").read_text("utf8")).get("version")
    if version=="0.5":
        # Load a frozen runtime, including lazy imports used inside _edit.
        # Avoid binding a 0.5 editor to the current candidate's postprocessor.
        import builtins
        from types import ModuleType
        fingerprints={
            "morai-polish.onnx":"d73328fcc1231e2e874fe39e6110a27110ab2c3047dd6252eadb840c764cc7e2",
            "vocab.json":"bfcf55ad31de2070286ee5b61f867b3ec3f207374032a009f4848e771d4a025b",
            "codec.py":"451694c7bb08b037b585b116ed25cf584e969a4562c80457731890b9fcaf6904",
            "writing.py":"2879d7d0a3cbad0bf41b107730b00851210715b6166207499be7912afddcbd9b",
            "quantities.py":"743f9053b7eb0329c1d5876ed168790abfd681dd83f5dbb74bca7dee54bb0078",
            "utterance.py":"a48c3aacd5f8553fe95f4a0b101c519fd88ada407c1ced60f8d7c8c0184d1a17",
            "polish.py":"f5607f2e80cf38aceb6a071ed454062dcba020f01594da9062726daf0654742e"}
        for file,digest in fingerprints.items():
            verify(folder/file,digest)
        loaded={}
        def pinned(name,*args,**kwargs):
            return loaded[name] if name in loaded else builtins.__import__(name,*args,**kwargs)
        for name in ("codec","writing","quantities","utterance","polish"):
            mod=ModuleType(name+"_05")
            mod.__file__=str(folder/(name+".py"))
            mod.__dict__["__builtins__"]={**vars(builtins),"__import__":pinned}
            exec(compile(Path(mod.__file__).read_bytes(),mod.__file__,"exec"),mod.__dict__)
            loaded[name]=mod
        return loaded["polish"].Editor(folder)
    if version in ("0.3","0.4"):
        required=[
            ("morai-polish.onnx","4d678d4513a35c94e0cbc270664ccfad7262b7c68f344dd85b211cc82e290107"),
            ("vocab.json","ef5b8dcf1a8823c0acbe990c6c35b8137114857625b55ef96bd105840c9c7cd1"),
            ("codec.py","451694c7bb08b037b585b116ed25cf584e969a4562c80457731890b9fcaf6904"),
            ("polish.py","aca6918e568134bb597f8b8f28899b07cc2a461971f2ee3e556cac6a0e679638"),
            ("writing.py","d73c5a65430a2f1abfed7ec48248b6d121ab8affca2ff2c53bcb11d71918c706"),
        ] if version=="0.3" else [
            ("morai-polish.onnx","6d0e93ef981acdfc617c23b85258e922b53e780414256e6697fea5f359470325"),
            ("vocab.json","5843ff83d845b8277fc3a616c19676f0094c267426b9dc3f7a2c4c12d8698d7e"),
            ("codec.py","451694c7bb08b037b585b116ed25cf584e969a4562c80457731890b9fcaf6904"),
            ("polish.py","9eff723d7a1fef6b8c1b82a7752d63308ed065e508358b09b0e5db923033b930"),
            ("writing.py","55749a2bd5984e935c40d6b7997595d760078b2d9d0a4f5022ba1c856d310b5d"),
        ]
        for filename,digest in required:
            verify(folder/filename,digest)
        verify(Path(__file__).with_name("codec.py"),"451694c7bb08b037b585b116ed25cf584e969a4562c80457731890b9fcaf6904")
        # Keep the archived imports private to this benchmark instance.
        # Never replace the active runtime's writing module in sys.modules.
        import builtins
        spec=importlib.util.spec_from_file_location("writing_"+version.replace(".",""),folder/"writing.py")
        policy=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(policy)
        def old_import(name,*a,**kw):
            return policy if name=="writing" else builtins.__import__(name,*a,**kw)
        scope={"__name__":"polish_"+version.replace(".",""),"__file__":str(folder/"polish.py"),
               "__builtins__":{**vars(builtins),"__import__":old_import}}
        exec(compile((folder/"polish.py").read_bytes(),scope["__file__"],"exec"),scope)
        return scope["Editor"](folder)
    if version=="0.2":
        from validation import previous
        return previous(folder)
    source = verify(folder / "polish.py", "e3f86adc6e2e378206562c08213ca9df639cc491429880936f52e26f42c45541")
    verify(folder / "vocab.json", "00f9d40110a2c1f4730d4d883d2c13a084255618c8629e0b769f015306a0e0ec")
    verify(folder / "morai-polish.onnx", "f92c4c8c71322c4ca2fb2d3b0ff6f18642993ac0d41e81a5ad7fea77fb17f918")
    verify(Path(__file__).with_name("codec.py"), "451694c7bb08b037b585b116ed25cf584e969a4562c80457731890b9fcaf6904")
    spec = importlib.util.spec_from_file_location("polish_v01", source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.Editor(folder)


def main(args):
    data = json.load(sys.stdin.buffer)
    drafts = data.pop("drafts")
    info = {}
    if "audio" in data:
        raw = np.frombuffer(base64.b64decode(data.pop("audio")), dtype="<i2").astype(np.float32)
        try:
            raw /= 32768
            backend, reruns = transcribe(raw, data["ranges"], args)
            drafts.update(reruns)
            info["asrBackend"] = backend
        finally:
            raw.fill(0)
    if not all(x.strip() for x in drafts.values()):
        raise ValueError("Missing transcript")
    results = {"asr": {key: {"text": value} for key, value in drafts.items()}}
    if args.baseline:
        old = baseline(args.baseline)
        edition=json.loads((args.baseline/"vocab.json").read_text("utf8")).get("version","0.1")
        results[edition] = benchmark(old.polish, drafts, args.repeat)
        del old
    start = time.perf_counter()
    editor = Editor(args.model)
    graphs=["morai-polish.onnx"]
    if getattr(editor,"anchor",None) is not None:
        graphs.append("morai-anchor.onnx")
    info["MORAI"] = dict(loadMs=round((time.perf_counter()-start)*1000, 2),
                         bytes=sum((args.model/name).stat().st_size for name in graphs), threads=4)
    results["raw"] = benchmark(lambda x: editor.polish(x, guarded=False), drafts, args.repeat)
    results["MORAI"] = benchmark(editor.polish, drafts, args.repeat)
    for name in args.versions:
        results[name], info[name] = sayit(args, name, drafts)
    print(json.dumps(dict(info=info, results=results)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ("model", "bin", "sayit"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--repeat", type=int, choices=range(1, 11), default=3)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--versions", nargs="*", choices=PACKS, default=list(PACKS))
    main(parser.parse_args())
