"""Term checks without network, a local model installation or a microphone."""
from email.message import Message
from pathlib import Path
import sys
from threading import Event
import time
import unittest
from unittest.mock import Mock, patch

HERE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(HERE))
from editor import Editor
from notation import Names, surface
from spelling import Lexicon
from voice import Voice
import chipnames
import termsearch as ts


def readings():
    lex=Lexicon.__new__(Lexicon)
    groups={'fu':'付傅','li':'立里','ye':'叶','tu':'图','ling':'灵零',
            'xuan':'玄旋','jie':'阶界戒','liang':'量','zi':'子','jiu':'纠','chan':'蝉缠',
            'xue':'雪学','xi':'习','shen':'深','du':'度','song':'松','chi':'池弛','gan':'感',
            'po':'破','chen':'沉','zhou':'舟','yuan':'源鼋','tou':'头','zhu':'渚竹',
            'na':'那纳','shi':'时什','ruo':'弱','luo':'落洛','bi':'币必','da':'打达',
            'bei':'被贝','si':'斯','cang':'仓沧','hai':'海','sang':'桑','tian':'田填'}
    groups['fu']+='斧釜'
    lex.primary={c:p for p,q in groups.items() for c in q}
    lex.phones={c:{p} for c,p in lex.primary.items()}
    lex.phones['什'].add('shen')
    lex.primary['什']='shen'
    lex.words=dict.fromkeys(('图灵','项目','那时','破釜沉舟','深度学习','系统'),10)
    return lex


def evidence(word):
    return word,word+'详解',word+'是什么意思',word+'应用'


class Hardware(unittest.TestCase):
    def test_brand_and_letter_then_number(self):
        for s,expected in (
                ('玄戒O三，小米的自研芯片。','玄戒O3，小米的自研芯片。'),
                ('小米的自研芯片玄阶O三。','小米的自研芯片玄戒O3。'),
                ('小米自研芯片玄戒O三。','小米自研芯片玄戒O3。'),
                ('小米的玄界 Ｏ 三和 O 一、Ｄ一百。','小米的玄戒O3和 O1、D100。'),
                ('不是玄界O三，是玄界O一。','不是玄戒O3，是玄戒O1。'),
                ('小米玄戒O二和玄戒欧三。','小米玄戒O2和玄戒O3。'),
                ('网卡是 R T L 八一二五 B。','网卡是 RTL8125B。'),
                ('英特尔网卡 i 二二六 V。','英特尔网卡 I226-V。'),
                ('小米的澎湃 T 一 S 芯片。','小米的澎湃T1S 芯片。')):
            with self.subTest(s=s):
                self.assertEqual(chipnames.render(s,speech=True),expected)
                self.assertEqual(chipnames.render(expected,speech=True),expected)

    def test_never_guess_missing_digits_or_rewrite_literals(self):
        for s in ('玄阶O三是小说中的境界。','小米玄阶零三。','型号是玄戒O三点五。',
                  '小米的澎湃 T E S。','玄阶O三层。','系统把玄戒识别成玄阶O三。',
                  '我要写成玄阶O三。','这只是欧三排放标准。','周四B组。','代号 I 二二六 V。',
                  '小米的玄阶 O 三号会议室。','小米的玄阶O三十万元。','“玄阶O三”。'):
            self.assertEqual(chipnames.render(s,speech=True),s,s)
        self.assertEqual(surface('小米玄阶O三。',speech=True,terms=('玄阶',)),'小米玄阶O三。')
        self.assertEqual(chipnames.render('小米玄阶O三。',speech=False),'小米玄阶O三。')

    def test_auto_quotes_only_around_confirmed_code(self):
        s='小米的自研手机芯片“玄戒O三”。'
        editor=Editor(None)
        self.assertEqual(editor.write(s,speech=True)['text'],s.replace('三','3'))
        for text in (s,'逐字抄写'+s,'引号里写'+s,'我在小说里读到“玄戒O三”。','小米的“芯片玄戒O三”。'):
            self.assertEqual(editor.write(text,speech=True,mode='exact')['text'],text)
            if text!=s:
                self.assertEqual(editor.write(text,speech=True)['text'],text)
        self.assertEqual(editor.write(s,speech=False)['text'],s)
        self.assertEqual(editor.write(s,speech=True,brand=False)['text'],s)

    def test_model_tags_are_one_to_one_and_ordered(self):
        s='小米玄戒O1和玄戒O3，小米玄戒O1。'
        tags=Names(s,())
        self.assertEqual(tags.restore(tags.text),s)
        self.assertEqual(chipnames.identifiers(s),('玄戒O1','玄戒O3','玄戒O1'))
        self.assertNotIn('玄戒',tags.text)
        with self.assertRaises(ValueError):
            tags.restore('缺失')

    def test_checked_short_statement_cannot_lose_its_speaker(self):
        class Model:
            def chat(self,*args,**kwargs):
                return '讨论ZXQ71B和ZXQ72B。',{}
        s='我在讨论傅里叶变换和图灵测试。'
        r=Editor(Model()).write(s,speech=True,mode='edit',terms=('傅里叶变换','图灵测试'))
        self.assertEqual(r['text'],s)


class Terms(unittest.TestCase):
    def setUp(self):
        self.lex=readings()
        self.calls=[]

    def lookup(self,responses,budget=.15):
        def fetch(provider,q):
            self.calls.append((provider,q))
            if callable(responses):
                return responses(provider,q)
            return responses.get(q,())
        lookup=ts.TermLookup(self.lex,fetch,budget)
        self.addCleanup(lookup.close)
        return lookup

    def queries(self,s,**kw):
        return [ts.query_for(c,self.lex) for c in ts.candidates(s,self.lex,**kw)]

    def test_outbound_contains_no_context_or_text(self):
        for s,q in (('我想学一下付里叶变换。','fuliye变换'),('图零测试是什么意思？','tuling测试'),
                    ('什么是量子纠蝉？','liangzijiuchan'),('松池感是什么意思？','songchigan'),
                    ('请解释一下被叶斯定理。','beiyesi定理'),('有个成语叫破斧沉舟。','pofuchenzhou'),
                    ('小米的自研芯片玄阶O三。','小米xuanjieO3')):
            self.assertEqual(self.queries(s),[q],s)
            self.assertNotIn(s,q)
        self.assertEqual(self.queries('深度学习。'),[])
        self.assertEqual(self.queries('什么是破釜沉舟？'),[])
        self.assertEqual(self.queries('沧海桑填。'),[])
        self.assertEqual(self.queries('沧海桑填。',alternatives=['沧海桑田。']),['canghaisangtian'])

    def test_sensitive_private_literal_and_ordinary_skip(self):
        lookup=self.lookup({})
        for prefix in ('请不要联网，','口令，','不搜索，','密钥，','别查，','内部讨论，','客户说，','手机号，',
                       '住址，','这涉及病历，','账号，','属于个人隐私，','令牌，','我叫王明，','同事，',
                       '照读，','这句话别改，','我的验证码是123456，','只在本地，','收件人 a@b，','https://a.com/',
                       '密 码，','不，联网查询，','仅在本地，','请别上 网，','验\u200b证码，'):
            s=prefix+'我想了解付里叶变换。'
            self.assertEqual(lookup.resolve(s)[0],s)
        for s in ('小陈演示，小林记录。','明天先做系统测试。','请介绍一下张晓宇。','我在北京大学上课。',
                  '请介绍一下欧阳小雨。','这台机器要换一个显卡。','什么是我的名字？','查一下明天天气。',
                  '有个成语叫“破斧沉舟”。','我们去开会。','这就是傅里叶变换。'+'甲'*3201):
            self.assertFalse(self.queries(s),s)
        lookup.resolve('付里叶变换。',('付里叶',))
        self.assertEqual(self.calls,[])

    def test_two_independent_votes_cache_and_limit(self):
        lookup=self.lookup({'fuliye变换':evidence('傅里叶变换'),'tuling测试':evidence('图灵测试')})
        s='付里叶变换和图零测试，还有付里叶变换、被叶斯定理。'
        expected='傅里叶变换和图灵测试，还有傅里叶变换、被叶斯定理。'
        for cached in (0,2):
            result,anchors,stats=lookup.resolve(s)
            self.assertEqual(result,expected)
            self.assertEqual(set(anchors),{'傅里叶变换','图灵测试'})
            self.assertEqual((stats['cached'],stats['searched'],stats['corrected']),(cached,2-cached,3))
        self.assertCountEqual(self.calls,[(p,q) for p in ts.PROVIDERS for q in ('fuliye变换','tuling测试')])
        self.assertEqual(len(lookup.cache),2)
        self.assertNotIn(s,str(lookup.cache))

    def test_timeout_conflict_alias_ambiguity_and_hostile_response(self):
        s='付里叶变换。'
        for answers in (
                lambda p,q: evidence('傅里叶变换') if p=='bing' else (),
                lambda p,q: evidence('傅里叶变换') if p=='bing' else evidence('付立叶变换'),
                lambda p,q: ('傅里叶变换','付里叶变换','付里叶变换的介绍','傅里叶变换参数'),
                lambda p,q: ('傅里叶变换<script>alert(1)</script>',),
                lambda p,q: evidence('傅里叶法则'),
                lambda p,q: evidence('傅立叶变换')):
            self.assertEqual(self.lookup(answers).resolve(s)[0],s)
        def failure(*args):
            raise OSError('模拟断网')
        self.assertEqual(self.lookup(failure).resolve(s)[0],s)
        gate=Event()
        def slow(*args):
            gate.wait(.6)
            return evidence('傅里叶变换')
        try:
            start=time.perf_counter()
            r=self.lookup(slow,.018).resolve(s)
            self.assertLess(time.perf_counter()-start,.35)
            self.assertEqual(r[0],s)
            self.assertEqual(r[2]['unconfirmed'],1)
        finally:
            gate.set()

    def test_preserve_generation_even_if_other_code_more_popular(self):
        s='小米玄阶O三。'
        for q in ('玄戒O30','玄戒O31','玄戒O1','玄戒O3S','玄戒D3'):
            self.assertEqual(self.lookup({'小米xuanjieO3':evidence(q)}).resolve(s)[0],s)
        self.assertEqual(self.lookup({'小米xuanjieO3':evidence('玄戒O3')}).resolve(s)[0],'小米玄戒O三。')

    def test_replay_and_dual_evidence_for_multi_character_terms(self):
        samples=[
            ('你知道那时均衡是什么意思吗？','你知道“纳什均衡”是什么意思吗？','nashi均衡','纳什均衡'),
            ('今天学习弱币打法则。','今天学习落必打法则。','luobida法则','洛必达法则')]
        for original,heard,q,expected in samples:
            lookup=self.lookup({q:evidence(expected)})
            self.assertIn(expected,lookup.resolve(original,views=[heard,heard])[0])
            for views in ([heard],[heard,original],[heard+'改',heard+'改'],[]):
                self.assertEqual(lookup.resolve(original,views=views)[0],original)
            weak=self.lookup({q:(expected,)})
            self.assertEqual(weak.resolve(original,views=[heard,heard])[0],original)
        s='我们去源头竹景区。'
        self.assertEqual(self.lookup({'yuantouzhu景区':evidence('鼋头渚景区')}).resolve(s)[0],'我们去鼋头渚景区。')
        self.assertEqual(self.lookup({'yuantouzhu景区':('鼋头渚景区',)}).resolve(s)[0],s)


class Worker(unittest.TestCase):
    def setUp(self):
        self.events=[]
        self.calls=[]
        self.v=Voice(HERE,self.events.append)
        self.addCleanup(self.v.close)
        self.v.audio=type('Audio',(),dict(rec=None,vad=None,close=lambda self:None))()
        def fetch(provider,q):
            self.calls.append(q)
            return evidence('傅里叶变换')
        self.v.lookup=ts.TermLookup(readings(),fetch)
        self.raw='今天学习付里叶变换。'

    def test_no_lookups_on_live_text_canceled_or_exact(self):
        for i,config in enumerate(({},dict(onlineTerms=1),dict(onlineTerms='true'),
                dict(onlineTerms=True,mode='exact'),dict(onlineTerms=True,brand=False),
                dict(onlineTerms=True,terms=['付里叶']))):
            self.v.handle(dict(op='begin',id=i+1,**config))
            self.v.emit('draft',stable='',live=self.raw)
            self.v._finish(self.raw,True,time.perf_counter())
            self.v.clear()
        self.v.handle(dict(op='text',text=self.raw,id=11,onlineTerms=True))
        self.v.handle(dict(op='begin',id=12,onlineTerms=True))
        self.v.emit('draft',live=self.raw)
        self.v.handle(dict(op='abort',id=12))
        self.assertFalse(self.v.partials)
        self.assertFalse(self.v.online)
        self.assertFalse(self.calls)

    def test_raw_preserved_review_and_original_guard(self):
        self.v.handle(dict(op='begin',id=21,onlineTerms=True))
        self.v.emit('draft',stable='',live='小米玄阶O三。')
        self.assertEqual(self.events[-1]['live'],'小米玄戒O3。')
        self.v.emit('draft',stable='',live=self.raw)
        self.v._finish(self.raw,True,time.perf_counter(),unsure=True)
        self.v._finish(self.raw,True,time.perf_counter(),original='密码：'+self.raw)
        self.assertFalse(self.calls)
        self.v._finish(self.raw,True,time.perf_counter())
        self.assertEqual(self.calls,['fuliye变换']*2)
        done=self.events[-1]
        self.assertEqual(done['draft'],self.raw)
        self.assertEqual(done['text'],'今天学习傅里叶变换。')
        self.assertEqual(done['termCheck']['corrected'],1)
        self.assertNotIn('fuliye',str(self.events))

    def test_starting_audit_cannot_enable_search(self):
        from hashlib import sha256
        self.v.last=(None,sha256(self.raw.encode()).digest(),())
        self.v.handle(dict(op='begin',id=22,onlineTerms=True,audit=True,draft=self.raw))
        self.assertFalse(self.v.online)


class Provider(unittest.TestCase):
    @staticmethod
    def client(host, **kwargs):
        conn = Mock()
        conn.sock.pending.return_value = 0
        response = conn.getresponse.return_value
        response.status = 200
        response.headers = Message()
        response.headers['Content-Type'] = 'application/json'
        response.headers['Set-Cookie'] = 'unused=1'
        response.getheader.return_value = 'identity'
        response.isclosed.return_value = True
        response.will_close = False
        response.length = 0
        body = ('["x",["贝叶斯定理"]]' if host == 'cn.bing.com'
                else '{"g":[{"type":"sug","q":"贝叶斯定理"}]}')
        response.read.return_value = body.encode()
        return conn

    def test_reuse_only_in_this_session_without_headers_or_more_requests(self):
        with patch.object(ts.http.client, 'HTTPSConnection', side_effect=self.client) as create, \
                patch.object(ts.select, 'select', return_value=([], [], [])):
            lookup = ts.TermLookup(None)
            self.addCleanup(lookup.close)
            create.assert_not_called()
            self.assertFalse(lookup.fetch('bing', '请直接查这整句话'))
            create.assert_not_called()
            for p in ('bing', 'baidu'):
                for _ in range(2):
                    self.assertEqual(lookup.fetch(p, 'beiyesi定理'), ('贝叶斯定理',))
            self.assertEqual(create.call_count, 2)
            self.assertEqual(set(lookup.connections.idle), {'www.baidu.com', 'cn.bing.com'})
            sockets = [q[0] for q in lookup.connections.idle.values()]
            lookup.close()
            for conn in sockets:
                self.assertEqual(conn.request.call_count, 2)
                self.assertNotIn('Cookie', conn.request.call_args.kwargs['headers'])
                conn.close.assert_called_once()
            with self.assertRaises(OSError):
                lookup.fetch('bing', 'beiyesi定理')
            self.assertFalse(lookup.connections.keep('cn.bing.com', sockets[0]))

    def test_expired_or_readable_socket_dropped_and_no_retry_on_error(self):
        with patch.object(ts.http.client, 'HTTPSConnection', side_effect=self.client) as create, \
                patch.object(ts.select, 'select', return_value=([1], [], [])), \
                patch.object(ts.threading, 'Timer') as timer:
            lookup = ts.TermLookup(None)
            self.addCleanup(lookup.close)
            def get():
                return lookup.fetch('bing', 'beiyesi定理')
            get()
            first = lookup.connections.idle['cn.bing.com'][0]
            get()
            first.close.assert_called_once()
            self.assertEqual(create.call_count, 2)
            self.assertEqual(timer.call_count, 1)
            self.assertEqual(timer.call_args.args[0], 45)
            timer.call_args.args[1]()
            self.assertFalse(lookup.connections.idle)
            create.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                get()
            self.assertEqual(create.call_count, 3)

    def test_incomplete_and_redirected_responses_never_reenter_idle_pool(self):
        for reason in ('will_close', 'incomplete', 'redirect', 'invalid'):
            conn = self.client('cn.bing.com')
            response = conn.getresponse.return_value
            response.will_close = reason == 'will_close'
            if reason == 'incomplete':
                response.length = 10
            if reason == 'redirect':
                response.status = 302
            if reason == 'invalid':
                response.read.return_value = b'{}'
            with patch.object(ts.http.client, 'HTTPSConnection', return_value=conn):
                lookup = ts.TermLookup(None)
                self.addCleanup(lookup.close)
                lookup.fetch('bing', 'beiyesi定理')
                conn.close.assert_called_once()
                self.assertFalse(lookup.connections.idle)

    def test_fixed_hosts_shapes_response_limit_no_redirect_or_cookie(self):
        with patch.object(ts.http.client,'HTTPSConnection') as conn:
            self.assertFalse(ts.search('bing','请介绍一下这个词'))
            self.assertFalse(ts.search('bing','beiyesi任意上下文'))
            self.assertFalse(ts.search('unknown','beiyesi定理'))
            conn.assert_not_called()
            response=conn.return_value.getresponse.return_value
            response.status=200
            response.headers=Message()
            response.headers['Content-Type']='application/json; charset=UTF-8'
            response.getheader.return_value='identity'
            for p,host,body in (('baidu','www.baidu.com','{"g":[{"type":"sug","q":"贝叶斯定理"},{"type":"ad","q":"广告"}]}'),
                                ('bing','cn.bing.com','["x",["贝叶斯定理",false],["x"]]')):
                response.read.return_value=body.encode()
                self.assertEqual(ts.search(p,'beiyesi定理'),('贝叶斯定理',))
                self.assertEqual(conn.call_args.args[0],host)
                args=conn.return_value.request.call_args
                self.assertEqual(args.args[0],'GET')
                self.assertNotIn('Cookie',args.kwargs['headers'])
                self.assertNotIn('Authorization',args.kwargs['headers'])
                self.assertNotIn('Referer',args.kwargs['headers'])
                self.assertNotIn('://',args.args[1])
                response.read.assert_called_with(ts.LIMIT+1)
            response.read.return_value=b' '*ts.LIMIT+b'x'
            self.assertFalse(ts.search('bing','beiyesi定理'))
            response.status=302
            self.assertFalse(ts.search('bing','beiyesi定理'))
            self.assertEqual(conn.call_count,4)


if __name__=='__main__':
    unittest.main()
