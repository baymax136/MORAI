"""Exercise the shipped ONNX graph, model metadata and literal protections."""
import hashlib
import json
from pathlib import Path
import sys
import unittest

import numpy as np
from codec import render, split
from polish import Editor, protect, repeat, supported_removal

MODEL = Path(sys.argv.pop(1)) if len(sys.argv) > 1 else Path(__file__).parent


class RuntimeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.editor = Editor(MODEL)

    def test_layout(self):
        meta = json.loads((MODEL / "training.json").read_text("utf8"))
        if meta.get("release") == "0.6":
            self.assertEqual(self.editor.edition,"0.6")
            self.assertEqual(meta["parent"],"MORAI-Polish-0.5")
            self.assertEqual(meta["retainedActions"],248)
            self.assertEqual(len(self.editor.actions),meta["actions"])
            self.assertEqual(meta["weights"],24419619+385*(meta["actions"]-248))
            self.assertEqual(meta["tuned"],19396899+385*(meta["actions"]-248))
            self.assertGreater(meta["extra"]["aligned"]["train"],0)
            self.assertEqual(meta["stage"],"speech")
            self.assertTrue(self.editor.context_terms)
            self.assertIn(meta["fraction"],[35,65,100])
        elif meta.get("release") == "0.5":
            self.assertEqual(self.editor.edition,"0.5")
            self.assertEqual(meta["parent"],"MORAI-Polish-0.4")
            self.assertEqual(meta["retainedActions"],193)
            self.assertEqual(len(self.editor.actions),meta["actions"])
            self.assertEqual(meta["weights"],24398444+385*(meta["actions"]-193))
            self.assertEqual(meta["tuned"],19375724+385*(meta["actions"]-193))
            self.assertGreater(meta["fraction"],0)
            self.assertLessEqual(meta["fraction"],100)
            if meta["stage"]=="speech":
                self.assertEqual(meta["extra"]["trainingAudio"],384)
                self.assertTrue(self.editor.spoken_terms)
        elif meta.get("release") == "0.4":
            self.assertEqual(self.editor.edition,"0.4")
            self.assertEqual(meta["parent"],"MORAI-Polish-0.3")
            self.assertEqual((meta["weights"],meta["tuned"]),(24398444,19375724))
            self.assertEqual((meta["retainedActions"],len(self.editor.actions)),(193,193))
            self.assertEqual(meta["bestEpoch"],max(meta["trace"],key=lambda row:row["score"])["epoch"])
            self.assertIn(meta["fraction"],[0,40,70,100])
        elif meta.get("release") == "0.3":
            self.assertEqual(meta["parent"], "MORAI-Polish-0.2")
            self.assertEqual(meta["retainedActions"], 136)
            extra = 3 if meta.get("fluency") else 0
            self.assertEqual(meta["weights"], 24397289 + extra*385)
            self.assertEqual(meta["tuned"], 19374569 + extra*385)
            self.assertEqual(len(self.editor.actions), 190+extra)
        elif meta.get("parent"):
            self.assertEqual(meta["parent"], "MORAI-Polish-0.1")
            self.assertEqual((meta["weights"], meta["tuned"]), (24376499, 19353779))
            self.assertEqual((meta["retainedActions"], len(self.editor.actions)), (88, 136))
        else:
            self.assertEqual((meta["weights"], meta["tuned"]), (24358019, 19335299))
        self.assertLess((MODEL / "morai-polish.onnx").stat().st_size, 26_000_000)
        for name, expected in meta["recipe"].items():
            path = Path(__file__).parent / name
            if path.is_file():
                digest = hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
                self.assertEqual(digest, expected)

    def test_sequence_lengths(self):
        for n in [1, 127, 128, 129, 191, 192, 193, 311, 723]:
            for scores in self.editor.predict(["测"]*n, [""]*n):
                self.assertEqual(len(scores), n)
                self.assertTrue(np.isfinite(scores).all())
                self.assertTrue(np.allclose(scores.sum(-1), 1.0, atol=1e-5))

    def test_interrupted_clause_and_chain(self):
        if self.editor.edition!="0.6":
            self.skipTest("0.6 policy")
        def compact(t):
            return split(t)[0]
        for before,after in [
            ("我在，我在等，我在等他回复。","我在等他回复。"),
            ("我们明早，我们明早去爬山。","我们明早去爬山。"),
            ("这份文件我还没，这份文件我还没有看完。","这份文件我还没有看完。"),
            ("先做完，嗯，先做完准备工作再说。","先做完准备工作再说。")]:
            self.assertEqual(compact(self.editor.polish(before)),compact(after),before)

    def test_repeated_clauses_can_disagree(self):
        if self.editor.edition!="0.6":
            self.skipTest("0.6 policy")
        import re
        for original in ["我准备去跑步，我准备去看电影。","谁都说好，谁都说好，可就是没人买。",
                         "用微波炉不对，用烤箱也容易烤焦。","我想买靠椅不对，买凳子也占地方。",
                         "外婆说要买茶，外婆说要买糖。","我要买苹果不对，买梨也不对。",
                         "他问我同意吗？同意吗？","要不去接他，要不去找她。",
                         "这里记的是生活日记。今天我写了一篇日记。",
                         "不要打开那个链接。","价格从三十改到四十，先不要付款。",
                         "等确认后再提交，别先提交。"]:
            self.assertEqual(re.sub(r"\W","",self.editor.polish(original)),re.sub(r"\W","",original),original)

    def test_overlapping_restart_keeps_the_start_of_the_final_take(self):
        if self.editor.edition!="0.6":
            self.skipTest("0.6 policy")
        from codec import BLANK,DELETE
        from clause_policy import reconcile
        for head in ("在演讲比赛中获","到营业厅办手续","在合作项目中"):
            w,m=split("那个学生"+head+"，"+head+"得了奖励。")
            a=[BLANK]*len(w)
            v=np.zeros((len(w),2))
            v[4:4+len(head),1]=.99
            a[4:4+len(head)]=[DELETE]*len(head)
            cuts=set(range(4,4+len(head)))
            reconcile(w,m,a,v,cuts)
            self.assertEqual(cuts,set(range(4,4+len(head))))
            self.assertEqual(a[4+len(head)],BLANK)

    def test_context_is_not_global_replacement(self):
        if self.editor.edition!="0.6":
            self.skipTest("0.6 policy")
        for original in ("请点开刚才的邀请链接。","台风已经登陆了。","现在为止地铁全线开通。",
                         "我需要采取相应措施。","不要把语种和编程语言混为一谈。","你还记得我们去过的那家超市吗？"):
            self.assertEqual(split(self.editor.polish(original))[0],split(original)[0])
        self.assertIn("日志",self.editor.polish("系统一直提示验证失败。能帮我看看系统日记吗？"))

    def test_two_objects_and_indirect_questions(self):
        if self.editor.edition!="0.6":
            self.skipTest("0.6 policy")
        for original in ("我去接她，我去接她的父母。",
                         "他问过我们是否报名。是否报名取决于时间。",
                         "她说要不要吃饭。要不要吃饭得看情况。",
                         "这两列数据在相同时间隔内采集。","两边同时开工。"):
            self.assertEqual(split(self.editor.polish(original))[0],split(original)[0])
        self.assertIn("重试间隔",self.editor.polish("请求超时了。同时间隔是五秒。"))

    def test_identifiers(self):
        for text in ["仓库名是 example.org，文件名 release.md。", "请先打开 https://test.local/api?a=2",
                     "命令是 \x60python run.py -a\x60。", '“红色，不对，白色”是原文。', "系统的目标是 -2.6%。",
                     "Use UTF-8, version 2.7.", "明天 12:00 到达。", "", "？", "  "]:
            self.assertEqual(self.editor.polish(text), text)
        words, marks = split("从 8.0.231 更新到 8.2.011，提升 37.2%。")
        self.assertEqual(render(words, marks), "从 8.0.231 更新到 8.2.011，提升 37.2%。")

    def test_edit_evidence(self):
        for text, cut, expected in [("改进方式改进方式可以简化", 4, True),
                                    ("报名已经结束报名已经提前结束了", 6, True),
                                    ("不是重点不是重点问题", 4, False),
                                    ("不可以马上执行可以马上执行", 7, False),
                                    ("确认金额确认新金额", 4, False),
                                    ("哪一个哪一个型号", 3, False),
                                    ("非常好。非常好。", 3, False)]:
            words, marks = split(text)
            self.assertEqual(repeat(words, marks, 0, cut), expected, text)
        words, marks = split("核心是预算，预算不能超。")
        self.assertFalse(repeat(words, marks, 3, 5))

    def test_repair_and_safeguards(self):
        cases = [("把展示图改成灰色，不对，改成浅黄色。", "把展示图改成浅黄色。"),
                 ("我需要我需要两瓶矿泉水。", "我需要两瓶矿泉水。"),
                 ("今天有雨。今天有雨。", "今天有雨。今天有雨。"),
                 ("我没有说要重置电脑。", "我没有说要重置电脑。"),
                 ("误差是百分之二十七，版本号是五点三点九。", "版本号是五点三点九"),
                 ("还没有许可，不能上传。", "不能上传")]
        for text, phrase in cases:
            result = self.editor.polish(text)
            self.assertIn(phrase, result)
            if text.startswith(("今天有雨", "把展示图", "我需要")):
                self.assertEqual(result, phrase)

    def test_no_destructive_repair(self):
        for text in ["改成白色不对不要改", "选用柠檬黄不对取消", "换成三号不对用五号"]:
            w, m = split(text)
            self.assertFalse(supported_removal(w, m, 2, text.index("对")+1))

    def test_repair_scope(self):
        for prefix, fragment, new, allow in [
                ("预约定在", "周二不对定在", "周五", True),
                ("请买", "两本不对买", "三本书", True),
                ("请买", "两本不对买", "三台电脑", False),
                ("图片改成", "金色对改成", "银色", True),
                ("图片换成", "中号对改成", "大号", False),
                ("不要改成", "金色对改成", "银色", False),
                ("价格改成", "一百对改成", "两百", False),
                ("形状选", "椭圆等等还是选", "三角形", False),
                ("款式用", "条纹等等还是用", "格子", True),
                ("版本改成", "三点一不对", "三点四", False),
                ("端口设为", "8080不对", "8181", False),
                ("名字是", "明明不对", "吗", False),
                ("这盘菜是", "辣的不对那就改成", "甜的", False),
                ("我选择", "绿色不对", "不要改", False)]:
            w, m = split(prefix + fragment + new)
            start = len(split(prefix)[0])
            self.assertEqual(supported_removal(w, m, start, start + len(split(fragment)[0])), allow, fragment)

    def test_literal_context(self):
        for text in ["分享链接", "发给他的网页链接", "重新打开链接", "复制链接"]:
            words, marks = split(text)
            actions = ["<copy>"] * len(words)
            actions[-2] = "连"
            protect(words, marks, actions, [1.]*len(words), self.editor.confusions, self.editor.anchors)
            self.assertEqual(actions[-2], "<copy>")
        self.assertIn("下载链接", self.editor.polish("查一下下载链接是否过期。"))

    def test_guards_for_finished_dictation(self):
        texts=["费用总金额是 659.45 元，不对，应该是 560 元。","请记住，重要的事情说两遍，再强调一次，再强调一次！",
               "地址是 10.0.0.1:8080，端口不能改。","收件人是 user+news@example.org，请勿群发。",
               "按下 `Esc` 再返回，不能执行。","甲方与乙方保持 1:2 的比例。","他确认过，不要向外发布。",
               "把数值换成 1,230.60 元。","### 技术清单\n- 第一条要保留。\n- 第二条不能改。",
               "重复一次，不要点，不要点！", "不需要重置密码，重置之前先确认。"]
        for text in texts:
            self.assertEqual(self.editor.polish(text),text,text)

    def test_boundaries_are_lossless(self):
        from writing import paragraphs
        line=("首先，我们要把上个季度的事情逐条记录下来。请大家先看一下现在的进度，暂时不要开始操作。"
              "另外，昨天发过来的问题需要同事们一起处理。先回顾一下之前的情况，再给出建议。"
              "最后，把需要审核的资料整理好存到档案室。剩下的文件明天再做处理。")*3
        value=paragraphs(line)
        self.assertIn("\n\n",value)
        self.assertEqual(value.replace("\n\n",""),line)
        self.assertEqual(paragraphs(value),value)
        self.assertEqual(paragraphs("很短的一句话。"),"很短的一句话。")

    def test_identifiers_survive_window_seams(self):
        source="".join(f"第 {n} 条用例的标识是 ref_{n:03d}，务必保留。" for n in range(55))
        result=self.editor.polish(source)
        import re
        self.assertEqual(re.findall(r"[A-Za-z0-9_]+",source),re.findall(r"[A-Za-z0-9_]+",result))
        self.assertEqual(result.count("务必"),55)

    def test_clear_repairs_need_two_forms_of_evidence(self):
        from writing import echoed_verb
        for prefix,span,tail,allowed in [
            ("把画册交给","小张，我说错了，交给","小林",True),
            ("把房间定在","周二，啊不，定在","周日",True),
            ("前台要","六套，不对，要","两套",True),
            ("前台要","六套，不对，要","两个",False),
            ("转账账号用","这个，不对，用","那个",False),
            ("我们不能去","客厅，不对，去","阳台",False),
            ("如果拿","白纸不对，拿","彩纸就对吗",False),
            ("来回票订","三张，不对，订","四张的会员卡",False),
            ("我要","五份，不对，换成","两份",False),
            ("他选","这瓶不对，选","那瓶也不对",False),
        ]:
            words,marks=split(prefix+span+tail)
            a=len(split(prefix)[0])
            b=a+len(split(span)[0])
            votes=np.full(b-a,.99)
            self.assertEqual(echoed_verb(words,marks,a,b,votes),allowed,prefix+span)
            votes[0]=.65
            self.assertFalse(echoed_verb(words,marks,a,b,votes))

    def test_modal_across_spoken_boundary(self):
        from writing import check_facts
        for separator,ok in [("，",True),("",False)]:
            words,marks=split("用橙色，哦不"+separator+"用金色")
            waived=set(range(1,6))
            self.assertEqual(check_facts(words,"用金色",waived,marks),ok)
        words,marks=split("这次不用红色")
        self.assertFalse(check_facts(words,"这次红色",{2,3},marks))

    def test_shrink_deletion_without_crossing_a_token(self):
        from writing import preserve_restart
        from codec import BLANK,DELETE
        for start,part,end,expected in [
            ("","明天带护照，口误，明天带","身份证","明天带身份证"),
            ("想调成","最上面，不对，调成最","下面","想调成最下面"),
            ("替我拿","一杯冰茶，哦不，拿一杯","奶茶","替我拿一杯奶茶")
        ]:
            words,marks=split(start+part+end)
            actions=[BLANK]*len(split(start)[0])+[DELETE]*len(split(part)[0])+[BLANK]*len(split(end)[0])
            original=actions.copy()
            preserve_restart(words,marks,actions)
            self.assertTrue(all(a==b or b==BLANK for a,b in zip(original,actions)))
            self.assertEqual("".join(w for w,a in zip(words,actions) if a!=DELETE),expected)

    def test_spoken_contrasts(self):
        if self.editor.edition not in ("0.4","0.5","0.6"):
            self.skipTest("0.4 policy")
        for text in ("我说买小号不对，买中号也小，你先别下单。","如果去北边不对，去南边就一定合适吗？",
                     "我想看这个文件，不是想删除这个文件。","收货人是董姐，不对，是杨姐。"):
            self.assertEqual(self.editor.polish(text),text)
        repaired=self.editor.polish("明天带护照，口误，明天带身份证。")
        self.assertIn("明天带",repaired)
        self.assertIn("身份证",repaired)

    def test_comparison_is_not_a_change_of_mind(self):
        from writing import parallel_judgment
        for text,expected in [
            ("选窄版不对，选宽版也会压住边框。",True),
            ("用SQLite不对，用CSV也有缺陷。",True),
            ("选折叠版不对，选固定版。隔壁也换了。",False),
            ("选红色，不对，选蓝色也可以。",False),
            ("路径不对，也许忘了解压。",False),
        ]:
            words,marks=split(text)
            self.assertEqual(parallel_judgment(words,marks,0,words.index("对")+2),expected,text)
        if self.editor.edition in ("0.4","0.5","0.6"):
            original="我说用手洗不对，用机器洗也容易坏。"
            self.assertEqual(self.editor.polish(original),original)

    def test_repeat_span_is_whole_and_directional(self):
        from utterance import restart_spans,retained_risk
        for text,n in [("从这里，嗯，从这里要走多久？",3),("下班下班下班我就去。",2)]:
            w,m=split(text)
            p,j,width=next(restart_spans(w))
            self.assertEqual(width,n)
            self.assertEqual(w[p:p+n],w[j:j+n])
            self.assertTrue(j+n<len(w))
        w,m=split("先确认一下，先确认一下停车位置。")
        from polish import RISK
        self.assertEqual(RISK.findall(retained_risk(w,m,set(range(5)))),["确认"])
        w,m=split("先确认再来确认余额。")
        self.assertEqual(retained_risk(w,m,{1,2}),"先确认再来确认余额")

    def test_intentional_or_quoted_repetition(self):
        if self.editor.edition not in ("0.5","0.6"):
            self.skipTest("0.5 policy")
        import re
        def key(text):
            return re.sub(r"[，。？！\s]","",text)
        for line in ("请按照原话写，等等，等等。","别着急，别着急，马上就到。",
                     "我再强调一次，不能做，不能做。","我说的是电池，电池确实需要更换。",
                     "小心，小心，有人过来了。","妈妈和姐姐常常去公园走走。",
                     "请先看看图片。","记得核对编号 3001 和 3001。","请把价格写成三百元整。"):
            self.assertEqual(key(self.editor.polish(line)),key(line),line)

    def test_separators_between_restarted_modifiers(self):
        from utterance import fragment_series
        w,m=split("请把细节具体的、具体的。具体的讲出来。")
        votes=np.ones(6)
        self.assertTrue(fragment_series(w,m,4,10,3,votes))
        self.assertFalse(fragment_series(w,m,4,7,3,votes[:3]))
        votes[3]=.1
        self.assertFalse(fragment_series(w,m,4,10,3,votes))
        if self.editor.edition in ("0.5","0.6"):
            for line in ("我再强调一次，必须详细的、详细的、详细的记录。",
                         "先挑红色的、红色的、蓝色的三只杯子。","他希望慢慢地、慢慢地、慢慢地走进来。"):
                self.assertEqual(self.editor.polish(line),line)
            self.assertEqual(self.editor.polish("请你把事情具体的、具体的、具体的讲一遍。"),
                             "请你把事情具体的讲一遍。")

    def test_a_finished_instruction_cannot_veto_the_next_restart(self):
        if self.editor.edition not in ("0.5","0.6"):
            self.skipTest("0.5 policy")
        for lead in ("价格待定，先别付款。","暂时不要改版本。"):
            self.assertEqual(self.editor.polish(lead+"我打算我打算明天出发。"),lead+"我打算明天出发。")
        line="请按原话写。我打算我打算明天出发。"
        self.assertEqual(self.editor.polish(line),line)

    def test_context_mask_only_allows_covered_terms(self):
        from types import SimpleNamespace
        from utterance import mask_extensions
        stub=SimpleNamespace(ids={"纸":193,"上":194},spoken_terms={"止":[("止张","纸张")]})
        for s,match in [("止张",True),("止，张",False),("止住",False)]:
            w,m=split(s)
            scores=np.ones((2,195))
            mask_extensions(stub,w,m,scores)
            self.assertTrue((scores[:,:193]==1).all())
            self.assertEqual(np.isfinite(scores[0,193]),match)
            self.assertTrue(np.isneginf(scores[:,194]).all())
            self.assertTrue(np.isneginf(scores[1,193:]).all())

    def test_reversible_quantities(self):
        from quantities import integer,spoken,typeset
        for v in range(10000):
            self.assertEqual(integer(spoken(v)),v)
        for s in ("一百二","二三十","一零八","两三","十十","五百五"):
            self.assertIsNone(integer(s))
        for s in ("版本是二点一，端口号三千。","这里有一百二人。","最近两个月。","房间号三百零六。",
                  "三四十人。","有几百米。","百分之百能做到。","请不要把三十米改成四十米。"):
            self.assertEqual(typeset(s),s)
        self.assertEqual(typeset("二零二三年六月十二日"),"2023年6月12日")
        self.assertEqual(typeset("百分之十二点零五"),"12.05%")

    def test_dialogue_layout_does_not_drop_a_character(self):
        from writing import paragraphs
        original=("这次去看展览的人多吗？不算多，进去之后还有很多位置可以坐，"
                  "里面还有一些免费的讲座，挺有意思的。你去听了吗？听了前面的两节。"
                  "另外，小区的活动中心下周也准备办展览。我们打算周末一起过去看看，大家都能报名。")
        result=paragraphs(original,True)
        self.assertIn("另外，",result)
        self.assertEqual(result.replace("\n\n",""),original)
        self.assertEqual(paragraphs(result,True),result)
        self.assertNotIn("吗？\n\n不算",result)


if __name__ == "__main__":
    unittest.main()
