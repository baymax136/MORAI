"""MORAI Voice 3.0 · one private, persistent local decoder per app.

No SDK-wide base URL, remote provider, proxy, redirects or tool calls. Inputs
stay on loopback. Inference and the benchmark share the same local transport.
"""
import hashlib
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import time

QWEN = ('voice-models/Qwen3.5-9B-Q5_K_M.gguf', 6577841376,
        'dc2a39aef291f91a9116ad214058da0d86eb648743a124bd8c333787c4b9c91c')
SAYIT = ('sayit/SayIt-Polish-v2.2-4B-Q4_K_M.gguf', 2708804096,
         '7aff8fb0e89ffd8bfa3797d868bc2cda3e840f839e298cfadb98ed8d1a47292b')
SERVER = 'open-speech/runtime/llama/llama-server.exe'


def checked_path(root, spec, full=False):
    name, size, digest = spec
    p = (root / name).resolve(strict=True)
    if not p.is_relative_to(root) or not p.is_file() or p.stat().st_size != size:
        raise ValueError('本地模型文件不完整')
    if full:
        with p.open('rb') as f:
            if hashlib.file_digest(f, 'sha256').hexdigest() != digest:
                raise ValueError('本地模型文件校验失败')
    return p


class Decoder:
    """Bounded and serialized by the caller. A failed request never becomes output."""
    def __init__(self, root, spec=QWEN, *, ctx=8192, server=SERVER, verify=False):
        self.root = Path(root).resolve(strict=True)
        self.model = checked_path(self.root, spec, verify)
        self.server = (self.root / server).resolve(strict=True)
        if not self.server.is_relative_to(self.root):
            raise ValueError('本地推理程序位置无效')
        self.ctx = ctx
        self.proc = None
        self.port = None
        self.key = secrets.token_hex(32)
        self.alias = secrets.token_hex(16)

    def _call(self, path, request=None, timeout=3, *, anonymous=False):
        if self.proc is None or self.proc.poll() is not None:
            raise RuntimeError('本地整理进程已退出')
        # http.client never follows redirects and ignores environment proxies.
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=timeout)
        try:
            headers = {'Content-Type': 'application/json', 'Connection': 'close'}
            if not anonymous:
                headers['Authorization'] = 'Bearer ' + self.key
            if request is None:
                c.request('GET', path, headers=headers)
            else:
                c.request('POST', path, json.dumps(request, ensure_ascii=False).encode('utf-8'), headers)
            response = c.getresponse()
            if anonymous:
                if response.status != 401:
                    raise RuntimeError('本地服务鉴权检查失败')
                return
            if response.status == 503:
                raise ConnectionError('模型加载中')
            if response.status != 200:
                raise RuntimeError('本地整理请求失败 (%s)' % response.status)
            data = response.read(1024 * 1024 + 1)
            if len(data) > 1024 * 1024:
                raise ValueError('模型响应过大')
            return json.loads(data)
        finally:
            c.close()

    def start(self):
        if self.proc:
            raise RuntimeError('整理器已启动')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.port = sock.getsockname()[1]
        command = [str(self.server), '-m', str(self.model), '--alias', self.alias,
                   '--host', '127.0.0.1', '--port', str(self.port),
                   '--no-webui', '--no-slots', '--log-disable', '--cache-ram', '0',
                   '-ngl', '99', '-np', '1', '-c', str(self.ctx),
                   '--reasoning', 'off', '--jinja', '-t', '4']
        env = {k:v for k,v in os.environ.items() if not k.upper().startswith('LLAMA_')}
        env.update(LLAMA_API_KEY=self.key, HF_HUB_OFFLINE='1')
        self.proc = subprocess.Popen(command, cwd=self.server.parent,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env=env, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        try:
            deadline = time.monotonic() + 80
            while True:
                try:
                    models = self._call('/v1/models', timeout=1.5)['data']
                    if self.alias not in [m['id'] for m in models]:
                        raise RuntimeError('模型标识不匹配')
                    self._call('/v1/models', anonymous=True)
                    return self
                except (OSError, http.client.HTTPException):
                    if time.monotonic() >= deadline:
                        raise TimeoutError('本地整理模型加载超时') from None
                    time.sleep(.12)
        except BaseException:
            self.close()
            raise

    def _infer(self, payload, chat, timeout):
        begin = time.perf_counter()
        endpoint = '/v1/chat/completions' if chat else '/v1/completions'
        resp = self._call(endpoint, dict(model=self.alias, seed=42, temperature=0,
                                         stream=False, **payload), timeout)
        choice = resp['choices'][0]
        if choice.get('finish_reason') != 'stop':
            raise ValueError('整理输出未完整结束')
        text = choice['message']['content'] if chat else choice['text']
        if not isinstance(text, str) or not text.strip():
            raise ValueError('整理输出为空')
        return text.strip(), dict(ms=round((time.perf_counter()-begin)*1000),
                                  tokens=resp.get('usage', {}).get('completion_tokens', 0))

    def chat(self, system, content, limit=600, timeout=15):
        data = dict(messages=[dict(role='system', content=system),
                              dict(role='user', content=content)],
                    max_tokens=limit, chat_template_kwargs=dict(enable_thinking=False))
        return self._infer(data, True, timeout)

    def completion(self, prompt, stop, limit=600, timeout=15):
        return self._infer(dict(prompt=prompt, stop=stop, max_tokens=limit), False, timeout)

    def close(self):
        p, self.proc = self.proc, None
        if p is not None and p.poll() is None:
            p.terminate()
            try:
                p.wait(4)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait(4)

    def __enter__(self):
        return self.start()

    def __exit__(self, *args):
        self.close()
