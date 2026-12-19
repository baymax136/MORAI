"""Compact mT5 encoder and a parallel constrained text decoder."""
import math
import torch
from torch import nn
from torch.nn import functional as F
from codec import MARKS

WIDTH, HEADS, DEPTH, LIMIT = 512, 6, 64, 192


def buckets():
    pos = torch.arange(LIMIT)
    rel = pos[None, :] - pos[:, None]
    dist = rel.abs()
    log = 8 + (8 * torch.log(dist.clamp_min(8) / 8) / math.log(16)).long()
    return (rel > 0).long() * 16 + torch.where(dist < 8, dist, log.clamp_max(15))


def norm(x, weight):
    return x * torch.rsqrt(x.float().square().mean(-1, keepdim=True) + 1e-6) * weight


class Block(nn.Module):
    def __init__(self, w, index):
        super().__init__()
        def param(tag):
            if w is None:
                # The continuation loader immediately restores all tensors.
                if "norm" in tag:
                    return torch.empty(WIDTH)
                rows = HEADS * DEPTH if "SelfAttention" in tag else 1024
                return torch.empty((WIDTH, rows) if tag.endswith((".o", ".wo")) else (rows, WIDTH))
            return w[f"encoder.block.{index}.layer.{tag}.weight"]
        self.pre = nn.Parameter(param("0.layer_norm"))
        self.post = nn.Parameter(param("1.layer_norm"))
        self.qkv = nn.Parameter(torch.cat([param("0.SelfAttention." + v) for v in "qkv"]))
        self.output = nn.Parameter(param("0.SelfAttention.o"))
        self.up = nn.Parameter(torch.cat([param("1.DenseReluDense.wi_" + i) for i in "01"]))
        self.down = nn.Parameter(param("1.DenseReluDense.wo"))
        self.dropout = nn.Dropout(.08)

    def forward(self, x, bias):
        batch, length, _ = x.shape
        qkv = F.linear(norm(x, self.pre), self.qkv)
        q, k, v = qkv.view(batch, length, 3, HEADS, DEPTH).permute(2, 0, 3, 1, 4).unbind(0)
        attention = F.scaled_dot_product_attention(q, k, v, bias.to(q.dtype), scale=1.)
        combined = attention.transpose(1, 2).reshape(batch, length, HEADS * DEPTH)
        x = x + self.dropout(F.linear(combined, self.output))
        gate, wide = F.linear(norm(x, self.post), self.up).chunk(2, dim=-1)
        return x + self.dropout(F.linear(F.gelu(gate, approximate="tanh") * wide, self.down))


class Polish(nn.Module):
    def __init__(self, w, indices, classes):
        super().__init__()
        self.register_buffer("positions", buckets(), persistent=False)
        self.words = (nn.Embedding.from_pretrained(w["shared.weight"][indices].clone(), freeze=False)
                      if w is not None else nn.Embedding(len(indices), WIDTH))
        self.bias = nn.Parameter(w["encoder.block.0.layer.0.SelfAttention.relative_attention_bias.weight"]
                                 if w is not None else torch.empty(32, HEADS))
        self.layers = nn.ModuleList([Block(w, i) for i in range(8)])
        self.final = nn.Parameter(w["encoder.final_layer_norm.weight"] if w is not None else torch.empty(WIDTH))
        self.observed = nn.Embedding(len(MARKS), 32)
        self.boundary = nn.Embedding(len(MARKS), WIDTH, padding_idx=0)
        self.local = nn.LayerNorm(WIDTH)
        self.context = nn.LayerNorm(WIDTH)
        self.decode = nn.Sequential(nn.Linear(2 * WIDTH + 32, 384), nn.GELU(), nn.Dropout(.08),
                                    nn.Linear(384, classes + len(MARKS)))

    @classmethod
    def restore(cls, state, vocab, classes, original=None):
        net = cls(None, vocab, classes)
        if original is not None and original < classes:
            # Old edit rows stay in order. New rows precede punctuation.
            for key in ("decode.3.weight", "decode.3.bias"):
                old = state[key]
                fresh = net.state_dict()[key][original:classes]
                state[key] = torch.cat([old[:original], fresh, old[original:]])
        net.load_state_dict(state, strict=True)
        return net

    def forward(self, ids, marks):
        n = ids.size(1)
        raw = self.words(ids)
        x = raw + 2.0 * self.boundary(marks)
        bias = self.bias[self.positions[:n, :n]].permute(2, 0, 1)[None, :, :, :]
        bias = bias + (ids == 0).float()[:, None, None, :] * -10000.
        for layer in self.layers:
            x = layer(x, bias)
        # Retain both contextual and original lexical evidence at each output.
        h = torch.cat([self.context(norm(x, self.final)), self.local(raw), self.observed(marks)], dim=-1)
        return self.decode(h)
