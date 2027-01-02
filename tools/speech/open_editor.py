"""Single-user, loopback-only text editing with a temporary llama.cpp process."""
import json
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
    # The OLMo 3 template expects a tools object even during llama.cpp
    # parser initialization. Explicit system/user input uses plain ChatML.
    if model.name.startswith("Olmo-3-"):
        args.extend(["--no-jinja", "--chat-template", "chatml"])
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
            request = dict(model=alias, temperature=0, seed=42, max_tokens=1900,
                           messages=[dict(role="system", content=prompt),
                                     dict(role="user", content=draft)])
            start = time.perf_counter()
            post = Request(root + "/v1/chat/completions", json.dumps(request).encode(), headers)
            with http.open(post, timeout=120) as reply:
                choice = json.load(reply)["choices"][0]
            yield dict(output=choice["message"].get("content") or "",
                       stop=choice["finish_reason"], seconds=time.perf_counter() - start)
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


if __name__ == "__main__":
    data = json.load(sys.stdin.buffer)
    for result in edit(sys.argv[1], Path(sys.argv[2]), data["prompt"], data["drafts"]):
        print("MORAI_RESULT=" + json.dumps(result), flush=True)

