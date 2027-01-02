"""Mandarin open speech data. Never reads app storage, replay text or user profile."""
import ctypes as c
import hashlib
import io
import json
import os
from pathlib import Path
import random
import re
import tarfile
import unicodedata

import espeakng_loader as es
import numpy as np
from scipy.signal import resample_poly
import soundfile as sf

DIGITS = "零一二三四五六七八九"
TERMS = "Python Docker Linux Windows Redis JavaScript Java TypeScript GitHub SQLite SQL PostgreSQL CPU GPU HTML CSS HTTP HTTPS API Android Chrome USB DNS TCP IP JSON MacOS Node WebSocket WebSQL Kotlin Git Vue React MySQL Bash Rust".split()


def cleaned(text):
    return re.sub(r"[^一-龥A-Z]", "", unicodedata.normalize("NFKC", text).upper())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def technical(rng):
    term = rng.choice(TERMS)
    n = rng.randint(1, 65535)
    digits = "".join(DIGITS[int(x)] for x in str(n))
    short = digits[-rng.randrange(1, 4):]
    version = "点".join([rng.choice(DIGITS[1:]), rng.choice(DIGITS), digits[-2:]])
    return rng.choice([
        f"{rng.choice(['请查看','同步','移除','确认','下载','配置','暂时不更新','先别重启'])}{term}{rng.choice(['的配置','工具','插件','文档','日志','环境','项目','客户端','版本',''])}",
        f"{rng.choice(['这个库兼容','系统需要','浏览器支持','网关采用','测试时会用到','正在安装','尝试运行'])}{term}",
        f"{term}{rng.choice(['启动失败','的版本号为','最新版本','升级到','切换到'])}{version}",
        f"{rng.choice(['内网','代理','服务端','测试服务器','本地','开发机','调试'])}端口{rng.choice(['是','改为','填','使用','等于'])}{digits}",
        f"{rng.choice(['连接','请求','读取','重试','刷新','响应'])}{rng.choice(['超时','间隔','等待时间','延迟'])}{short}{rng.choice(['毫秒','秒','分钟'])}",
        f"{rng.choice(['最大重试次数','失败次数','并发数','最多尝试','继续重连','允许重试'])}{short}次",
        f"{rng.choice(['缓存命中率为','占用率下降到','成功率上升到','丢包率'])}百分之{short}",
        f"{rng.choice(['请不要','关闭','打开','请先','修改','保留','现在别'])}{rng.choice(['自动发送','语音识别','录音','语音输入','后台播放','推送','备份','网络连接','日志记录','输入框','按钮','浏览器'])}{rng.choice(['功能','选项','的设置','状态',''])}",
    ])


class Synth:
    # Offline training utility only. Load eSpeak once on the producer thread.
    def __init__(self):
        self.lib = es.load_library()
        self.rate = self.lib.espeak_Initialize(2, 0, os.fsencode(es.get_data_path()), 0)
        if self.rate <= 0 or self.lib.espeak_SetVoiceByName(b"cmn"):
            raise RuntimeError("eSpeak Mandarin unavailable")
        cb = c.CFUNCTYPE(c.c_int, c.POINTER(c.c_short), c.c_int, c.c_void_p)
        self.callback = cb(self.collect)
        self.lib.espeak_SetSynthCallback(self.callback)
        self.lib.espeak_Synth.argtypes = [c.c_char_p, c.c_size_t, c.c_uint, c.c_int, c.c_uint,
                                          c.c_uint, c.c_void_p, c.c_void_p]

    def collect(self, wave, size, _):
        if wave and size:
            self.frames.append(np.ctypeslib.as_array(wave, shape=(size,)).copy())
        return 0

    def say(self, text, rng):
        self.frames = []
        self.lib.espeak_SetParameter(1, rng.randint(150, 225), 0)
        self.lib.espeak_SetParameter(3, rng.randint(35, 68), 0)
        buf = text.encode("utf8")
        if self.lib.espeak_Synth(buf, len(buf)+1, 0, 1, 0, 1, None, None) or not self.frames:
            raise ValueError("Synthesis failed")
        return resample_poly(np.concatenate(self.frames).astype("float32") / 32768, 16000, self.rate)


def public_audio(root, split, tokens, count, seen):
    archive = "train" if split == "train" else "dev"
    manifest = {}
    for row in (root / f"{archive}.tsv").read_text("utf8").splitlines():
        parts = row.split("\t")
        # Assign repeated versions of the same prompt to the same evaluation split.
        if archive == "dev" and (int(parts[0]) % 2 == 0) != (split == "dev"):
            continue
        text = cleaned(parts[3])
        if not 6 <= len(text) <= 38 or not set(text) <= tokens or re.search(r"\d", parts[3]):
            continue
        manifest[parts[1]] = text
    with tarfile.open(root / f"{archive}.tar.gz", "r|gz") as stream:
        for entry in stream:
            name = Path(entry.name).name
            text = manifest.get(name)
            if not entry.isfile() or not text or text in seen or entry.size > 1800000:
                continue
            x, rate = sf.read(io.BytesIO(stream.extractfile(entry).read()), dtype="float32")
            if rate != 16000 or x.ndim != 1 or not 20000 <= len(x) <= 176000:
                continue
            seen.add(text)
            yield x, text, "fleurs"
            count -= 1
            if not count:
                return
    raise ValueError(f"Too few usable {split} samples; missing {count}")


def batches(work, vocab, train, synthetic, holdout, private=None):
    seen = set()
    synth = Synth()
    hashes = set()
    for split, amount, fake, seed in [("test", holdout, holdout, 165), ("dev", holdout, holdout, 601),
                                      ("train", train, synthetic, 211)]:
        rng = random.Random(seed)
        group = list(public_audio(work / "data", split, set(vocab), amount, seen))
        while len(group) < amount + fake:
            phrase = technical(rng)
            text = cleaned(phrase)
            if text not in seen and set(text) <= set(vocab):
                seen.add(text)
                group.append((synth.say(phrase, rng), text, "synthetic"))
        if split == "train" and private:
            from consent import authorized
            for x, text in authorized(private):
                if text in seen or not set(text) <= set(vocab):
                    raise ValueError("Duplicate or unsupported local transcript")
                seen.add(text)
                group.append((x, text, "authorized"))
        for i, (audio, text, source) in enumerate(group):
            digest = sha(audio.tobytes())
            if digest in hashes:
                raise ValueError("Repeated recording")
            hashes.add(digest)
            aug = []
            if split == "train" and rng.random() < .32:
                speed = rng.choice([90, 108, 114, 120])
                audio = resample_poly(audio, 100, speed)
                aug.append(f"speed{speed}")
            if (split == "train" and rng.random() < .30) or (split != "train" and i % 4 == 1):
                # A quieter, unrelated talker from the same split.
                voice = group[(i + 1) % amount][0]
                level = rng.randint(12, 22)
                mix = np.resize(voice, len(audio))
                audio = audio + mix * (10 ** (-level/20) * audio.std() / max(mix.std(), 1e-6))
                aug.append(f"mix{level}")
            audio = (audio / max(1, np.abs(audio).max())).astype("float32")
            yield audio, text, dict(split=split, source=source, input=digest, label=sha(text.encode()),
                                    seconds=round(len(audio) / 16000, 3), augmentation=aug)
