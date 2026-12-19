"""Local inference helper. stdin carries a JSON header followed by mono PCM16.
Only model files in the supplied directory are used. Never load remote code.
"""
import gc
import json
from pathlib import Path
import sys
from time import perf_counter

import numpy as np


def model_file(directory, suffix):
    lock = json.loads(Path(__file__).with_name("open-models.json").read_text("utf8"))
    matches = [Path(file).name for file in lock[directory.name]["files"]
               if Path(file).name.startswith(suffix) or file.endswith(suffix)]
    if len(matches) != 1:
        raise ValueError("Ambiguous model file")
    return directory / matches[0]


def zipformer(directory, beam):
    import sherpa_onnx as so

    streaming = directory.name == "stream"
    factory = so.OnlineRecognizer if streaming else so.OfflineRecognizer
    files = {key: str(model_file(directory, key + "-"))
             for key in ("encoder", "decoder", "joiner")}
    recognizer = factory.from_transducer(
        **files, tokens=str(directory / "tokens.txt"), num_threads=3,
        decoding_method="modified_beam_search" if beam else "greedy_search")

    def decode(samples):
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, samples)
        if streaming:
            stream.accept_waveform(16000, np.zeros(12800, np.float32))
            stream.input_finished()
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
            return recognizer.get_result(stream)
        recognizer.decode_stream(stream)
        return stream.result.text
    return decode


def owsm(directory, language):
    # ESPnet's S2T model components only. This avoids the full training and
    # dataset stack on Windows. Keep feature extraction and CMVN in FP32.
    import sentencepiece as spm
    import torch
    import yaml
    torch.set_num_threads(4)
    from espnet2.asr.ctc import CTC
    from espnet2.asr.frontend.default import DefaultFrontend
    from espnet2.layers.global_mvn import GlobalMVN

    config = yaml.safe_load((directory / "config.yaml").read_text("utf8"))
    tokens = config["token_list"]
    tokenizer = spm.SentencePieceProcessor(model_file=str(directory / "bpe.model"))
    frontend = DefaultFrontend(**config["frontend_conf"])
    common = dict(vocab_size=len(tokens), token_list=tokens, frontend=frontend,
                  specaug=None, normalize=GlobalMVN(stats_file=str(directory / "feats_stats.npz")),
                  report_cer=False, report_wer=False, **config["model_conf"])
    encoder_args = dict(config["encoder_conf"], input_size=frontend.output_size(), use_flash_attn=False)
    width = encoder_args["output_size"]
    common["ctc"] = CTC(odim=len(tokens), encoder_output_size=width, **config["ctc_conf"])
    ctc = directory.name == "ctc"
    if ctc:
        from espnet2.asr.encoder.e_branchformer_ctc_encoder import EBranchformerCTCEncoder
        from espnet2.asr.encoder.transformer_encoder import TransformerEncoder
        from espnet2.s2t.espnet_ctc_model import ESPnetS2TCTCModel

        kw = dict(config["promptencoder_conf"], use_flash_attn=False)
        prompt = TransformerEncoder(input_size=kw["output_size"], input_layer=None, **kw)
        model = ESPnetS2TCTCModel(encoder=EBranchformerCTCEncoder(**encoder_args),
                                 prompt_encoder=prompt, **common)
    else:
        from espnet2.asr.encoder.e_branchformer_encoder import EBranchformerEncoder
        from espnet2.asr.decoder.transformer_decoder import TransformerDecoder
        from espnet2.s2t.espnet_model import ESPnetS2TModel

        encoder_args["gradient_checkpoint_layers"] = []
        kw = dict(config["decoder_conf"], use_flash_attn=False)
        decoder = TransformerDecoder(len(tokens), encoder_output_size=width, **kw)
        model = ESPnetS2TModel(encoder=EBranchformerEncoder(**encoder_args),
                              preencoder=None, postencoder=None, decoder=decoder, **common)

    state = torch.load(model_file(directory, ".pth"), map_location="cpu", weights_only=True)
    model.load_state_dict(state, strict=True)
    model.eval().cuda()
    del state
    task = [tokens.index("<" + language + ">"), tokens.index("<asr>")]

    @torch.inference_mode()
    def decode(samples):
        length = 30 * 16000
        audio = torch.from_numpy(np.pad(samples, (0, length - len(samples)))).cuda()[None]
        lengths = torch.tensor([length], device="cuda")
        with torch.autocast("cuda", dtype=torch.bfloat16):
            if ctc:
                encoded, _ = model.encode(
                    audio, lengths, torch.tensor([[model.na]], device="cuda"),
                    torch.tensor([1], device="cuda"), torch.tensor([task], device="cuda"),
                    torch.tensor([2], device="cuda"))
                if isinstance(encoded, tuple):
                    encoded = encoded[0]
                ids = torch.unique_consecutive(model.ctc.argmax(encoded)[0]).tolist()
            else:
                encoded, _ = model.encode(audio, lengths)
                if isinstance(encoded, tuple):
                    encoded = encoded[0]
                prefix = [model.sos, *task, tokens.index("<notimestamps>")]
                ids, cache = [], None
                mask = torch.ones((1, 384, 384), dtype=torch.bool, device="cuda").tril()
                for _ in range(300):
                    count = len(prefix) + len(ids)
                    logits, cache = decoder.forward_one_step(
                        torch.tensor([prefix + ids], device="cuda"), mask[:, :count, :count],
                        encoded, cache=cache)
                    token = int(logits[0].argmax())
                    if token == model.eos:
                        break
                    ids.append(token)
        pieces = [tokens[i] for i in ids if not (tokens[i].startswith("<") and tokens[i].endswith(">"))]
        return tokenizer.decode(pieces) if pieces else ""
    return decode


def main():
    header = json.loads(sys.stdin.buffer.readline())
    root = Path(sys.argv[1])
    pcm = np.frombuffer(sys.stdin.buffer.read(), dtype="<i2").astype(np.float32) / 32768.
    for model in header["models"]:
        name, mode = model.split("-")
        if name not in {"ow", "ctc", "large", "small", "stream"}:
            raise ValueError("Unsupported ASR model")
        start = perf_counter()
        if name in {"ow", "ctc"}:
            decode = owsm(root / name, mode)
        else:
            decode = zipformer(root / name, mode == "modified")
        init = perf_counter() - start
        for group, ranges in header["groups"].items():
            segments, times = [], []
            for left, right in ranges:
                first, last = int(left * 16), int(right * 16)
                if not (0 <= first < last <= len(pcm) and last - first <= 480000):
                    raise ValueError("Invalid segment")
                tick = perf_counter()
                segments.append(decode(pcm[first:last]))
                times.append(perf_counter() - tick)
            record = dict(model=model, type=group, init=init, seconds=sum(times),
                          times=times, segments=segments)
            print("MORAI_RESULT=" + json.dumps(record), flush=True)
        del decode
        gc.collect()
        if name in {'ctc', 'ow'}:
            import torch
            torch.cuda.empty_cache()


if __name__ == "__main__":
    main()

