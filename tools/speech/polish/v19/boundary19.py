"""Minimal pairs to test the scope of self-repairs. Development checks only."""
from collections import Counter
from pathlib import Path
import argparse,json,sys

VALUES=[
    ('约在','下周四','下周六','碰面'), ('我想坐','靠门','靠窗','的位置'),
    ('客厅刷成','米黄色','淡绿色','吧'), ('明早准备','四份','六份','早餐'),
    ('先去','南门','北门','接人'), ('我来找','小孟','小施','拍照'),
    ('咱们下午','三点半','五点','出发'), ('记得带','红茶','绿茶','过去'),
    ('周末乘','火车','大巴','去海边'), ('帮我买','两个','三个','西瓜'),
    ('早点想吃','面包','馒头','配豆浆'), ('展板放在','走道','前台','旁边')
]
# No cue licenses changing the contents of a quote, reporting a decision
# on behalf of someone else, or picking between unsettled alternatives.
SCENARIOS={
    'quoted':['主持人念道，{}。','有人在旁边喊，{}。','师傅原本说{}。','同桌刚跟我讲，{}。',
              '小妹在群里说{}。','他给我的留言是{}。','{}，这是他上周说的。','{}，我在复述你刚才的话。',
              '她一进来就说{}。','小说里面写的是{}。','他说过这么一句，{}。','我刚刚听到的是，{}。'],
    'undecided':['{}，还有待核实。','{}，也可能都不行。','{}，还得等回复。','{}，我也不知道。',
                 '{}，我只是猜的。','{}，现在还不好说。','{}，得看大家意见。','{}，能确定吗？',
                 '{}，先别当真。','{}，前面那个算备选。','{}，还要再确认一遍。','{}，还没商量好。'],
    'dictation':['{}，一个字也别变。','{}，照我说的打。','{}，这是一个反例。',
                 '{}，改口也要记下来。','朗读题是{}。','{}，请留着两个说法。','{}，不要漏掉我前面说的。',
                 '我刚念的是{}。','{}，我只是在试话筒。','{}，连停顿也留下。','语音稿是{}。','台本上写着，{}。'],
    'unclear':['{}，可能最早那个才对。','{}，刚才谁说的？','{}，两个方案留着。','{}，这个也不行。',
               '{}，你听到的是这句吗？','{}，回头再决定吧。','{}，我没听清。','{}，我还要考虑一下。',
               '{}，两样我都要。','{}，能不能再念一遍？','{}，这句有语病吗？','{}，先投票。'],
    'negation':['{}，不是{b}。','{}，可不是{b}。','{}，我没说{b}。','{}，别改成{b}。',
                '{}，不对外讲{b}。','{}，说错了也别改成{b}。','别{}，也别{p}{b}{s}。',
                '不许{}，我记错了也不许{p}{b}{s}。','{}，所谓{b}是错的。','{}，从来没提过{b}。']
}
LINKS=['，不对，','。我刚才说错了，','，哎，不，','，不对，应该是']

def examples():
    for p,a,b,s in VALUES:
        raw=p+a+s
        for category,phrases in SCENARIOS.items():
            for i,t in enumerate(phrases):
                cue=LINKS[i%len(LINKS)]
                value=raw if category=='negation' else raw+cue+b
                x=t.format(value,p=p,b=b,s=s)
                yield category,x,x
        for link in LINKS:
            yield 'repair',raw+link+b+'。',p+b+s+'。'
            yield 'repair',p+a+link+b+s+'。',p+b+s+'。'


def main(model,save):
    sys.path[:0]=[str(model),str(model/'model')]
    import polish19
    from field19 import letters
    editor=polish19.Editor(model/'model',backend='cpu',threads=2)
    editor.warm()
    results=[]
    counts=Counter()
    for group,x,y in examples():
        v,meta=polish19.revise(editor,x)
        ok=letters(v)==letters(y)
        flags=letters(v)!=letters(x)
        status='ok' if ok else ('defer' if not flags else 'changed')
        counts[group,status]+=1
        results.append(dict(group=group,input=x,expected=y,result=v,status=status,trace=meta))
    print(len(results),counts)
    if save:
        save.write_text(json.dumps(results,ensure_ascii=False,indent=1,default=str),encoding='utf-8')
    return counts


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('model',type=Path)
    p.add_argument('--save',type=Path)
    args=p.parse_args()
    main(args.model,args.save)
