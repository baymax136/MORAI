"""CPU-only local MORAI-Polish runtime. No networks, subprocesses or model downloads."""
import argparse
from difflib import SequenceMatcher
import json
from pathlib import Path
import re
import sys

import numpy as np
import onnxruntime as ort

from codec import BLANK, DELETE, MARKS, features, kind, render, split

LITERAL = re.compile(r'https?://|www\.|[\x60{}<>@\\/=#$]|[“”「」『』"]|[\w.-]+::\w+|[+-]\d|\d:\d|[A-Za-z]+\.[a-z]+')
NUMBER = re.compile(r"[A-Za-z0-9_零〇一二三四五六七八九十百千万亿两幺%％]|百分之|毫秒|秒|分钟|小时|千米|公里|点")
NEG = re.compile(r"不|禁止|无须|无需|没|别|否|必须|取消|勿|未")
FILL = re.compile(r"(?:呃+|额+|嗯+(?:那?个|这个)?|呃就是)")
CHANGE = re.compile(r"不对不对|不对|我?说错了|口误|我是说|应该是|[哦噢啊]不|等(?:等|一下)(?=还是)|改一下")
VERB = re.compile(r"(?:改成|改为|改到|换成|换为|设成|设为|调成|调整为|用|选择|选|写|叫|填|是|约在|定在|放到|放在|移到|寄到|寄往|寄给|发往|送到|运到|带|喝|要|买|拿|订|寄|吃|去|安排在|改用|找)$")
COLOR = r"[深浅淡纯亮暗天水粉橘玫藏酒草墨]?[红黄蓝白绿灰黑金紫橙青棕褐银粉咖]色"
REVISION = re.compile(f"({COLOR}|大号|中号|小号)对(改成|改为|换成|调整为)$")
RISK = re.compile(r"上传|发布|删除|清除|发送|付款|运行|执行|提交|推送|安装|确认|撤销|转账")
DAY = re.compile(r"(?:星期|周)[一二三四五六日天]")
AMOUNT = re.compile(r"(?:\d{1,3}|[一二三四五六七八九十两]{1,3})(台|盒|包|箱|张|袋|杯|瓶|本|份|个|枚)")
SENSITIVE = re.compile(r"密码|验证码|金额|单价|交易|账户|账号|端口|版本|编号|支付|收款|汇款|发票|扣款|令牌")
POLYSEMOUS = set("服务期 服务区 登陆 链接 重视 重置 从事 同事 日记 配制 借口 超市 全线 调式 语言 设备 表哥 回忆 相应 缓冲".split())
LITERAL_LEFT = {
    "链接": ("网址", "页面", "网页", "超", "短", "分享", "打开", "邀请", "下载", "点击", "复制", "转发", "附件"),
    "日记": ("写", "旅行", "私人", "我的", "读书"),
    "重视": ("值得", "十分", "非常", "高度", "足够", "予以"),
    "登陆": ("抢滩", "台风", "敌军", "海上"),
}
LITERAL_RIGHT = {
    "服务区": ("加油", "休息", "吃饭", "停车", "的洗手间", "的餐厅"),
    "服务期": ("内", "满", "到期", "结束", "延长", "限"),
    "重置": ("密码", "账号", "设备", "密钥", "手机", "系统", "设置"),
    "配制": ("溶液", "药品", "药水", "试剂", "酒精"),
}


def number_signature(s):
    # A few fixed conversational particles contain a numeral but do not convey a quantity.
    return NUMBER.findall(re.sub(r"一(?:会儿|下子|下(?=[，。！？\s]|$)|眼|声)", "", s))


def explicit_change(words, start, end):
    """Only deletions proposed by the network can be accepted here."""
    span = "".join(words[start:end])
    match = CHANGE.search(span)
    if len(span) > 24 or start == end or end >= len(words):
        return False
    before = "".join(words[max(0, start-24):start])
    after = "".join(words[end:end+18])
    if not match:
        # A recognizer can lose the negative in a very short repair cue.
        # Require two matching change verbs, a single attribute and a
        # network-proposed contiguous deletion. Never infer a numeric change.
        cue = REVISION.fullmatch(span)
        if (not cue or not before.endswith(cue[2]) or NEG.search(before[-10:] + span)
                or SENSITIVE.search(before + span) or RISK.search(span) or NUMBER.search(span)):
            return False
        target = re.match(COLOR if cue[1].endswith("色") else r"[大中小]号", after)
        return bool(target and target[0] != cue[1] and not NEG.search(target[0]) and not NUMBER.search(target[0]))
    old, restart = span[:match.start()], span[match.end():]
    if not old or RISK.search(span) or NEG.search(old + restart) or NEG.match(after) or RISK.match(after):
        return False
    if SENSITIVE.search(before + span + after[:4]) or re.search(r"[A-Za-z]", span):
        return False
    if restart and not (VERB.fullmatch(restart.removeprefix("还是")) or restart == "还是"):
        return False
    if not (VERB.search(before) or (len(old) >= 3 and old[:2] == after[:2])):
        return False
    if NUMBER.search(old):
        old_amt, new_amt = AMOUNT.fullmatch(old), AMOUNT.match(after)
        if not (DAY.fullmatch(old) and DAY.match(after) or
                old_amt and new_amt and old_amt[1] == new_amt[1]):
            return False
        if match[0] not in ("不对", "不对不对", "说错了", "我说错了", "口误"):
            return False
    elif NUMBER.match(after):
        return False
    # e.g. a question about correctness cannot cancel a value.
    return not after.startswith(("吗", "呢", "的话", "就", "对", "怎么办", "请检查", "所以", "因为"))


def repeat(words, marks, start, end):
    """Only excuse a short restart when the continuation repeats its information."""
    span = words[start:end]
    n = len(span)
    if n < 2 or n > 28 or number_signature("".join(span)):
        return False
    for width in range(2, n+1):
        if n % width or span[:width] * (n//width) != span or words[end:end+width] != span[:width]:
            continue
        if marks[end-1] in ("。", "！", "？") and marks[end+width-1] in ("。", "！", "？"):
            return False
        # A noun can close one clause and begin the next (rhetorical linkage).
        # Avoid silently dropping it after a copula or a naming verb.
        if (start and marks[end-1] and width <= 4 and
                "".join(words[max(0, start-3):start]).endswith(("是", "叫", "称为", "在于", "叫做"))):
            return False
        return True
    if n < 5:
        return False
    # A restarted phrase may omit a trailing particle or expand a short fragment.
    short = span[:-1] if span[-1] in ("的", "了", "啊", "地") else span
    if short == words[end:end+len(short)]:
        return True
    if NEG.search("".join(short)) or RISK.search("".join(short)):
        return False
    for extra in range(1, min(4, (len(short)+1)//2)+1):
        other = words[end:end+len(short)+extra]
        if (short[:2] != other[:2] or short[-2:] != other[-2:] or
                NUMBER.search("".join(other)) or RISK.search("".join(other))):
            continue
        edits = SequenceMatcher(None, short, other, autojunk=False).get_opcodes()
        if [tag for tag, *_ in edits] == ["equal", "insert", "equal"] and not NEG.search("".join(other)):
            return True
    return False


def supported_removal(words, marks, start, end):
    """Require local evidence for deleted content even at very high confidence."""
    span = "".join(words[start:end])
    right = "".join(words[end:end+32])
    if not right:
        return False
    if FILL.fullmatch(span) and right and len(words) > end + 2:
        return marks[end-1] not in ("。", "？", "！")
    if repeat(words, marks, start, end):
        return True
    return explicit_change(words, start, end)


def protect(words, marks, actions, confidence, confusions, anchors):
    accepted, waived = set(), set()
    # Never allow an isolated high-probability character to change an unrelated
    # word. The model must support every substitution in the same lexical span.
    for i, word in enumerate(words):
        for bad, good in confusions.get(word, ()):
            if words[i:i+len(bad)] != list(bad):
                continue
            if any(marks[i:i+len(bad)-1]):
                continue
            diff = [i+j for j, ch in enumerate(bad) if ch != good[j]]
            left = "".join(words[max(0, i-6):i])
            right = "".join(words[i+len(bad):i+len(bad)+6])
            if left.endswith(LITERAL_LEFT.get(bad, ())) or right.startswith(LITERAL_RIGHT.get(bad, ())):
                continue
            threshold = .91 if bad in POLYSEMOUS else .58
            if bad in POLYSEMOUS:
                for prefix, suffix in anchors.get(good, ()):
                    if (left.endswith(prefix) and right.startswith(suffix)
                            and not any(marks[max(0, i-len(prefix)):i+len(bad)+len(suffix)-1])):
                        threshold = .50
                        break
            if all(actions[j] == good[j-i] and confidence[j] >= threshold for j in diff):
                accepted.update(diff)
    i = 0
    while i < len(words):
        tag = actions[i]
        if tag == DELETE:
            end = i+1
            while end < len(words) and actions[end] == DELETE:
                end += 1
            support = confidence[i:end]
            if (min(support) < .50 or sum(support)/len(support) < .72 or
                    not supported_removal(words, marks, i, end)):
                actions[i:end] = [BLANK] * (end-i)
            elif NUMBER.search("".join(words[i:end])):
                # A repeated fragment or same-unit repair has been independently validated.
                waived.update(range(i, end))
            i = end
        else:
            if tag != BLANK and (kind(words[i]) != words[i] or i not in accepted):
                actions[i] = BLANK
            i += 1
    return waived


class Editor:
    def __init__(self, folder, threads=4):
        folder = Path(folder)
        info = json.loads((folder / "vocab.json").read_text("utf8"))
        self.limit, self.vocab, self.actions = info["limit"], info["vocab"], info["actions"]
        self.anchors = info.get("anchors", {})
        self.edition = info.get("version")
        self.format_quantities = self.edition in ("0.5","0.6")
        self.spoken_terms = {}
        for target,variants in info.get("spokenLexicon",{}).items():
            for wrong in variants:
                if len(wrong)!=len(target) or len(wrong)<2:
                    raise ValueError("Unsafe speech lexicon")
                self.spoken_terms.setdefault(wrong[0],[]).append((wrong,target))
        self.ids = {tag:i for i,tag in enumerate(self.actions)}
        self.context_terms={}
        if self.edition=="0.6":
            for target,variants in info["contextTerms"].items():
                for wrong in variants:
                    if len(wrong)!=len(target) or len(wrong)<2:
                        raise ValueError("Unaligned word pair")
                    self.context_terms.setdefault(wrong[0],[]).append((wrong,target))
        self.ambiguous = set(info.get("ambiguous", ()))
        self.preserve = info.get("preserve", {})
        self.grammar = [(tag,tuple(a),tuple(b)) for tag,a,b in info.get("grammar",())]
        self.confusions = {}
        for good, alternatives in info["confusions"].items():
            for bad in alternatives:
                self.confusions.setdefault(bad[0], []).append((bad, good))
        if info["format"] != 1 or tuple(info["marks"]) != MARKS or self.actions[:2] != [BLANK, DELETE]:
            raise ValueError("Unsupported model format")
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.session = ort.InferenceSession(str(folder / "morai-polish.onnx"), sess_options=opts,
                                            providers=["CPUExecutionProvider"])
        self.anchor=None
        self.route=info.get("route",False)
        if self.edition=="0.6" and info.get("anchor"):
            self.anchor=ort.InferenceSession(str(folder/"morai-anchor.onnx"),sess_options=opts,
                                             providers=["CPUExecutionProvider"])

    def predict(self, words, marks, *, constrain=False):
        ids, obs = features(words, marks, self.vocab)
        # Centre-crop overlapped windows, so words at a seam see both neighbours.
        rows, windows = [], []
        for start in range(0, len(ids), self.limit - 64):
            end = min(start+self.limit-64, len(ids))
            a, b = max(0, start-32), min(len(ids), end+32)
            windows.append((a,b,start-a,end-a))
        for p in range(0,len(windows),4):
            group=windows[p:p+4]
            x=np.zeros((2,len(group),max(b-a for a,b,_,_ in group)),np.int64)
            for i,(a,b,_,_) in enumerate(group):
                x[:,i,:b-a]=ids[a:b],obs[a:b]
            feed={"ids":x[0],"marks":x[1]}
            out=self.session.run(None,feed)[0]
            if self.anchor is not None and constrain:
                prev=self.anchor.run(None,feed)[0]
                # A confident spelling proposal from the previous model can
                # survive later fine-tuning. Deletions still need local support.
                n=prev.shape[-1]-len(MARKS)
                prior=prev[:,:,:n]
                votes=prior.argmax(-1)
                confident=(votes>=2)&(prior.max(-1)-prior[:,:,0]>1.2)
                weight=np.where(confident,.92,.25).astype(np.float32)[:,:,None]
                if self.route:
                    # Keep older spellings outside the new specialist's word
                    # list. At explicit pivots, don't average two different
                    # proposed cuts into one incomplete deletion.
                    from clause_policy import route
                    for row,(a,b,_,_) in enumerate(group):
                        route(self,words[a:b],marks[a:b],weight[row,:b-a,0],
                              prior[row,:b-a],out[row,:b-a,:len(self.actions)])
                out[:,:,:n]=(1-weight)*out[:,:,:n]+weight*prior
                out[:,:,-len(MARKS):]=.4*out[:,:,-len(MARKS):]+.6*prev[:,:,-len(MARKS):]
            rows.extend(out[i,l:r] for i,(_,_,l,r) in enumerate(group))
        logits = np.concatenate(rows)
        if constrain and self.edition in ("0.5","0.6") and self.spoken_terms:
            from utterance import mask_extensions
            mask_extensions(self,words,marks,logits[:,:len(self.actions)])
        def probs(values):
            scores = np.exp(values-values.max(axis=-1, keepdims=True))
            return scores / scores.sum(axis=-1, keepdims=True)
        return (probs(values) for values in np.split(logits, [len(self.actions)], axis=1))

    def polish(self, text, *, guarded=True):
        if not text.strip() or (guarded and (LITERAL.search(text) or not re.search("[一-鿿]", text))):
            return text
        if guarded and self.edition in ("0.3","0.4","0.5","0.6"):
            from writing import document
            return document(text,lambda line:self._edit(line,True),conversation=self.edition in ("0.4","0.5","0.6"))
        return self._edit(text, guarded)

    def _edit(self, text, guarded):
        words, marks = split(text)
        if not words:
            return text
        edits, pauses = self.predict(words, marks,constrain=guarded)
        actions = [self.actions[i] for i in edits.argmax(-1)]
        current=guarded and self.edition in ("0.3","0.4","0.5","0.6")
        if current:
            from writing import approve, check_facts
            waived=approve(self,words,marks,actions,edits,supported_removal)
        elif guarded:
            waived = protect(words, marks, actions, edits.max(-1), self.confusions, self.anchors)
        output, boundaries = [], []
        for i, action in enumerate(actions):
            if action == DELETE:
                continue
            word = words[i] if action == BLANK else words[i]+action[1:] if action.startswith("+") else action
            mark = MARKS[pauses[i].argmax()]
            if guarded:
                if marks[i]:
                    # Pauses are observed, not a requirement to re-punctuate.
                    if not (mark.endswith("\n") and mark.strip() == marks[i] and pauses[i].max() > .85):
                        mark = marks[i]
                elif pauses[i].max() < (.64 if mark == "？" else .92):
                    mark = ""
                if not marks[i] and (i+1 < len(words) and NUMBER.search(word+words[i+1])):
                    mark = ""
                # Never leave an orphan at the end or insert a stop at the
                # join created by a repair. Keep the speaker's own punctuation.
                if not marks[i] and i+1 < len(words) and (
                        i+2 == len(words) or actions[i+1] == DELETE or
                        len(words) <= 20 and mark.startswith(("。", "？", "！"))):
                    mark = ""
                if i == len(words)-1 and marks[i]:
                    mark = marks[i]
                if current:
                    mark=mark.rstrip("\n")
                    if not marks[i] and i+1<len(words) and (
                            actions[i+1]==DELETE or (i and actions[i-1]==DELETE)
                            or (mark in ("。","！","？") and (len(words)-i<=4 or i<4))
                            or pauses[i].max()<.975 and mark!="？"):
                        mark=""
            output.append(word)
            boundaries.append(mark)
        if not output:
            return text
        if guarded:
            joined = "".join(output)
            src = "".join(word for i, word in enumerate(words) if i not in waived)
            # One repeated conversational 确认 can survive as a single verb.
            sensitive="".join(words)
            if self.edition in ("0.5","0.6") and "确认" in sensitive and "确认" in joined:
                from utterance import retained_risk
                sensitive=retained_risk(words,marks,waived)
            if NUMBER.findall(src) != NUMBER.findall(joined) or RISK.findall(sensitive) != RISK.findall(joined):
                return text
            if current and not check_facts(words,joined,waived,marks):
                return text
            # This API processes finished dictations, never an unfinished partial.
            if not boundaries[-1] and len(output) >= 8 and re.fullmatch("[一-鿿]", output[-1]):
                boundaries[-1] = "？" if output[-1] in "吗呢么" else "。"
        candidate=render(output, boundaries)
        if guarded and self.format_quantities and self.edition in ("0.5","0.6") and candidate:
            from quantities import typeset, NO
            if not NO.search(text):
                candidate=typeset(candidate)
        return candidate or text


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--jsonl", action="store_true", help="Read one JSON string per line and keep the model warm")
    options = parser.parse_args()
    editor = Editor(options.model, options.threads)
    if options.jsonl:
        for line in sys.stdin.buffer:
            print(json.dumps(editor.polish(json.loads(line))), flush=True)
    else:
        sys.stdout.buffer.write(editor.polish(sys.stdin.buffer.read().decode("utf8").strip()).encode("utf8"))
