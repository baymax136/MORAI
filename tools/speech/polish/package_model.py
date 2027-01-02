"""Assemble just the model, CPU client, attribution and reproducible training recipe."""
import argparse
import hashlib
import json
from pathlib import Path
from shutil import copyfile
from zipfile import ZipFile, ZIP_DEFLATED

HERE = Path(__file__).resolve().parent


def package(model, target):
    model = model.resolve()
    stats = json.loads((model / "training.json").read_text("utf8"))
    files = {name: model / name for name in ("morai-polish.onnx", "vocab.json", "training.json", "quantization.json")}
    if files["morai-polish.onnx"].stat().st_size != json.loads(files["quantization.json"].read_text("utf8"))["bytes"]:
        raise RuntimeError("Size mismatch")
    allowed = {"network.py", "train.py", "corpus.py", "codec.py", "focus.py", "balance.py",
               "refit.py", "practice.py", "contextual.py", "fluency.py", "fuse.py"}
    if stats.get("release") in ("0.4","0.5","0.6"):
        allowed.update(("selfrepair.py","retune.py"))
    if stats.get("release") in ("0.5","0.6"):
        allowed.update(("restarts.py","fit5.py"))
        if stats.get("stage")=="speech":
            allowed.update(("recordings.py","heard.py"))
    if stats.get("release")=="0.6":
        allowed.update(("clause6.py","interrupt6.py","adapt6.py"))
        spec=json.loads((model/"vocab.json").read_text("utf8"))
        if spec.get("anchor"):
            path=model/"morai-anchor.onnx"
            if hashlib.sha256(path.read_bytes()).hexdigest()!=spec["anchor"]:
                raise ValueError("Anchor model mismatch")
            files[path.name]=path
    if stats.get("release") in ("0.3","0.4","0.5","0.6") and set(stats["recipe"]) != allowed:
        raise RuntimeError("Incomplete training recipe")
    for name, digest in stats["recipe"].items():
        if Path(name).name != name or name not in allowed:
            raise RuntimeError("Unexpected source path")
        data = (HERE / name).read_bytes().replace(b"\r\n", b"\n")
        if hashlib.sha256(data).hexdigest() != digest:
            raise RuntimeError(f"Training source changed: {name}")
    runtime=("polish.py", "writing.py", "codec.py", "NOTICE.txt", "README.md", "qa.py",
             "utterance.py","quantities.py")
    if stats.get("release")=="0.6":
        runtime+=("clause_policy.py",)
        files["recipe/polish/decode-field.mjs"]=HERE/"decode-field.mjs"
        files["recipe/polish/combine6.py"]=HERE/"combine6.py"
    for name in (*runtime,"local.py", "Preview.cs"):
        files[name] = HERE / name
    files["LICENSE-Apache-2.0.txt"] = HERE.parent / "lite/license.txt"
    files["LICENSE-MIT.txt"] = HERE.parents[2] / "LEGACY-MIT.txt"
    for name in (*sorted(allowed), "export.py", "requirements.txt"):
        files["recipe/polish/" + name] = HERE / name
    if stats.get("release")=="0.5":
        if stats.get("mixtureCode") and hashlib.sha256((HERE/"mix5.py").read_bytes().replace(b"\r\n",b"\n")).hexdigest()!=stats["mixtureCode"]:
            raise RuntimeError("Changed mixing recipe")
        if stats.get("calibration") and hashlib.sha256((HERE/"calibrate5.py").read_bytes().replace(b"\r\n",b"\n")).hexdigest()!=stats["calibration"]["code"]:
            raise RuntimeError("Changed calibration recipe")
        for name in ("mix5.py","decode-field.mjs","calibrate5.py"):
            files["recipe/polish/"+name]=HERE/name
    for name in ("download.py", "sources.json"):
        files["recipe/lite/" + name] = HERE.parent / "lite" / name
    for name in (*runtime,"LICENSE-MIT.txt", "LICENSE-Apache-2.0.txt"):
        dest = model / name
        if not dest.is_file() or dest.read_bytes() != files[name].read_bytes():
            copyfile(files[name], dest)
    hashes = []
    with ZipFile(target, "w", ZIP_DEFLATED, compresslevel=6) as archive:
        for name, source in sorted(files.items()):
            raw = source.read_bytes()
            hashes.append(hashlib.sha256(raw).hexdigest()+"  "+name)
            archive.writestr(name, raw)
        archive.writestr("SHA256SUMS.txt", "\n".join(hashes)+"\n")
    with ZipFile(target, "r") as archive:
        if archive.testzip() is not None:
            raise ValueError("Archive verification failed")
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    target.with_suffix(".sha256").write_text(digest+"  "+target.name+"\n", "utf8")
    print(target, target.stat().st_size, digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("model", type=Path)
    parser.add_argument("target", type=Path)
    package(**vars(parser.parse_args()))
