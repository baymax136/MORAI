"""Post-evaluation explicit correction policy. The frozen policy stays intact."""
import re

import spoken17 as base


CUE = base.CUE
BLOCK = base.BLOCK
# Parse the entire aside. Otherwise the last syllable of a phrase such as
# "我重新核对了下" can be mistaken for a replacement noun.
ASIDE = re.compile(
    r'(^|[，,、 \t])(?:我?(?:刚才|刚刚|刚)?(?:又)?(?:口误了?|说岔了|弄反了)|'
    r'我?(?:刚才|刚刚|刚)?(?:重新|又|再)(?:看|核对|算|数|查|确认|检查)了(?:一下|下|一遍))'
    r'(?=[，,、 \t])')
REVIEW = re.compile(r'请核实|两者|另一个|曾经|说法|对照|各自|才是|也有|分别|换句话说|'
                    r'还要|同时|也给|再给|再来|再买|也买|另一|加上|追加|新增|顺便|'
                    r'一共|总共|合计|第二批|第一批|以防|保留.{0,6}两|顺序|无论|只是|两个都|都要(?=$|[，,。！!\s])|都得|两份都')
NAME = r'(?:[小老][一-鿿]|[一-鿿]{1,3}(?:老师|师傅|经理|同学|女士|先生|同事|主任|教授|律师|医生|助理|工|姐|哥))'
PERSON = re.compile(rf'(?P<frame>提醒|麻烦|委托|请|安排|让|通知|拜托|嘱咐|联系|找|叫)(?P<person>{NAME})'
                    r'(?P<task>(?:去|来|带|拿|取|领|送|帮|检查|打印|确认|参加|组织|登记|负责|准备|查收|核实|整理|带上|签收).{1,12})$')
MENTION = re.compile(rf'(?P<frame>提醒|麻烦|委托|请|安排|让|通知|拜托|嘱咐|联系|找|叫)(?P<person>{NAME})$')
TITLE = re.compile('老师|师傅|经理|同学|女士|先生|同事|主任|教授|律师|医生|助理|工|姐|哥')
UNITS = base.alternatives('双 辆 把 桶 罐 支 件 对 包 箱 张 页 份 瓶 盒 杯 套 块 本 只 床 盆 袋 盘 枚 个 批 '
                          '台 面 卷 副 片 本 根 组 盏 桌 块 场 米 趟 篇 层 条 颗 束')
QUANTITY = re.compile(rf'(?P<verb>订购|预订|购买|采购|准备|预留|打印|准备|订|买|补|点|带|拿|留|送|要|加|备|取|装|预备)'
                      rf'(?P<count>{base.NUM}[ \t]*)(?P<unit>{UNITS})(?P<object>[一-鿿]{{0,8}})$')
FREQUENCY = re.compile(rf'每(?:隔)?(?:{base.NUM})?(?:天|周|月|年|季度|星期|小时|分钟)(?:{base.NUM})次')
PLACE = re.compile(r'(?P<verb>放在|放到|移到|移至|置于|放置在|放置到|摆在|摆到|挪到)'
                   r'(?P<object>[一-鿿]{0,8}?)(?P<side>上方|下方|左边|右边|左侧|右侧|顶部|底部|前面|后面|上面|下面)$')
OPPOSITE = {'上方下方','左边右边','左侧右侧','顶部底部','前面后面','上面下面'}
TRANSFER = re.compile('(?:交给|交到|转给|转发给|寄给|递给|交)([一-鿿]{2,6})$')
REPEATED = re.compile('选用|使用|设为|设置为|定为|写成|写作|选|用|写|穿|坐|搭')
DAY_ACTION = re.compile(rf'({base.DAY})(发|寄|送|拿|取|买|领|交|带)')


def same_title(x, y):
    return TITLE.findall(x) == TITLE.findall(y)


def agent(before, after):
    """Replace a named participant without swallowing the task or modifier."""
    start = int(before.startswith(('请提醒','请联系','请通知','请安排','请让','请找','请叫','请麻烦')))
    old = PERSON.search(before,start)
    if old:
        new = MENTION.fullmatch(after)
        if new and old['frame']==new['frame'] and same_title(old['person'],new['person']):
            return before[:old.start('person')]+new['person']+old['task']
    if re.fullmatch(NAME,after) and TITLE.search(after):
        match = re.search(rf'的({NAME})$',before)
        if match and same_title(match[1],after):
            return before[:match.start(1)]+after


def count(before, after):
    old = QUANTITY.search(before)
    new = QUANTITY.fullmatch(after)
    if old and new and old['verb']==new['verb'] and old['unit']==new['unit']:
        noun = old['object']
        if (not new['object'] or noun==new['object']) and not base.NUMERIC.search(noun):
            return before[:old.start('count')]+new['count']+old['unit']+noun


def frame(before, after):
    """Require two mentions of the same slot before accepting a short rerun."""
    old, new = DAY_ACTION.search(before), DAY_ACTION.fullmatch(after)
    if old and new and old[2]==new[2] and len(re.findall(base.DAY,before))==1:
        obj = before[old.end():]
        if re.fullmatch('[一-鿿]{1,8}',obj) and not base.NUMERIC.search(obj):
            return before[:old.start()]+after+obj
    old, new = PLACE.search(before), PLACE.fullmatch(after)
    if old and new and not new['object'] and (old['side']+new['side'] in OPPOSITE
            or new['side']+old['side'] in OPPOSITE):
        return before[:old.start()]+new['verb']+old['object']+new['side']
    current = FREQUENCY.search(before)
    if current and current.end()==len(before) and FREQUENCY.fullmatch(after):
        return before[:current.start()]+after
    source, target = TRANSFER.search(before), TRANSFER.fullmatch(after)
    if source and target and source[0].startswith('交') and target[0].startswith('交给'):
        return before[:source.start()]+after


def explicit_document(before, after, cue):
    """Keep the same document action. Never infer an operation from a noun."""
    if not re.search('表格|文件|文档|报告|附件|相片|照片|稿件|材料|资料',before):
        return
    if re.search('私密|机密|隐私|证书|薪资|工资|账单|权限|备份|链接|外网|对外|公开|公开群',before+after):
        return
    old = re.search(r'(上传到|转给)([一-鿿]{2,8})$',before)
    if not old or not after.startswith(old[1]) or re.fullmatch(base.WAIT,cue):
        return
    target = after[len(old[1]):]
    if not re.fullmatch(r'[一-鿿]{2,8}',target) or base.NUMERIC.search(old[2]+target):
        return
    if base.NEG.search(before[:old.start()]+old[2]+target):
        return
    if old[1]=='转给' and re.fullmatch(NAME,old[2]) and re.fullmatch(NAME,target):
        return before[:old.start()]+after
    if old[1]=='上传到' and old[2].endswith(('目录','文件夹')) and re.fullmatch('(?:个人|私人|本地|私有)(?:目录|文件夹)',target):
        return before[:old.start()]+after


def resolve(text):
    if not 5<=len(text)<=256 or BLOCK.search(text) or REVIEW.search(text):
        return text
    source = ASIDE.sub(r'\1我说错了',text)
    markers = list(CUE.finditer(source))
    if len(markers)!=1:
        return base.resolve(text) if source==text else text
    marker = markers[0]
    left = source[:marker.start()].rstrip('，,、 \t。！!')
    right = source[marker.end():].lstrip('，,、 \t')
    before = base.BREAK.split(left)[-1].strip()
    spoken = base.BREAK.split(right,1)[0].strip()
    intro = base.LEAD.match(spoken)[0]
    after = spoken[len(intro):].strip()
    if (not before or not after or len(before)>64 or len(spoken)>45 or base.NEW_CLAUSE.match(after)
            or base.CONFLICT.search(before+spoken) or after in ('下','一下','一遍','遍')):
        return text
    cue = marker['cue']
    weak = bool(re.fullmatch(base.WAIT,cue)) and not intro
    candidate = explicit_document(before,after,cue)
    if not base.NEG.search(before+after):
        if not weak:
            candidate = agent(before,after) or frame(before,after) or candidate
            # A repeated addressee frame with an uncertain task must never
            # fall through to the generic bare-noun substitution.
            if not candidate and MENTION.fullmatch(after) and PERSON.search(before):
                return text
        if not candidate:
            candidate = count(before,after)
        repeated = REPEATED.match(after)
        if not candidate and weak and repeated and (cue=='算了' or len(repeated[0])>1):
            candidate = base.objects(before,after,True)
    if candidate and candidate!=before and base.PRONOUN.findall(before)==base.PRONOUN.findall(candidate):
        return left[:left.rfind(before)]+candidate+right[len(spoken):]
    out = base.resolve(source)
    return out if out!=source else text


def revise(editor,text):
    result = resolve(text)
    if result!=text:
        return result,dict(explicitRevision=1)
    if CUE.search(text) or ASIDE.search(text) or BLOCK.search(text):
        return text,dict(revisionDeferred=1)
    return editor.analyze(text,faithful=True)
