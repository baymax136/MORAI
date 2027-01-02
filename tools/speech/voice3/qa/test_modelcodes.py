"""Offline regression for spoken codes. All search replies are test doubles."""
from pathlib import Path
import sys
import time
from types import SimpleNamespace
from threading import Event
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import modelcodes as codes
import termsearch as terms
from editor import Editor
from notation import surface
from voice import Voice


SOURCE = '小米的信号增强芯片澎湃T E S。'
TARGET = '小米的信号增强芯片澎湃T1S。'
PCM = b'\x00\x13\x00\xed'*24000


def replies(provider,query):
    if query=='小米澎湃TES':
        return ('小米澎湃系统','小米澎湃T1')
    if query=='小米澎湃T1S':
        return ('小米澎湃 T1S 信号增强芯片','小米澎湃t1s性能')
    return ()


class SpokenIdentifiers(unittest.TestCase):
    def test_spoken_digits_are_local_and_idempotent(self):
        for raw,desired in (
            ('对比苹果 M 一和 M 二芯片。','对比苹果 M1和 M2芯片。'),
            ('索尼 A 七 M 四相机。','索尼 A7M4相机。'),
            ('Sony A 七 M 四相机。','Sony A7M4相机。'),
            ('英伟达H一零零显卡。','英伟达H100显卡。'),
            ('这是 Apple M 一芯片。','这是 Apple M1芯片。'),
            ('用的是戴尔显示器 U 二 七 二 三。','用的是戴尔显示器 U2723。'),
            ('佳能 R 一和 R 三相机。','佳能 R1和 R3相机。'),
            ('英特尔网卡 I 二二六 V。','英特尔网卡 I226-V。'),
            ('小米澎湃T二S芯片。','小米澎湃T2S芯片。'),
            ('英伟达H零零七显卡。','英伟达H007显卡。'),
            ('小米玄阶O三。','小米玄戒O3。'),
        ):
            with self.subTest(raw=raw):
                self.assertEqual(surface(raw,speech=True),desired)
                self.assertEqual(surface(desired,speech=True),desired)
                self.assertIsNone(codes.suspect(raw))

    def test_literals_whole_numbers_and_other_contexts(self):
        for text in ('会议在 A 一楼。','苹果 M 一定要选好芯片。','我要买苹果手机一台。','M 一。','小米芯片A一点五。','小米的芯片A一万个。',
                     '索尼 A 一号会议室。','网卡只能用PCIe。','这台相机是索尼 A1M2。','网卡驱动更新。','玄阶零三。',
                     '照读索尼 A 一相机。','我说的是字母 E。','苹果的手机 CPU 一台。','客户说要 T E S。'):
            with self.subTest(text=text):
                self.assertEqual(codes.render(text),text)
                self.assertIsNone(codes.suspect(text))
        self.assertEqual(codes.render(SOURCE),SOURCE)
        self.assertEqual(surface(SOURCE,speech=False),SOURCE)
        self.assertEqual(surface('苹果M一芯片',speech=True,brand=False),'苹果M一芯片')
        self.assertEqual(surface('苹果M一芯片',speech=True,terms=('M一',)),'苹果M一芯片')

    def test_only_one_sound_slot_and_fixed_public_query(self):
        for text,query in (
            (SOURCE,('小米澎湃TES','小米澎湃T1S')),
            ('澎湃T E S是小米的信号增强芯片。',('小米澎湃TES','小米澎湃T1S')),
            ('澎湃T E S芯片。',('澎湃TES','澎湃T1S')),
            ('澎湃T.E.S。',('澎湃TES','澎湃T1S')),
            ('小米澎湃 T.E.S。',('小米澎湃TES','小米澎湃T1S')),
            ('苹果ME芯片。',('苹果ME芯片','苹果M1芯片')),
            ('索尼 A E M 二 相机。',('索尼AEM2','索尼A1M2')),
            ('英伟达 H 1 O 0 显卡。',('英伟达H1O0','英伟达H100')),
            ('这张显卡是 RTX 4O80。',('显卡RTX4O80','显卡RTX4080')),
            ('网卡型号是 RTL 八 E 二五 B。',('网卡RTL8E25B','网卡RTL8125B')),
            ('这张三星显卡型号是Ｚ Ｅ Ｘ。',('三星ZEX','三星Z1X')),
        ):
            with self.subTest(text=text):
                item=codes.suspect(text)
                self.assertIsNotNone(item)
                self.assertEqual(item.queries,query)
                self.assertTrue(all(codes.PUBLIC.fullmatch(q) for q in query))
                self.assertEqual(len(item.original),len(item.proposed))
                self.assertEqual(sum(a!=b for a,b in zip(item.original,item.proposed)),1)
        for text in ('请记录 T E S。','天马的 T E S 芯片。','苹果 ME。','苹果手机IMEI。','苹果手机 USB。','苹果手机 CPU。','索尼 A1M3 相机。',
                     '小米澎湃 T E S 芯片和小米澎湃 G E 芯片。','英伟达 O100 显卡。','小米的信号增强芯片澎湃T E S三层。',
                     '显示器序列号是苹果ME芯片。','小米澎湃T1S芯片。','小米的澎湃 T E S 是三个字母。',
                     'T E S 是战队。','这不是小米的信号增强芯片澎湃TES。','苹果 ME 芯片，不对，是 M2。',
                     '小米澎湃T.E.S.txt','苹果 M.E 版芯片。','苹果ME.2芯片','澎湃T.E.S是个缩写。','T.E.S。'):
            self.assertIsNone(codes.suspect(text),text)
        dotted='澎湃 T.E.S。'
        self.assertEqual(codes.suspect(dotted).substitute(dotted),'澎湃 T1S。')
        self.assertTrue(codes.label(dotted))
        command='请分析小米澎湃 T E S 芯片的性能。'
        self.assertFalse(codes.label(command))
        for protected in ('TES','tes','T E S','T1S','t 1s'):
            self.assertIsNone(codes.suspect(SOURCE,(protected,)))

    def test_short_label_does_not_invoke_another_editor(self):
        engine=SimpleNamespace(chat=lambda *args,**kwargs:self.fail('redundant generation'))
        for sample,expected in (
            ('这款相机叫索尼 A 七 M 四。','这款相机叫索尼 A7M4。'),
            ('这是苹果 M1 芯片。','这是苹果 M1 芯片。'),
            ('这颗芯片是小米澎湃 T E S。','这颗芯片是小米澎湃 T E S。'),
            ('介绍一下英伟达 H 一零零 显卡。','介绍一下英伟达 H100 显卡。'),
        ):
            with self.subTest(sample=sample):
                out=Editor(engine).write(sample,mode='edit',speech=True)
                self.assertEqual((out['mode'],out['text']),('direct',expected))
        for sample in ('这是索尼 A7M4 相机，不对，是 A7M3。','比较小米澎湃 T1S 和 T2S 芯片。',
                       '这是小米澎湃T1S芯片，需要保留数字。','这款处理器是苹果 M2，不是 M1。',
                       '明天测试英伟达 H100 显卡。','请不要测试苹果 M1 芯片。','苹果 M1芯片\n用于展示。'):
            self.assertFalse(codes.label(sample),sample)

    def test_repeated_models_cannot_be_dropped_or_reordered(self):
        for text,changed in (
            ('小米澎湃TES和T1S芯片。','小米澎湃T1S和TES芯片。'),
            ('小米澎湃 T E S 不是 TES 芯片。','小米澎湃 TES 芯片。'),
            ('对比苹果 M1和 M2芯片。','对比苹果 M2芯片。'),
            ('索尼 A7M4 相机。','索尼 A7M4A 相机。'),
        ):
            with self.subTest(text=text):
                check=codes.signature(text)
                self.assertIsNotNone(check)
                self.assertTrue(check(text.replace(' ','')))
                self.assertFalse(check(changed))
        self.assertIsNone(codes.signature('把结果发给销售部。'))
        source='小米澎湃 T E S 不是 T E S。'
        with patch('editor.revision.reassign',return_value='小米澎湃不是 T E S。'):
            result=Editor(None).write(source,speech=True,mode='edit')
            self.assertEqual(result['text'],source)
            self.assertEqual(result['mode'],'review')

    def test_never_send_a_sentence_even_with_a_familiar_prefix(self):
        with patch.object(terms.http.client,'HTTPSConnection') as opened:
            for text in (SOURCE,'苹果ME芯片请再核对','索尼A1M2\n','小米HE100芯片参数','苹果ME芯片/私有','网卡RTL1234567890'):
                self.assertEqual(terms.search('bing',text),())
            opened.assert_not_called()


class Acoustic(unittest.TestCase):
    def test_only_the_original_short_segment_can_be_replayed(self):
        worker=Voice(Path(__file__).parent,lambda e:None)
        self.addCleanup(worker.close)
        worker.audio=SimpleNamespace(rec=None,vad=None,close=lambda:None)
        worker.handle(dict(op='begin',mode='auto',onlineTerms=True,id=11))
        turn=worker.turn
        turn.parts=['介绍一下这款手机。',SOURCE,'它的信号怎么样？']
        source='\n'.join(turn.parts)
        turn.buf.extend(PCM*3)
        turn.spans=[(i*len(PCM),(i+1)*len(PCM)) for i in range(3)]
        item,local,segment,start,end=worker._model_span(source)
        self.assertEqual(segment,SOURCE)
        self.assertEqual((start,end),(len(PCM),2*len(PCM)))
        self.assertEqual(local.substitute(segment),TARGET)
        self.assertEqual(item.substitute(source),source.replace(SOURCE,TARGET))
        self.assertIsNone(worker._model_span(source.replace('介绍','解释')))
        self.assertIsNone(worker._model_span('内部，'+source))
        turn.spans[1]=(0,len(PCM)*3)
        self.assertIsNone(worker._model_span(source))
        turn.spans[1]=(-2,4)
        self.assertIsNone(worker._model_span(source))

    def test_two_aligned_numeric_cuts_are_required(self):
        item=codes.suspect(SOURCE)
        stem='小米的信号增强芯片澎湃'
        for endings,score in [
            (('T一','T1','T'),1),(('TES','T幺','T1'),0),(('TE','T一','T一'),0),
            (('T一','T1','TE'),0),(('T1','T一','T2'),0),(('T1','T一','T1S'),1),
            (('T2','T1','T1'),0),(('T一','T二'),0),(('T一','T'),0),
            (('T','T幺','T1'),0),(('T','T1','TE'),0),
            (('T','T','T'),0),(('TES','TES','TES'),0),
            (('T.E.S','T.E.S','T.E.S'),0),(('T一','G一'),0),
        ]:
            with self.subTest(endings=endings):
                lengths=[]
                def hear(pcm):
                    lengths.append(len(pcm))
                    return stem+endings[len(lengths)-1]+'。'
                self.assertEqual(codes.acoustic(item,SOURCE,PCM,hear),score)
                self.assertEqual(len(lengths),len(set(lengths)))
                self.assertLessEqual(len(lengths),3)
        self.assertFalse(codes.acoustic(item,SOURCE,PCM,lambda _: '其他人的芯片T一。'))
        self.assertFalse(codes.acoustic(item,SOURCE,b'\0'*10000,lambda _: self.fail('static')))

    def test_new_prefix_with_no_catalogue_entry(self):
        text='三星的电池管理芯片Z E X。'
        item=codes.suspect(text)
        self.assertEqual(codes.acoustic(item,text,PCM,lambda _: '三星的电池管理芯片Z一。'),1)
        self.assertEqual(item.substitute(text),'三星的电池管理芯片Z1X。')

    def test_medial_sound_already_includes_the_next_letter(self):
        text='小米澎湃 T E S 信号增强芯片。'
        item=codes.suspect(text)
        sequence=iter(('小米澎湃TES。','小米澎湃 T 一。','小米澎湃T1。'))
        self.assertEqual(codes.acoustic(item,text,PCM,lambda _:next(sequence)),1)
        sequence=iter(('小米澎湃TES。','小米澎湃TE。'))
        self.assertEqual(codes.acoustic(item,text,PCM,lambda _:next(sequence)),0)

    def test_full_replay_never_changes_an_existing_digit(self):
        text='索尼 A E M 二 相机。'
        item=codes.suspect(text)
        for other,score in (('索尼A1M2相机。',2),('索尼A1M3相机。',0),
                            ('索尼 A E M2 相机。',0),('佳能A1M2相机。',0)):
            seq=iter(['索尼 A 一 M 二 相机。',other])
            self.assertEqual(codes.acoustic(item,text,PCM,lambda _: next(seq)),score)


class OnlineEvidence(unittest.TestCase):
    def lookup(self,fn=replies,budget=.4):
        self.calls=[]
        def retrieve(provider,query):
            self.calls.append((provider,query))
            return fn(provider,query)
        lookup=terms.TermLookup(SimpleNamespace(),retrieve,budget)
        self.addCleanup(lookup.close)
        return lookup

    def test_checks_both_spellings_and_replays_on_cache_hits(self):
        lookup=self.lookup()
        item=codes.suspect(SOURCE)
        for i,score in enumerate([1,0,1]):
            text,stat=lookup.resolve_model(SOURCE,item,lambda:score)
            self.assertEqual(text,TARGET if score else SOURCE)
            self.assertEqual(stat['searched'],2 if not i else 0)
            self.assertEqual(stat['cached'],0 if not i else 2)
        self.assertCountEqual(self.calls,[(p,q) for p in terms.PROVIDERS for q in item.queries])
        self.assertNotIn(SOURCE,str(lookup.cache))
        self.assertNotIn(item.raw,str(lookup.cache))

    def test_other_product_with_two_full_reads_and_weak_search_support(self):
        source='苹果 M E 芯片。'
        item=codes.suspect(source)
        def retrieve(p,q):
            if q==item.queries[0]:
                return ('苹果手机','苹果电脑')
            return (q+'规格',q+'性能') if p=='baidu' else (q,)
        lookup=self.lookup(retrieve)
        self.assertEqual(lookup.resolve_model(source,item,lambda:1)[0],source)
        self.assertEqual(lookup.resolve_model(source,item,lambda:2)[0],'苹果 M1 芯片。')
        self.assertEqual(lookup.resolve_model(source,item,lambda:0)[0],source)
        self.assertEqual(len(self.calls),4)
        self.assertEqual(lookup.resolve_model(source,item,lambda:2,('M1',))[0],source)

    def test_same_queries_reuse_only_explicitly_supported_categories(self):
        def results(provider,query):
            if query.endswith('BEX'):
                return ('澎湃系统',)
            return (query+'信号增强芯片',query+'未缓存的说明')
        lookup=self.lookup(results)
        checks=[]
        def audio():
            checks.append(True)
            return 1
        for suffix,approved in (('芯片',True),('信号增强芯片',True),
                                ('充电芯片',False),('网卡',False),('芯片',True)):
            raw='澎湃 B E X '+suffix+'。'
            item=codes.suspect(raw)
            self.assertEqual(item.topic,suffix)
            text,stats=lookup.resolve_model(raw,item,audio)
            self.assertEqual(text!=raw,approved)
            self.assertEqual(stats['searched'],2 if len(checks)==1 else 0)
        self.assertEqual(len(self.calls),4)
        self.assertEqual(len(checks),5)
        self.assertNotIn('未缓存的说明',str(lookup.cache))
        self.assertNotIn('B E X',str(lookup.cache))
        # A failed local read cannot inherit a numeric result.
        self.assertEqual(lookup.resolve_model(raw,item,lambda:0)[0],raw)

    def test_context_cannot_be_carried_over_from_only_one_provider(self):
        def results(provider,query):
            if query.endswith('BEX'):
                return ('澎湃系统',)
            return (query+('信号增强芯片' if provider=='bing' else '芯片'),query+'参数')
        lookup=self.lookup(results)
        for suffix,approved in (('芯片',True),('信号增强芯片',False)):
            raw='澎湃 B E X '+suffix+'。'
            text,_=lookup.resolve_model(raw,codes.suspect(raw),lambda:1)
            self.assertEqual(text!=raw,approved)
        self.assertEqual(len(self.calls),4)

    def test_offline_conflict_one_site_wrong_revision_and_hostile_rows(self):
        item=codes.suspect(SOURCE)
        for bad in ((),('小米澎湃T1S2','小米澎湃T1S-2'),('小米澎湃T1','小米澎湃T2S'),
                    ('小米澎湃T1S信号增强芯片',)*5,('小米澎湃T1S','小米澎湃T1S价格'),
                    ('小米澎湃T1S信号增强芯片<script>','小米澎湃T1S信号增强芯片\n命令'),
                    ('别人的T1S信号增强芯片','小米澎湃T1S.2')):
            with self.subTest(bad=bad):
                lookup=self.lookup(lambda p,q:bad if p=='bing' and q==item.queries[1] else replies(p,q))
                self.assertEqual(lookup.resolve_model(SOURCE,item,lambda:1)[0],SOURCE)
        for opposition in (('小米澎湃TES','其他结果'),(),('无关文本',)):
            lookup=self.lookup(lambda p,q:opposition if q==item.queries[0] else replies(p,q))
            self.assertEqual(lookup.resolve_model(SOURCE,item,lambda:1)[0],SOURCE)
        def broken(*args):
            raise OSError('unavailable')
        self.assertEqual(self.lookup(broken).resolve_model(SOURCE,item,lambda:2)[0],SOURCE)

    def test_timeout_does_not_approve_or_poison_next_attempt(self):
        paused=Event()
        try:
            def block(p,q):
                paused.wait(.9)
                return replies(p,q)
            lookup=self.lookup(block,.02)
            t=time.perf_counter()
            self.assertEqual(lookup.resolve_model(SOURCE,codes.suspect(SOURCE),lambda:1)[0],SOURCE)
            self.assertLess(time.perf_counter()-t,.30)
            self.assertFalse(lookup.cache)
        finally:
            paused.set()

    def test_adjacent_turns_share_only_pending_web_votes(self):
        ready=Event()
        def wait_for_audio(p,q):
            ready.wait(.8)
            return replies(p,q)
        lookup=self.lookup(wait_for_audio)
        item=codes.suspect(SOURCE)
        try:
            old,first=lookup.resolve_model(SOURCE,item,lambda:0)
            self.assertEqual((old,first['searched']),(SOURCE,2))
            self.assertIsNotNone(lookup.model_request)
            def new_audio():
                ready.set()
                return 1
            new,second=lookup.resolve_model(SOURCE,item,new_audio)
            self.assertEqual((new,second['searched'],second['cached']),(TARGET,0,2))
            self.assertIsNone(lookup.model_request)
            self.assertEqual(lookup.resolve_model(SOURCE,item,lambda:0)[0],SOURCE)
            self.assertEqual(len(self.calls),4)
        finally:
            ready.set()

    def test_decisive_veto_does_not_wait_for_the_other_provider(self):
        item=codes.suspect(SOURCE)
        waiting=Event()
        released=Event()
        def fetch(provider,query):
            if provider=='baidu' and query==item.queries[0]:
                waiting.set()
                released.wait(2)
            if provider=='bing' and query==item.queries[0]:
                return (query+'芯片',)
            return replies(provider,query)
        lookup=self.lookup(fetch,.8)
        try:
            start=time.perf_counter()
            answer,_=lookup.resolve_model(SOURCE,item,lambda:1)
            self.assertTrue(waiting.wait(.2))
            self.assertEqual(answer,SOURCE)
            self.assertLess(time.perf_counter()-start,.5)
        finally:
            released.set()

    def test_early_weak_votes_can_still_support_later_full_reads(self):
        text='苹果 M E 芯片。'
        item=codes.suspect(text)
        stalled=Event()
        def fetch(provider,query):
            if query==item.queries[0]:
                stalled.wait(2)
                return ('苹果手机',)
            return (query,) if provider=='bing' else (query+'参数',query+'价格')
        lookup=self.lookup(fetch,.8)
        try:
            start=time.perf_counter()
            self.assertEqual(lookup.resolve_model(text,item,lambda:1)[0],text)
            self.assertLess(time.perf_counter()-start,.5)
            stalled.set()
            self.assertEqual(lookup.resolve_model(text,item,lambda:2)[0],'苹果 M1 芯片。')
            self.assertEqual(len(self.calls),4)
        finally:
            stalled.set()

    def test_pause_is_local_and_exact_audio_is_required_at_finish(self):
        for change in ('unchanged','different','sensitive','abort'):
            with self.subTest(change=change):
                events=[]
                lookup=self.lookup()
                worker=Voice(Path(__file__).parent,events.append)
                self.addCleanup(worker.close)
                worker.lookup=lookup
                worker.audio=SimpleNamespace(rec=None,vad=None,close=lambda:None)
                worker.handle(dict(op='begin',id=1,mode='edit',onlineTerms=True,auto=False))
                t=worker.turn
                t.buf.extend(PCM)
                t.tail=SOURCE
                t.vad=SimpleNamespace(frames=12,idle=.15,reset=lambda:None)
                with patch('speech.utter',return_value='小米的信号增强芯片澎湃T一。') as listen:
                    worker._prepare_model()
                    listen.assert_not_called()  # Backlogged audio or file playback.
                    t.started=time.perf_counter()-len(t.buf)/32000
                    t.vad.idle=.032
                    worker._prepare_model()
                    listen.assert_not_called()
                    for n,idle in enumerate((.12,.19,.25)):
                        t.vad.idle=idle
                        worker._prepare_model()
                        self.assertEqual(listen.call_count,min(n+1,2))
                    self.assertEqual(self.calls,[])
                    if change=='abort':
                        worker.handle(dict(op='abort',id=1))
                        self.assertEqual(worker.model_reads,{})
                        continue
                    source=SOURCE
                    if change=='different':
                        t.buf[350]^=1
                        listen.return_value='小米的信号增强芯片澎湃TE。'
                    if change=='sensitive':
                        source+='请不要联网。'
                    t.parts=[source]
                    t.spans=[(0,len(t.buf))]
                    item=worker._model_span(source)
                    worker._finish(source,True,time.perf_counter(),model_span=item)
                    self.assertEqual(events[-1]['text'],TARGET if change=='unchanged' else source)
                    self.assertEqual(events[-1].get('termPrefetched',0),2 if change=='unchanged' else 0)
                    self.assertEqual(len(self.calls),0 if change=='sensitive' else 4)
                    worker.clear()
                    self.assertEqual(worker.model_reads,{})

    def test_no_search_when_context_or_user_preference_says_no(self):
        lookup=self.lookup()
        for prefix in ('仅本地处理，','验证码，','请不要联网，','客户，','这是内部的，','合同，','密码，','地址，','逐字写下，','不要搜，','保留原稿，'):
            s=prefix+SOURCE
            self.assertEqual(lookup.resolve_model(s,codes.suspect(s),lambda:1)[0],s)
        for protected in ('T1S','T E S','TES','澎湃','信号增强芯片'):
            self.assertEqual(lookup.resolve_model(SOURCE,codes.suspect(SOURCE),lambda:1,(protected,))[0],SOURCE)
        self.assertEqual(self.calls,[])

    def test_complete_turn_preserves_draft_and_no_text_or_partial_lookups(self):
        lookup=self.lookup()
        events=[]
        worker=Voice(Path(__file__).parent,events.append)
        self.addCleanup(worker.close)
        worker.lookup=lookup
        worker.audio=SimpleNamespace(rec=None,vad=None,close=lambda:None)
        with patch('speech.utter',return_value='小米的信号增强芯片澎湃T一。'):
            for i,config in enumerate([{},dict(mode='exact',onlineTerms=True),
                    dict(onlineTerms=True,brand=False),dict(onlineTerms=True,terms=['TES']),
                    dict(onlineTerms=True,terms=['T1S']),dict(onlineTerms=True)]):
                worker.handle(dict(op='begin',id=1+i,mode=config.pop('mode','auto'),**config))
                worker.emit('draft',live=SOURCE)
                self.assertFalse(self.calls)
                t=worker.turn
                t.parts=[SOURCE]
                t.buf.extend(PCM)
                t.spans=[(0,len(PCM))]
                item=worker._model_span(SOURCE)
                worker._finish(SOURCE,True,time.perf_counter(),model_span=item)
                self.assertEqual(events[-1]['draft'],SOURCE)
                self.assertEqual(events[-1]['text'],TARGET if i==5 else SOURCE)
                worker.clear()
        self.assertEqual(len(self.calls),4)
        self.assertNotIn('小米澎湃TES',str(events[-1].get('termCheck')))
        worker.handle(dict(id=9,op='text',text=SOURCE,onlineTerms=True))
        self.assertEqual(len(self.calls),4)
        self.assertEqual(events[-1]['text'],SOURCE)


if __name__=='__main__':
    unittest.main()
