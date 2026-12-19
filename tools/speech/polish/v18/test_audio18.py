"""CPU-only regression cases. No model, personal data or network required."""
import unittest
from unittest.mock import patch
import numpy as np

import audio18 as a


def signal(n=2):
    t=np.arange(a.RATE*n)/a.RATE
    return np.rint(2500*np.sin(650*t)*np.cos(13*t)).astype('<i2').tobytes()


class Editor:
    def __init__(self):
        self.calls=[]

    def analyze(self,text,**kw):
        self.calls.append((text,kw))
        return text+'。',{'plain':1}


class Decoder:
    def __init__(self,*reads):
        self.stream=iter(reads)

    def decode(self,pcm):
        return next(self.stream)


class AudioTest(unittest.TestCase):
    def setUp(self):
        self.raw=signal()
        self.editor=Editor()

    def repair(self,x,y,loss='internal',**kwargs):
        return a.repair(self.editor,x,self.raw,Decoder(y,y,y),loss=loss,**kwargs)

    def test_middle(self):
        y='下班以后顺路去超市买菜。'
        out,t=self.repair('下班以后，去超市买菜。',y,context='任何提示')
        self.assertEqual(out,y)
        self.assertEqual(t['added'],2)
        self.assertFalse(self.editor.calls)

    def test_tail(self):
        y='沿着河边散步到公园。'
        out,t=self.repair('沿着河边。',y,'tail')
        self.assertEqual(out,y)
        self.assertEqual(t['tail'],1)
        self.assertFalse(self.repair('沿着河边。',y)[1].get('accepted'))

    def test_disagreement(self):
        x='沿着河边。'
        rec=Decoder('沿着河边买菜','沿着河边散步','沿着河边等待')
        self.assertFalse(a.repair(self.editor,x,self.raw,rec,loss='tail')[1].get('accepted'))

    def test_same_span(self):
        rec=Decoder('下班以后顺路去超市买菜','下班以后顺路去超市买菜','下班以后去超市买菜')
        out,t=a.repair(self.editor,'下班以后去超市买菜',self.raw,rec,loss='internal')
        self.assertEqual(out,'下班以后顺路去超市买菜')
        self.assertEqual(t['agreement'],2)

    def test_protection(self):
        for x,y in [
            ('这次需要过去','这次不需要过去'),
            ('买个苹果','买三个苹果'),
            ('请联系老师','请联系王老师'),
            ('请联系李师傅','请联系李小明师傅'),
            ('我想去公园','我想让他去公园'),
            ('剩下转到卡上','剩下三百元转到卡上'),
            ('逐字记录下班以后去超市','逐字记录下班以后顺路去超市'),
            ('先看代码ABC','先看代码DEFABC'),
        ]:
            with self.subTest(x=x):
                out,t=self.repair(x,y)
                self.assertFalse(t.get('accepted'))
                self.assertEqual(a.clean(out),a.clean(x))
        x='下班以后去超市'
        self.repair(x,'下班以后路过去超市',terms=['超市'],context='不要覆盖')
        self.assertEqual(self.editor.calls[-1],(x,{'terms':['超市']}))

    def test_stale_and_silent(self):
        x,y='下班以后去超市','下班以后顺路去超市'
        for pcm in (self.raw,bytes(len(self.raw))):
            packet=dict(id=a.signature(pcm),heard=[y]*3)
            if pcm==self.raw:
                pcm=pcm[:-1]+bytes([pcm[-1]^255])
            self.assertEqual(a.patch(x,pcm,packet,'internal')[0],x)
        with self.assertRaises(ValueError):
            a.repair(self.editor,x,self.raw[:-1],Decoder(),loss='tail')

    def test_unmarked(self):
        x='昨天晚饭以后沿着河边散步到了附近的公园'
        self.assertFalse(a.needs_review(x,self.raw))
        self.assertEqual(a.repair(self.editor,x,self.raw,Decoder()),(x+'。',{'plain':1}))
        self.assertEqual(self.editor.calls,[(x,{})])
        self.assertTrue(a.needs_review('然后因为',self.raw))
        self.assertFalse(a.needs_review('然后因为',bytes(len(self.raw))))

    def test_partition(self):
        raw=signal(53)
        parts=[raw[i:j] for i,j in a.ranges(raw)]
        self.assertEqual(b''.join(parts),raw)
        self.assertTrue(all(len(p)<=a.MAX_PCM for p in parts))

    def test_context(self):
        left,right='前面讲到本地运行','现在接着谈测试'
        with patch.object(a,'read_pcm',return_value=signal(21)),patch.object(a,'needs_review',return_value=False):
            draft,out,_=a.transcribe(self.editor,'ignored',Decoder(left,right))
        self.assertEqual(draft,left+'\n'+right)
        self.assertEqual(out,left+'。\n'+right+'。')
        self.assertEqual(self.editor.calls,[(left,{}),(right,dict(context=left))])


if __name__=='__main__':
    unittest.main()
