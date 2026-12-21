"""Offline feasibility test for public GGUFs, independent of the SayIt app.

The loopback client is adapted from tools/speech/open_editor.py. Use the
same completion framing as compare.py. Only authored test inputs are sent.
This experiment is not imported by the dictation app.
"""
import json
import statistics
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("Unexpected redirect from local editor")


def edit(server, model, prompt, drafts):
    key = secrets.token_hex(32)
    alias = secrets.token_hex(12)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    root = "http://127.0.0.1:" + str(port)
    http = build_opener(ProxyHandler({}), NoRedirect())
    headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
    args = [server, "-m", str(model), "--alias", alias, "--host", "127.0.0.1",
            "--port", str(port), "--no-webui", "--no-slots", "-ngl", "99",
            "-c", "6144", "-np", "1"]
    proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, env={**os.environ, "LLAMA_API_KEY": key},
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        deadline = time.monotonic() + 90
        while True:
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError("Local llama-server failed to start")
            try:
                with http.open(Request(root + "/v1/models", headers=headers), timeout=2) as reply:
                    models = json.load(reply)["data"]
                    if any(row["id"] == alias for row in models):
                        break
            except (URLError, TimeoutError):
                pass
            time.sleep(.25)
        try:
            with http.open(root + "/v1/models", timeout=2):
                raise RuntimeError("Local editor has no authentication")
        except HTTPError as e:
            if e.code != 401:
                raise
        for draft in drafts:
            if proc.poll() is not None:
                raise RuntimeError("Local editor stopped")
            request = dict(model=alias, temperature=0, seed=42, max_tokens=180,
                           prompt=prompt+draft, stop=['</dictate>','<|im_end|>'])
            start = time.perf_counter()
            post = Request(root + "/v1/completions", json.dumps(request).encode(), headers)
            with http.open(post, timeout=120) as reply:
                choice = json.load(reply)["choices"][0]
            yield dict(output=choice.get("text") or "",
                       stop=choice["finish_reason"], seconds=time.perf_counter() - start)
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


head=("<|im_start|>system\n你是听写整理引擎：把语音识别的口述原文整理成用户真正想输出的文本，"
      "只输出整理结果。<|im_end|>\n<|im_start|>user\n<scene>assistant</scene>\n"
      "<target_lang>中文</target_lang>\n<text>")
tail="</text><|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n<dictate>"
printed = ['说把四B','跟说把四B进行横向对比。','用说把四B做个测试。','周四B组来检查。','我说把四本书送回去。','三十二GB内存和四K显示器。','一点七B和十四B。','说吧，四壁。']


def eligible(row, item, rules):
    """No access to category, reference, patterns or the other model's result."""
    x = row['input']
    if item['revision'] != x or row.get('context'):
        return False
    if rules.BLOCK.search(x) or rules.STAKE.search(x) or rules.LITERAL.search(x):
        return False
    if any(item['rev'].get(k) for k in (*rules.RISK, 'keepFinalScope')):
        return False
    return bool(rules.META.search(x) or any(rules.CUE.fullmatch(p) for p in rules.SEP.split(x)))


def run(work, root, folder, server, name, suite, tag):
    if name not in ('1.7B','4B','9B') or suite not in ('new','legacy'):
        raise ValueError('Expected 1.7B/4B/9B and new/legacy')
    sys.path[:0]=[str(Path(__file__).resolve().parent), str(root), str(root/'model')]
    from field19 import load, save, fingerprint, digest
    from textbench import tests
    from score20 import textual
    from compare import PACKS
    import turn20, safety20
    suffix, expected = PACKS[name]
    model = folder / ('SayIt-Polish-v2.2-' + suffix + '.gguf')
    if digest(model) != expected:
        raise ValueError('Unexpected model')
    rows = tests(suite)
    saved = load(work/'text'/(tag+'-'+suite+'.json'))
    items = saved['items']
    assert saved['inputs'] == fingerprint(rows) and saved['outputs'] == fingerprint(items)
    sent = [i for i,(row, item) in enumerate(zip(rows,items,strict=True)) if eligible(row,item,turn20)]
    indices = list(range(len(rows))) if suite == 'new' else sent
    setup = ['帮我查一下明天的车票。'] + (printed if suite == 'new' else [])
    prompts = [*setup, *(rows[i]['input'] for i in indices)]
    stream = edit(str(server), model, head, [x+tail for x in prompts])
    outputs, durations = {}, []
    try:
        for pos,v in enumerate(stream):
            if pos < len(setup):
                continue
            text = v['output'].strip()
            if not text or v['stop'] != 'stop':
                raise RuntimeError('Empty or incomplete reply')
            outputs[indices[pos-len(setup)]] = dict(text=text,revision=text)
            durations.append(v['seconds']*1000)
    finally:
        stream.close()
    assert len(outputs) == len(indices)
    merged = [dict(text=v['text'], revision=v['revision']) for v in items]
    for i in sent:
        merged[i]['revision'] = safety20.preview(rows[i]['input'],(outputs[i]['revision'],{}))[0]
    summary = dict(n=len(rows), proposed=len(sent), model=model.name, sha256=expected,
                   server=digest(server), inputs=saved['inputs'], baseline=textual(rows,items),
                   preview=textual(rows,merged), medianMs=round(statistics.median(durations)),
                   p95Ms=round(statistics.quantiles(durations,n=100)[94]))
    if suite == 'new':
        summary['solo'] = textual(rows,list(outputs.values()))
    save(work/('open-'+suite+'-'+name+'.json'),summary)
    print(json.dumps(summary,ensure_ascii=False),flush=True)


if __name__=='__main__':
    run(*map(Path,sys.argv[1:5]), *sys.argv[5:])
