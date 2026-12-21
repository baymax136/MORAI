"""Exercise numeral formatting without collecting any recordings.
Usage: run20.ps1 check_notation.py INSTALL [--session] [--wav FILE]
The optional WAV is a synthetic reading of 跟说把四B进行横向对比。
"""
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
import argparse
import sys

PAIRS = [
    ('说把四B','说吧4B'),
    ('说把 四 B','说吧4B'),
    ('跟说把四B进行横向对比。','跟说吧4B进行横向对比。'),
    ('用说把四b做个测试。','用说吧4B做个测试。'),
    ('用说吧４Ｂ和说把一点七B对比。','用说吧4B和说吧1.7B对比。'),
    ('请问说把4 B改口效果怎么样？','请问说吧4B改口效果怎么样？'),
    ('这次对比说，把四B和一点七B模型。','这次对比说吧4B和1.7B模型。'),
    ('再对比说把九B。','再对比说吧9B。'),
    ('我说把四B改成五B。','我说把4B改成5B。'),
    ('他说把四B铅笔递给我。','他说把4B铅笔递给我。'),
    ('说把四B换成九B。','说把4B换成9B。'),
    ('十六GB、三十二 G B、六十四GB。','16GB、32GB、64GB。'),
    ('零点六B和一点七B','0.6B和1.7B'),
    ('三点零五GHz','3.05GHz'),
    ('一百二十八GB，二百五十六MB。','128GB，256MB。'),
    ('四零八零Ti，二〇二六X，零零七A。','4080Ti，2026X，007A。'),
    ('幺零幺A','101A'),
    ('二点五Gbps，三点五mm。','2.5Gbps，3.5mm。'),
    ('一千零二十四MB','1024MB'),
    ('两百五十六GB','256GB'),
    ('一千零一十Hz','1010Hz'),
    ('四万KB','40000KB'),
    ('5 G，4 K，1.7 B','5G，4K，1.7B'),
    ('两K显示器，三D打印，四K视频，五G手机。','2K显示器，3D打印，4K视频，5G手机。'),
    ('四G/五G','4G/5G'),
    ('周四B组测试说把四B。','周四B组测试说吧4B。'),
    ('八Mb和八MB','8Mb和8MB'),
    ('量化模型七b和十四b','量化模型7B和14B'),
    ('🎙️四Ｂ\n一点七B','🎙️4B\n1.7B'),
    ('四十ABC','40ABC'),
    ('字母编号七ab、零零八xYz。','字母编号7ab、008xYz。'),
    ('最高四K，最大八GB。','最高4K，最大8GB。'),
    ('我是说把四B的内容移出来。','我是说把4B的内容移出来。'),
    ('用七B替代说把四B。','用7B替代说吧4B。'),
]
UNCHANGED = (
    '说吧4B','我说把四本书拿过来。','听我说把钥匙放哪儿。','家徒四壁。','四壁上都有画。',
    '周四B组来检查。','周一A组和周二B组','星期三 A班','礼拜五B超','高一A班','大二B组',
    '下午三点四B组开会。','开会时间九点半。','双十一CPU促销','统一API接口','唯一AI应用',
    '星期四B站','一千二GB','一百二GB','二十十B','十零三K','四点五点六B','两三GB',
    '一B超室','第二B组','四个B','四比三','四倍','我有四个，B组有三个。','四\nB','四，B',
    '请用汉字写四B','请逐字记录说把四B。','请照抄说把四B','原文是三十二GB',
    '密码四B','https://abc.test/四B','abc_四B','四B_log','联系人王一ABC',
    '4MB','8Mb','100Mbps','iPhone 16 Pro','Windows 11 ARM','RTX 4080','3D打印','七 English words',
)


def spell(n):
    # Generate independent, unambiguous ordinary readings up to 9999.
    if n == 0:
        return '零'
    out, zero = '', False
    for digit, unit in zip(f'{n:04d}', ('千','百','十','')):
        if digit == '0':
            zero = bool(out)
            continue
        if zero:
            out += '零'
            zero = False
        if not (unit == '十' and digit == '1' and not out):
            out += '零一二三四五六七八九'[int(digit)]
        out += unit
    return out


def test_rules(module):
    for i in range(10000):
        spoken = spell(i) + 'GB'
        assert module.render(spoken) == f'{i}GB', spoken
    for source, expected in PAIRS:
        actual = module.render(source)
        assert actual == expected, (source, expected, actual)
        assert module.render(actual) == actual, actual
    for source in UNCHANGED:
        assert module.render(source, speech=True) == source, source
    assert module.render('说吧，四壁。') == '说吧，四壁。'
    assert module.render('说吧，四壁。', speech=True) == '说吧4B。'
    assert module.render('说吧，四壁都涂成白色。', speech=True) == '说吧，四壁都涂成白色。'
    print('grammar',10000,'phrases',len(PAIRS),'controls',len(UNCHANGED),'audio-specific',3)


def test_session(root, shared, wav=None):
    import local
    args = SimpleNamespace(model=root, runtime=shared/'morai-polish/runtime', sayit=shared/'sayit',
        backend='cuda', preview=True, threads=4, asr_bin=None, terms=(), context='', draft=None,
        mode='faithful', wav=None, full=False, loss=None)
    with closing(local.Session(args)) as app:
        app.start()
        assert app.device == 'cuda'
        for mode in local.MODES:
            reply = app.request(dict(text='说把四B', mode=mode))
            assert reply['draft'] == '说把四B' and reply['text'] == '说吧4B', (mode, reply)
            assert reply['spans'] and not reply['recovered'] and not reply['fallback']
        for term in ['说把四B', '说把', '四B', '四']:
            reply = app.request(dict(text='说把四B', terms=[term]))
            assert term in reply['text'], (term,reply)
        assert app.request(dict(text='说把四B', terms=['无关的词']))['text'] == '说吧4B'
        assert app.request('我说把四B改成五B。')['text'] == '我说把4B改成5B。'
        for source in ('我说把四本书送回去。','周四B组来检查。','请逐字记录说把四B。'):
            assert app.request(source)['text'].replace(' ','') == source
        assert app.request(dict(text='说把四B',context='不用改动前文。'))['text'] == '说吧4B'
        print('session OK',local.MODES)
        if wav is None:
            return
        reply = app.request(dict(wave=str(wav)))
        assert '说吧4B' in reply['text'] == reply['verified'] and 'Vulkan' in reply['asrBackend'], reply
        assert not reply['fallback'] and not reply['recovered']
        draft, checked = reply['draft'], reply['verified']
        for mode in ('explicit','readable','faithful'):
            restyled = app.request(dict(operation='restyle',draft=draft,verified=checked,mode=mode))
            assert restyled['verified'] == checked and '说吧4B' in restyled['text'], restyled
        if '四B' in draft:
            held = app.request(dict(operation='restyle', draft=draft, verified=checked, terms=['四B'],
                                    previousOptions=dict(context='',terms=[])))
            assert '四B' in held['verified'], held
        print('WAV OK', draft, '=>', checked)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('--session',action='store_true')
    parser.add_argument('--wav',type=Path)
    parser.add_argument('--shared',type=Path,default=Path(r'D:\MORAI-Models'))
    args = parser.parse_args()
    sys.path[:0] = [str(args.root),str(args.root/'model')]
    import notation20
    test_rules(notation20)
    if args.session or args.wav:
        test_session(args.root,args.shared,args.wav)
