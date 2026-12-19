"""Download publicly released inputs only, using pinned revisions and digests."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import time

import requests


def verify(file, meta):
    size = meta["size"]
    if not file.exists() or file.stat().st_size != size:
        return False
    digest = hashlib.sha256() if len(meta["hash"]) == 64 else hashlib.sha1(f"blob {size}\0".encode())
    with file.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest() == meta["hash"]


def download(dest, meta, prefix, pool):
    if verify(dest, meta):
        return
    part = dest.with_suffix(dest.suffix + ".part")
    total = meta["size"]
    with part.open("wb") as output:
        output.truncate(total)

    def block(start):
        stop = min(start + stride, total)
        for attempt in range(7):
            try:
                suffix = "" if not attempt else f"?download=true&r={time.time_ns()}"
                headers = {} if stop - start == total else {"Range": f"bytes={start}-{stop-1}"}
                with requests.get(prefix + meta["path"] + suffix, headers=headers,
                                  timeout=(12, 45), stream=True) as reply:
                    reply.raise_for_status()
                    if headers and reply.headers.get("Content-Range") != f"bytes {start}-{stop-1}/{total}":
                        raise ValueError("Unexpected range")
                    with part.open("r+b") as output:
                        output.seek(start)
                        for data in reply.iter_content(262144):
                            if start + len(data) > stop:
                                raise ValueError("Unexpected length")
                            output.write(data)
                            start += len(data)
                if start == stop:
                    return
            except (requests.RequestException, ValueError):
                if start == stop:
                    return
                if attempt == 6:
                    raise
                time.sleep(attempt + 1)
        raise RuntimeError("Incomplete transfer")

    stride = 24 * 1024 * 1024
    list(pool.map(block, range(0, total, stride)))
    if not verify(part, meta):
        raise ValueError("Hash mismatch: " + dest.name)
    part.replace(dest)
    print("verified", dest.name, total, flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("--base-only", action="store_true")
    args = parser.parse_args()
    inputs = json.loads(Path(__file__).with_name("sources.json").read_text("utf8"))
    with ThreadPoolExecutor(9) as pool:
        for kind, info in inputs.items():
            if args.base_only and kind != "base":
                continue
            target = args.work / kind
            target.mkdir(parents=True, exist_ok=True)
            url = f"https://huggingface.co/{info['repo']}/resolve/{info['revision']}/"
            for key, meta in sorted(info["files"].items(), key=lambda pair: pair[1]["size"]):
                download(target / key, meta, url, pool)


if __name__ == "__main__":
    main()
