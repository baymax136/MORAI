"""Counterfactual discourse checks. Authored development data, never audio accuracy."""
import argparse
from pathlib import Path
from collections import Counter
from field19 import fingerprint,letters,digest,save

EXAMPLES=['彩排放在周五。舞台已经搭好了。刚才日期我说错了，应该是周四。','讲义印三份。报名表印五份。我刚才把讲义的数量说错了，是七份。','录音定在周五。啊，我口误了，是周四。','会议定在周二，不对，周三。','我订了五张票，啊不对，是六张票。','天花板刷蓝色。我说错了，改成白色。','会议定在周二。我说错了，是周三。','上周的产量，嗯，就是在六百件左右吧。哦，不是，在七百件左右。然后这周是九百件。']
BLOCK=['按头一回的来。','第一遍才是真的。','头一个方案生效。','按开头那版走。','维持原先的安排。','用前一项。','回到最初那个。','首选仍是旧的。','回归初稿。','这句先划掉。','后一句有误。','刚更正的也错了。','这只是模拟。','后半段留作备选。','反过来才对。','前一句才算数。','后面那句作废。','照第一版。','这句话要加引号。','可能记混了。','容我再核对一下。','具体还得问。','待定。','这是另一个组的。','这只是设想。','两种都行。','二选一。','也可反过来。','说不定还会变。','听原方案。','以头一次为准。','也有可能反了。','我指另一个。','前一种比较靠谱。','两项都记上。','前半句有效。','当我没改过。','纯属假设。']
FRONT=['这是引述。','下边是反例。','记录发言全文。','复述如下。','做个角色扮演。','接着念这几句。','按字面打出来。','这是同事的回答。','先试读一下。','这是演练。','帮忙逐句打字。','这是待审的备选。','教练在演示。','同桌问我。']

CHANGES=['彩排放在周四。舞台已经搭好了。','讲义印七份。报名表印五份。','录音定在周四。',
         '会议定在周三。','我订了六张票。','天花板刷白色。','会议定在周三。',
         '上周的产量，嗯，就是在七百件左右。然后这周是九百件。']
NEUTRAL=['明天寄件。','宣传册准备好了。','窗户开着。','我带铅笔。','书包在椅子上。','教室里很安静。',
         '家里人都到了。','门口有树。','课后一起打球。','我先去吃饭。','正好路过。','事情挺多的。']


def samples():
    for x,y in zip(EXAMPLES,CHANGES,strict=True):
        yield 'resolved',x,y
        for suffix in BLOCK:
            yield 'withdraw',x+suffix,x+suffix
        for prefix in FRONT:
            yield 'reported',prefix+x,prefix+x
        for suffix in NEUTRAL:
            yield 'unrelated',x+suffix,y+suffix


def evaluate(args):
    tests=list(samples())
    source=fingerprint(tests)
    assert len(set(x for _,x,_ in tests))==len(tests)
    if args.task=='4B':
        from baseline19 import say
        values,meta=say(args,[x for _,x,_ in tests])
        predictions=[z['text'] for z in values]
    else:
        from written19 import load_editor
        editor,revise,meta=load_editor(args)
        predictions=[];default=[]
        for _,x,_ in tests:
            y,info=revise(editor,x)
            draft,proof=editor.analyze(x)
            assert not any(v for block in (proof,info) for k,v in block.items() if 'fallback' in k.lower())
            predictions.append(y)
            default.append(draft)
        meta['ordinaryChanged']=sum(x!=z for (_,x,_),z in zip(tests,default))
    report={}
    for (group,x,y),p in zip(tests,predictions,strict=True):
        counter=report.setdefault(group,Counter())
        counter['n']+=1
        counter['verbatim']+=int(p==y)
        counter['characters']+=int(letters(p)==letters(y))
        counter['held']+=int(x!=y and letters(p)==letters(x))
    print(args.task,len(tests),dict(report),flush=True)
    save(args.output,dict(source=source,meta=meta,report=report,values=predictions,
                          result=fingerprint(predictions),method=digest(Path(__file__))))


if __name__=='__main__':
    cli=argparse.ArgumentParser()
    for key in ('work','parent','root','sayit','model','output'):
        cli.add_argument(key,type=Path)
    cli.add_argument('task',choices=('1.9','1.8','4B'))
    assert __debug__
    evaluate(cli.parse_args())
