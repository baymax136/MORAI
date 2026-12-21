"""Small verifier for explicit meeting clocks. Unknown dates and day changes stay literal."""
from dataclasses import dataclass
import re
from notation import number

N = r'[\d零〇一二三四五六七八九两十]{1,4}'
PERIOD = r'凌晨|早晨|早上|上午|中午|下午|傍晚|晚上|明早|明晚|今晚|今早'
DAY = r'(?:周|星期|礼拜)[一二三四五六日天]'
DATE = re.compile(DAY)
CLOCK = re.compile(
    rf'(?P<p>{PERIOD})?\s*(?<![\d.])(?P<h>{N})\s*'
    rf'(?:(?:点|时)(?:(?P<f>半|一刻|三刻)|(?P<m>{N})(?:分|(?![分秒钟个万年月周天一二三四五六七八九十零〇两\d])))?(?![零一二三四五六七八九\d]|几|儿|间|候|长|区|钟?的样子)|'
    rf'[：:](?P<n>[0-5]\d)(?!\d))')
DELAY = re.compile(
    rf'(?P<dir>往后推迟?|向后推迟?|再推迟|推后|推迟|延后|顺延|往前挪|提前|往前提|向前提|早|晚)'
    rf'(?:了|约)?\s*(?P<len>半个?小时|一刻钟|{N}\s*(?:分钟|个?小时))')
RETRACT = re.compile(rf'(?:要不然?|不然|考虑一下|干脆)?(?:我们)?(?:改到|改成|换到|改在|改)(?P<day>{DAY})(?:吧|呢)?[，。？?！! ]+'
                    r'[哎唉哦诶啊，。！! ]*(?:算了|还是算了|不改了|不换了)[，。 ]*(?:还是)?'
                    r'(?P<keep>日期(?:不动|不变|不改|照旧)|那天不变|还是原来那天)')
RISK = re.compile(r'可能|也许|不确定|不一定|没[有]?定|大约|左右|差不多|暂定|假如|如果|要是|假设|'
                  r'一旦|除非|未批准|没同意|要不要|能不能|建议|据说|听说|他说|她说|[“”"]')


def daykey(text):
    return text[-1].replace('天','日')


def days(text):
    return {daykey(m[0]) for m in DATE.finditer(text)}


def parse(value):
    v=number(value)
    return int(v) if v and v.isdecimal() else None


@dataclass(frozen=True)
class Clock:
    minutes: int
    period: str
    raw: str
    pos: int

    @property
    def explicit(self):
        return bool(self.period) or self.minutes//60 > 12 or self.minutes//60 == 0

    def display(self):
        h,m=divmod(self.minutes,60)
        if self.period:
            return self.period+str(h%12 or 12)+':%02d'%m
        return '%d:%02d'%(h,m)


def clocks(text):
    locations=[]
    for m in CLOCK.finditer(text):
        h=parse(m['h'])
        frac={'一刻':15, '三刻':45, '半':30}
        minute=frac[m['f']] if m['f'] else parse(m['m'] or m['n'] or '0')
        if h is None or h>23 or minute is None or minute>59:
            continue
        p=m['p'] or ''
        if (not p and m[0].strip() in ('一点','1点') and
                re.search('缩短|便宜|贵|高|矮|大|小|多|少|长|短|慢|快|早|晚|清楚|详细|明白|好|重|轻|再省|节约|节省',
                          text[max(0,m.start()-2):m.start()]) and
                not re.search('(?:早|晚|上午|下午|凌晨|中午|明早|今晚|今早)$',text[:m.start()])):
            continue
        if not p and h<=12:
            prefix = text[max(0,m.start()-16):m.start()]
            nearby = re.search(r'(明早|明晚|今早|今晚|上午|下午|早上|晚上)(?:的)?[一-鿿]{0,9}$',prefix)
            if nearby and not re.search('点|时|周|星期|早上.*下午|晚上.*早上',nearby[0]):
                p=nearby[1]
        if p in ('下午','晚上','傍晚','明晚','今晚') and 0<h<12:
            h+=12
        if p=='中午' and 0<h<=3:
            h+=12
        if p=='凌晨' and h==12:
            h=0
        locations.append(Clock(h*60+minute,p,m[0].strip(),m.start()))
    return locations


def duration(m):
    value=m['len'].replace(' ','')
    if value.startswith('半'):
        delta=30
    elif value=='一刻钟':
        delta=15
    else:
        n=parse(re.match(N,value)[0])
        if n is None:return 0
        delta=n*(60 if '小时' in value else 1)
    return -delta if m['dir'] in ('往前挪','提前','往前提','向前提','早') else delta


def same_clock(a,b):
    return a.minutes==b.minutes or (not (a.explicit and b.explicit)
                                   and a.minutes%720==b.minutes%720)


class Schedule:
    def __init__(self, source):
        self.source=source
        self.text=source
        self.days=days(source)
        self.old=clocks(source)
        self.required=list(self.old)
        self.final=None
        self.withdrawn=None
        self.note=''
        self.related=False
        self.target=''
        self.reference=''
        self.delta=0
        m=RETRACT.search(source)
        if m and not RISK.search(source[:m.end()]) and len(self.days)==2:
            date=days(source[:m.start()])
            other=daykey(m['day'])
            if (len(date)==1 and other not in date and other not in days(source[m.end():])
                    and DATE.search(source[max(0,m.start()-38):m.start()])):
                self.withdrawn=other
                self.days=date
                self.text=source[:m.start()]+m['keep']+source[m.end():]
        m=re.search(r'(?P<p>明早|明晚|今早|今晚)[^，。！？]{0,20}[，。！？]\s*(?:要不|不然)(?:挪到|改到|换到)(?:后天|明天|今天)[？?，。]\s*(?:不挪了|不换了|不改了)[，。 ]*还是(?P=p)',self.text)
        if m and not RISK.search(self.text[:m.start()]):
            start=self.text.index('要不' if '要不' in m[0] else '不然',m.start())
            self.text=self.text[:start]+self.text[m.end():].lstrip('，。 ')
        if len(self.old)!=1 or len(self.days)>1 or RISK.search(self.text):
            return
        base=self.old[0]
        if not base.explicit:
            return
        moves=list(DELAY.finditer(self.text))
        if len(moves) not in (1,2):
            return
        first=moves[0]
        if first.start()<base.pos or first.start()-base.pos>68:
            return
        local=self.text[max(0,first.start()-12):first.start()]
        if re.search(r'别|不要|没有|还没|取消|不必|无需|不能|不再|不会|不同意|不想|并非|不是|不宜|请勿|禁止|不准|不$',local):
            return
        if re.search(r'约|最多|最少|至少|不到|左右|以内|还是|也行|不要|算了|并非|别|不改|取消|没定|撤回|不动了|[?？]',self.text[first.start():first.end()+12]):
            return
        # Relate a second meeting to the first only when the reference event
        # is named in both places. A second shift must repeat the very same target.
        rel=re.search(r'([一-鿿]{2,6})比([一-鿿]{2,6})$',local)
        if rel and rel[2] in self.text[:first.start()-len(rel[0])]:
            self.related=True
            self.target,self.reference=rel[1],rel[2]
            if len(moves)==2:
                tail=self.text[first.end():moves[1].start()]
                if not re.search(re.escape(rel[1])+r'(?:再|还要再|还要|再往前)?$',tail):
                    return
                if not (tail.endswith('再') and '不再' not in tail and not re.search('别|算了|不要|取消|不再|不想',tail)):
                    return
        elif (len(moves)>1 or first['dir'] in ('早','晚') or
              re.search(r'(?:另[一外]|换班|结束时间|散场|退场|下班|入场|到达|出发时间|截止时间|报名时间|提交时间|提醒时间|集合时间)',self.text[base.pos+len(base.raw):first.start()]) or
              not re.search(r'(?:时间|开始|开会|会议|日期不[动变]|[，。]|今天|明天|点|分|半|:\d\d|了|再|个|给我|往后)(?:[，。 ]*(?:就|只|再|统一|整体|都|把|请|往后|往前|直接|改为))*$',local)):
            return
        amounts=[duration(x) for x in moves]
        if not all(0<abs(d)<=240 for d in amounts):
            return
        delta=sum(amounts)
        value=base.minutes+delta
        if not 0<=value<1440 or value//720!=base.minutes//720 or delta==0:
            return
        # Do not carry labels such as “中午” into another part of the day.
        if base.period in ('凌晨','中午','傍晚') and base.minutes//60!=value//60:
            return
        self.delta=delta
        self.final=Clock(value,base.period,'',0)
        self.required=[self.final]+([base] if self.related else [])
        date='' if not self.days else '周'+next(iter(self.days))
        if self.related:
            # Resolve only a strictly bound pair. Do not ask a generator to
            # perform arithmetic, or to reapply either shift to the result.
            self.note=f'只给出两项的最终时间，不得再叙述中间偏移量或推迟过程。' + f'{rel[2]}为{base.display()}，{rel[1]}最终时间为{self.final.display()}。'
        else:
            self.note=f'{date}{base.display()}'+('顺延' if delta>0 else '提前')+f'{abs(delta)}分钟，最终时间为{date}{self.final.display()}。'

    def grounded(self):
        """Replace a verified, named relative shift for prompting only."""
        if not self.related or not self.final:
            return self.text
        matches=list(DELAY.finditer(self.text))
        first=matches[0]
        phrase=self.target+'比'+self.reference
        begin=first.start()-len(phrase)
        if self.text[begin:first.start()]!=phrase:
            return self.text
        text=self.text
        if len(matches)>1:
            second=matches[1]
            link=text[first.end():second.start()]
            suffix=re.search(re.escape(self.target)+r'(还要)?再$',link)
            if not suffix:
                return self.text
            offset=first.end()+suffix.start()
            text=text[:offset]+self.target+'最终定为'+self.final.display()+text[second.end():]
        text=text[:begin]+self.target+'定为'+self.final.display()+text[first.end():]
        return text

    def inspect(self, candidate):
        if self.days!=days(candidate):
            return '星期与已确认的日期不符'
        if self.final and re.search(r'(?<!日期)时间(?:没有变|不变|不动|仍为原)',candidate) and not self.related:
            return '调整与原时间冲突'
        new=clocks(candidate)
        for t in new:
            if not any(same_clock(t,c) for c in self.old+self.required):
                return '出现无法核实的新时间'
        for t in self.required:
            if not any(same_clock(t,c) and (not t.explicit or c.explicit or
                       any(d.explicit and same_clock(t,d) for d in new)) for c in new):
                return '最终时间未能核实'
        if self.final and self.related:
            for term,expected in ((self.target,self.final),(self.reference,self.old[0])):
                ok=False
                for part in re.split('[，。；、\\n]',candidate):
                    if term in part and any(same_clock(expected,t) for t in clocks(part)):
                        ok=True
                        break
                if not ok:
                    return '活动和时间未能一一核实'
            # "最终 2:40，再提前 5 分钟" is hazardous even if 2:40 is correct.
            if DELAY.search(candidate):
                return '相对时间重复调整'
        if self.final and len(re.findall(r'提前|推迟|推后|顺延|往后推|往前提|延后',candidate))>0:
            durations=[duration(m) for m in DELAY.finditer(candidate)]
            if durations and not self.related and any(d!=self.delta for d in durations):
                return '调整时长不一致'
        return ''
