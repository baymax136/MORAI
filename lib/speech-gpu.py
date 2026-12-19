"""Resident offline Qwen3-ASR worker. Stdout carries only framed replies."""
import base64
import json
import sys
from pathlib import Path


def reply(**values):
    print("MORAI " + json.dumps(values, ensure_ascii=True), flush=True)


def run():
    import numpy as np
    import torch
    from qwen_asr import Qwen3ASRModel

    root = Path(sys.argv[1])
    if not root.is_dir() or not torch.cuda.is_available():
        raise RuntimeError("CUDA or offline weights unavailable")
    model = Qwen3ASRModel.from_pretrained(
        str(root), dtype=torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16,
        device_map="cuda:0", max_inference_batch_size=1, max_new_tokens=512,
    )
    with torch.inference_mode():
        model.transcribe(audio=(np.zeros(8000, dtype=np.float32), 16000), language=None)
        reply(device=torch.cuda.get_device_name(0))
        for line in sys.stdin.buffer:
            try:
                task = json.loads(line)
                audio = np.frombuffer(base64.b64decode(task["pcm"], validate=True), dtype="<f4").copy()
                if not 0 < audio.size <= 24 * 16000:
                    raise ValueError("invalid audio")
                context = ", ".join(task.get("hotwords", [])[:24])
                result = model.transcribe(audio=(audio, 16000), context=context, language=None)
                reply(text=result[0].text.strip()[:6000])
            except torch.cuda.OutOfMemoryError:
                break
            except Exception:
                reply(error=True)


if __name__ == "__main__":
    run()
