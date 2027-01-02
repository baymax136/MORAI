"""Offline smoke, safety and interface checks. Never opens private recordings."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np
from cadence import align,bucket,measure
from codec import split
from sixteenth import Editor,digest,interrupted
from stitch import token,decide

MODEL=Path(sys.argv.pop(1)) if len(sys.argv)>1 else Path(__file__).parent


def tone(milliseconds,tail=0):
    x=np.arange(milliseconds*16)
    wave=5000*np.sin(2*np.pi*300*x/16000)
    if tail:
        wave[-tail*16:]=0
    return wave.astype('<i2').tobytes()


class Checks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.e=Editor(MODEL,4)

    def test_budget_and_hashes(self):
        cfg=self.e.config
        self.assertEqual(cfg['version'],'1.6')
        self.assertEqual(sum((MODEL/f).stat().st_size for f in cfg['sizes']),cfg['bytes'])
        self.assertLessEqual(cfg['bytes']+(MODEL/'characters.json').stat().st_size,249850996)
        for name,sha in cfg['files'].items():
            self.assertEqual(digest(MODEL/name),sha)

    def test_no_generator_for_simple_text(self):
        with patch.object(self.e,'warm',side_effect=AssertionError('not lazy')):
            self.assertEqual(self.e.polish('天气很好。'),'天气很好。')
            self.assertEqual(self.e.polish('  '),'  ')

    def test_generates_repairs(self):
        s='我可能，我可能要，我可能要晚一会儿回去。'
        result,meta=self.e.analyze(s)
        self.assertEqual(result,'我可能要晚一会儿回去。')
        self.assertEqual(meta.get('dropped'),1)
        self.assertNotEqual(result,self.e.fast.polish(s))

    def test_lexical(self):
        text='网络信号不稳定。蓝牙链接又断开了。'
        self.assertIn('蓝牙连接',self.e.polish(text))
        self.assertIn('链接',self.e.polish('我想把购物链接复制到另一个网页上。'))

    def test_objects(self):
        s='我准备去看他，我准备去看他的孩子。'
        self.assertEqual(self.e.polish(s),s)

    def test_literal(self):
        for s in ['我说的是“嗯，我想，我想”。','运行 git status --short，网址 https://a.test',
                  'a  =  45.8','示例文件 /tmp/example.txt','JSON {"a":true}']:
            self.assertEqual(self.e.polish(s),s)

    def test_field_preservation(self):
        s='端口用 34567，重试间隔为 300 毫秒。不要执行删除或提交。'
        for w in ['34567','300','不要执行删除或提交']:
            self.assertIn(w,self.e.polish(s))

    def test_bad_timings(self):
        x='先想一想。'
        for bad in [[dict(text='先想',start=0,end=500)], [dict(text=x,start=-1,end=20)],
                    [dict(text=x,start=60,end=50)], [dict(text=x,start=0,end=float('nan'))],
                    [dict(text=x,start=0,end=3000)]]:
            out,stats=self.e.analyze(x,segments=bad,pcm=tone(1000))
            self.assertEqual(stats.get('badTiming'),1)
            self.assertEqual(out,self.e.polish(x))

    def test_token_mapping(self):
        x='先检查 GitHub，再去吃饭。'
        parts=[dict(text='先检查',start=0,end=1200),dict(text='GitHub',start=1350,end=1800),
               dict(text='再去吃饭',start=2540,end=3540)]
        g,count=align(x,parts)
        self.assertEqual(g[3:5],[150,740])
        self.assertEqual(count['boundaries'],2)
        self.assertNotEqual(bucket(0),bucket(None))

    def test_pause_estimate(self):
        w,m=split('明天出发，记得带伞。')
        wave=tone(800)+bytes(6400)+tone(800)
        gap=measure(np.frombuffer(wave,dtype='<i2'),w,m)
        self.assertEqual(gap[4],200)
        self.assertTrue(all(v is None for v in measure([0]*7000,w,m)))

    def test_clip(self):
        first='今天上午开会'
        second=first+'的时候要检查考勤。'
        parts=[dict(text=first,start=0,end=1250),dict(text=second,start=1760,end=4710)]
        raw=tone(1250)+bytes(510*32)+tone(2950)
        self.assertEqual(list(interrupted(parts,raw)),[(0,6)])
        self.assertFalse(list(interrupted(parts,tone(1250,220)+raw[1250*32:])))
        value,counts=self.e.analyze(first+'，'+second,segments=parts,pcm=raw)
        self.assertEqual(counts['joined'],1)
        self.assertEqual(value.count(first),1)
        keep,_=self.e.analyze(first+'，'+second,segments=parts,pcm=tone(1250,220)+raw[1250*32:])
        self.assertEqual(keep.count(first),2)

    def test_long_pause(self):
        a='我们到家了'
        b=a+'再给你电话。'
        segments=[dict(text=a,start=0,end=1420),dict(text=b,start=5500,end=8100)]
        value,stats=self.e.analyze(a+'。'+b,segments=segments)
        self.assertEqual(stats['separate'],1)
        self.assertEqual(value.count(a),2)

    def test_degraded(self):
        s='我想，我想请你帮忙。'
        with patch.object(self.e,'warm',side_effect=OSError('missing')):
            v,stats=self.e.analyze(s)
            self.assertEqual(v,self.e.fast.polish(s))
            self.assertEqual(stats['fallback'],1)

    def test_question_and_negative(self):
        s='我想知道他会不会来，他会不会来还得看天气。'
        self.assertEqual(self.e.polish(s).count('会不会来'),2)
        self.assertIn('不要',self.e.polish('请不要，不要直接删除数据。'))



    def test_chained(self):
        for x,y in [
          ('灯光调成白色，哦不，红色，不对，改成橙色。','灯光改成橙色。'),
          ('这次扫描时间改为十秒，不对，改为五秒。','这次扫描时间改为五秒。'),
          ('演讲定在周五，口误，改到周四。','演讲改到周四。'),
          ('背景用黄色，不对，用蓝色，线条用黑色。','背景用蓝色，线条用黑色。')]:
            with self.subTest(x=x):
                self.assertEqual(self.e.polish(x),y)

    def test_conditional_rejections(self):
        for x in ('我不想改成黄色，不对，改成红色也不行。','如果换成红色不对，换成白色也不对。',
                  '汇款金额改为三百，不对，改为五百。','你答应了，你答应了可就不能反悔。',
                  '桌面换成蓝色，图标换成灰色。','旧密码是黄山，不对，是太行。'):
            with self.subTest(x=x):
                self.assertEqual(''.join(split(self.e.polish(x))[0]),''.join(split(x)[0]))

    def test_short_stammer(self):
        self.assertEqual(self.e.polish('我我我准备在家休息。'),'我准备在家休息。')
        self.assertEqual(self.e.polish('她刚刚到家。'),'她刚刚到家。')

    def test_paste_scope(self):
        from document16 import Editor as Document
        e=Document(MODEL,3)
        s='我在，我在等，我在等他回复。\n标题用白色，不对，用红色。边框保持原样。'
        self.assertEqual(e.polish(s),'我在等他回复。\n标题用红色。边框保持原样。')
        self.assertEqual(e.polish(s+'全文保持原样。'),s+'全文保持原样。')
        self.assertEqual(e.polish(s,segments=[]),self.e.polish(s,segments=[]))

    def test_join_binding(self):
        # The stub has a misheard last syllable in the original ASR.
        left=dict(text='我刚才现',start=0,end=1450)
        right=dict(text='我刚才想到一个办法。',start=1820,end=4970)
        pcm=tone(1450)+bytes(370*32)+tone(3150)
        row=dict(id=token(left,right,pcm),i=0,heard='我刚才想到一个办法。')
        x=left['text']+'。'+right['text']
        def run(item):
            return self.e.analyze(x,segments=[left,right],pcm=pcm,reviews=dict(rows=[item]))
        out,s=run(row)
        self.assertEqual(out,right['text'])
        self.assertEqual(s['rejoined'],1)
        for change in (dict(id='wrong'),dict(timeout=True),dict(heard='这大概是场误会。'),
                       dict(i=1),dict(i=-1),dict(heard=''),dict(failed=True)):
            self.assertFalse(run({**row,**change})[1].get('rejoined'))

    def test_incomplete_determiner(self):
        from stitch import open_prefix
        a=list('今天没收到那份')
        b=a+list('资料的副本')
        self.assertTrue(open_prefix(a,b,a+b,False,510))
        self.assertFalse(open_prefix(a,b,b[1:],False,510))
        self.assertFalse(open_prefix(a,b,a+b,False,3510))
        for text in ['请不要修改那份','我想转账给这位','这是密码的那份','我们还没买六个']:
            x=list(text)
            y=x+list('朋友说的东西')
            self.assertFalse(open_prefix(x,y,x+y,True,520))

    def test_join_veto(self):
        for x,y,gap in [('默认四秒','默认四秒钟',420),('支付一百','支付一百元',280),
                        ('请不要删','请不要删除',310),('我想去','我想去上班',4800),
                        ('我问他','我问他的同事',330)]:
            self.assertFalse(decide(list(x),list(y),list(y),True,gap))



    def test_acoustic_features(self):
        from acoustic import similarity
        rng=np.random.default_rng(96)
        clip=(rng.normal(0,1100,size=25600)*np.sin(np.arange(25600)*.003)).astype('<i2')
        other=rng.normal(0,1300,size=25600).astype('<i2')
        self.assertIsNone(similarity(np.zeros_like(clip),clip))
        self.assertGreater(similarity(clip,np.concatenate((clip,other))),.97)
        self.assertLess(similarity(clip,other),.69)
        self.assertIsNone(similarity(clip[:10],other))

    def test_preserve_roles(self):
        for x in ('我正在接他，我正在接他的同事也到了。','别动，别动，先听指挥。',
                  '她喜欢看书，她喜欢看书的朋友也多。','刚刚妹妹自己走了。'):
            self.assertEqual(split(x)[0],split(self.e.polish(x))[0])

    def test_guard_across_all_editors(self):
        first='我已经见过他。'
        second='我已经见过他的妈妈。'
        items=[dict(text=first,start=0,end=1510),dict(text=second,start=2140,end=4320)]
        raw=tone(1510,260)+bytes(630*32)+tone(2180)
        x=first+second
        row=dict(id=token(*items,raw),i=0,heard=x)
        timed,stats=self.e.analyze(x,segments=items)
        self.assertEqual(split(x)[0],split(timed)[0])
        self.assertEqual(stats['keptTurns'],1)
        for review in (None,dict(rows=[row])):
            out,s=self.e.analyze(x,segments=items,pcm=raw,reviews=review)
            self.assertEqual(split(x)[0],split(out)[0])
            self.assertEqual(s['keptTurns'],1)

    def test_grammatical_variants(self):
        from seams import second_read
        for x,y in [('她本来是想','她本来想跟我一起去'),('我哥他平时就','我哥平时就不怎么说话')]:
            a,b=list(x),list(y)
            self.assertTrue(second_read(a,b,a+b,.83))
            self.assertFalse(second_read(a,b,b,.83))
            self.assertFalse(second_read(a,b,a+b,.29))
        for x,y in [('上一次是','下一次是很久以后'),('他本来没去','他本来去上过课'),('还有三天','还有五天才出发')]:
            self.assertFalse(second_read(list(x),list(y),list(x+y),.86))

    def test_grammatical_repeat(self):
        for text in ('未来的机会会更多。','我想问你你想去哪儿？','我刚刚才下班。','可以，可以。'):
            self.assertEqual(split(text)[0],split(self.e.polish(text))[0])

    def test_function_word(self):
        for x,y in [('我们还还没有出发','我们还没有出发'),('前面有有两条路','前面有两条路'),
                    ('我想呃今天早点休息','我想今天早点休息'),('我我刚才没有听见','我刚才没有听见')]:
            self.assertEqual(split(y)[0],split(self.e.polish(x))[0])

    def test_confirmed_and_conflicting(self):
        from seams import check
        from collections import Counter
        a='上次讨论的那份'
        b=a+'材料在哪儿'
        z=np.frombuffer(tone(950),dtype='<i2')
        for k in ('上次讨论的三份','请不要转账','禁止关掉机器','密码是蓝色'):
            both=list(k+'新的文件')
            self.assertFalse(check(list(k),both,both,({'text':k},{'text':''.join(both)}),z,z,Counter()))
        self.assertFalse(check(list(a),list(b),list('今天下雨'),({'text':a},{'text':b}),z,z,Counter()))

    def test_revision_sequence(self):
        for text,expected in [
         ('窗框调成灰色，哦不，调成白色，口误，调成绿色。','窗框调成绿色。'),
         ('会议约在周五，不对，周六，更正一下，周二。','会议约在周二。'),
         ('明早我坐火车，不对，坐汽车，说错了，坐飞机。','明早我坐飞机。'),
         ('休息时间设为十分钟，不对，五分钟，哦不，八分钟。','休息时间设为八分钟。')]:
            with self.subTest(text=text):
                self.assertEqual(split(self.e.polish(text))[0],split(expected)[0])

    def test_ambiguous_corrections(self):
        for text in ('订单金额写两百，不对，写三百，哦不，写五百。','请不要改成绿色，不对，不要改成黄色。',
                     '他想喝咖啡，我想喝茶，其他同事要喝果汁。','你觉得不对吗？我认为没有问题。'):
            self.assertEqual(split(self.e.polish(text))[0],split(text)[0])

    def test_nested_and_lexical(self):
        for text,goal in [('我最近在听一个，我最近在听，最近在听一个新的播客。','我最近在听一个新的播客。'),
                          ('我们可以先研究研究这个问题。','我们可以先研究研究这个问题。'),
                          ('她平时喜欢收集收集老唱片。','她平时喜欢收集收集老唱片。'),
                          ('我想喝咖啡，不对，喝牛奶，口误，喝豆浆。','我想喝豆浆。')]:
            with self.subTest(text=text):
                self.assertEqual(split(self.e.polish(text))[0],split(goal)[0])

    def test_acoustic_variation(self):
        from restart import match_lead, continues
        self.assertEqual(match_lead('我叔叔他最近','我叔叔最近刚从外地回来')[1],'variant')
        self.assertFalse(match_lead('我想去南京','我想去武汉玩几天'))
        self.assertFalse(match_lead('我没去过上海','我去过上海好几次'))
        self.assertFalse(continues('她在找我','她在找我的哥哥',4))


    def cases(self,pairs):
        for text,goal in pairs:
            with self.subTest(text=text):
                actual,trace=self.e.analyze(text)
                self.assertNotIn('fallback',trace)
                self.assertEqual(split(actual)[0],split(goal)[0])

    def test_explanatory_restart(self):
        self.cases([('我认识，我最近认识了一个同事。','我最近认识了一个同事。'),
                    ('我听说，我听说他准备回老家。','我听说他准备回老家。'),
                    ('他忘了，他好像忘了钥匙放在哪儿了。','他好像忘了钥匙放在哪儿了。')])

    def test_disambiguate_subject(self):
        self.cases((x,x) for x in ('我哥，我大学的哥们昨天来了。','我之前，我现在没有时间了。',
            '他说他周五要走，我说我也周五要走。','我妹妹在门口，我妹妹的朋友在楼上。'))

    def test_no_change_to_sensitive_values(self):
        self.cases((x,x) for x in ('转账给小张，不对，小李，口误，小王。','门牌号二十二十室。',
            '不要设置成红色，不对，绿色，不对，蓝色。','房租是三千元，不对，三千五，口误，四千元。',
            '孩子今年三岁，三岁就会游泳了。','手套选白色，不对，黑色，不对，明天。'))

    def test_linked_amendments(self):
        self.cases([('我们先去书店，不对，去饭馆，哦不，去海边。','我们去海边。'),
                    ('报告约在早上七点，不对，八点，更正一下，九点。','报告约在早上九点。'),
                    ('想喝果汁，不对，想喝红茶，哦不，还是想喝绿茶。','想喝绿茶。')])

    def test_context_and_pauses(self):
        from revision11 import chain
        from roles11 import anchored
        self.assertEqual(anchored('他喜欢','他一直喜欢爬山')[1],'insertion')
        self.assertFalse(anchored('他喜欢','他不喜欢爬山'))
        w,m=split('饮料选苹果汁，不对，牛奶，口误，咖啡。')
        g=[None]*len(w)
        g[6]=4000
        self.assertFalse(chain(w,m,g,lambda a,b:1.1))


    def test_no_restoration_in_original_word(self):
        from context12 import senses
        for w in ('语音输入','重试间隔','手机的麦克风','连接超时','录音按钮'):
            self.assertFalse(any(e.target in w for _,_,e in senses(w)),w)

    def test_minimal_pairs(self):
        for t in ('我喜欢写旅行日记。','她把网址链接复制到了群里。',
                  '要先把车停到高速服务区。','超市有自助结账机。',
                  '他抱着课本在说话。','同事告诉我网络连接有问题。',
                  '现在讨论的是语言模型。','后台那个进程快结束了。'):
            self.assertEqual(split(self.e.polish(t))[0],split(t)[0],t)

    def test_repeated_turns(self):
        for a,b in (('你来过。','你来过吗？'),('别动！','别动！'),
                    ('我答应。','我答应的条件是明天见面。'),
                    ('我做完了。','我做完了才想起来这件事。')):
            x=a+' '+b
            items=[dict(text=a,start=0,end=1320),dict(text=b,start=1780,end=3900)]
            for args in ({},{'segments':items}):
                self.assertEqual(split(x)[0],split(self.e.polish(x,**args))[0])

    def test_never_leak_query(self):
        s='请帮我找一下服务器的运行日记。'
        v=self.e.polish(s)
        self.assertNotIn('校验',v)
        self.assertNotIn('相关',v)
        self.assertIn('日志',v)

    def test_weak_slot_is_rejected(self):
        from context12 import verify_slots
        from collections import Counter
        w,m=split('遇到了化学反映。')
        stats=Counter()
        probe=lambda *args: ([[0,2,'校验',.98]],np.zeros((10,3)))
        self.assertEqual(list(verify_slots(w,m,probe,stats)),[])
        self.assertEqual(stats['uncertain'],1)

    def test_separate_questions_and_restarts(self):
        for s in ('他没来。他没来吗？','是三百份还是三十份，我没听清。','你拿到了。你拿到了就回电。'):
            self.assertEqual(split(s)[0],split(self.e.polish(s))[0])

    def test_invalid_slot(self):
        from lexicon12 import ENTRIES
        from prompt12 import lexical_query
        with self.assertRaises(ValueError):
            lexical_query(*split('没有这个短语'),0,ENTRIES[0],self.e.fast.vocab)

    def test_immutable_risks(self):
        from context12 import safe_change
        self.assertFalse(safe_change('端口号是7443','端口号是7443和80'))
        self.assertFalse(safe_change('你不需要','你需要'))
        self.assertFalse(safe_change('用只读模式','用只读模式并执行程序'))
        self.assertTrue(safe_change('如何获取访问全线','如何获取访问权限'))

    def test_fresh_audio_id(self):
        import hashlib
        from collections import Counter
        from phonetic13 import evidence
        raw=tone(800)
        row=dict(i=0,id=hashlib.sha256(b'v13:0:12800:'+raw).hexdigest(),heard=['苹果','苹果'])
        parts=[dict(start=0,end=800,text='苹果')]
        stats=Counter()
        self.assertEqual(evidence(parts,raw,dict(acoustic=[row]),stats)[0],('苹果','苹果'))
        self.assertEqual(evidence(parts,bytes(len(raw)),dict(acoustic=[row]),stats),{})
        self.assertEqual(stats['staleAudio'],1)
        self.assertEqual(evidence(parts,raw,dict(acoustic=[dict(row,heard=['苹果'])]),stats),{})

    def test_proposals_need_anchors(self):
        from phonetic13 import difference
        self.assertTrue(difference('今天阳光很灿烂',('今天阳光很灿岚',)))
        self.assertFalse(difference('不要删掉内容',('删掉内容','第三个说话人')))
        self.assertFalse(difference('版本号是1.3',('版本号是1.8',)))
        self.assertFalse(difference('可以休息了',('可以休息了再等等',)))

    def test_vocabulary_and_ambiguity(self):
        from phonetic13 import term_map
        i=self.e.index
        self.assertEqual(i.distance('图书馆','图书管'),0)
        self.assertGreater(i.distance('图书馆','同学会'),1)
        self.assertEqual(len(term_map(i,['图书馆','图书管'])[i.read('图书馆')]),2)
        self.assertIn('数据集',term_map(i,[],'查看数据集。这个数据集在本地。')[i.read('数据集')])
        self.assertFalse(term_map(i,['空',None,33,'a.png']))

    def test_low_frequency_forms(self):
        from collections import Counter
        i=self.e.index
        for x in ('新闻报道提到了波兰的旅游业','我们使用汉字输入','天气很好','这是阿富汗的故事'):
            self.assertFalse(list(i.offers(x,(),{},Counter())))

    def test_acoustic_consensus(self):
        from collections import Counter
        src='这条高速公露需要维修'
        y='这条高速公路需要维修'
        possible=lambda views:list(self.e.index.offers(src,views,{},Counter()))
        self.assertTrue(any(t[-1]=='复听' for t in possible((y,y))))
        self.assertFalse(any(t[-1]=='复听' for t in possible((y,src))))

    def test_context_seams(self):
        from seams13 import changes
        from collections import Counter
        def attempt(a,b,g=320):
            parts=[dict(text=a,start=0,end=1000),dict(text=b,start=1000+g,end=2100+g)]
            return changes(parts,lambda *args:1.,Counter())
        self.assertTrue(attempt('他准备','他打算去趟市场'))
        self.assertFalse(attempt('你准备','他准备在家休息'))
        self.assertFalse(attempt('他准备','他准备在家休息',3800))
        self.assertFalse(attempt('他说了','他说了以后我会找他'))
        self.assertFalse(attempt('他准备','他不准备去市场'))

    def test_confirm_twice(self):
        from seams13 import chain
        self.assertEqual(chain('花瓶选白色，不对，选红色。','口误，选橘色。'),'花瓶选橘色。')
        for s,t in [('转账给朋友，不对，转账给同学。','说错了，转账给同事。'),
                    ('买三个，不对，买四个。','口误，买两个。'),
                    ('客厅用蓝色，不对，用白色。','卧室用灰色。'),
                    ('不同意，不对，选绿色。','不对，选黄色。')]:
            self.assertIsNone(chain(s,t))

    def test_never_replace_unclear_anchors(self):
        from thirteenth import assemble
        parts=[dict(text='听说'),dict(text='听说明天有雨')]
        self.assertIsNone(assemble('听说好像听说明天有雨',parts,{0:''}))
        self.assertEqual(assemble('听说 听说明天有雨',parts,{0:''}),'听说明天有雨')


    def test_keep_existing_edits(self):
        from thirteenth import overlay
        from collections import Counter
        stats=Counter()
        cases=[{'text':'网络等待超市。'},{'text':'修理洗衣几。'}]
        final='网络等待超时。修理洗衣几！'
        self.assertEqual(overlay(final,cases,{0:'网络等待抄市。',1:'修理洗衣机。'},stats),
                         '网络等待超时。修理洗衣机！')
        self.assertEqual(stats['conflictSkipped'],1)
        self.assertEqual(overlay('甲乙甲乙', [{'text':'甲乙'}], {0:'甲以'},stats),'甲乙甲乙')
        self.assertEqual(overlay('端口45。',[{'text':'端口45'}],{0:'端口48'},stats),'端口45。')

    def test_grammatical_word_edges(self):
        for x in ('群里发的链接好像失效了。','他在初中及以前学过画画。','你可以问他们他们想什么时候出发。','当个什么什么主任。'):
            self.assertEqual(split(x)[0],split(self.e.polish(x))[0])


    def test_ambiguous_guard(self):
        from senses14 import candidates
        self.assertFalse(list(candidates('他说的原话是过来托运行礼。')))
        self.assertFalse(list(candidates('托运行李前顺手向门卫鞠躬。')))
        self.assertFalse(list(candidates('马上到了。今天去行礼。')))
        self.assertTrue(list(candidates('航站楼可以托运行礼。')))

    def test_reverse_vote(self):
        text='航站楼可以托运行礼。'
        with patch.object(self.e,'confidence',return_value=.95):
            self.assertEqual(self.e.polish(text),text)
        with patch.object(self.e,'confidence',return_value=.1):
            self.assertEqual(self.e.polish(text),text)

    def test_review_constraints(self):
        parts=[dict(text='这次讨论涉及行李的事情',start=1000*k,end=1000*k+920) for k in range(6)]
        self.assertEqual(len(self.e.plan(parts,9)),3)
        self.assertEqual(len(self.e.plan(parts,9,1200)),1)
        self.assertEqual(self.e.plan(parts,0),[])
        self.assertEqual(self.e.plan(parts[::-1]),[])
        self.assertEqual(self.e.plan([dict(parts[0],end=float('nan'))]),[])
        self.assertEqual(self.e.plan([dict(parts[0],text='验证码是123456，行李')]),[])
        self.assertEqual(self.e.plan([dict(parts[0],text='这里原文是请帮我托运行礼。')]),[])

    def test_never_modify_key_fields(self):
        for text in ['不许提交，订单号为T32081。','这是测试，请原样保留报销发飘。','“车里装上邮箱”请逐字记录。']:
            got=self.e.polish(text)
            if 'T32081' in text:
                self.assertIn('T32081',got)
                self.assertEqual(got.replace('为 T32081','为T32081'),text)
            else:
                self.assertEqual(got,text)

    def test_audio_substitution_guards(self):
        from fourteenth import alternatives
        for word,target in [('我打算回家找他吃饭','我打算回家找她吃饭'),('版本是2.5.8','版本是2.5.9'),
                            ('请不要发送这个指令','请现在发送这个指令')]:
            self.assertFalse(list(alternatives(self.e.index,word,[target,target])))


    def test_review_repetition_protection(self):
        from select14 import contraction
        self.assertEqual(contraction('技术人员收集收集的资料。'),'技术人员收集的资料。')
        for t in ('今天想要研究研究这个问题','天气特别特别好','我希望你考虑考虑他的想法',
                  '会议上核对核对的订单号为32081','有人要求不要改变改变的部分',
                  '他提醒提醒，他提醒提醒','后来很多很多的声音','麻烦检查检查的部分'):
            self.assertIsNone(contraction(t),t)

    def test_reviewed_duplicate_requires_agreement(self):
        from hashlib import sha256
        x='技术人员收集收集的资料。'
        p=[dict(text=x,start=0,end=1200)]
        raw=bytes(38400)
        sig=sha256(b'v13:0:19200:'+raw).hexdigest()
        y='技术人员收集的资料'
        from thirteenth import Editor as Prior
        with patch.object(Prior,'analyze',return_value=(x,{})):
            for tag,other,changed in [(sig,x,False),(sig,y+'库',False),('stale',y,False),(sig,y,True)]:
                out,_=self.e.analyze(x,segments=p,pcm=raw,reviews={'acoustic':[dict(i=0,id=tag,heard=[y,other])]})
                self.assertEqual(out,y+'。' if changed else x)

    def test_open_without_lexical_rules(self):
        from collections import Counter
        s=self.e.semantic
        self.assertEqual(s.repair('他的账户余鹅不足。',Counter()),'他的账户余额不足。')
        self.assertEqual(s.repair('我用手记拍了一张照片。',Counter()),'我用手机拍了一张照片。')
        self.assertEqual(s.repair('这是他写的旅行手记。',Counter()),'这是他写的旅行手记。')

    def test_semantic_veto(self):
        from collections import Counter
        from semantic15 import admissible
        for a,b in [('我没有报名','我已经报名'),('我不要了','我要'),('订购三份','订购二份'),
                    ('交给他','交给她'),('请发送','请删送')]:
            self.assertFalse(admissible(a,b))
        for x in ['原文是“他的账户余鹅不足。”','她的笔名叫余鹅。','文件名是今年的余鹅.txt','蓝天的拼音怎么写？']:
            self.assertEqual(self.e.semantic.repair(x,Counter()),x)

    def test_custom_term_not_replaced(self):
        from collections import Counter
        s='我用手记拍了一张照片。'
        self.assertEqual(self.e.semantic.repair(s,Counter(),['手记']),s)

    def test_semantic_failure_safe(self):
        from fourteenth import Editor as Old
        with patch.object(Old,'analyze',return_value=('基础结果',{})),patch.object(self.e.semantic,'repair',side_effect=ValueError):
            result,stats=self.e.analyze('今天我有点累了。')
            self.assertEqual(result,'基础结果')
            self.assertEqual(stats['semanticFallback'],1)

    def test_omission(self):
        from collections import Counter
        from hashlib import sha256
        from fourteenth import Editor as Old
        x='我在图书里借了很多书'
        y='我在图书馆里借了很多书'
        p=[dict(text=x,start=0,end=1200)]
        raw=bytes(38400)
        sig=sha256(b'v13:0:19200:'+raw).hexdigest()
        with patch.object(Old,'analyze',return_value=(x,{})):
            for tag,alt,want in [(sig,y,True),(sig,x,False),('old',y,False)]:
                got,st=self.e.analyze(x,segments=p,pcm=raw,reviews={'acoustic':[dict(i=0,id=tag,heard=[y,alt])]})
                self.assertEqual(got,y if want else x)
        for a,b in [('明天需要交资料','明天不需要交资料'),('请保留原文的说法','请保留原文中的说法'),
                    ('他们会准备材料','他们会准备三材料'),('这个问题我已经问了','这个问题我已经问了吧')]:
            self.assertEqual(self.e.semantic.restore(a,[b,b],Counter()),a)

    def test_reject_bad_shape(self):
        s=self.e.semantic.load()
        for batch in [[],[[2]+[5]*96+[3]],[[2,5,6]],[[3,7,3]]]:
            with self.assertRaises(ValueError):s.predict(batch)

    def test_review_extensions(self):
        from collections import Counter
        for x,y in [('今天骑自车去公司上班','今天骑自行车去公司上班'),
                    ('他从口袋拿出来钥匙','他从口袋里面拿出来钥匙'),
                    ('早晨起床后先刷牙再洗','早晨起床后先刷牙再洗脸')]:
            counts=Counter()
            self.assertEqual(self.e.semantic.restore(x,[y,y],counts),y)
            self.assertEqual(counts['recoveredCharacters'],len(y)-len(x))
            self.assertEqual(self.e.semantic.restore(x,[y,x],Counter()),x)

    def test_disallow_side_speech(self):
        from collections import Counter
        for x,y in [('刚才我们聊到了天气','刚才我们聊到了天气大家好'),
                    ('我们明天会开会','我们明天不会开会'),
                    ('明天我们可以去游泳','明天我们不可以去游泳'),
                    ('要把钱给他保管','要把钱给他们保管'),
                    ('注意保管这张卡','注意保管这张卡密码'),
                    ('你们明天回家','你们明天三点回家'),
                    ('请把资料交给老师','请把资料交给王老师'),
                    ('在书柜里放好课本','在书柜里放好课本视频开始了')]:
            self.assertEqual(self.e.semantic.restore(x,[y,y],Counter()),x)

    def test_recovery_is_bound_to_audio(self):
        from hashlib import sha256
        x='他从口袋拿出来钥匙'
        y='他从口袋里面拿出来钥匙'
        parts=[dict(start=0,end=1800,text=x)]
        pcm=tone(1800)
        token=sha256(b'v13:0:28800:'+pcm).hexdigest()
        for h,alt,valid in [(token,y,True),('old',y,False),(token,x,False)]:
            views=dict(acoustic=[dict(id=h,i=0,heard=[y,alt])])
            _,st=self.e.analyze(x,segments=parts,pcm=pcm,reviews=views)
            self.assertEqual(bool(st.get('complexRestored')),valid)

    def test_boundary_position_and_lexical_restore(self):
        import numpy as np
        s=self.e.semantic.load()
        x='从地站出来再往前走'
        _,h=s.hidden([s.encode(x)])
        p,w=s.boundaries([z[0] for z in h])
        self.assertEqual(int(p[2:-1].argmax()+2),2)
        self.assertAlmostEqual(float(w[2].sum()),1.,places=5)
        self.assertIn('地铁站',self.e.polish(x))
        self.assertIn('自行车',self.e.polish('今天骑自车去公司上班'))
        self.assertNotIn('铁',self.e.analyze(x,terms=['地站'])[0])

    def test_invalid_backend(self):
        with self.assertRaises(ValueError):Editor(MODEL,backend='imaginary')

    def test_cannot_review_bad_ranges(self):
        item=dict(text='从地站出来再往前走',start=0,end=3300)
        self.assertEqual(self.e.plan([item])[0]['reason'],'omission')
        for invalid in [dict(item,end=3000),dict(item,start=3500,end=float('nan'))]:
            self.assertFalse(self.e.plan([item,invalid]))
        self.assertFalse(self.e.plan([item],audio_ms=500))

    def test_recovery_validates_onnx_and_head(self):
        from backend16 import read_asset
        for file in ['layout.json','recovery.npz']:
            with self.assertRaises(ValueError):
                read_asset(MODEL,{'files':{file:'wrong'}},file)


    def test_stream_clipping_filters(self):
        from loss16 import proposals
        self.assertTrue(proposals('我们准备去博参观','我们准备去博物馆参观',False))
        self.assertFalse(proposals('我们准备去博参观','我们准备去博物馆参观',True))
        for draft,heard in [('明天一起去听讲座','明天一起去听讲座。下课了'),
                       ('这个月的房租是','这个月的房租是三千'),
                       ('这次我们准备','这次我们准备取消'),
                       ('这次活动可以','这次活动可以删除')]:
            self.assertFalse(proposals(draft,heard,True))

    def test_stream_unknown_loss(self):
        from loss16 import repair
        from collections import Counter
        from hashlib import sha256
        x='我们准备去博参观'
        y='我们准备去博物馆参观'
        pcm=tone(1800)
        token=sha256(b'v13:0:28800:'+pcm).hexdigest()
        views=dict(acoustic=[dict(id=token,i=0,heard=[y,y])])
        for flag,kind in [(False,'internal'),(True,'unavailable'),(True,'tail'),(1,'internal')]:
            parts=[dict(start=0,end=1800,text=x,truncated=flag,loss=kind)]
            self.assertEqual(repair(self.e.semantic,x,x,parts,pcm,views,Counter()),x)
        p=[dict(start=0,end=1800,text=x,truncated=True,loss='internal')]
        self.assertEqual(repair(self.e.semantic,x,x,p,pcm,views,Counter()),y)
        self.assertEqual(repair(self.e.semantic,x,x,p,bytes(len(pcm)),views,Counter()),x)
        self.assertEqual(repair(self.e.semantic,x,x+x,p,pcm,views,Counter()),x+x)

    def test_fail_open_on_optional_cuda_error(self):
        from backend16 import Provider
        import sys,types
        def offline(*args):raise RuntimeError('test device not ready')
        provider=Provider(MODEL,self.e.config,2,'auto')
        optional=types.SimpleNamespace(CUDA=offline)
        with patch.dict(sys.modules,{'cuda16':optional}):
            provider.load()
        self.assertEqual((provider.device,provider.failures),('cpu',1))
        self.assertEqual(provider.run(np.array([[2,8,3]],dtype=np.int64))[0].shape,(1,3,7374))

    def test_fallback_after_device_lost(self):
        from backend16 import Provider
        import types
        def fail(ids):raise RuntimeError('GPU lost')
        p=Provider(MODEL,self.e.config,2,'auto')
        p.engine=types.SimpleNamespace(run=fail)
        p.device='cuda'
        self.assertEqual(p.run(np.array([[2,5,3]],dtype=np.int64))[0].shape,(1,3,7374))
        self.assertEqual((p.device,p.failures),('cpu',1))
        p.request='cuda'
        p.engine=types.SimpleNamespace(run=fail)
        p.device='cuda'
        with self.assertRaises(RuntimeError):
            p.run(np.array([[2,5,3]],dtype=np.int64))


    def test_optional_faithful_mode(self):
        from faithful16 import decision
        self.assertEqual(decision('我的年龄是二十岁','我的年龄是20岁。',{}),'keepQuantity')
        self.assertEqual(decision('等等等等我还没说完','等等我还没说完。',{}),'keepSpoken')
        self.assertFalse(decision('嗯可以开始了','可以开始了。',{}))
        self.assertFalse(decision('明天去儿童医看病','明天去儿童医院看病。',dict(textRestored=1)))

    def test_consensus_does_not_inject_commands(self):
        from speechvote16 import changes
        for a,b in [('今天我可以离开了','今天我不可以离开了'),
                    ('我明天给他发信息','我明天给她发信息'),
                    ('这个月已经卖出三个','这个月已经卖出五个')]:
            self.assertFalse(changes(a,b))


if __name__=='__main__':
    unittest.main()
