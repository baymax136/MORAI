"""Freeze the streaming encoder and predictor, cache their outputs for CUDA training."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import time

import kaldi_native_fbank as knf
import numpy as np
import onnxruntime as ort

from download import verify
from examples import batches


def session(path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    options.log_severity_level = 3
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


class Features:
    def __init__(self, model):
        self.vocab = {t: int(n) for t, n in (s.split() for s in
                      (model / "tokens.txt").read_text("utf8").splitlines()) if int(n) < 5537}
        self.encoder = session(model / "encoder.onnx")
        self.decoder = session(model / "decoder.onnx")
        self.opts = knf.FbankOptions()
        self.opts.frame_opts.dither = 0
        self.opts.frame_opts.snip_edges = False
        self.opts.mel_opts.num_bins = 80
        self.opts.mel_opts.high_freq = -400
        self.zeros = {p.name: np.zeros([d if isinstance(d, int) else 1 for d in p.shape],
                                     dtype="int64" if "int64" in p.type else "float32")
                      for p in self.encoder.get_inputs()[1:]}
        assert [o.name for o in self.encoder.get_outputs()[1:]] == ["new_" + k for k in self.zeros]

    def compute(self, task):
        path, (audio, text, info) = task
        bank = knf.OnlineFbank(self.opts)
        bank.accept_waveform(16000, np.pad(audio, (0, 8000)).tolist())
        bank.input_finished()
        frames = np.stack([bank.get_frame(i) for i in range(bank.num_frames_ready)])
        states, chunks = self.zeros, []
        for i in range(0, len(frames)-44, 32):
            enc, *next_states = self.encoder.run(None, dict(x=frames[None, i:i+45], **states))
            states = dict(zip(self.zeros, next_states))
            chunks.append(enc[0])
        ids = np.array([self.vocab[t] for t in text], dtype=np.int32) if isinstance(text, str) else np.asarray(text, dtype=np.int32)
        history = np.concatenate([[-1, 0], ids]).astype("int64")
        dec = self.decoder.run(None, {"y": np.stack([history[:-1], history[1:]], 1)})[0]
        np.savez(path, enc=np.concatenate(chunks).astype("float16"), dec=dec.astype("float16"), ids=ids)
        return {**info, "file": path.name, "length": len(ids)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("--private", type=Path)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--train", type=int, default=640)
    parser.add_argument("--synthetic", type=int, default=960)
    parser.add_argument("--holdout", type=int, default=40)
    args = parser.parse_args()
    if min(args.train, args.holdout, args.workers) <= 0 or args.synthetic < 0:
        parser.error("Invalid sizes")
    work = args.work
    specs = json.loads(Path(__file__).with_name("sources.json").read_text("utf8"))
    for kind, group in specs.items():
        for file, spec in group["files"].items():
            if not verify(work / kind / file, spec):
                raise ValueError(f"Missing or invalid {file}. Run download.py.")
    test = Features(work / "base")
    cache = work / "features"
    cache.mkdir(exist_ok=False)
    start = time.monotonic()
    stream = batches(work, test.vocab, args.train, args.synthetic, args.holdout, args.private)
    tasks = ((cache / f"{i:05}.npz", item) for i, item in enumerate(stream))
    with ThreadPoolExecutor(args.workers) as pool, (cache / "input.part").open("w") as dst:
        for i, meta in enumerate(pool.map(test.compute, tasks)):
            print(json.dumps(meta), file=dst)
            if i % 100 == 0:
                print(meta["split"], i, round(time.monotonic() - start, 1), flush=True)
    (cache / "input.part").replace(cache / "manifest.jsonl")


if __name__ == "__main__":
    main()
