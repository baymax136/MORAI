"""Explicitly enroll (or withdraw) labeled short clips. No link to app storage."""
import argparse
import json
from pathlib import Path
import re
import io
import time

import soundfile as sf
from examples import cleaned, sha


def read_clip(raw):
    stream = io.BytesIO(raw)
    header = sf.info(stream)
    if (header.format, header.subtype, header.channels, header.samplerate) != ("WAV", "PCM_16", 1, 16000):
        raise ValueError("Expected mono PCM16 WAV, 16 kHz")
    if not 16000 <= header.frames <= 176000:
        raise ValueError("Clip must be between 1 and 11 seconds")
    stream.seek(0)
    return sf.read(stream, dtype="float32")[0]


def authorized(directory):
    for path in sorted(directory.glob("*.json")):
        item = json.loads(path.read_text("utf8"))
        raw = path.with_suffix(".wav").read_bytes()
        if item.get("purpose") != "asr-training" or sha(raw) != path.stem:
            raise ValueError("Consent or audio hash mismatch")
        yield read_clip(raw), item["target"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("--enroll", type=Path)
    parser.add_argument("--transcript", type=Path)
    parser.add_argument("--consent-for-training", action="store_true")
    parser.add_argument("--withdraw")
    args = parser.parse_args()
    root = args.directory
    if args.withdraw:
        if not re.fullmatch("[a-f0-9]{64}", args.withdraw) or args.enroll:
            parser.error("Invalid withdrawal")
        for ext in [".json", ".wav"]:
            (root / (args.withdraw + ext)).unlink(missing_ok=True)
    elif args.enroll:
        if not args.transcript or not args.consent_for_training:
            parser.error("Training needs both a human transcript and explicit permission")
        if args.enroll.stat().st_size > 500000 or args.transcript.stat().st_size > 4096:
            parser.error("Input too large")
        raw = args.enroll.read_bytes()
        target = args.transcript.read_text("utf8").strip()
        if re.search(r"\d", target) or not 1 <= len(cleaned(target)) <= 38:
            parser.error("Use 1-38 spoken characters and write numbers as pronounced")
        read_clip(raw)
        key = sha(raw)
        root.mkdir(parents=True, exist_ok=True)
        with (root / (key + ".wav")).open("xb") as out:
            out.write(raw)
        with (root / (key + ".json")).open("x", encoding="utf8") as out:
            json.dump(dict(purpose="asr-training", target=cleaned(target), time=int(time.time())), out)
        print(key)
    else:
        for path in root.glob("*.json"):
            print(path.stem)


if __name__ == "__main__":
    main()
