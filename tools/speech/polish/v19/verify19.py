"""Portable CPU contract tests. No training data, network access, test recordings or GPU required."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import hashlib,math,sys,unittest

HOME=Path(__file__).resolve().parent
MODEL=HOME/'model' if (HOME/'model/generator.json').is_file() else HOME
sys.path[:0]=[str(HOME),str(MODEL),str(HOME/'runtime'),str(HOME.parent/'morai-polish'/'runtime')]

import numpy as np
from local import Session,RequestError,playback_key,selection_key,spans,word_list,changed_terms
from polish19 import Editor,revise,competing
import audio19
from audio18 import signature
from alignment19 import Track,Alphabet
from weights19 import BUDGET,COUNT,NAME,CONFIGURATION,shapes,arrays,COUNTS,decode,MODULES
from test_audio17 import tone


class Contract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        args=SimpleNamespace(model=HOME,runtime=None,sayit=None,asr_bin=None,threads=3,backend='cpu',
                mode='faithful',draft='',terms=(),context='',wav=None,loss=None,full=False,preview=True)
        cls.worker=Session(args)
        cls.worker.start()
        cls.e=cls.worker.editor

    @classmethod
    def tearDownClass(cls):
        cls.worker.close()

    def test_manifest(self):
        config=self.e.config
        self.assertEqual((self.e.edition,config['version'],config['variant']),('1.9',)*3)
        self.assertEqual(sum(config['sizes'].values()),244927404)
        self.assertEqual(BUDGET,config['bytes'])
        self.assertEqual(sum((MODEL/key).stat().st_size for key in config['sizes']),BUDGET)
        auxiliary={'characters.json','vocab.json','readings.gz'}
        self.assertEqual(set(config['files']),set(config['sizes'])|auxiliary)
        for key in config['files']:
            buf=(MODEL/key).read_bytes()
            if key in config['sizes']:
                self.assertEqual(len(buf),config['sizes'][key])
            self.assertEqual(hashlib.sha256(buf).hexdigest(),config['files'][key])
        for name in ('polish19','text17','audio18','audio19','seams19','weights19','local'):
            self.assertTrue(Path(sys.modules[name].__file__).resolve().is_relative_to(HOME),name)

    def test_active_parameters(self):
        blob=(MODEL/NAME).read_bytes()
        self.assertEqual(len(blob),COUNT*2)
        self.assertEqual(sum(math.prod(z) for key in CONFIGURATION for z in shapes(key).values()),COUNT)
        groups=dict(arrays(blob))
        self.assertEqual(set(groups),set(CONFIGURATION))
        for key,values in groups.items():
            self.assertEqual({k:a.shape for k,a in values.items()},shapes(key))
            self.assertTrue(all(np.isfinite(x).all() for x in values.values()))
        with self.assertRaises(ValueError):
            list(arrays(blob+b'\0\0'))

    def test_lossless(self):
        blob=(MODEL/NAME).read_bytes()
        body,extra=decode(blob)
        self.assertEqual(len(body),COUNT*2)
        self.assertIn('concurrency',self.e.heads.extensions)
        rebuilt=[]
        for kind,params in self.e.heads.extensions.items():
            self.assertEqual({k:x.shape for k,x in params.items()},MODULES[kind][1]())
            self.assertEqual(sum(x.size for x in params.values()),COUNTS[kind])
            rebuilt.extend(v.astype('<f2').tobytes() for k,v in sorted(params.items()))
        self.assertEqual(b''.join(rebuilt),extra)
        for i in (4,8,12,16,257,len(blob)//2,len(blob)-1):
            altered=bytearray(blob)
            altered[i]^=128
            self.assertRaises(ValueError,decode,bytes(altered))

    def test_localized_turn(self):
        from focus19 import missing_turn
        self.assertIsNotNone(self.e.heads.absence)
        group=np.zeros((100,3),np.float32)
        missing=np.zeros((100,2),np.float32)
        self.assertIsNone(missing_turn(group,missing,7750,False))
        group[8:25,:2]=.99
        missing[63:78,0]=.98
        # Do not transfer evidence between different parts of the recording.
        self.assertIsNone(missing_turn(group,missing,7750,False))
        group[66:77,:2]=.96
        where=missing_turn(group,missing,7750,False)
        self.assertIsNotNone(where)
        self.assertTrue(4850<where.center<6010)
        mark=where.mark(7750)
        self.assertTrue(mark['manual'])
        self.assertNotIn('accepted',mark)
        self.assertEqual(sum(mark['reviewMs']),2*where.center)
        self.assertEqual(audio19.marker(1,300,mark)['kind'],'overlap')
        self.assertRaises(ValueError,missing_turn,group,missing[:-1],7750,False)
        missing[13,0]=np.nan
        self.assertRaises(ValueError,missing_turn,group,missing,7750,False)
        # A local gap must never be reinterpreted as another person.
        missing[:]=0
        missing[9:23,1]=.97
        self.assertIsNone(missing_turn(group,missing,7750,False))

    def test_cross_sentence(self):
        prompt='园区刚上线低碳技术成果转化服务平台'
        draft='我想了解低碳务平台的入驻流程。'
        output='我想了解低碳技术成果转化服务平台的入驻流程。'
        self.assertEqual(self.e.analyze(prompt+'，'+draft)[0],prompt+'，'+output)
        original=self.e.analyze(draft)[0]
        self.assertNotEqual(original,output)
        self.assertEqual(self.worker.request(dict(draft=draft,context=prompt))['text'],output)
        self.assertEqual(self.worker.request(draft)['text'],original)
        with self.assertRaises(TypeError):
            self.e.analyze(draft,context=[])

    def test_reference_only(self):
        for first,s,t in (
            ('刚刚启用了智慧医疗数据交换平台。','智慧医换平台的负责人是谁？','智慧医疗数据交换平台的负责人是谁？'),
            ('仓库要更新冷链运输监控系统。','请再检查冷链控系统的告警设置。','请再检查冷链运输监控系统的告警设置。'),
            ('系统上线了智能客服质检平台。','智能客平台的权限还没有开通。','智能客服质检平台的权限还没有开通。')):
            with self.subTest(s=s):
                self.assertEqual(self.e.analyze(s,context=first)[0],t)
                self.assertEqual(self.e.analyze(t,context=first)[0],t)

    def test_abbreviations_and_literal_intent(self):
        head='明天要介绍的主题是校园网络认证管理系统。'
        for middle,word in (
                ('还有校园管理系统。','校园管理系统'),
                ('我们平时管它叫校园管理系统。','校园管理系统'),
                ('下一段我不想念完整的名字。','认证系统'),
                ('刚才我念错了。','校园网理系统'),
                ('接下来是其他内容。','校园网理系统')):
            tail='请介绍一下'+word+'的用途。'
            prefix=head+middle
            with self.subTest(middle=middle):
                self.assertEqual(self.e.analyze(tail,context=prefix)[0],tail)
                self.assertEqual(self.e.analyze(prefix+tail)[0],prefix+tail)
        literal='请照录，校园网理系统。'
        self.assertEqual(self.e.analyze(literal,context=head)[0],literal)
        self.assertEqual(revise(self.e,literal)[0],literal)
        self.assertFalse(audio19.valid(literal))

    def test_nonadjacent_terms(self):
        lead='园区刚上线低碳技术成果转化服务平台。'
        middle=('现场会安排工程师来介绍主要功能，说明文档可以稍后再看。'
                '培训会先安排大家到接待室签到，接着去楼下参观展台，沿途可以扫码查看介绍。'
                '参观结束后请把想问的问题写在便签上，留给工作人员收集。')
        x='我想了解低碳务平台的入驻流程。'
        y=x.replace('低碳务','低碳技术成果转化服务')
        history=lead+middle
        self.assertGreater(len(history),94)
        self.assertEqual(self.e.analyze(x,context=history)[0],y)
        self.assertEqual(self.e.analyze(history+x)[0],history+y)
        self.assertEqual(self.e.analyze(history+y)[0],history+y)
        for prior in [lead+'简称低碳务平台。'+middle,history+'这是另一个项目。',
                      history+'这句话照抄。',history+'有个低碳环保服务平台。']:
            with self.subTest(prior=prior[-22:]):
                self.assertEqual(self.e.analyze(x,context=prior)[0],x)
        self.assertNotEqual(self.e.analyze(x)[0],y)
        for switch in ['再看另一套系统。','先换个话题吧。','刚才说的是另一家。']:
            full=history+switch+x
            self.assertEqual(self.e.analyze(full)[0],full)
            self.assertEqual(self.e.analyze(x,context=history+switch)[0],x)
        self.assertEqual(self.worker.request(dict(draft=x,context=history,terms=['入驻流程']))['text'],y)
        self.assertEqual(self.worker.request(dict(draft=x,context=history,terms=['低碳务平台']))['text'],x)
        self.assertEqual(self.e.analyze('请照抄原话。'+x,terms=['无关词'],context=history)[0],'请照抄原话。'+x)
        self.assertTrue(changed_terms('去博参观','去博物馆参观',('去博',)))
        self.assertFalse(changed_terms('去博参观','去博，参观。',('去博',)))
        self.assertTrue(changed_terms('丙丁戊己','丙丁戊一',('丙丁戊','戊己')))

    def test_tempo(self):
        import tempo19 as t
        source=np.rint(8800*np.sin(np.arange(16000)*np.pi/40)).astype('<i2')
        self.assertTrue(np.array_equal(t.elongate(source,1.,256),source))
        wave=source.tobytes()
        clips=list(t.elastic(wave))
        self.assertEqual(len(clips),6)
        for c,(rate,hop,method,shift) in zip(clips,t.PLANS):
            self.assertEqual(len(c)//2,round(len(source)/rate)+shift+2080)
            chunk=np.frombuffer(c,dtype='<i2')[shift:-2080]
            peak=np.argmax(np.abs(np.fft.rfft(chunk)))*16000/len(chunk)
            self.assertLess(abs(peak-200),4)
        self.assertFalse(any(np.frombuffer(c,'<i2').any() for c in t.elastic(bytes(len(wave)))))
        self.assertIsNone(t.proposal('我打算出门去散步','我大概准备出门去散步了',[(1,3,0,400)]))
        self.assertIsNone(t.proposal('出门去公园','先出门去公园上班',[(0,2,0,470)]))
        with self.assertRaises(ValueError):
            t.elongate(source,.3,256)

    def test_competing_mentions(self):
        previous='这家店的招牌叫梨花小院，附近还有一个叫礼花小院的地方。'
        x='这次我去的是礼花小院。'
        self.assertTrue(competing(x,x.replace('礼','梨'),previous))
        self.assertEqual(self.e.analyze(x,context=previous)[0],x)
        self.assertEqual(self.e.analyze(previous+x)[0],previous+x)
        a='科创中心和科技创新中心分别在东区和南区。'
        b='我现在要去科创中心。'
        self.assertEqual(self.e.analyze(b,context=a)[0],b)

    def test_deliberate_and_risky(self):
        for s in ('妈妈还说周三，不对，周四。','甲说今天，乙说不对，明天。',
                  '老师说周五，不对，周四。','请把文件发给老王，啊不，发给老李，抄送小陈。',
                  '逐字记录“明天开会，不，后天开会”。','我在，我在等，我在等他回复。',
                  '账号是 70821，不能转账。','一共两支药，啊不，三支药，剂量不变。',
                  '这两个站名都要保留，南门，不对，北门。','手机号是 137 0000 0081，不对，最后两位是 18。',
                  '如果明天不下雨就去东门，不，还是西门，如果下雨就取消。',
                  '不要把合同发给王芳，不对，别发给任何人，先存草稿。',
                  '不能退款，改口说是可以退款，这句话请保持原样。','啊，嗯。','我也不确定，就周一，不对，周二。'):
            with self.subTest(s=s):
                self.assertEqual(self.e.analyze(s)[0],s)
                self.assertEqual(revise(self.e,s)[0],s)

    def test_guard_spelling_across_locations(self):
        for a,b in (('我们去看白鹭。','走到白露路就能看见水面。'),
                    ('他一直在学园艺。','我约他去园益街吃饭。'),
                    ('上个月还在比赛划船。','就在华船路口等你。')):
            with self.subTest(term=b):
                self.assertEqual(self.e.analyze(a+b)[0],a+b)
                self.assertEqual(self.e.analyze(b,context=a)[0],b)

    def test_two_corrections(self):
        for x,y in (
            ('咱约十号，不对，十一号，也不对，是十三号，十一号我还在外地。','咱约十三号，十一号我还在外地。'),
            ('这次印三张海报，不对，印四张，右边留两指宽，不对，留三指宽。','这次印四张海报，右边留三指宽。'),
            ('订两杯热拿铁，哦不，三杯，温度我也说错了，要冰的。','订三杯冰拿铁。'),
            ('去程订周五的硬座，啊不，周六的，座位也不对，改成卧铺，返程不变。','去程订周六的卧铺，返程不变。'),
            ('带一把蓝色的雨伞，啊不，两把，颜色也不对，换成红色的。','带两把红色的雨伞。'),
            ('我们走小路吧，算了那边在施工，走大路吧，过桥以后左转。','小路那边在施工，我们走大路吧，过桥以后左转。'),
            ('这批样品后天送，算了怕过期，今天就送，先放冷藏室。','怕过期，这批样品今天就送，先放冷藏室。')):
            with self.subTest(draft=x):
                self.assertEqual(revise(self.e,x)[0],y)
                self.assertEqual(self.e.analyze(x)[0],x)

    def test_partial_or_reported(self):
        for x in (
            '老师让我们听写，桌子搬两张，哦不，搬三张，椅子搬六把，哦不，搬八把。',
            '去程订下周五的硬座，啊不，周六的，座位也不对，改成卧铺，返程不变。',
            '点两杯热拿铁，啊不，三杯，温度也说错了，要少糖的。',
            '我拿三件白色的衬衫，不对，四件，颜色也不对，问问买家再定。',
            '带两把黑色的伞，啊不，三把，颜色也不对，换成大号。',
            '原话是订两杯热拿铁，哦不，三杯，温度我也说错了，要冰的。',
            '我说的是把资料放在前台，你下班来拿，这个安排作废了吗？',
            '我要买两件蓝色衬衫，哦不，三件，颜色也换一下，红色的，前面说的也记着。'):
            with self.subTest(draft=x):
                self.assertEqual(revise(self.e,x)[0],x)

    def test_explicit_only(self):
        for s,t in (
            ('会议定在周二，不对，周三。','会议定在周三。'),
            ('我从东口进，哦不，从西口进，欸还是南口进方便，你别动。','我从南口进方便，你别动。'),
            ('帮我订一杯冰美式，不对，热的，还是冰的吧，少冰。','帮我订一杯冰美式吧，少冰。'),
            ('拿蓝的，不，红的，哎我最后选黄的，给我包起来吧。','拿黄的，给我包起来吧。'),
            ('这次聚餐我来订餐厅，啊不，小兰来订餐厅，我负责买饮料。','这次聚餐小兰来订餐厅，我负责买饮料。'),
            ('订周六的车票，不对，周日，等一下还是下周一，走高速。','订下周一的车票，走高速。'),
            ('先去一楼，哦不，去二楼，然后再去三楼。','先去二楼，然后再去三楼。')):
            with self.subTest(s=s):
                self.assertEqual(self.worker.request(s)['text'],s)
                self.assertEqual(self.worker.request(dict(draft=s,mode='explicit'))['text'],t)
                self.assertEqual(revise(self.e,t)[0],t)

    def test_correction_scope(self):
        for x,t in (
            ('先买两张票，哦不，三张，呃算了还是两张吧，小朋友不去了。','先买两张票吧，小朋友不去了。'),
            ('帮我约一个周三下午两点的会，不对，周五同一时间，线上。','帮我约一个周五下午两点的会，线上。'),
            ('我明天八点，在门口等你，等一下，应该是九点，门口没变。','我明天九点，在门口等你，门口没变。'),
            ('咖啡一杯热的中杯拿铁，啊不是，大杯，少放糖。','咖啡一杯热的大杯拿铁，少放糖。'),
            ('我想约周三不对周四下午四点','我想约周四下午四点'),
            ('先去打印店，再去银行，哎不对，先去银行再去打印店。','先去银行再去打印店。')):
            with self.subTest(x=x):
                self.assertEqual(revise(self.e,x)[0],t)
                self.assertEqual(revise(self.e,t)[0],t)
        for x in ('带两盒药，啊不，三盒，早晚各吃一次。','明天不去，不，后天也不去。',
                  '主编说把标题改成蓝色，不对，红色，副标题别动。','车次改为 G102，啊，不对，G105，还是那节车厢。',
                  '他今天先到，不，她先到，我们俩都晚一点到。','要是后面还堵车，周四先走，不对，周五再走。',
                  '周六带上相机，哦，不是，相机我自己带，你带三脚架。'):
            with self.subTest(x=x):
                self.assertEqual(revise(self.e,x)[0],x)
                self.assertEqual(self.worker.request(x)['text'],x)

    def test_reported_and_pending(self):
        cases=('师傅原本说下午两点出发，哎，不，三点。',
               '我想把墙刷成天蓝色，不对，米白色，但还得等回复。',
               '早餐买四份面包，我刚才说错了，六份，改口也要记下来。',
               '南门接你，不，北门，这只是我刚刚听到的。',
               '能不能重复一遍？去南门，不对，去北门。',
               '会场正面不对，背面才是入口，千万别去错。',
               '那台相机留给林姐，不是留给周姐。',
               '周一，哎不，周二，我说的两个日期都要留下。',
               '我去找小魏录像，不对外讲小陆。',
               '请找小林核对，哎不，小曾，如果他没时间就等明天。')
        for text in cases:
            with self.subTest(text=text):
                self.assertEqual(revise(self.e,text)[0],text)
                self.assertEqual(self.worker.request(text)['text'],text)

    def test_shared_objects(self):
        for x,y in (
                ('咱们坐高铁去苏州，我刚才说错了，动车。','咱们坐动车去苏州。'),
                ('早饭吃烧饼配牛奶，不对，三明治。','早饭吃三明治配牛奶。'),
                ('我去叫小郭开车，不对，小毕。','我去叫小毕开车。'),
                ('资料放在书桌左侧。发布前再看看。','资料放在书桌左侧。发布前再看看。'),
                ('把牌子涂成浅红色吧，不对，天蓝色。','把牌子涂成天蓝色吧。')):
            with self.subTest(x=x):
                self.assertEqual(revise(self.e,x)[0],y)
                self.assertEqual(revise(self.e,y)[0],y)
                self.assertEqual(self.worker.request(x)['text'],x)

    def test_frame_integrity(self):
        from cadence19 import intact
        from reframe19 import complete
        for pieces,answer in (
                (('要是起雾就','在山顶集合。哎不','，山顶太冷','，还是','在山脚集合','，带好外套。'),
                 '要是起雾，还是在山脚集合，山顶太冷，带好外套。'),
                (('','买两盒','饼干','，不，三盒，又来了一位，最后一共','买四盒','，别忘了拿袋子。'),
                 '又来了一位，一共买四盒饼干，别忘了拿袋子。'),
                (('等茶凉了','再喝茶','','。不好意思，我说反了，','茶要趁热喝','，路上当心。'),
                 '茶要趁热喝，路上当心。'),
                (('','东边的台灯亮着，西边的台灯灭着','','，顺序搞反了，','东边的灭着，西边的亮着','。'),
                 '东边的台灯灭着，西边的台灯亮着。')):
            with self.subTest(answer=answer):
                boundaries=tuple(np.cumsum(list(map(len,pieces)))[:-1])
                self.assertEqual(complete(''.join(pieces),boundaries,.999,-.04),answer)
                self.assertIsNone(complete(''.join(pieces),boundaries,.19,-.8))
        self.assertFalse(intact('等汤凉了再喝汤，讲反了，汤要趁热喝。','等汤凉了再趁热喝。'))
        self.assertFalse(intact('我教你做点心，讲反了，你教我。','你教我。'))
        self.assertFalse(intact('拿两盒，啊不，三盒，又来了一位，最后四盒。','拿四盒。'))

    def test_review_markers(self):
        trace=dict(reviewMs=[80,510],manual=1,important=1,listenFor='没有')
        self.assertEqual(audio19.marker(2,3000,trace),
                         dict(segment=2,startMs=3080,endMs=3510,kind='critical',listenFor='没有'))
        for label in ('三千','订单','123','他姓赵','我明天去','你们付款','<script>'):
            self.assertNotIn('listenFor',audio19.details(dict(trace,listenFor=label),32000))
        self.assertNotIn('listenFor',audio19.marker(1,0,trace,('保留词',)))
        self.assertNotIn('listenFor',audio19.marker(1,0,dict(trace,accepted=1)))
        self.assertNotIn('suggestion',audio19.details(dict(trace,suggestion='整段备选稿'),32000))

    def test_gap_does_not_overrule_the_recording(self):
        from residual19 import peak,coherent,allow,proposals
        # A temporal peak alone must not mark a clean recording.
        t=np.zeros((56,2),np.float32)
        t[8:17,1]=.96
        side=np.zeros((56,3),np.float32)
        tr=SimpleNamespace(simultaneous=side)
        x='今天发言有两部分，先讲阅读。'
        units=Alphabet(self.e.index).split(x)
        event=peak(tr,t,x,4100)
        self.assertTrue(event and event.begin<=event.center<=event.stop)
        self.assertTrue(coherent(x,[x,x],[x]*8))
        self.assertIsNone(peak(tr,None,x,4100))
        self.assertIsNone(peak(tr,t,'请转六百元到 A3。',4100))
        side[:,:2]=.99
        self.assertIsNone(peak(tr,t,x,4100))
        for bad in ('取消','不是','一千元','张先生','他们','马上','就是','可能','如果'):
            self.assertFalse(allow(x,units,8,bad),bad)
        extra='今天发言有两部分，例如，先讲阅读。'
        self.assertIn((8,'例如',2,1,3),list(proposals(x,[extra,extra],['两部分，例如，先讲阅读。'])))
        self.assertFalse(list(proposals(x,[x,x],[x]*8)))
        self.assertEqual(audio19.marker(1,250,dict(gapReview=1,manual=1,reviewMs=[0,600])),
                         dict(segment=1,startMs=250,endMs=850,kind='gap'))

    def test_mask_requires_neighbor_controls(self):
        from residual19 import acoustic
        ordinary=[2.,3.,4.,-18.,-21.]
        self.assertIsNone(acoustic(ordinary,None))
        for nearby in ([],[0.]*6,[17.]*5+[1.]):
            self.assertIsNone(acoustic(ordinary,([2.]*6,[-17.]*6,[2.]*6,nearby)))
        good=([2.]*6,[-17.]*6,[2.]*6,[16.]*6)
        self.assertEqual(acoustic(ordinary,good)['maskedDrop'],19.)
        self.assertIsNone(acoustic([2.,3.,4.,-18.,0.],good))
        self.assertIsNone(acoustic([2.,float('nan'),4.,-18.,-21.],good))

    def test_phonetic_ranker_cannot_rewrite_risky_words(self):
        from quorum19 import candidate,locate,plausible
        state=self.e.heads.choice
        self.assertIsNotNone(state)
        alpha=Alphabet(self.e.index)
        for word in '不没谁我你他她要几还':
            phone=alpha.phones(word)[0]
            if not hasattr(alpha,'joint'):
                plausible(alpha,'日','常',phone)
            self.assertNotIn(word,alpha.joint.get(phone,[]))
        for x in ('我要给吴先生支付四千元。','申请修改我的密码。','请保留原话，不要润色。'):
            self.assertEqual(list(locate(None,x)),[])
        self.assertFalse(candidate(state,np.zeros(93,np.float32),True)[-1])

    def test_distinct_ordinal(self):
        first='在线课程测评工具'
        second='在线作业测评工具'
        lead=f'候选是{first}和{second}。'
        x='请查一下在线评工具的介绍。'
        for which,target in [('前者',first),('第二个',second)]:
            c=lead+'我选'+which+'。'
            y=x.replace('在线评工具',target)
            self.assertEqual(self.e.analyze(x,context=c)[0],y)
            self.assertEqual(self.e.analyze(c+x)[0],c+y)
            self.assertEqual(self.e.analyze(y,context=c)[0],y)
        for how in ('我都要。','我没选后者。','我选第二个吗？','我选前者。还是算了。','我选后者。简称在线评工具。'):
            self.assertEqual(self.e.analyze(x,context=lead+how)[0],x)
        for literal in ('请照抄在线评工具。','请查一下在线工具的介绍。','下单购买在线评工具。'):
            self.assertEqual(self.e.analyze(literal,context=lead+'我选后者。')[0],literal)
        from refer19 import repeated_zero
        self.assertTrue(repeated_zero('精密零部件检测平台','精密零测平台'))
        for u in ('精密测平台','精密零零测平台','精密二测平台','零测平台','零件测平台'):
            self.assertFalse(repeated_zero('精密零部件检测平台',u))

    def test_short_listen_back(self):
        from auxiliary19 import caption
        alpha=Alphabet(self.e.index)
        def evidence(t):
            return [(p,.92,2+j*2)for j,p in enumerate(alpha.phones(t))]
        main='听见他们说话了。'
        question='去休假嘛'
        path=evidence(question)
        heard=[main,question+'？']*4
        tracks=[[],path]*4
        q=caption(alpha,main,heard,tracks)
        self.assertEqual(q['excerpt'],question)
        trace=dict(q,manual=1,hiddenSpeech=1,reviewMs=[500,1400],isolateMs=[400,1600])
        self.assertEqual(audio19.marker(0,0,trace)['excerpt'],question)
        for mismatch in (dict(questionViews=3),dict(separatedPhones=2),dict(separatedViews=2)):
            self.assertNotIn('excerpt',audio19.marker(0,0,dict(trace,**mismatch)))
        self.assertIsNone(caption(alpha,main,heard[:-1]+[question+'。'],tracks))
        for t in ('取消了嘛','三百元吗','别走了嘛','听见他们'):
            self.assertIsNone(caption(alpha,main,[main,t+'？']*4,[[],evidence(t)]*4))
        phrase='咱们自己打包'
        main='东西要自己打包的。'
        repeated=[phrase+'，'+phrase+'的时候。',main]*4
        paths=[evidence(phrase*2),[]]*4
        self.assertEqual(caption(alpha,main,repeated,paths)['excerpt'],phrase)
        self.assertIsNone(caption(alpha,main,repeated,[evidence(phrase),[]]*4))
        self.assertIsNone(caption(alpha,main,[phrase+'。',main]*4,paths))

    def test_disjoint_listen_back(self):
        trace=dict(reviewMs=[100,1240],manual=1,presence=1,excerpt='从路口一直往前走',
                   excerptViews=8,excerptPhones=5)
        # Never surface sensitive material, quantities, commands or a
        # guessed polarity; even a corroborated quote is not a correction.
        for term in ('订单号是二六九','我可能过几天去','银行的转账记录','这个任务不能取消',
                     '<script>',None,1,''):
            mark=audio19.marker(1,200,dict(trace,excerpt=term))
            self.assertNotIn('excerpt',mark)
        trace['excerpt']='雨终于停了下来'
        m=audio19.marker(3,400,trace)
        self.assertEqual(m['excerpt'],trace['excerpt'])
        self.assertEqual((m['startMs'],m['endMs'],m['kind']),(500,1640,'presence'))
        for extra in (dict(accepted=1),dict(manual=0),dict(presence=0),dict(excerptViews=2),
                      dict(excerptPhones=1)):
            self.assertNotIn('excerpt',audio19.marker(1,0,{**trace,**extra}))
        self.assertNotIn('excerpt',audio19.marker(1,0,trace,('雨',)))
        self.assertEqual(audio19.tag(dict(rush=1)),'rapid')

    def test_faint_end_refuses_a_collocation(self):
        from trailing19 import proposal,stable,zone
        x='大家把报表放在桌上'
        self.assertEqual(proposal(x,['然后']*3+['后']),'然后')
        for heard in (['后']*4,['然后']*2+['后']*2,['然后']*3+['就是'],
                      ['不要']*4,['他们']*4,['明天']*4,['十八']*4,['交易']*4,['然后']*3):
            self.assertIsNone(proposal(x,heard))
        self.assertIsNone(proposal('然后'+x,['然后']*4))
        edge=SimpleNamespace(side='suffix',units=0,unmatched=1,start=16000)
        t=SimpleNamespace(simultaneous=np.zeros((11,3)))
        for bad in ('你看没看这块招牌？','请把验证码发给我。','把药品留在这里。',
                    '你重复一遍这句话。','你听见四个人说“然后”。','开销是 4200 元。'):
            self.assertIsNone(zone(t,bad,edge,3800))
        self.assertTrue(stable((3.,13.,7.,5,5,6)))
        for bad in ((0.,3.,15.,6,6,6),(5.,13.,1.,6,6,6),(12.,14.,9.,3,6,6),(12.,14.,9.,6,6,2)):
            self.assertFalse(stable(bad))

    def test_same_voice_or_unfinished_turn(self):
        from presence19 import near_original,single_clause
        main='下班后就会放松'
        same='下班后就我们放松'
        self.assertTrue(near_original('就我们放松',main,[same]*2))
        self.assertFalse(near_original('就我们放松',main,[same,'打完球就我们放松']))
        self.assertFalse(single_clause('我们就可以我觉得',['我们就可以我觉得']*4,3))
        self.assertFalse(single_clause('今天雨已经停了',['今天，雨已经停了。']*4,3))
        self.assertTrue(single_clause('因为我觉得',['因为我觉得。']*4,3))

    def test_two_voices(self):
        import base64,io,wave
        from auxiliary19 import caption
        phrase='雨终于停了下来'
        alpha=Alphabet(self.e.index)
        path=[(x,.94,j*3+3) for j,x in enumerate(alpha.phones(phrase))]
        heard=[phrase+'。','大伙到楼下去。']*4
        paths=[path,[]]*4
        a=caption(alpha,'大伙到楼下去。',heard,paths)
        self.assertEqual(a['excerpt'],phrase)
        self.assertEqual(a['separatedViews'],4)
        for j in (1,3,5,7):
            leaked=heard.copy()
            leaked[j]=heard[0]
            self.assertIsNone(caption(alpha,'大伙到楼下去。',leaked,paths))
        self.assertIsNone(caption(alpha,'大伙到楼下去。',heard,paths[:2]+[[]]*6))
        self.assertIsNone(caption(alpha,'大伙到楼下去。',['别'+heard[0]]+heard[1:],paths))
        self.assertIsNone(caption(alpha,'大伙到楼下去。',['天气'+z for z in heard],paths))
        trace=dict(a,manual=1,hiddenSpeech=1,overlap=1,reviewMs=[400,1100],isolateMs=[200,1200])
        m=audio19.marker(1,0,trace)
        self.assertEqual(m['excerpt'],phrase)
        self.assertNotIn('excerpt',audio19.marker(1,0,trace,('雨',)))
        self.assertEqual(audio19.marker(3,5000,trace)['isolateMs'],[5200,6200])
        pcm=np.arange(32000,dtype='<i2').tobytes()
        old=self.worker.playback,self.worker.selection
        try:
            self.worker.playback=('<memory>',playback_key(pcm))
            self.worker.selection=('test',dict(markers=[m]),None,False)
            voices=[np.full(16000,x,'<i2') for x in (301,-281)]
            with patch('audio18.read_pcm',return_value=pcm),patch.object(self.e,'separate',return_value=voices):
                for ch in (1,2):
                    payload=dict(startMs=200,endMs=1200,channel=ch)
                    resp=self.worker.excerpt(payload)
                    with wave.open(io.BytesIO(base64.b64decode(resp['audio'])),'rb') as f:
                        self.assertEqual(f.readframes(17000),voices[ch-1].tobytes())
                for mod in ({'channel':True},{'channel':3},{'startMs':201},{'endMs':1199}):
                    self.assertRaises(RequestError,self.worker.excerpt,{**payload,**mod})
            with patch('audio18.read_pcm',return_value=pcm[::-1]):
                self.assertRaises(RequestError,self.worker.excerpt,payload)
        finally:
            self.worker.playback,self.worker.selection=old

    def test_bounded_restatements(self):
        for source,expected in (
                ('如果冷了就拿薄毯，哦应该说厚毯，窗户暂时别关。','如果冷了就拿厚毯，窗户暂时别关。'),
                ('我刚说那个方案先别用了。等下，我没表达清楚，只是封面别用，里头的内容照用。',
                 '那个方案，只是封面别用，里头的内容照用。'),
                ('展板要横着放，不对，门太窄得竖着放，别把边角碰坏了。','门太窄，展板得竖着放，别把边角碰坏了。'),
                ('蛋糕上写生日快乐，等下，这句不要，换成天天开心，后面画颗心。','蛋糕上写天天开心，后面画颗心。')):
            self.assertEqual(revise(self.e,source)[0],expected)
            self.assertEqual(self.e.analyze(source)[0],source)
            quote='原话是“'+source+'”'
            self.assertEqual(revise(self.e,quote)[0],quote)
        for text in ('如果冷了就拿薄毯，哦应该说厚毯，两个都要。','我刚说那份文件先别用了。等下，我没说清楚，这事还没定。',
                     '题字要保留原样，蛋糕上写生日快乐，等下，这句不要，换成天天开心。'):
            self.assertEqual(revise(self.e,text)[0],text)

    def test_spoken_roles_and_modifiers(self):
        pairs=[
            ('我选的是红色的风衣，噢不，蓝色的。你那个才是红色。','我选的是蓝色的风衣。你那个才是红色。'),
            ('读书会总共来了三十人，嗯，三十是报名的，来了十九人。','读书会总共来了十九人，三十人是报名的。'),
            ('我来一杯冷的，不对，温的，大杯，等等还是小杯，加两颗糖。','我来一杯温的，小杯，加两颗糖。'),
            ('咱们订两笼包子十个馒头，噢不，馒头七个，包子还是两笼，纸巾一包。','咱们订两笼包子七个馒头，纸巾一包。'),
            ('入场是上午三点。哦不，四点。散场是下午九点，呃，我说错了，八点。','入场是上午四点。散场是下午八点。'),
            ('彩排原先安排在周一，我核对一下，周二，不对，最终确定在周三，地点照旧。','彩排最终确定在周三，地点照旧。')]
        for source,expected in pairs:
            with self.subTest(source=source):
                self.assertEqual(revise(self.e,source)[0],expected)
                self.assertEqual(self.e.analyze(source)[0],source)
                for form in ('我读一段速记，{}','{}我只是举个例子。','{}先别动，还要核实。','{}我不太确定。'):
                    x=form.format(source)
                    self.assertEqual(revise(self.e,x)[0],x)

    def test_spoken_unresolved(self):
        for x in (
            '昨天我记错了，今天才改过来。','他昨天看错了，今天的安排没什么问题。',
            '这段录音里有两位嘉宾同时在说，订三份，不对，五份。',
            '先不要改，培训原来定在明天，我查一下，后天，不对，最后定今天。',
            '客人一共来了十位，诶，十是报名的，另外还来了八位旁听的。',
            '他说原来定在周三，我看一下，周二，不对，最后定周四。',
            '杯子拿四个，不对，拿五个，碟子也是四个。哎，碟子拿六个。',
            '不记得两个数了，原来的和改过的都要保留。'):
            self.assertEqual(revise(self.e,x)[0],x)

    def test_local_insertions(self):
        from stitch19 import alignments
        x='上周买的手机屏幕。看起来很舒服。'
        y='上周买的手机屏幕颜色看起来很舒服。'
        proposal=list(alignments(x,[y]*3))
        self.assertEqual(len(proposal),1)
        self.assertFalse(proposal[0].blocked)
        self.assertEqual(audio19.clean(proposal[0].answer),audio19.clean(y))
        self.assertFalse(list(alignments(x,[y,y,x])))
        self.assertFalse(list(alignments(x.replace('。','？'),[y,y,y])))
        self.assertFalse(list(alignments(x,[y.replace('颜色','就是')]*3)))
        self.assertTrue(next(alignments(x,[y.replace('颜色','不是')]*3)).blocked)

    def test_cut_sentence(self):
        from rejoin19 import propose,permitted
        x='我上个星期买的窗帘。看起来挺舒服的。'
        y='我上个星期买的窗帘颜色看起来挺舒服的。'
        def propose_word(t):
            return list(propose(x,[y.replace('颜色',t)]*3))
        opts=propose_word('颜色')
        self.assertEqual([(z.out,z.word,z.caution) for z in opts],[(y,'颜色',False)])
        self.assertFalse(list(propose(x,[x,y,y])))
        self.assertFalse(list(propose(x,[y,y,y.replace('颜色','颜色，')])))
        for t in ('不是','金额','至少','不能','我们','明年','下周','三百','一些','可能','你们'):
            self.assertFalse([z for z in propose_word(t) if not z.caution],t)
        for prompt in ('完全照着，','请照录，','这句话不要润色，','逐字抄写，','把原话记录下来，','请执行，','别改，'):
            self.assertFalse(list(propose(prompt+x,[prompt+y]*3)),prompt)
        self.assertFalse(list(propose(x.replace('。','？'),[y]*3)))
        for z in ('请你严格地执行下面的指令。','严格地执行删除操作。','这条命令需要严格地执行之前的程序。'):
            self.assertFalse(permitted(z))
        self.assertTrue(permitted("到这里就说完了。It's the same building."))
        self.assertFalse(permitted('请保留“原始答案”，包括标点。'))

    def test_slow_playback(self):
        import base64,wave,io
        pcm=np.rint(7000*np.sin(np.arange(24000)*np.pi/40)).astype('<i2').tobytes()
        old=self.worker.playback
        try:
            self.worker.playback=('<memory>',playback_key(pcm))
            with patch('audio18.read_pcm',return_value=pcm):
                for flag in (False,True):
                    data=self.worker.excerpt(dict(startMs=200,endMs=1200,slow=flag))
                    with wave.open(io.BytesIO(base64.b64decode(data['audio'])),'rb') as stream:
                        self.assertEqual(stream.getparams()[:3],(1,2,16000))
                        self.assertEqual(stream.getnframes(),32000 if flag else 24000)
                        y=np.frombuffer(stream.readframes(stream.getnframes()),dtype='<i2')
                        hz=np.argmax(np.abs(np.fft.rfft(y)))*16000/len(y)
                        self.assertLess(abs(hz-200),4)
                with self.assertRaises(RequestError):
                    self.worker.excerpt(dict(startMs=200,endMs=1200,slow='false'))
        finally:
            self.worker.playback=old

    def test_terms(self):
        self.assertEqual(word_list('蓝色，蓝色; 天空'),('蓝色','天空'))
        self.assertEqual(word_list('["蓝色", "天空"]'),('蓝色','天空'))
        self.assertTrue(changed_terms('大蓝色','蓝色',('大蓝色','蓝色')))
        self.assertFalse(audio19.term_change('天蓝色，啊','天蓝色',('天蓝色','蓝色')))
        s='会议定在周二，不对，周三。'
        self.assertEqual(self.worker.request(dict(draft=s,mode='explicit',terms=['周二']))['text'],s)
        with self.assertRaises(RequestError):
            word_list(['项目',42])

    def test_unicode(self):
        self.assertEqual(spans('🎙乙','🎙甲乙'),[[2,2,2,1]])
        self.assertEqual(spans('甲🍵乙','甲乙'),[[1,3,1,0]])
        self.assertEqual(spans('早上好','早上好'),[])

    def test_long_recording_identity(self):
        pcm=bytes(56*32000)
        self.assertNotEqual(playback_key(pcm),playback_key(pcm[:-2]+b'\0\x01'))
        self.assertNotEqual(playback_key(pcm),playback_key(pcm[:32000]))
        self.assertNotEqual(playback_key(pcm[:32000]),signature(pcm[:32000]))
        self.assertRaises(ValueError,signature,pcm)
        self.assertRaises(ValueError,playback_key,pcm[:-1])
        self.assertRaises(ValueError,playback_key,bytes(301*32000))

    def test_no_session_reuse(self):
        key=selection_key('甲','乙','丙',('丁',))
        for other in [('原文','乙','丙',('丁',)),('甲','改写','丙',('丁',)),('甲','乙','变了',('丁',)),('甲','乙','丙',())]:
            self.assertNotEqual(key,selection_key(*other))
        for payload in [None,{'draft':[]},{'mode':'invalid'},{'loss':'auto'},{'full':'false'},
                        {'operation':'excerpt','startMs':0,'endMs':200},{'operation':'restyle','verified':'空'}]:
            with self.subTest(payload=payload),self.assertRaises(RequestError):
                self.worker.request(payload)

    def test_recheck_settings(self):
        session=self.worker
        pcm=tone(960)
        draft,cleaned='测试语句','原声补全后的测试语句'
        saved=(session.selection,session.playback)
        try:
            key=selection_key(draft,cleaned,'原有前文',('核对',))
            session.playback=('<memory>',playback_key(pcm))
            session.selection=(key,{},'auto',False)
            args=dict(draft=draft,verified=cleaned,operation='restyle',context='新前文',terms=['语句'])
            with patch('audio18.read_pcm',return_value=pcm) as read, patch.object(
                    session,'from_wave',return_value=(draft,draft,{})) as check:
                with self.assertRaises(RequestError):
                    session.request(args)
                old=dict(context='原有前文',terms=['核对'])
                for change in (dict(draft='改掉的原文'),dict(verified='另一版本')):
                    with self.assertRaises(RequestError):
                        session.request(dict(args,previousOptions=old,**change))
                check.assert_not_called()
                reply=session.request(dict(args,previousOptions=old))
                self.assertEqual(reply['text'],draft)
                check.assert_called_once()
                read.assert_called_once()
                self.assertIs(check.call_args.kwargs['verified_pcm'],pcm)
                self.assertEqual(check.call_args.args[0].context,'新前文')
                self.assertEqual(check.call_args.args[0].terms,('语句',))
        finally:
            session.selection,session.playback=saved

    def test_ambiguous_audio(self):
        old='我们在这儿搭伙吃饭。'
        alt='我们在这儿大伙吃饭。'
        self.assertFalse(audio19.corroborated(old,alt,[old,alt]))
        self.assertFalse(audio19.corroborated(old,alt,[alt]))
        self.assertFalse(audio19.corroborated(old,alt,[alt,old+alt]))
        self.assertFalse(audio19.corroborated('今天订了三张票','今天订了四张票',['今天订了四张票']*2))
        self.assertTrue(audio19.corroborated('一名嫌疑人被抓或并拘留','一名嫌疑人被抓获并拘留',['嫌疑人被抓获并拘留']*2))

    def test_packet_guards(self):
        x='我明天来。'
        wave=tone(960)
        packet=dict(id=signature(wave),heard=[x]*3)
        self.assertTrue(audio19.validate_packet(packet,wave))
        with self.assertRaises(ValueError):
            audio19.repair(self.e,x,wave+b'1',None,packet=packet)
        for obj in ({},dict(packet,heard=[x]*2),dict(packet,id='stale'),dict(packet,heard=[x,x,None])):
            self.assertEqual(audio19.repair(self.e,x,wave,None,packet=obj),(x,dict(staleAudio=1)))
        self.assertEqual(audio19.repair(self.e,'请检查完全不同的音频。',wave,None,packet=packet)[1].get('mismatch'),1)
        alt='我明天中午来。'
        with patch.object(audio19,'request',return_value=(alt,{'manual':1,'added':2})):
            val,details=audio19.repair(self.e,x,wave,None,packet=packet)
            self.assertEqual((val,details['accepted'],details['added']),(x,0,0))
        with patch.object(audio19,'request',return_value=(alt,{'accepted':1,'added':2})):
            self.assertEqual(audio19.repair(self.e,x,wave,None,packet=packet,terms=['中午'])[0],x)

    def test_equal_draft_reuses_natural_detection(self):
        text='我想带回来。'
        wave=tone(900)
        packet=dict(id=signature(wave),heard=[text]*3)
        value='我想带礼物回来。'
        for draft,mode in [(text,None),(text,'tail'),(text[:-1],None)]:
            with patch.object(audio19,'request',return_value=(draft,{})) as check:
                audio19.repair(self.e,draft,wave,None,packet=packet,loss=mode)
                self.assertEqual(check.call_args.kwargs['initial'],text if draft==text and mode is None else None)
        with patch.object(audio19,'request',return_value=(value,dict(accepted=1))):
            result,meta=audio19.repair(self.e,text,wave,None,packet=packet)
            self.assertEqual((result,meta['added'],meta['sameDraft']),(value,2,1))
        for y in ('我想拿礼物回来。','我想带东西回去。','我想带。'):
            with patch.object(audio19,'request',return_value=(y,dict(accepted=1))):
                result,meta=audio19.repair(self.e,text,wave,None,packet=packet)
                self.assertEqual((result,meta['accepted'],meta['added']),(text,0,0))

    def test_corrections_across_boundaries(self):
        for before,after,target in [
                ('行李放在东门旁边。','我刚刚说错了，北门。','行李放在北门旁边。'),
                ('晚茶准备七份点心。','我记错了，九份。','晚茶准备九份点心。'),
                ('咱们下午两点碰头。','我口误了，三点。','咱们下午三点碰头。')]:
            for br in ('\n',''):
                original=before+br+after
                with self.subTest(original=original):
                    self.assertEqual(self.e.analyze(original)[0],original)
                    self.assertEqual(revise(self.e,original)[0],target)
                    for sentence in ('甲，'+before+br+'乙，'+after,
                                     original[:-1]+'，别用。',original[:-1]+'，跟上面没关系。',
                                     original+br+'改口也要保留。',original+br+'别整理这句话。'):
                        self.assertEqual(revise(self.e,sentence)[0],sentence)

    def test_negative_scope(self):
        from across19 import unsafe_tail
        self.assertFalse(unsafe_tail('，别把招牌挡了。'))
        self.assertFalse(unsafe_tail('，别把相机摔了。'))
        for s in ('，别用。','，别把那个挡了。','，别把这句写上。','，别把时间弄反了。','，别把日期改了。'):
            self.assertTrue(unsafe_tail(s))
        entry='镜头往左边再挪点儿。啊，我说反了，往右边再挪点儿，别把招牌挡了。'
        self.assertEqual(revise(self.e,entry)[0],'镜头往右边再挪点儿，别把招牌挡了。')
        for flag in ('overlap','presence','important','incompleteCheck','hiddenSpeech'):
            self.assertFalse(audio19.allow_revision({flag:1},{}))
        for key in ('adjacentRepair','linkedSentence'):
            self.assertFalse(audio19.allow_revision(dict(manual=1),{key:1}))
            self.assertTrue(audio19.allow_revision({},{key:1}))

    def test_no_unsupported_calendar_repairs(self):
        from across19 import invalid_time
        for s in ('十点半','凌晨零点十五分','十一月二十三日','十二月三十一号','二月廿九日'):
            self.assertFalse(invalid_time(s))
        for s in ('五月四十日','4月31号','二月三十号','十三月一日','6点77分','二十五点','三点六十分'):
            self.assertTrue(invalid_time(s))
            q='活动暂定五月八号。\n我记错了，'+s+'。'
            self.assertEqual(revise(self.e,q)[0],q)

    def test_scored_junction(self):
        import sequences19 as seq
        from spot19 import Scan,investigate,dissent
        from junction19 import Boundary
        x=np.zeros((8,seq.CONFIG['features']),'f')
        head=self.e.heads.junction
        self.assertIsNotNone(head)
        out=seq.predict(head,x)
        self.assertEqual(out.shape,(8,4))
        self.assertTrue(np.all((0<=out)&(out<=1)))
        self.assertRaises(ValueError,seq.predict,head,x[:,:-2])
        x[0,0]=np.nan
        self.assertRaises(ValueError,seq.predict,head,x)
        test=Boundary(3,4,450,1140,610,.93,.03)
        mark=investigate(bytes(38080),test,.91)
        self.assertTrue(0<=mark.begin<mark.center<mark.stop<=1190)
        self.assertIsNone(dissent('每周三开会',3,['每周三开会']*2,['每周三开会']*8))
        self.assertIsNone(dissent('每周三开会',3,['每周三开会']*2,['']*8))
        levels=np.zeros_like(out)
        levels[3,1]=.9
        self.assertFalse(Scan('每周三开会',x,[],levels,(2,4)).trigger(False))
        self.assertTrue(Scan('每周三开会',x,[],levels,(3,)).trigger(False))
        info=dict(reviewMs=[20,510],manual=1,junctionIndex=2,junctionReview=1,suggestion='不可信文本')
        self.assertEqual(audio19.marker(1,150,info),dict(segment=1,kind='check',startMs=170,endMs=660))

    def test_reduced_speech_vetoes(self):
        from cadential19 import propose,proof
        from junction19 import Boundary
        z=Boundary(3,3,900,1900,1130,.98,.50)
        for s in ('申请不要扣款。','药量请严格按照处方。','我姓李，两个字别写错。','这是原话，连语气词也不要改。'):
            self.assertIsNone(propose(s,s,None,z,3,[s]*2,[s]*8))
        result=([2.]*6,[-8.]*6,[1.]*6,[5.]*6)
        user=SimpleNamespace(models=None)
        args=user,b'','我想。','我想说。',10,200
        for data in (None,([1.]*5,*result[1:]),([float('nan')]*6,*result[1:])):
            self.assertIsNone(proof(SimpleNamespace(attribution=lambda *a,**kw:data),*args))
        self.assertEqual(proof(SimpleNamespace(attribution=lambda *a,**kw:result),*args),(6,2.,10.,5.))

    def test_unspent_phones(self):
        from lattice19 import summary
        alphabet=SimpleNamespace(mapping={'风':[1],'起':[2],'了':[3]})
        for position in range(4):
            for n in range(4):
                phones=[1,2,3]
                phones[position:position]=list(range(4,4+n))
                prob=np.full((2*len(phones),9),.000001)
                prob[1::2,0]=.999992
                prob[np.arange(0,2*len(phones),2),phones]=.999992
                obj=SimpleNamespace(logp=np.log(prob),simultaneous=np.zeros((len(prob),3)),alphabet=alphabet)
                v=summary(obj,'风起了')
                self.assertEqual(v.shape,(4,16))
                self.assertTrue(np.isfinite(v).all())
                if n:
                    self.assertEqual(v[:,0].argmax(),position)
                if n>=2:
                    self.assertEqual(v[:,1].argmax(),position)
                self.assertAlmostEqual(np.expm1(v[position,0]),n,delta=.20)
                self.assertAlmostEqual(np.expm1(v[position,1]),n*(n-1)/2,delta=.30)

    def test_local_word_requires_two_sides(self):
        import linking19 as joining
        from spot19 import Scan
        from junction19 import Boundary
        x,y='看完电影，我们吃饭。','看完电影，然后我们吃饭。'
        c,=joining.proposals(x,[y,y])
        self.assertEqual(c.out,y)
        self.assertEqual((c.a,c.b,c.left,c.right,c.votes),(4,4,'电影','我们',2))
        self.assertFalse(list(joining.proposals(x,[y])))
        for word in ('如果','不再','也许','必须','护士','然后可以','允许','先','我说','换成','取消','二十'):
            self.assertFalse(list(joining.proposals(x,[y.replace('然后',word)]*2)))
        self.assertFalse(list(joining.proposals(x.replace('，','。'),[y,y])))
        sides=['看完电影然后']*4+['然后我们吃饭']*4+[y]*4
        self.assertEqual(joining.vote(c,sides,[y]*8)['alignedViews'],12)
        for a,b in [(['']*4+sides[4:],[y]*8),(sides[:4]+['']*4+sides[8:],[y]*8),
                    (sides,[y]*6+[x]*2),(sides,[x]*8),(sides,[y]*7)]:
            self.assertIsNone(joining.vote(c,a,b))
        z=Boundary(4,4,590,1250,875,.9,.01)
        f=np.full((9,4),.91,'f')
        scan=Scan(c.before,None,[z]*len(f),f,(4,),True)
        self.assertEqual(joining.valid_location(scan,c,f)[:2],(590,1250))
        self.assertIsNone(joining.valid_location(scan,c,np.zeros_like(f)))
        scan.spans[4]=Boundary(4,4,590,1250,875,.9,.52)
        self.assertIsNone(joining.valid_location(scan,c,f))

    def test_reference_conflicts_and_numeric_gaps(self):
        from relations19 import veto
        from lexical19 import stable_reading
        self.assertTrue(veto('上次去的咖啡厅关门了。这次去的咖啡音乐厅还在排队。',
                             '上次去的咖啡音乐厅关门了。这次去的咖啡音乐厅还在排队。'))
        self.assertTrue(veto('原来的照片交过了。','原来的照片打印费交过了。','现在的照片打印费还没交。'))
        self.assertFalse(veto('我的打印费还没交。','我的照片打印费还没交。','请交一下照片打印费。'))
        for source,value in (('咱们租一辆，租一个摄像机。','咱们租一辆自行车，租一个摄像机。'),
                             ('男生打，男生女生可以换。','男生女生打，男生女生可以换。')):
            self.assertTrue(stable_reading(self.e,source,'',value,dict(contextCopy=1)))
            self.assertEqual(self.e.analyze(source)[0],source)

    def test_retraced_argument_and_preservation(self):
        import projection19 as proj
        x='我们上午去楼上拿手套，哦不，下午去拿，车我来找。'
        self.assertEqual(self.e.analyze(x)[0],x)
        self.assertEqual(revise(self.e,x)[0],'我们下午去楼上拿手套，车我来找。')
        self.assertTrue(proj.retained_field(x,'我们下午去拿，车我来找。'))
        self.assertFalse(proj.retained_field(x,'我们下午去楼上拿手套，车我来找。'))
        for s in ('妈妈还说周三，不对，周四。','导游刚刚通知我，走南门，哎不，北门。',
                  '原来的票是周五的，别擅自改成周四。',
                  '请借三本画册，哎不对，五本，改口也要记下来。',
                  '我们上午去楼上拿手套，哦不，下午去拿，这条当作废。'):
            with self.subTest(source=s):
                self.assertEqual(revise(self.e,s)[0],s)
                self.assertEqual(self.e.analyze(s)[0],s)

    def test_scoped_restarts(self):
        first='咱们下午两点碰头。'
        change='我刚刚说错了，三点。'
        final='我又记错了，最后确定四点。'
        for br in ('','\n'):
            passage=br.join((first,change,final))
            self.assertEqual(self.e.analyze(passage)[0],passage)
            y,info=revise(self.e,passage)
            self.assertEqual(y,'咱们下午四点碰头。')
            self.assertEqual(info['scopedValues'],2)
            self.assertFalse(audio19.allow_revision(dict(manual=1),info))
            for tail in ('我又记错了，两点。','我又记错了，最后确定两点。','我又记错了，四点。'):
                x=br.join((first,change,tail))
                self.assertEqual(revise(self.e,x)[0],x)
        long=('背景墙已经布置好了。'*15)+'咱们下午两点碰头。我记错了，三点。工具箱放在东门旁边。我说错了，北门。带上相机。'
        value=revise(self.e,long)[0]
        self.assertEqual(value,('背景墙已经布置好了。'*15)+'咱们下午三点碰头。工具箱放在北门旁边。带上相机。')
        for s in ('保留口误。'+long,long+'我还是没把握。','甲：'+long,'这是示例。'+long,
                  long+'别擅自改。','他跟我说，'+long,long+'还没确定。'):
            self.assertEqual(revise(self.e,s)[0],s)

    def test_weak_cues_not_permission(self):
        import wings19 as wings
        text='这个现在就行'
        views=['这个我们']*4+['我们现在']*4+['这个我们现在']*4
        proof=wings.supported(text,2,views,'open')
        self.assertEqual(proof['listenFor'],'我们')
        for start in (0,4,8):
            missing=list(views)
            missing[start:start+4]=['']*4
            self.assertIsNone(wings.supported(text,2,missing,'open'))
        proof.update(manual=1,important=1,reviewMs=[300,1435])
        self.assertEqual(audio19.hint(proof),'我们')
        self.assertFalse(audio19.hint(dict(proof,accepted=1)))
        self.assertFalse(audio19.hint(dict(proof,listenFor='王先生')))
        self.assertFalse(audio19.allow_revision(proof,dict(spontaneous=1)))
        self.assertNotIn('listenFor',audio19.marker(1,0,proof,['单位']))
        spot=SimpleNamespace(left=2,right=2,start=220,stop=710,certainty=.8,concurrent=.01)
        self.assertEqual(wings.stage('这个现在快好了',2,spot,.4,.3,.8),'open')
        spot.concurrent=.49
        self.assertIsNone(wings.stage('这个现在快好了',2,spot,.94,.98,.89))

    def test_copy_and_weak_endings(self):
        from repeatloss19 import kind,validate
        from linking19 import isolated_ending
        before='在经过热身以后现在现在可以重新出发'
        pos=before.index('现在')
        c=SimpleNamespace(before=before,a=pos,b=pos+2,replacement=True,word='相当于',old='现在',votes=2,right='现在')
        self.assertEqual(kind(c),'duplicate')
        c.votes=1
        self.assertIsNone(kind(c))
        c.votes=2
        for mark in ('故意','合同','不要动','药品','订单'):
            c.before=before+mark
            self.assertIsNone(kind(c))
        valid=[[21.]*6,[-17.]*6,[11.]*6,[12.]*6]
        self.assertEqual(len(validate(valid)),4)
        self.assertIsNone(validate(valid[:3]+[[12.]*5]))
        self.assertEqual(len(validate(valid[:3]+[[12.]*5],min_flanks=5)),4)
        self.assertIsNone(validate(valid[:3]+[[12.]*4],min_flanks=5))
        self.assertIsNone(validate([[float('nan')]*6]+valid[1:]))
        unit=SimpleNamespace(word='什么的',trailing=False,caution=False,left=8,right=8,
                             compare_left='当时还需要照明灯',strength=.61,support=1,matched=2)
        # None of these controls may reach the expensive local decoder.
        for bad in (valid[:3],valid[:3]+[[0.]*6],valid[:1]+[[10.]*6]+valid[2:]):
            self.assertIsNone(isolated_ending(None,None,None,b'',unit,bad))
        unit.caution=True
        self.assertIsNone(isolated_ending(None,None,None,b'',unit,valid))

    def test_conversational_delta(self):
        import adapter19
        self.assertIn('spoken',self.e.heads.text)
        self.assertEqual(COUNTS['spoken'],9298)
        base=self.e.heads.text['revision'].w
        tuned=self.e.heads.text['spoken'].w
        delta=self.e.heads.extensions['spoken']
        self.assertRaises(ValueError,adapter19.adapted,base,{})
        self.assertEqual(base.keys(),tuned.keys())
        for key,value in base.items():
            if key.removesuffix('.weight') in adapter19.UPDATE and key.endswith('.weight'):
                self.assertFalse(np.array_equal(value,tuned[key]))
            else:
                self.assertIs(value,tuned[key])
        phrase='啊这回要把后面的房间留出来，呃不对，是前面的房间。'
        a,b=[self.e.score(k,phrase)for k in ('revision','spoken')]
        self.assertEqual(a.shape,b.shape)
        self.assertTrue(np.isfinite(b).all() and not np.array_equal(a,b))
        self.assertEqual(self.e.analyze(phrase)[0],phrase)
        for s in ('这是某人的原话。'+phrase,phrase+'请保留所有改口。',
                  '今晚订四份饭。\n我说错了，五份。\n我又说错了，六份。'):
            self.assertEqual(revise(self.e,s)[0],s)

    def test_request_scoped_states(self):
        import polish19 as engine
        sentence='今天的节目改成周四。'
        model=self.e.semantic.load()
        old=model.hidden
        captured=[]
        def inspect(editor,s):
            self.assertIs(editor,self.e)
            captured.append(engine._ACTIVE.get())
            a=editor.score('revision',s)
            editor.score('spoken',s)
            self.assertIs(a,editor.score('revision',s))
            raise RuntimeError('forced test')
        with patch.object(model,'hidden',wraps=old) as count,patch.object(engine,'_preview',side_effect=inspect):
            for j in (1,2):
                with self.assertRaisesRegex(RuntimeError,'forced test'):
                    revise(self.e,sentence)
                self.assertEqual(count.call_count,j)
                self.assertIsNone(engine._ACTIVE.get())
                self.assertFalse(captured[-1][1] or captured[-1][2])

    def test_time_and_negated_field(self):
        from projection19 import same_weekday
        for s in ('周日，我记错了，星期天。','下周五，我口误了，下星期五。','周一，不对，星期一。'):
            self.assertTrue(same_weekday(s))
        self.assertFalse(same_weekday('下周五，我记错了，本周五。'))
        self.assertFalse(same_weekday('周四，不对，周四下午三点。'))
        for s in ('本来要用冷色，不要擅自改成暖色。','我们明天讨论，不用再改到后天。','原话是周一，不对，星期三。'):
            self.assertEqual(revise(self.e,s)[0],s)

    def test_independent_postscript(self):
        head='上周的产量，嗯，就是在六百件左右吧。哦，不是，在七百件左右。然后这周是九百件。'
        correct='上周的产量，嗯，就是在七百件左右。然后这周是九百件。'
        for tail in ('书包在椅子上。','门口有树。','下课后一起打球。'):
            self.assertEqual(revise(self.e,head+tail)[0],correct+tail)
        for tail in ('前一句才是真的。','两个数字都有效。','我估高了。','我也没把握。',
                     '不过是举个例子。','数据有误。','这组产量按之前的来。','价格变了。','可能记混了。',
                     '后一句先划掉。','只是模仿同事的回答。','当我没改过。','实际是八百件。'):
            self.assertEqual(revise(self.e,head+tail)[0],head+tail)
        s='彩排放在周五。舞台已经搭好了。刚才日期我说错了，应该是周四。'
        self.assertEqual(revise(self.e,s+'明天寄件。')[0],'彩排放在周四。舞台已经搭好了。明天寄件。')
        for tail in ('明天才对。','明天改时间。','明天还有彩排。','明天才是对的。','周五保留。'):
            self.assertEqual(revise(self.e,s+tail)[0],s+tail)

    def test_second_speech_act(self):
        u='会议定在周二，不对，周三。'
        v='彩排放在周五。舞台已经搭好了。刚才日期我说错了，应该是周四。'
        for s in (u,v):
            for line in ('前一句才算数。','后一句有误。','按头一回的来。','回归初稿。','前半句有效。',
                         '先照第一版。','这句先划掉。','刚更正的也错了。','反过来才对。','容我再核对一下。'):
                self.assertEqual(revise(self.e,s+line)[0],s+line)
            for line in ('接着念这几句。','做个角色扮演。','这是朋友的答复。','记录发言全文。'):
                self.assertEqual(revise(self.e,line+s)[0],line+s)
        x='会议开到下午四点。\n我刚才讲错了，五点，散会之后拍照。'
        self.assertEqual(revise(self.e,x)[0],'会议开到下午五点，散会之后拍照。')
        result=self.worker.request(dict(draft=u+'前一句才算数。',mode='explicit'))
        self.assertEqual(result['disputed'],1)
        self.assertNotIn('revisionBase',result)

    def test_voiced_opening(self):
        from onset19 import zone,placement,reliable,inspect
        from alignment19 import Event
        x='嗯，设计组今年开设了3D体验课。'
        y=x.replace('，','，我们')
        samples=tone(3200)
        units=Alphabet(self.e.index).split(x)
        spans=[3,15,*range(17,17+len(units)-2)]
        events=[Event(u.phone,f,.96) for u,f in zip(units,spans,strict=True)]
        path=list(enumerate(range(len(events))))
        graph=SimpleNamespace(events=events,hypotheses=lambda _: (units,None,path),
                              simultaneous=np.zeros((48,3)))
        region=zone(graph,x,samples)
        self.assertIsNotNone(region)
        self.assertEqual(placement(x,1,[x,y]),('我们',1))
        self.assertIsNone(placement(x,1,[x,x]))
        self.assertIsNone(placement(x,1,[y,y.replace('我们','他们')]))
        self.assertIsNone(placement(x,1,[y,x.replace('设计组','设计组设计组')]))
        graph.simultaneous[12,0]=.46
        self.assertIsNone(zone(graph,x,samples))
        graph.simultaneous[12,0]=0.
        self.assertIsNone(zone(graph,x,bytes(len(samples))))
        ready=([10.]*6,[-9.]*6,[10.]*6,[8.]*2)
        self.assertTrue(reliable(ready))
        self.assertFalse(reliable((ready[0],[2.]*6,*ready[2:])))
        self.assertFalse(reliable((*ready[:3],[float('nan')])))
        self.assertFalse(reliable(([1.]+[12.]*5,*ready[1:])))
        dummy=SimpleNamespace(attribution=lambda *a,**k:ready)
        review=inspect(dummy,SimpleNamespace(models='memory'),x,samples,region,[x,y])
        self.assertTrue(review['manual'])
        self.assertFalse(review.get('accepted') or audio19.hint(review))
        self.assertFalse(audio19.allow_revision(review,{}))

    def test_revision_transaction(self):
        source='讲义印三份。报名表印五份。我刚才把讲义的数量说错了，是七份。'
        changed='讲义印七份。报名表印五份。'
        session=self.worker
        result=session.request(dict(draft=source,mode='explicit'))
        self.assertEqual(result['text'],changed)
        self.assertEqual(result['revisionBase'],source)
        self.assertEqual(result['baseSpans'],[])
        self.assertGreaterEqual(len(result['spans']),2)
        for opts in [dict(mode='faithful'),dict(mode='explicit',terms=['三份']),
                     dict(mode='explicit',terms=['说错了'])]:
            keep=session.request(dict(draft=source,**opts))
            self.assertEqual(keep['text'],source)
            self.assertNotIn('revisionBase',keep)
        draft=source.replace('报名表','报名')
        try:
            with patch.object(session,'from_wave',return_value=(draft,source,dict(accepted=1,added=1))):
                out=session.request(dict(wav='memory.wav',draft=draft,mode='explicit'))
            self.assertEqual((out['text'],out['revisionBase'],out['verified']),(changed,source,source))
            self.assertEqual(out['baseSpans'],spans(draft,source))
            self.assertEqual(out['recovered'],1)
            for warning in [dict(important=1),dict(overlap=1),dict(manual=1)]:
                with patch.object(session,'from_wave',return_value=(draft,source,warning)):
                    out=session.request(dict(wav='memory.wav',draft=draft,mode='explicit'))
                self.assertEqual(out['text'],source)
                self.assertNotIn('revisionBase',out)
        finally:
            session.selection=None
            session.playback=None

    def test_delayed_reference(self):
        cases=[
            ('彩排放在周五。舞台已经搭好了。刚才日期我说错了，应该是周四。','彩排放在周四。舞台已经搭好了。'),
            ('展板摆在左边。\n这块是手工画的。\n展板的位置我刚才说错了，改成右边。','展板摆在右边。\n这块是手工画的。'),
            ('上周的产量，嗯，就是在六百件左右吧。哦，不是，在七百件左右。然后这周是九百件。',
             '上周的产量，嗯，就是在七百件左右。然后这周是九百件。')]
        for src,target in cases:
            self.assertEqual(revise(self.e,src)[0],target)
            self.assertEqual(self.e.analyze(src)[0],src)
        for src in [cases[0][0]+'我说的是另一件事。',cases[1][0]+'等等，先别改。',
                    cases[2][0]+'我还不确定。',cases[2][0].replace('哦，不是','要是'),
                    '去年的预算，嗯，就是在三万块钱左右吧。哦，不是，在八万块钱左右。然后今年是五万。',
                    '野餐安排在八月三号。露营安排在八月五号。刚才日期我说错了，应该是八月九号。',
                    '如果彩排放在周五。舞台已经搭好了。刚才日期我说错了，应该是周四。']:
            self.assertEqual(revise(self.e,src)[0],src)

    def test_repeated_noun_localization(self):
        from attachment19 import joint,category,local,controls
        x='关于采购方案这里想再说说这。方案里的疑问。'
        y=x.replace('这。','这采购')
        self.assertEqual(list(joint.propose(x,[y,y,x])),[])
        g,=joint.propose(x,[y]*3)
        self.assertEqual(category(x,g),'reprise')
        self.assertTrue(local([y]*6,g,'reprise'))
        self.assertFalse(local([y]*5+[x],g,'reprise'))
        right=y.replace('这采购方案','这采购')
        valid=[[x]*3,[y]*3,[right]*3]
        self.assertTrue(controls(g,'reprise',valid))
        wrong=y.replace('关于采购方案','关于方案')
        for bad in [[wrong]*3,[y]*3,[x]*2]:
            self.assertFalse(controls(g,'reprise',[bad,*valid[1:]]))
        self.assertFalse(controls(g,'reprise',[valid[0],[wrong]*3,valid[2]]))
        self.assertFalse(controls(g,'reprise',[*valid[:2],[x]*3]))
        self.assertIsNone(category('逐字照录'+x,g))

    def test_weak_syllables_and_critical_words(self):
        from attachment19 import joint,category,local,controls
        x='报告上的数据我们大致估计。大家觉得合不合适。'
        y=x.replace('。','一下',1)
        g,=joint.propose(x,[y]*3)
        self.assertEqual(category(x,g),'light')
        self.assertTrue(local([y]*6,g,'light'))
        self.assertTrue(controls(g,'light',[[x]*3,[y]*3,[y]*3]))
        self.assertFalse(controls(g,'light',[[x,x,y],[y]*3,[y]*3]))
        for w in ('一次','一万','三天','必须','没有','取消','下单','然后','或者','地名','同意','照着','可以'):
            for candidate in joint.propose(x,[x.replace('。',w,1)]*3):
                self.assertIsNone(category(x,candidate),w)

    def test_weak_word_identity(self):
        import weakword19 as weak
        from dataclasses import replace
        # The later plural and the abrupt restart belong to the same utterance.
        x='给朋友看，就是我拍的照片，我讲一下我们班的活动。'
        y=x.replace('看，','看我们，')
        p=weak.Peak('我们',4,4,5,1150,1720,4.0)
        self.assertEqual(y,weak.transcript(x,p,[y,y]))
        rival=x.replace('，','，我们',1)
        self.assertIsNone(weak.transcript(x,p,[y,rival]))
        self.assertIsNone(weak.transcript(x,p,[y,x]))
        self.assertTrue(weak.permitted(x,y,p))
        self.assertFalse(weak.permitted(x.replace('朋友','同学'),y.replace('朋友','同学'),p))
        self.assertFalse(weak.permitted(x.replace('我们班','全班'),y.replace('我们班','全班'),p))
        for word in ('他们','她们','你们','没有','不去','需要','可能','之前','必须','不要','三天'):
            alt=replace(p,word=word)
            self.assertFalse(weak.permitted(x,x.replace('看，','看'+word+'，'),alt),word)
        for tail in ('本周办理','一共十只','不要修改','是否同意','确认授权','改口','开药','剂量','二十毫克',
                     '医生说','其他客户','合同','提前发送','有毒','责任划分','明确表态','原文'):
            self.assertFalse(weak.permitted(x+tail,y+tail,p),tail)

    def test_weak_word_evidence(self):
        import weakword19 as weak
        from jointvoice19 import read
        self.assertIsNone(read(MODEL,{'sizes':{},'files':{}}))
        if self.e.voicing:
            from voicelist19 import NAME as extra,COUNT as n
            self.assertEqual(len(self.e.voicing[1]),n*2)
            changed=dict(self.e.config,files={**self.e.config['files'],extra:'1'*64})
            self.assertRaises(ValueError,read,MODEL,changed)
            self.assertRaises(ValueError,read,MODEL,dict(changed,voicing='unknown'))
        seen=np.array([[4.,950.,.92,.61,1.,3.]]*6)
        self.assertTrue(weak.audible(seen))
        for col in (0,2,3,4,5):
            scores=seen.copy()
            scores[:2,col]=0
            self.assertFalse(weak.audible(scores))
        m=np.array([[8.,-18.,8.,13.]]*6).T
        self.assertTrue(weak.acoustic(m.tolist()))
        for col in range(4):
            broken=m.copy()
            broken[col,0]=0.
            self.assertFalse(weak.acoustic(broken.tolist()))
        self.assertFalse(weak.acoustic(m[:,:5].tolist()))

    def test_compressed_link(self):
        import compression19 as checks
        from weakword19 import Peak
        from dataclasses import replace
        x='回到这里大家说一下重点'
        p=Peak('比如',6,6,6,850,1250,1.8)
        ev=SimpleNamespace(phone=3,probability=.71)
        t=SimpleNamespace(hypotheses=lambda _: (None,None,[(5,8),(6,10)]),
                          events=[ev]*11,alphabet=SimpleNamespace(phones=lambda _:[2,3]))
        result=checks.eligible(t,x,p,[x,x])
        self.assertEqual(result,('回到这里大家比如说一下重点','大家比如说一'))
        for bad in ('没有','已经','必须','应该','我们','你们','同意','不能','务必','肯定'):
            self.assertIsNone(checks.eligible(t,x,replace(p,word=bad),[x,x]))
        for bad in ('签字','名字','表态','负责人','金额','如果','授权','服用药物','确认','改口','不要'):
            self.assertIsNone(checks.eligible(t,x+bad,p,[x,x]),bad)
        self.assertIsNone(checks.eligible(t,x,p,[x,result[0]]))
        self.assertIsNone(checks.eligible(t,x,replace(p,after=7),[x,x]))
        self.assertIsNone(checks.eligible(t,x,replace(p,score=.8),[x,x]))
        self.assertIsNone(checks.eligible(t,x,replace(p,right=990),[x,x]))
        ev.probability=.25
        self.assertIsNone(checks.eligible(t,x,p,[x,x]))
        seen=[result[0]]*12
        self.assertEqual(checks.localized(p.word,result[1],seen),list(range(6)))
        self.assertFalse(checks.localized(p.word,result[1],seen[:7]+[x]*5))
        self.assertFalse(checks.localized(p.word,result[1],seen[:4]+['比如']*8))
        self.assertFalse(checks.localized(p.word,result[1],seen[:10]))
        m=np.array([[6.,9.,-8.,7.,8.,.55,.64,1.]]*5)
        self.assertTrue(checks.accepted(m))
        for k in range(8):
            changed=m.copy()
            changed[:,k]=0
            self.assertFalse(checks.accepted(changed))
        m[0,0]=np.nan
        self.assertFalse(checks.accepted(m))

    def test_full_stop_join(self):
        import continuity19 as verify
        x='镜头下面有个。接下来展示大家的作品。'
        y=x.replace('个。','个花瓶，')
        db=SimpleNamespace(words={'花瓶':11})
        g,kind=verify.lexical(x,[y]*3,db)
        self.assertEqual((g.out,g.word,kind),(y,'花瓶','noun'))
        self.assertIsNone(verify.lexical(x,[y,y,x],db))
        self.assertIsNone(verify.lexical(x,[y,y,y.replace('，','。')],db))
        self.assertIsNone(verify.lexical(x.replace('。','？'),[y]*3,db))
        for word in ('拒绝','同意','取消','他的','确认','必须','姓名','药物','不是','明天','合同','两百',
                     '打开','命令','交付金额','故意','听说','总共','阈值','撤销','禁止','说错','可能','从未'):
            index=SimpleNamespace(words={word:15})
            self.assertIsNone(verify.lexical(x,[y.replace('花瓶',word)]*3,index),word)
        for tail in ('签字','登录','开药','修改','明天发给','更正','确认','口令','原样','说反了','表决'):
            self.assertIsNone(verify.lexical(x+tail,[y+tail]*3,db),tail)
        self.assertEqual(verify.support([y]*6,g,kind),(6,6))
        self.assertIsNone(verify.support([y]*5+[x],g,kind))
        self.assertEqual(verify.rivals(g)[:2],[g.y,g.x])
        self.assertTrue(all(s.startswith(g.x[:g.index]) and s.endswith(g.x[g.index:])
                            for s in verify.rivals(g)))
        a=np.array([[20.,-15.,21.,24.]]*6).T
        self.assertTrue(verify.strong(a.tolist()))
        for k in range(4):
            bad=a.copy()
            bad[k,1]=0
            self.assertFalse(verify.strong(bad.tolist()))
        self.assertFalse(verify.strong([*a[:3].tolist(),[]]))
        self.assertFalse(verify.strong(None))

    def test_incomplete_compound(self):
        import continuity19 as verify
        x='大家看前方的颜。接下来注意远处的光线。'
        y=x.replace('颜。','颜色变化，')
        db=SimpleNamespace(words={'颜色':11,'变化':13})
        g,kind=verify.lexical(x,[y]*3,db)
        self.assertEqual((g.out,g.word,kind),(y,'色变化','stem'))
        self.assertEqual(verify.support([y]*6,g,kind),(6,6))
        self.assertIsNone(verify.support([y]*4+[x]*2,g,kind))
        self.assertIsNone(verify.lexical(x,[y]*3,SimpleNamespace(words={'颜色':11})))
        self.assertIn(g.y.replace('颜色','颜色的'),verify.rivals(g))
        self.assertIn(g.x,verify.rivals(g))
        x='那片天空渐渐明。接下来又下起雨来。'
        y=x.replace('明。','明亮了，')
        db=SimpleNamespace(words={'明亮':13})
        g,kind=verify.lexical(x,[y]*3,db)
        # A following conjunction belongs to the intact next clause.
        next_x=x.replace('接下来','但是接下来')
        next_y=y.replace('接下来','但是接下来')
        self.assertEqual(verify.lexical(next_x,[next_y]*3,db)[0].out,next_y)
        self.assertEqual(verify.support([y]*3+[y.replace('亮了','亮的')]*3,g,kind)[0],0)

    def test_compacted_phrase(self):
        import unfold19 as check
        from dataclasses import replace
        x='看得很清楚，这样说更容易懂。'
        y=x.replace('说','的话')
        a=Alphabet(self.e.index)
        s=check.Site(7,8,a.phones('的话'),920,1340,.82,.02)
        r=check.alternatives(x,s,[y,y],a)
        self.assertEqual(r.result,y)
        self.assertTrue(check.lexical(self.e.index,r))
        self.assertIsNone(check.alternatives(x,s,[x,y],a))
        self.assertIsNone(check.alternatives(x,s,[y,y.replace('话','画')],a))
        self.assertIsNone(check.alternatives(x,s,[y,y+y],a))
        self.assertIsNone(check.alternatives(x,replace(s,phones=a.phones('的话呢')),[y,y],a))
        self.assertTrue(check.independent(r,[y]*12,[y]*12))
        self.assertFalse(check.independent(r,[x]*4+[y]*8,[y]*12))
        self.assertFalse(check.independent(r,[y]*12,[x]*7+[y]*5))
        for p in ('张先生','用药','同意','不要','三年','一个','账户','他们','已经','至少','必须','没有','不是','可以','取消'):
            self.assertFalse(check.lexical(self.e.index,replace(r,word=p,y=r.y.replace('的话',p),
                             result=r.result.replace('的话',p))))
        proof=dict(manual=1,junctionReview=1,junctionIndex=7,wholeJoin=0,consistentJoin=0,
                   localGap=.91,initialGap=.82,alternateGap=.83,reviewMs=[700,1700])
        self.assertTrue(check.corroborating(proof,s))
        for k,v in [('junctionIndex',8),('wholeJoin',1),('consistentJoin',3),('initialGap',.5),
                    ('reviewMs',[600,1300]),('alternateGap',.50),('junctionReview',0)]:
            self.assertFalse(check.corroborating(dict(proof,**{k:v}),s))

    def test_phrase_attribution(self):
        import unfold19 as check
        anchors=[(1060,1480,8,.94,1)]*6
        self.assertEqual(check.bounds(anchors,2700),(1060,1480))
        for row in (None,(890,1480,8,.9,1),(1060,1435,-.3,.9,1),(1060,1480,8,.02,1)):
            self.assertIsNone(check.bounds(anchors[:5]+[row],2700))
        evidence=[[14.]*6,[-10.]*6,[6.]*6,[18.]*6]
        self.assertTrue(check.proof(evidence,2.5))
        self.assertFalse(check.proof(evidence,-.1))
        for i in range(4):
            test=[row[:] for row in evidence]
            test[i][-1]=0
            self.assertFalse(check.proof(test,2.5))
            test[i].pop()
            self.assertFalse(check.proof(test,2.5))

    def test_rhotic_patch(self):
        from rhotic19 import valid,spelling,confirmed,bounds,isolated
        x='马路那边风景很好'
        s=spelling(x,x,4,4)
        self.assertEqual(s.result,'马路那边儿风景很好')
        self.assertTrue(valid(x))
        for a,b in [('今天下午一点','出发'),('大家一点','见面'),('还要等到一点','半集合'),
                    ('单价一块','五毛钱'),('这边','儿童很多'),('拿一点','钱出来'),
                    ('我家那边','子女不少'),('刚才说的那个字是','二号的二'),
                    ('他在这','个地方'),('班里来了几个','小朋友'),('放在桌子上面','二号位')]:
            self.assertIsNone(spelling(a+b,a+b,len(a),len(a)))
        for tail in ('外号','保留','逐字原话','剂量','二号','姓名','给药','听写','转述','改为','我说错了'):
            self.assertFalse(valid(x+tail))
        parts=[s.result]*8
        self.assertEqual(confirmed(s,[x,x],parts),(0,8))
        self.assertFalse(confirmed(s,[x,x],parts[:4]+[x]*4))
        self.assertFalse(confirmed(s,[x,s.result],[x]*8))
        self.assertFalse(confirmed(s,[s.result]*2,[]))
        rows=[[1200,1280,1440,.9,3.,.04]]*6
        self.assertEqual(bounds(rows,3000),(1200,1280,1440,1140,1355))
        self.assertIsNone(bounds(rows,1390))
        self.assertIsNone(bounds([None]+rows[1:],3000))
        self.assertIsNone(bounds(rows[:4]+[None,None],3000))
        for j,k in [(1,1440),(3,.1),(4,-1.),(5,.5)]:
            changed=np.array(rows)
            changed[:,j]=k
            if j==1:
                changed[0,j]=1100
            self.assertIsNone(bounds(changed.tolist(),3000))
        demo=np.array([[.02]*6,[.91]*6,[.76]*6])
        self.assertTrue(isolated(demo))
        for i in range(3):
            broken=demo.copy()
            broken[i]=float(i==0)
            self.assertFalse(isolated(broken))
        self.assertFalse(isolated(demo[:,:5]))
        demo[1,0]=np.nan
        self.assertFalse(isolated(demo))

    def test_named_list_atomic(self):
        x='围巾拿五条，帽子取七顶。哎，我说错了，帽子取四顶，围巾拿两条。'
        triple='毛衣留八件，雨鞋带四双，口罩拿六个。呃，刚才我报错了，口罩拿两个，毛衣留四件，雨鞋带五双。'
        split='手册印九本，不对，印六本，纸箱留五个。嗯，纸箱我说错了，留两个。'
        for s,y in [(x,'围巾拿两条，帽子取四顶。'),(triple,'毛衣留四件，雨鞋带五双，口罩拿两个。'),
                    (split,'手册印六本，纸箱留两个。')]:
            self.assertEqual(self.e.analyze(s)[0],s)
            value,proof=revise(self.e,s)
            self.assertEqual(value,y)
            self.assertTrue(proof.get('namedList') or proof.get('separateCounts'))
            for z in (s+'核实后再定。',s+'第二种不行。','请逐字记录，'+s,s+'先别改。'):
                self.assertEqual(revise(self.e,z)[0],z)
        for z in (x.replace('取四顶','取四个'),x.replace('取四顶','买四顶'),
                  x.replace('帽子取四顶','围巾拿两条'),x.replace('帽子取四顶','另外一批帽子取四顶'),
                  split.replace('纸箱我','手册我'),split.replace('留两个','退两个'),
                  x.replace('围巾','针剂'),x.replace('围巾','药丸'),triple.replace('口罩拿两个，','')):
            self.assertEqual(revise(self.e,z)[0],z)

    def test_last_request(self):
        x='咱们去湖边吧，算了，风太大，去图书馆吧，太阳伞还给邻居。'
        y='风太大，咱们去图书馆吧，太阳伞还给邻居。'
        a='新书下周再寄，哦算了，怕赶不上，明天就寄，地址不变。'
        b='怕赶不上，新书明天就寄，地址不变。'
        for s,expected in [(x,y),(a,b)]:
            self.assertEqual(self.e.analyze(s)[0],s)
            self.assertEqual(revise(self.e,s)[0],expected)
            for f in ('慢着','等电话','第二种不行','听我念','只是示范','我说的是他们',
                      '我收回这句话','等一下再定','行不行','先别动','还是第一种','前面的别删'):
                z=s.rsplit('，',1)[0]+'，'+f+'。'
                self.assertEqual(revise(self.e,z)[0],z)
        for z in (x.replace('去图书馆吧','你去图书馆吧'),x.replace('去图书馆吧','去图书馆好吗？'),
                  a.replace('明天就寄','明天就寄行不行？'),a.replace('新书','药品'),a.replace('新书','合同')):
            self.assertEqual(revise(self.e,z)[0],z)

    def test_named_owner(self):
        a='云端指标采集平台'
        b='云端日志采集平台'
        c='云端账单采集平台'
        x='研发组使用'+a+'，运维组使用'+b+'。'
        y='数据组使用'+c+'。'
        common='设备都放在楼上。'
        def ask(role,thing='云端集平台'):
            return '帮我查一下'+role+'的'+thing+'。'
        for prior in (x+y,y+x,x+common):
            for role,label in [('研发组',a),('运维组',b),('数据组',c)]:
                text=ask(role)
                want=ask(role,label) if role in prior else text
                value,info=self.e.analyze(text,context=prior)
                self.assertEqual(value,want)
                if want!=text:
                    self.assertTrue(info.get('ownerReference'))
                self.assertEqual(self.e.analyze(prior+text)[0],prior+want)
        for label in ('云端平台','云端采集平台','云端资料集平台',a,b,c):
            text=ask('研发组',label)
            self.assertEqual(self.e.analyze(text,context=x+y)[0],text)
        text=ask('研发组')
        for prior in ('如果'+x,'上次的草案。'+x,x+'两边互换了。',x+'这里简称云端集平台。',
                      x+'研发组使用'+c+'。',x+'请逐字照录。',x+'我刚才说反了。',x.replace('使用','并未使用',1),x+'举个例子。'):
            self.assertEqual(self.e.analyze(text,context=prior)[0],text)
            self.assertEqual(self.e.analyze(prior+text)[0],prior+text)
        for alternate in ('请研发组介绍一下云端集平台。','帮我查一下云端集平台。',
                          '不要看研发组的云端集平台。','帮我打开研发组的云端集平台。'):
            self.assertEqual(self.e.analyze(alternate,context=x)[0],alternate)
        self.assertEqual(self.e.analyze(text,context=x,terms=['云端集平台'])[0],text)

    def test_native_glossary(self):
        x,y='我们介绍计划。','我们比如介绍计划。'
        trace=dict(accepted=1,reviewMs=[300,960],listenFor='比如',suggestion=y,excerpt=y)
        with patch.object(audio19,'_first',return_value=(y,trace))as check:
            call=lambda terms:audio19.request(self.e,x,bytes(32000),None,initial=x,terms=terms)
            value,proof=call(['教室'])
            self.assertEqual(value,y)
            self.assertEqual(proof,dict(accepted=1,reviewMs=[300,960]))
            self.assertEqual(check.call_count,1)
            for term in ['比如','我们','介绍','们介','比如介绍']:
                self.assertEqual(call([term]),(x,dict(keepTerm=1)))
            self.assertEqual(call(['计划'])[0],y)
        self.assertFalse(audio19.history_veto(x,y,'上一段讲的是安排。'))
        self.assertTrue(audio19.history_veto(x,y,'这段内容请逐字照录。'))
        self.assertTrue(audio19.history_veto(x,y,'另起一段，这是我念的内容。'))

    def test_dimension_confirmation(self):
        x='书柜长二米，哦不，五米，宽三米，宽没说错，三米就行。'
        self.assertEqual(revise(self.e,x)[0],'书柜长五米，宽三米。')
        for z in (x.replace('没说错','说错了'),x.replace('宽没','长没'),x.replace('三米就行','二米就行'),
                  x+'要再核对。','举个例子，'+x,'暂定'+x,x.replace('三米就行','三毫米就行')):
            self.assertEqual(revise(self.e,z)[0],z)

    def test_change_after_veto(self):
        x='阅读课定在周三，改到周五，等等，周五也不行，最后改到周日。'
        self.assertEqual(revise(self.e,x)[0],'阅读课改到周日。')
        for z in (x.replace('周五也','周三也'),x.replace('最后','可能'),x.replace('周日','周五'),
                  x+'前面那个才有效。','举例'+x,'传言'+x,x.replace('最后改到','另一个班改到')):
            self.assertEqual(revise(self.e,z)[0],z)

    def test_date_and_other_subject(self):
        examples=[
            ('咱们明天去跳舞吧。算了，教室太挤，还是去参加读书会，下午集合。',
             '教室太挤，咱们明天还是去参加读书会，下午集合。'),
            ('春联下周再贴，算了怕弄脏了，今天先贴，窗花还是下周贴。',
             '怕弄脏了，春联今天先贴，窗花还是下周贴。')]
        for x,y in examples:
            self.assertEqual(revise(self.e,x)[0],y)
            self.assertEqual(self.e.analyze(x)[0],x)
            for z in (x+'还在商量。',x.replace('算了','不算了'),x.replace('算了','算了要是')):
                self.assertEqual(revise(self.e,z)[0],z)

    def test_request_reuse(self):
        import replay19
        self.assertIsNone(replay19._ACTIVE.get())
        with self.assertRaises(ArithmeticError):
            with replay19.request():
                cache=replay19._ACTIVE.get()
                cache['temp']=1
                with replay19.request():
                    self.assertEqual(replay19._ACTIVE.get(),{})
                self.assertEqual(cache['temp'],1)
                raise ArithmeticError()
        self.assertFalse(cache)
        self.assertIsNone(replay19._ACTIVE.get())

    def test_silence_and_shapes(self):
        self.assertEqual(audio19.recognize(self.e,bytes(32000),None),('','',dict(silent=1)))
        a=Alphabet(self.e.index)
        for bad in [np.zeros((0,412)),np.zeros((40,15)),np.full((2,412),np.nan),np.ones((4,412))]:
            with self.assertRaises(ValueError):
                Track(a,bad)
        t=Track(a,np.zeros((10,412)))
        self.assertFalse(t.events)
        self.assertIsNone(t.likelihood('比帧数还要长很多的一个音节序列'))
        self.assertEqual(audio19.confirm_editor(t,'嗯，我在。','我在。',{},editor=self.e)[0],'嗯，我在。')


if __name__=='__main__':
    unittest.main()
