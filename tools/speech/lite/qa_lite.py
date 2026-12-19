"""Local QA. Only generated tones go through enrollment; no user files are read."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

import consent
from download import verify
from train import data


class Inputs(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.directory = self.base / 'private'
        self.wav = self.base / 'tone.wav'
        self.text = self.base / 'label.txt'
        self.text.write_text("用例六", encoding="utf8")
        sf.write(self.wav, np.sin(np.arange(32000) * .1) * .2, 16000, subtype="PCM_16")
        self.enroll = ["--enroll", str(self.wav), "--transcript", str(self.text)]

    def command(self, *args):
        with patch.object(sys, "argv", ["consent", str(self.directory), *args]):
            consent.main()

    def test_enroll_and_withdraw(self):
        with self.assertRaises(SystemExit):
            self.command(*self.enroll)
        self.assertFalse(self.directory.exists())
        self.command(*self.enroll, "--consent-for-training")
        [(x, target)] = list(consent.authorized(self.directory))
        self.assertEqual((len(x), target), (32000, "用例六"))
        digest = hashlib.sha256(self.wav.read_bytes()).hexdigest()
        (self.directory/(digest+".wav")).write_bytes(b'corrupt')
        with self.assertRaises(ValueError):
            list(consent.authorized(self.directory))
        self.command("--withdraw",digest)
        self.assertFalse(list(self.directory.iterdir()))

    def test_no_foreign_paths_or_implicit_numeric_labels(self):
        with self.assertRaises(SystemExit):
            self.command("--withdraw", "../tone")
        self.assertTrue(self.wav.exists())
        self.text.write_text("10", encoding="utf8")
        with self.assertRaises(SystemExit):
            self.command(*self.enroll,"--consent-for-training")

    def test_digest_and_split_integrity(self):
        spec = dict(hash=hashlib.sha256(self.wav.read_bytes()).hexdigest(),size=self.wav.stat().st_size)
        self.assertTrue(verify(self.wav, spec))
        spec["hash"] = "0"*64
        self.assertFalse(verify(self.wav, spec))
        cache = self.base / "features"
        cache.mkdir()
        np.savez(cache / "sample.npz", enc=np.zeros(1),dec=np.zeros(1),ids=np.zeros(1))
        row = dict(label="hash", input="a", split="train", file="sample.npz")
        for other in [dict(label="hash",input="b"),dict(label="new",input="a")]:
            (cache / "manifest.jsonl").write_text(json.dumps(row)+"\n"+json.dumps(
                dict(row, **other, split="test")),encoding="utf8")
            with self.assertRaisesRegex(ValueError,"Overlapping"):
                data(self.base)


if __name__ == "__main__":
    unittest.main()
