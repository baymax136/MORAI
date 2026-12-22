"""Replay a synthetic short-code suite against the current local Voice code.

The input zip has a UTF-8 cases.json and 16 kHz, mono, little-endian PCM.
Only audio and an ordinal go to the worker. Keep expected text, speaking
rate and baseline results on the scoring side. Never extract archive paths.
"""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from statistics import median
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile


HERE = Path(__file__).resolve().parent
MAX_CASES = 2500
MAX_BYTES = 20 * 32000


def tokens(text):
    compact = re.sub(r'[\s.．]', '', text).upper()
    return ' '.join(s for s in re.findall(r'[A-Z0-9]+(?:-[A-Z0-9]+)*', compact)
                    if re.search('[A-Z]', s))


def read_cases(archive):
    """Check the complete set before starting ASR or allowing online lookups."""
    files = archive.infolist()
    names = {f.filename for f in files}
    if (len(files) != len(names) or 'cases.json' not in names
            or len(files) > MAX_CASES + 1 or archive.getinfo('cases.json').file_size > 1024**2):
        raise ValueError('回放包目录异常')
    rows = json.loads(archive.read('cases.json'))
    if not isinstance(rows, list) or not rows or len(rows) + 1 != len(files):
        raise ValueError('回放包数量不匹配')
    digests = set()
    for row in rows:
        if (not isinstance(row, dict)
                or not all(isinstance(row.get(k), str) for k in ('id', 'group', 'expect'))
                or not re.fullmatch('[A-Y][0-9]{3}', row['id'])
                or not re.fullmatch('[a-z][a-z0-9-]{0,23}', row['group'])
                or not 1 <= len(row['expect']) <= 60
                or any(not t or tokens(t) != t for t in row['expect'].split(' '))
                or type(row.get('reference')) is not bool):
            raise ValueError('回放标签不合法')
        name = row['id'] + '.pcm'
        if name not in names or not 9600 <= archive.getinfo(name).file_size <= MAX_BYTES:
            raise ValueError('回放音频缺失或长度异常')
        names.remove(name)
        data = archive.read(name)
        digest = sha256(data).hexdigest()
        if len(data) % 2 or digest != row.get('sha') or digest in digests:
            raise ValueError('回放音频重复或摘要不符')
        digests.add(digest)
    return rows


def replay(archive, cases, root, online, temp):
    """Use the production file path. The only temporary file is one WAV."""
    import wave
    sys.path.insert(0, str(HERE.parent))
    from voice import Voice
    events = []
    engine = Voice(root, events.append)
    try:
        engine.start()
        if not all(events[-1].get(key) for key in ('asr', 'vad', 'llm')):
            raise RuntimeError('本机需要已安装的识别、端点检测和整理模型')
        path = temp / 'clip.wav'
        for i, case in enumerate(cases, 1):
            with wave.open(str(path), 'wb') as fp:
                fp.setparams((1, 2, 16000, 0, 'NONE', ''))
                fp.writeframes(archive.read(case['id'] + '.pcm'))
            events.clear()
            engine.handle(dict(id=i, op='wav', path=str(path), mode='edit',
                               auto=False, onlineTerms=online))
            if not events or events[-1].get('event') != 'done':
                raise RuntimeError('未完成本次回放 ' + case['id'])
            result = events[-1]
            yield case, tokens(result['text']), result['totalMs']
    finally:
        engine.close()


def score(results):
    groups = defaultdict(list)
    for case, actual, ms in results:
        for group in ('*', case['group']):
            groups[group].append((case['id'], actual == case['expect'], case['reference'], ms))
    summary = {}
    for group, rows in groups.items():
        times = sorted(ms for _, _, _, ms in rows)
        summary[group] = dict(count=len(rows), correct=sum(ok for _, ok, _, _ in rows),
                              gained=[k for k, ok, ref, _ in rows if ok and not ref],
                              lost=[k for k, ok, ref, _ in rows if ref and not ok],
                              p50Ms=median(times), p95Ms=times[math.ceil(len(rows)*.95)-1])
    return summary


def main():
    parser = argparse.ArgumentParser(description='在本机复测合成型号语音，默认离线')
    parser.add_argument('suite', type=Path)
    parser.add_argument('--root', default=Path('D:/MORAI-Models'), type=Path)
    parser.add_argument('--check', action='store_true', help='仅校验音频，不启动模型')
    parser.add_argument('--online-terms', action='store_true',
                        help='对已核实来源的合成测试包启用公开词查询，不发送录音')
    args = parser.parse_args()
    with ZipFile(args.suite) as archive:
        cases = read_cases(archive)
        if args.check:
            print('已校验', len(cases), '段不同的合成语音')
            return
        with TemporaryDirectory(dir='D:/Temp', prefix='morai-voice-replay-') as folder:
            report = score(replay(archive, cases, args.root.resolve(strict=True),
                                  args.online_terms, Path(folder)))
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
