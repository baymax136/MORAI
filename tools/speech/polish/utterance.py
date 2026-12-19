"""Recover partial model cuts only at matching phrase boundaries."""
import re
from codec import BLANK, DELETE
from writing import ACTIONS, ALERT, QUALIFIED, SAFETY, NUMERIC

INTENT = re.compile(r"重复|一遍|两遍|三遍|原话|原文|口号|台词|暗号|密码|朗读|强调|照读|引用|特意|反复|念出|连说|连喊|再说一遍|说了两|两次|两声|大声喊|不停地喊|照着写|一字不差|原封不动|逐字|原样")
WARNING = re.compile(r"必须|务必|千万|不许|不准|不要|禁止|拒绝|取消|不能|别再|切记|保持距离|当心|小心|救命|一定要|不可以|加油|快跑|快走|请勿|赶快|停下|慢点|等等|注意|非常重要|真好|太好|很忙|谢谢|没事|谢谢你|没关系|对不起")
SHORT = set("我 你 他 它 她 要 让 给 去 到 从 就 这 那 所以 可能 可以 还有 还是 他们 她们 我们 你们 大家 这边 那边 已经 所有 现在 大概 准备 但是 然后 当时 总之 我想 觉得 需要 打算 希望 如果 下次 主要 其实 可能 今年 明天 今天 计划 再说 最近 然而 或者 之前 确实 应该 实在 之后 就是 另外 这样 反正 为了 接着 刚才 那个 这些 那些 比较 关于 这个 比如".split())
FILLERS=((),("嗯",),("呃",),("啊",),("那","个"),("就","是"),("嗯","那","个"))
JOINED=re.compile(r"(?:是|成为|叫|叫做|代表|说的是|有没有|可不可以|是否|能否|提到|问我|请问|喜欢|到了|发现|见到|想到|要看|看到|回到|重视|说说|看看|研究|讨论|比如说|写下|介绍|分享|关注)$")
NOUN=re.compile(r"^(?:的(?:意思|原因|话|时候|地方|问题|情况|定义|理由|目的)|之[前后]|有(?:什么)?问题吗|并不|也不|就不|才能|[和与跟又]|是指|就是指)")
ADVERB=re.compile(r"一下(?:子)?|一[会阵]儿?|一[眼声]|一开始|有一[个点件]|第一[步次]|过两[天周]|[晚早]一点|一天到晚")
CLAUSE=re.compile(r"^(?:我|你|他|她|这|那|还有|然后|所以|我们|大伙|当时|应该|能不能|希望|准备|请|如果|明天|计划|今天|之前|昨天|大家|下次|其实|等|上[次周]|下[周个]|每次|现在|有没有|最近|要是|当|可以|先|再|为了|有个|刚才|最后|接下来|前面|关于|能否|让|这里|刚|看起来|假如|过几|比较|有一|打算|正常|可能|有时候|一般|但是)")


def mask_extensions(editor,words,marks,logits):
    """Only allow the added output rows within the corresponding whole words.

    The 193 inherited actions, including keep/delete, always compete. Never
    change the separate punctuation logits or another token in the sequence.
    """
    first=193
    if logits.shape[1]<=first:
        return
    permitted=[]
    for i,symbol in enumerate(words):
        extra=getattr(editor,"context_terms",{})
        for bad,good in (*editor.spoken_terms.get(symbol,()),*extra.get(symbol,())):
            j=i+len(bad)
            if words[i:j]==list(bad) and not any(marks[i:j-1]):
                for offset,(x,y) in enumerate(zip(bad,good)):
                    if x!=y and editor.ids[y]>=first:
                        idx=editor.ids[y]
                        permitted.append((i+offset,idx,logits[i+offset,idx]))
    logits[:,first:]=-float("inf")
    for pos,col,value in permitted:
        logits[pos,col]=value


def corrections(editor,words,marks,predicted,confidence):
    """Veto a correction if any changed character lacks its own model vote."""
    allowed=set()
    for i,symbol in enumerate(words):
        for bad,good in editor.spoken_terms.get(symbol,()):
            end=i+len(bad)
            if words[i:end]!=list(bad) or any(marks[i:end-1]):
                continue
            left="".join(words[max(0,i-9):i])
            right="".join(words[end:end+9])
            if (INTENT.search(left) or QUALIFIED.search(left+bad+right) or
                    re.search(r"名字|拼写|错字|写作|原词|网名|姓|叫作|简称|写成|逐字|品牌|读作",left)
                    or len(left+right)<3 or re.search("[a-zA-Z0-9]",left[-1:]+right[:1])):
                continue
            delta={j for j in range(i,end) if good[j-i]!=words[j]}
            if (not delta or any(a==DELETE for a in predicted[i:end]) or
                    not all(predicted[j]==good[j-i] and confidence[j]>=.963 for j in delta)):
                continue
            allowed.update(delta)
    return allowed


def restart_spans(words):
    """Find adjacent equal token spans; keep the last complete occurrence."""
    size=len(words)
    i=0
    while i<size-2:
        best=None
        for j in range(i+1,min(size,i+32)):
            if words[i]!=words[j]:
                continue
            for bridge in FILLERS:
                width=j-i-len(bridge)
                if not 1<=width<=28 or j+width>=size:
                    continue
                if bridge and tuple(words[i+width:j])!=bridge:
                    continue
                if words[i:i+width]!=words[j:j+width]:
                    continue
                last=j
                # Include a third repeated start with an optional filler.
                for k in range(2):
                    again=next((n for gap in FILLERS if (n:=last+width+len(gap))+width<size
                                and tuple(words[last+width:n])==gap
                                and words[n:n+width]==words[i:i+width]),None)
                    if again is None:
                        break
                    last=again
                if best is None or last+width>sum(best):
                    best=(last,width)
        if best:
            yield i,*best
            i=sum(best)
        else:
            i+=1


def fragment_series(words,marks,i,j,n,support):
    """An ASR list separator may split a repeated, unfinished modifier.

    Require at least three exact copies within a sentence, with punctuation
    only between copies. A list of two items is too ambiguous.
    """
    if (not i or marks[i-1] or n<3 or j-i<2*n or (j-i)%n or
            words[i+n-1] not in ("的","地","得") or marks[j+n-1]):
        return False
    part=words[i:i+n]
    if len(set(part[:-1]))<2:
        return False
    # POS particles are often tagged as "keep" just before the ASR separator.
    # Check evidence for each repeated stem independently.
    for k in range(0,j-i,n):
        stem=support[k:k+n-1]
        if float(stem.min())<.75 or float(stem.mean())<.90:
            return False
    return all(words[k:k+n]==part and not any(marks[k:k+n-1])
               and (k==j or marks[k+n-1] in ("","，","、","。"))
               for k in range(i,j+1,n))


def blocked(words,marks,i,j,n,approved=False,series=False):
    p="".join(words[i:i+n])
    left="".join(words[max(0,i-20):i])
    # A completed, unrelated sentence must not suppress the next restart.
    # Explicit requests for verbatim transcription still span sentences.
    start=next((k+1 for k in range(i-1,max(-1,i-21),-1)
                if marks[k] in ("。","！","？","；")),max(0,i-20))
    local="".join(words[start:i])
    right="".join(words[j+n:j+n+14])
    stop=marks[j+n-1]
    question=re.sub(r"能不能|可不可以","",p)
    start_of_clause=(not i or bool(marks[i-1])) and n>=3
    linked=start_of_clause and (CLAUSE.match(p) or p.startswith(("还记得","还记不记得","有谁知道")))
    if (not right or stop in ("。","！","？","；","：") or
            any(m in ("！","；") or (m=="、" and not series) or
                (m in ("：","？") and (k!=n-1 or n<4 or not (approved or linked)))
                for k,m in enumerate(marks[i:j]))
            or re.search(r"[a-zA-Z0-9]",p) or NUMERIC.search(ADVERB.sub("",p))
            or QUALIFIED.search(p) or ACTIONS.search(p) or WARNING.search(question)
            or ALERT.search(left+p) or INTENT.search(left+p)
            or (NOUN.search(right) and not (linked and right.startswith(("之前","之后")))
                and not (approved and n>=4 and right.startswith("的时候") and not start_of_clause))
            or re.search("不要|禁止|无需|拒绝|不必|先别|不允许",local[-6:])
            or SAFETY.search(local[-8:]+p)):
        return True
    if n<3 and p not in SHORT and not (n==2 and approved and not marks[i+n-1]):
        return True
    if marks[i+n-1] and (JOINED.search(local) or (stop and n<4) or
                         (not linked and n<=4 and right.startswith(("也","才","就","以后","之前","先说")))):
        return True
    if n==1 and (not marks[i] or right[0]==p or not left):
        return True
    return False


def align(words,marks,actions,prob,waived):
    """Use a contiguous, supported crop. Never remove both occurrences."""
    # Treat a single hesitant onset before a polite request differently from
    # a standalone affirmative answer. Keep reported or emphasized speech.
    if (len(words)>=7 and words[0] in ("嗯","呃") and marks[0]=="，" and
            "".join(words[1:6]).startswith(("麻烦","请帮","请问","能帮","能不能帮","可以帮")) and
            not INTENT.search("".join(words[:18]))):
        actions[0]=DELETE
        waived.add(0)
    for i,j,n in restart_spans(words):
        end=j+n
        if (i and actions[i-1]==DELETE) or (end<len(actions) and actions[end]==DELETE):
            continue
        if not all(a in (BLANK,DELETE) for a in actions[i:end]):
            continue
        phrase="".join(words[i:i+n])
        support=prob[i:j,1]
        approved=all(a==DELETE for a in actions[i:j])
        confidence=float(support.mean())
        series=("、" in marks[i:j] and confidence>=.80 and fragment_series(words,marks,i,j,n,support))
        if blocked(words,marks,i,j,n,approved,series):
            # Avoid overruling a valid larger deletion on a nested short repeat.
            if approved or any(a==DELETE for a in actions[i:end]):
                actions[i:end]=[BLANK]*(end-i)
                waived.difference_update(range(i,end))
            continue
        # A contiguous duplicate function word with a continuation is a
        # stronger cue than a pause between two complete clauses.
        continuous=(n==2 and j==i+n and not any(marks[i:end]) and
                    phrase in ("还有","已经","正在","可以","应该","需要","准备","然后","或者","可能","如果") and
                    len(words)-end>=3 and not "".join(words[end:end+3]).startswith(("并非","并不","才对","就是","的意思")))
        if (approved or continuous or (n>=3 and confidence>=.72) or
                (n>=4 and CLAUSE.match(phrase) and confidence>=.43) or
                (n==2 and confidence>=.57) or (n==1 and confidence>=.95)):
            actions[i:j]=[DELETE]*(j-i)
            actions[j:end]=[BLANK]*n
            waived.difference_update(range(j,end))
            waived.update(range(i,j))


def retained_risk(words,marks,waived):
    """Waive only duplicated 确认 inside a verified, fully repeated phrase."""
    if not waived or "确认" not in "".join(words):
        return "".join(words)
    redundant=set()
    for i,j,n in restart_spans(words):
        if (n>=4 and all(k in waived for k in range(i,j)) and
                all(k not in waived for k in range(j,j+n)) and
                not blocked(words,marks,i,j,n,True)):
            for k in range(i,i+n-1):
                if words[k:k+2]==["确","认"]:
                    redundant.update((k,k+1))
    return "".join(w for i,w in enumerate(words) if i not in redundant)
