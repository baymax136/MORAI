"""Offline regression tests for the post-evaluation correction path."""
import unittest

import explicit_release as release


class ExplicitReleaseTest(unittest.TestCase):
    def test_preserve_complement(self):
        pairs = [
            ('周三寄资料，等等，我重新核对了下，应该是周四寄。','周四寄资料。'),
            ('请提醒刘师傅带设备，不对，提醒董师傅。','请提醒董师傅带设备。'),
            ('买两双手套，等一下，买四双。','买四双手套。'),
            ('图标放在页面左侧，我说反了，放在右侧。','图标放在页面右侧。'),
            ('频率设成每周三次，改一下，每月两次。','频率设成每月两次。'),
            ('将文件转给赵老师，我说错了，转给陈老师。','将文件转给陈老师。'),
        ]
        for src, target in pairs:
            with self.subTest(src=src):
                self.assertEqual(release.resolve(src),target)
                self.assertEqual(release.revise(None,src)[0],target)
                self.assertEqual(release.resolve(target),target)

    def test_decline(self):
        for src in [
            '订两杯咖啡，等等，再订三杯。',
            '订两杯咖啡，等等，订四杯也行。',
            '刚才说的买两双，等一下，买三双也要。',
            '周三寄资料，等等，我重新核对了下，应该是周四寄吗？',
            '如果明天去，提醒刘工带设备，不对，提醒董工。',
            '写着“买两双，等等，买四双”。',
            '把机密文件转给赵老师，不对，转给陈老师。',
            '把报告转给赵老师，不对，转给陈老师，两个都要。',
            '账号转给赵老师，不对，转给陈老师。',
            '请提醒刘师傅带药，不对，提醒董师傅。',
        ]:
            with self.subTest(src=src):
                self.assertEqual(release.resolve(src),src)

    def test_ordinary(self):
        class Fake:
            def analyze(self,text,faithful):
                return text,dict(faithful=faithful)
        self.assertEqual(release.revise(Fake(),'出去走走。'),('出去走走。',{'faithful':True}))


if __name__=='__main__':
    unittest.main()
