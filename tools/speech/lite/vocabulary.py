"""Expand the char transducer with atomic labels for code-switched software names."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import json
from pathlib import Path
import random
import shutil

import numpy as np
import onnx
from onnx import numpy_helper
import torch
from torch import nn

from examples import Synth, TERMS, sha
from prepare import Features, session
from train import data, greedy, quantize, save, step_loss

START = 5537
READINGS = {'WebSQL':['web S Q L','web sequel'], 'SQL':['S Q L','sequel'], 'GitHub':['git hub'],
            'WebSocket':['web socket'], 'JavaScript':['java script'], 'TypeScript':['type script'],
            'MySQL':['my S Q L','my sequel'], 'SQLite':['S Q L lite','sequel lite'],
            'PostgreSQL':['postgres','post gre S Q L'], 'MacOS':['mac O S'], 'Vue':['view']}


def extend(base, dest, vocab):
    dest.mkdir(exist_ok=True)
    shutil.copyfile(base / "encoder.onnx", dest / "encoder.onnx")
    names = (base / "tokens.txt").read_text("utf8").splitlines()[:START] + [
        f"{t} {i+START}" for i,t in enumerate(TERMS)]
    (dest / "tokens.txt").write_text("\n".join(names)+"\n", encoding="utf8")
    for role in ["decoder", "joiner"]:
        graph = onnx.load(str(base / f"{role}.onnx"))
        for p in graph.graph.initializer:
            if p.dims[0] != START:
                continue
            initial = numpy_helper.to_array(p)
            extra = [initial[[vocab[c] for c in term.upper()]].mean(axis=0) for term in TERMS]
            p.CopyFrom(numpy_helper.from_array(np.concatenate([initial, extra]), p.name))
        if role == "decoder":
            for field in graph.metadata_props:
                if field.key == "vocab_size":
                    field.value = str(len(names))
        else:
            graph.graph.output[0].type.tensor_type.shape.dim[1].dim_value = len(names)
        onnx.checker.check_model(graph)
        onnx.save(graph, str(dest / f"{role}.onnx"))


def clips(work, features, each):
    synth = Synth()
    rng = random.Random(15031)

    def speak(voice, phrase):
        if not phrase:
            return np.zeros(0, dtype=np.float32)
        if synth.lib.espeak_SetVoiceByName(voice.encode()):
            raise ValueError("Unavailable voice")
        x = synth.say(phrase, rng)
        nonempty = np.flatnonzero(abs(x) > .006)
        return x[max(0, nonempty[0]-480):nonempty[-1]+720]

    cache = work / "terms"
    cache.mkdir(exist_ok=True)
    for i, name in enumerate(TERMS):
        seen = set()
        for j in range(each+5):
            dev = j < 5
            before = rng.choice(['切换到','现在用','我会','升级','运行'] if dev else [
                '','用','采用','支持','基于','使用','通过','这个','可以用','先下载','更新','安装','再看','我的','这里是','我们用','打开','测试','请查看'])
            after = rng.choice(['工具','安装包','官网','启动','环境'] if dev else [
                '', '代码','编写','的','版本','客户端','应用','开发','命令','功能','平台','服务','协议','项目','文档','和','插件','配置'])
            label = before + name + after
            if label in seen:
                continue
            seen.add(label)
            spoken = rng.choice(READINGS.get(name, [' '.join(name) if name.isupper() else name]))
            voice = rng.choice(['en-us','en','en-gb-scotland','en-us+m3','en+f3','en-us+f2','en+croak'])
            level = rng.uniform(.65, 1.2)
            sound = speak(voice, spoken)
            if not dev and rng.random() < .5:
                from scipy.signal import resample_poly
                sound = resample_poly(sound, 100, rng.randint(82, 116))
            wave = np.concatenate([speak("cmn", before), sound*level, speak("cmn", after)])
            ids = [features.vocab[x] for x in before] + [START+i] + [features.vocab[x] for x in after]
            yield cache / f"{i:03}-{j:03}.npz", (wave, ids, dict(split="dev" if dev else "train",
                source="terms", input=sha(wave.tobytes()), label=sha(label.encode()), augmentation=[]))


class Predictor(nn.Module):
    """Learn histories only for the new labels. Old embedding rows stay frozen."""
    def __init__(self, directory):
        super().__init__()
        net = onnx.load(str(directory / "decoder.onnx"))
        weights = {w.name: torch.from_numpy(numpy_helper.to_array(w).copy()).cuda() for w in net.graph.initializer}
        table = weights['decoder.embedding.weight']
        self.frozen = table[:START]
        self.extra = nn.Parameter(table[START:].clone())
        self.conv = weights["decoder.conv.weight"]
        self.proj = weights["decoder_proj.weight"]
        self.bias = weights["decoder_proj.bias"]

    def contexts(self, rows):
        if not any(row[3]["source"] == "terms" for row in rows):
            return rows
        f = nn.functional
        labels = nn.utils.rnn.pad_sequence([r[2] for r in rows], batch_first=True).cuda()
        ids = f.pad(f.pad(labels, (1,0)), (1,0), value=-1)
        vectors = f.embedding(ids.clamp_min(0), torch.cat([self.frozen, self.extra]))
        vectors = vectors * (ids[..., None] >= 0)
        out = f.conv1d(vectors.transpose(1,2), self.conv, groups=128).transpose(1,2)
        state = f.linear(f.relu(out), self.proj, self.bias)
        return [(r[0], state[i,:len(r[1])], r[2], r[3]) for i,r in enumerate(rows)]

    def export(self, directory):
        path = directory / 'decoder.onnx'
        net = onnx.load(str(path))
        for p in net.graph.initializer:
            if p.name == 'decoder.embedding.weight':
                table = torch.cat([self.frozen, self.extra.detach()]).cpu().numpy()
                p.CopyFrom(numpy_helper.from_array(table, p.name))
        onnx.save(net, str(path))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("--examples", type=int, default=158)
    parser.add_argument("--epochs", type=int, default=7)
    args = parser.parse_args()
    work = args.work
    torch.manual_seed(451)
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.set_num_threads(1)
    samples = data(work)
    features = Features(work / "tuned")
    expanded = work / "expanded"
    extend(work / "tuned", expanded, features.vocab)
    features.decoder = session(expanded / "decoder.onnx")
    training, dev = [], []
    with ThreadPoolExecutor(6) as pool:
        for index, item in enumerate(pool.map(features.compute, clips(work, features, args.examples))):
            with np.load(work / "terms" / item["file"]) as z:
                dest = dev if item["split"] == "dev" else training
                dest.append((torch.from_numpy(z["enc"]).float(), torch.from_numpy(z["dec"]).float(),
                             torch.from_numpy(z["ids"]), item))
            if index % 500 == 0:
                print("terms", index)
    rng = random.Random(373)
    # Mix natural negatives into every epoch and do not modify any old output row.
    negative = [row for row in samples["train"] if row[3]["source"] == "fleurs"]
    model = nn.Linear(512, START+len(TERMS)).cuda()
    for p in onnx.load(str(expanded / "joiner.onnx")).graph.initializer:
        model.get_parameter(p.name.split(".")[-1]).data.copy_(torch.from_numpy(numpy_helper.to_array(p).copy()))
    predictor = Predictor(expanded)
    # Check equivalence of the differentiable predictor and its original ONNX graph.
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    for original, recomputed in zip(training[:8], predictor.contexts(training[:8])):
        torch.testing.assert_close(recomputed[1], original[1].cuda(), atol=5e-5, rtol=6e-4)
    torch.backends.cuda.matmul.allow_tf32 = True
    opt = torch.optim.AdamW([{'params':model.parameters(), 'lr':.004},
                            {'params':predictor.parameters(), 'lr':.018}], weight_decay=0)
    best = float('inf')
    natural = [row for row in samples["dev"] if row[3]["source"] == "fleurs"]
    baseline = greedy(work / "lite", natural)["all"]
    meta = dict(device=torch.cuda.get_device_name(), terms=TERMS, train=len(training), dev=len(dev),
                negatives=len(negative), parameters=1025*len(TERMS), natural=baseline, curves=[])
    print(meta)
    for epoch in range(args.epochs):
        rng.shuffle(training)
        rng.shuffle(negative)
        groups = [training[i:i+8] for i in range(0, len(training), 8)]
        groups += [negative[i:i+3] for i in range(0, len(negative), 3)]
        rng.shuffle(groups)
        loss_sum = 0
        for group in groups:
            opt.zero_grad(set_to_none=True)
            loss = step_loss(model, predictor.contexts(group))
            loss.backward()
            model.weight.grad[:START].zero_()
            model.bias.grad[:START].zero_()
            nn.utils.clip_grad_norm_(model.parameters(), 2., error_if_nonfinite=True)
            opt.step()
            loss_sum += loss.detach().item()
        save(model, expanded, work / "vocab-candidate")
        predictor.export(work / "vocab-candidate")
        quantize(work / "vocab-candidate", work / "vocab-q")
        scores = greedy(work / "vocab-q", dev+natural)
        info = dict(epoch=epoch+1, loss=loss_sum/len(groups), scores=scores)
        meta["curves"].append(info)
        print(info)
        if scores['fleurs']['errors'] <= baseline['errors']+1 and scores['terms']['cer'] < best:
            meta['selected'] = epoch+1
            best = scores['terms']['cer']
            save(model, expanded, work / "mixed-fp")
            predictor.export(work / "mixed-fp")
    if not np.isfinite(best):
        raise ValueError("Natural-speech guard rejected the extended vocabulary")
    quantize(work / "mixed-fp", work / "mixed")
    meta['test'] = greedy(work / "mixed", samples["test"])
    (work / "terms.json").write_text(json.dumps(meta, indent=2), encoding="utf8")
    print(meta['test'])


if __name__ == "__main__":
    main()
