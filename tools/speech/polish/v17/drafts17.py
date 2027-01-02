"""Run the pinned 1.7B ASR on exactly the PCM consumed by the 0.6B ASR."""
import argparse
from hashlib import sha256
from pathlib import Path

import numpy as np

from compare import ASR, TRANSCRIBE, transcribe
from controls15 import fingerprint, read
from corpus15 import save


def collect(work, previous, args, kind):
    folder = work / kind
    references = read(folder / 'manifest.json')
    small = read(folder / 'asr.json')
    chunks, ranges, digests, texts = [], {}, [], []
    pos = 0
    for i, (row, draft) in enumerate(zip(references, small, strict=True)):
        raw = (folder / (row['code'] + '.pcm')).read_bytes()
        digest = sha256(raw).hexdigest()
        if (draft['i'] != i or draft['code'] != row['code'] or
                digest != row['sha256'] or digest != draft['sha256']):
            raise ValueError(f'Mismatched recording {kind}/{i}')
        segment, = draft['segments']
        if segment['start'] != 0 or segment['end'] != len(raw) / 32:
            raise ValueError(f'Incomplete audio {kind}/{i}')
        digests.append(digest)
        texts.append(segment['text'])
        audio = np.frombuffer(raw, '<i2').astype(np.float32) / 32768.
        chunks.append(audio)
        ranges[str(i)] = [[pos, pos + len(audio)]]
        pos += len(audio)
    identity = dict(model=ASR[1], library=TRANSCRIBE, pcm=fingerprint(digests))
    path = work / (kind + '-asr.json')
    if path.exists() and not getattr(args, 'force', False):
        cached = read(path)
        if (cached.get('identity') == identity and cached['drafts']['small'] == texts
                and len(cached['drafts']['large']) == len(texts)
                and cached['fingerprint'] == fingerprint(cached['drafts'])
                and cached['audio'] == fingerprint(sorted(digests))):
            print(kind, 'verified cached ASR inputs', flush=True)
            return
    backend, large = transcribe(np.concatenate(chunks), ranges, args)
    drafts = dict(small=texts, large=[large[str(i)] for i in range(len(chunks))])
    artifact = dict(drafts=drafts, fingerprint=fingerprint(drafts), backend=backend, identity=identity,
                    audio=fingerprint(sorted(digests)))
    if kind.endswith(('15', '16')):
        prior = read(previous / ('blind.json' if kind == 'final16' else kind + '-small.json'))
        if prior['audio'] != artifact['audio']:
            raise ValueError(f'PCM differs from 1.6: {kind}')
        artifact['sameDrafts'] = artifact['fingerprint'] == prior['inputs']
    tmp = path.with_suffix('.pending')
    save(tmp, artifact)
    tmp.replace(path)
    print(kind, len(chunks), backend, artifact.get('sameDrafts'), artifact['fingerprint'], flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for name in ['work', 'previous', 'bin', 'sayit']:
        parser.add_argument(name, type=Path)
    parser.add_argument('--force', action='store_true', help='Bypass the local recognition cache')
    parser.add_argument('kinds', nargs='+')
    arguments = parser.parse_args()
    for name in arguments.kinds:
        collect(arguments.work, arguments.previous, arguments, name)
