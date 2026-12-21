"""Bounded edits for spoken plans. Every replacement has two local anchors.

Resolve only complete scopes. An incomplete repair stays visible for review.
The generic writer still handles all other dictation.
"""
import re
from dataclasses import dataclass

from clocks import CLOCK, DATE, DAY, DELAY, Schedule, clocks
from corrections import (FILL, HEADING, REPAIR_LEFT, SELF, SEP, UNCERTAIN,
                         WHO, layout)
from facts import ROLE, normverb
from notation import compact, number, quantities


@dataclass(frozen=True)
class Plan:
    evidence: str
    body: str
    kind: str
    conflict: str = ''


def decline(reason):
    return Plan('', '', '', reason)


def prose(body, kind):
    return Plan(body.replace('\n', ''), body, kind)


# One assignment changes, the second is repeated *with the same person*.
ASSIGN = r'(?:来|来做|负责|讲|做|做个|负责做|进行)?'
HANDOFF = re.compile(
    rf'(?P<a>{WHO}){ASSIGN}(?P<x>{ROLE}){SEP}'
    rf'(?P<b>{WHO}){ASSIGN}(?P<y>{ROLE}){SEP}{FILL}'
    rf'(?:等一下|等一等|等等|{SELF}|改一下|调整一下){SEP}'
    rf'(?P<change>{ROLE})(?:换成|改成|换为|改为|改由|换由|交给)(?P<c>{WHO}){SEP}'
    rf'(?P<keep>{ROLE})(?:还是|仍是|还是由|仍由|依然由|照旧由)(?P<d>{WHO})'
    rf'(?=[。！？?!，,；;\s]|$)')


def boundary_question(line):
    m = HANDOFF.search(line)
    return m if m and line[m.end():].strip() in ('?', '？') else None


def assignment(text, m):
    before, after = text[:m.start()], text[m.end():]
    roles = [normverb(m[g]) for g in ('x', 'y')]
    change, keep = normverb(m['change']), normverb(m['keep'])
    owners = [m['a'], m['b']]
    if (set(roles) != {change, keep} or change == keep or len(set(owners+[m['c']])) != 3
            or owners[roles.index(keep)] != m['d'] or UNCERTAIN.search(text)
            or (before and not re.search(r'[，,。；;：:\s]$', before))
            or re.search('不一定|商量|问问|有待|再确认|定下来再|没批准|不同意|尚未|另有安排|待回复|未最终|只是|开玩笑|前提|条件是', before+after)
            or REPAIR_LEFT.search(before+after) or HANDOFF.search(after)
            or re.search(rf'(?:{WHO})(?:负责|来做|做|讲)?(?:{ROLE})', before+after)):
        return decline('分工的对象或语气仍有疑问')
    owners[roles.index(change)] = m['c']
    pair = f"{owners[0]}负责{m['x']}，{owners[1]}负责{m['y']}"
    times = clocks(before)
    if (len(times) == 1 and times[0].explicit and not DELAY.search(before)
            and not re.search('至|之间|以前|之后|左右|不到|大约|大概', before)):
        t = times[0]
        before = before[:t.pos] + t.display() + before[t.pos+len(t.raw):]
    evidence = quantities(before + pair + after)
    return Plan(evidence, layout(evidence, ''), 'assignment')


# A named activity shifts by a known duration. A different activity relative
# to it has an unknown offset. Never compute the time of that second event.
ACTIVITY = r'排练|彩排|会议|例会|培训|演出|演讲|讲座|直播|比赛|面试|评审|分享会|发布会|开幕式|课程|录制|活动'
MOVE = re.compile(
    rf'(?P<title>(?:这|下|本)?{DAY}的?(?P<event>{ACTIVITY}))'
    rf'(?:原本|原来|原先|本来)?(?:定在|定于|安排在|是|原定在?|原定于){CLOCK.pattern}{SEP}'
    rf'(?:(?P<place>(?:地点|场地|会场|会议室)(?:我|我们)?(?:已经|已)?(?:定|订|安排|确定)好了?){SEP})?'
    rf'(?:把)?(?:开始)?时间(?:统一|整体)?(?P<shift>{DELAY.pattern}){SEP}'
    rf'(?:(?P<same>(?:场地|地点|会场|会议室)(?:保持)?不变){SEP})?'
    rf'(?P<other>(?P<next>[一-鿿]{{2,9}})比(?P=event)(?P<offset>早|晚)(?:一些)?开始{SEP}'
    rf'(?:具体)?(?P=offset)(?:多长时间|多久|多少分钟)(?:现在)?(?:还|暂时)?(?:没|没有|未)(?:确)?定)[。！! ]*')


def deferred(m):
    schedule = Schedule(m.string[:m.end('shift')])
    if (not schedule.final or schedule.related or m['event'] in m['next']
            or UNCERTAIN.search(m.string[:m.start('next')])
            or len(DATE.findall(m.string)) != 1 or len(CLOCK.findall(m.string)) != 1
            or '约' in m['shift'] or re.search('取消|不|还没|另|如果|假如|可能|也许|建议|希望|他[说问]', m['next'])):
        return decline('两个活动的时间关系不明确')
    change = '顺延' if schedule.delta > 0 else '提前'
    timing = (f"{m['title']}原定{schedule.old[0].display()}，"
              f"{change}{abs(schedule.delta)}分钟，改为{schedule.final.display()}。")
    place = '，'.join(p for p in (m['place'], m['same']) if p)
    if m['place'] and m['same']:
        subject = re.match('地点|场地|会场|会议室', m['same'])[0]
        if m['place'].startswith(subject):
            place = m['place']+'，保持不变'
    return prose('\n'.join([timing] + ([place+'。'] if place else []) + [m['other']+'。']), 'move')


# Rollback with an explicit repeated subset (e.g. a dietary restriction).
# Only collapse it if unit, final total, subset count and constraint agree.
AMOUNT = r'(?:[1-9]\d?|[一二两三四五六七八九十]{1,3})'
ROLLBACK = re.compile(
    rf'(?P<lead>(?:今天|今晚|明天|明晚|中午|上午|下午|晚上|午饭|晚饭)?(?:我们|咱们|我)?(?:先)?(?:要|点|订|买|准备))'
    rf'(?P<total>{AMOUNT})(?P<unit>碗|份|杯|盒|盘|个|套|袋|瓶)(?P<item>[一-鿿]{{1,8}}){SEP}'
    rf'(?:其中|里面)(?P<part>{AMOUNT})(?P=unit)(?:不要|别|不)(?P<action>放|加|带)(?P<what>[一-鿿]{{1,6}}){SEP}'
    rf'(?:算了|等等|等一下|不对){SEP}(?:改成|换成|改为)(?P<new>{AMOUNT})(?P=unit)(?P=item)?{SEP}'
    rf'(?P<reason>(?:刚才|刚刚|后来|现在)?(?:又|刚)?(?:确认|确定|收到消息)[^。！？?；，,\n]{{2,30}}){SEP}'
    rf'(?:最后|最终)(?:还是|改回|仍然是)(?P<final>{AMOUNT})(?P=unit)(?P=item)?{SEP}'
    rf'(?:不要|不)(?P=action)(?P=what)的(?:仍然是|还是|仍是|依旧是)(?P<rest>{AMOUNT})(?P=unit)[。！! ]*')


def rollback(m):
    amounts = [m[k] for k in ('total', 'part', 'new', 'final', 'rest')]
    # Adjacent Chinese digits such as 三四份 may be an estimate, never 34.
    if not all(re.fullmatch(r'[1-9][0-9]?|[一二两三四五六七八九]|[二三四五六七八九]?十[一二三四五六七八九]?', raw)
               for raw in amounts):
        return decline('数量有歧义')
    values = [number(raw) for raw in amounts]
    if not all(v and re.fullmatch('[1-9][0-9]?', v) for v in values):
        return decline('数量有歧义')
    total, part, new, final, rest = values
    if (total != final or part != rest or new == final or int(part) >= int(final)
            or re.search('不|没|别|想|要|退|换|改|只|除|还有|另|少|多|加|取消', m['item']+m['what'])
            or REPAIR_LEFT.search(m['reason']) or UNCERTAIN.search(m['reason'])):
        return decline('总数、例外或原因不一致')
    order = f"{m['lead']}{final}{m['unit']}{m['item']}，其中{part}{m['unit']}不{m['action']}{m['what']}。"
    return prose(m['reason']+'。\n'+order, 'rollback')


# Replace one date *inside* a conditional branch. Preserve both antecedents
# and actions literally, including the independent alternative.
WHEN = r'今天|明天|后天|大后天|(?:下|这|本)?' + DAY
BRANCH = re.compile(
    rf'(?P<lead>(?:如果|假如|要是)(?P<condition>[^？?。！；，,\n]{{2,28}}){SEP}'
    rf'(?:(?:那就|就)?(?:改成|改为|改到|换到)|那就|就))'
    rf'(?P<old>{WHEN})(?P<verb>(?:再|再来|再过)?(?:去|来|出发|过去|开会|提交|发货|见面|办理|取件|处理)){SEP}'
    rf'{FILL}{SELF}{SEP}(?P<hedge>应该)?是(?P<new>{WHEN})(?P=verb){SEP}'
    rf'(?P<other>(?:{WHEN})?(?:如果|要是|假如)[^。！？?；\n]{{2,60}})[。！! ]*')


def conditional(m):
    if (m['hedge'] or m['old'] == m['new'] or UNCERTAIN.search(m['condition'])
            or re.search('猜|建议|听说|待定|未定|犹豫|待确认|不一定|问问|才行|先别|另有|要等', m['other'])
            or REPAIR_LEFT.search(m['condition']+m['other'])
            or re.search('说错|搞错|不对|取消|撤回|算了|也许|没定|不确定|可能|的话再说', m['other'])):
        return decline('不能确认改口适用的条件')
    return prose(m['lead']+m['new']+m['verb']+'。\n'+m['other']+'。', 'branch')


LIST = re.compile(
    r'(?P<intro>(?:接下来|今天|明天|下面|这周|本周|下周|这次|现在)?(?:我们|我)?(?:要做|要说|要讲|还有|一共|有)?'
    r'(?P<count>[二两三四五六七八九2-9])(?:件事|项任务|个事项|项工作|个问题|个要求|个重点|点建议|个步骤)(?:情|要做|要说|需要处理)?)'
    r'[，,。:：\s]+(?=第[一1])')
ORDINAL = re.compile(r'(?:^|(?<=[。；;，,\n]))\s*第([一二三四五六七八九1-9])(?:件事|项|点|个|步)?[，、,：:。\s]+')
FOLLOW = re.compile(r'[。！!，,]\s*((?:之后|最后|完成后|到时|届时|然后|今天|明天|后天|月底|下周|本周|周[一二三四五六日天])[^。！？?]{0,16}(?:我们|大家|一起|统一|集中)[^。！？?]{1,36}[。！!]?)$')


def numbered(text, m):
    rest = text[m.end():]
    marks = list(ORDINAL.finditer(rest))
    count = int(number(m['count']))
    if (len(marks) != count or [number(mark[1]) for mark in marks] != [str(i+1) for i in range(count)]
            or marks[0].start() or re.search('[?？]|撤销|不用了|取消这|算了|重来|口误|说错|我说反', rest)
            or REPAIR_LEFT.search(rest)):
        return decline('清单数量、顺序或修改范围不明确')
    items = [rest[x.end():marks[i+1].start() if i+1 < count else None].strip()
             for i, x in enumerate(marks)]
    closing = ''
    tail = FOLLOW.search(items[-1])
    if tail:
        closing = tail[1]
        items[-1] = items[-1][:tail.start()]+'。'
    if any(not compact(item) or re.search('第[一二三四五六七八九十0-9]+[点项步、，。]', item) for item in items):
        return decline('清单项目不完整')
    title = m['intro']+'：'
    evidence = title + ''.join(items) + closing
    rows = [f"{i}. {item.rstrip('；;，,。')}。" if not item.endswith(('！', '!'))
            else f"{i}. {item}" for i, item in enumerate(items, 1)]
    return Plan(evidence, '\n'.join([title]+rows+([closing] if closing else [])), 'list')


def retrospective(text):
    # Keep intent, first-person observations and open decisions explicit.
    # Only split a sentence at a discourse boundary; no generated summary.
    if (not re.match(r'^(以前|之前|过去|原来|以往)(?:我们|咱们|我)', text)
            or not re.search(r'(?:试用|试行|试验|先试|试点|试运行|尝试)', text)
            or not re.search(r'再决定(?:要不要|是否)', text)
            or REPAIR_LEFT.search(text) or re.search('[？?]|取消|算了|改口|不对|说错', text)):
        return None
    pieces = re.split(r'(?<=[。！!])\s*(?=我(?:想|打算|准备|希望|计划|建议)先)', text)
    if len(pieces) != 2:
        return None
    history, plan = pieces
    history = re.sub(r'，(?=明明|即使|尽管|而且|但每次|结果还是)', '。', history)
    history = re.sub(r'(明明[^。！？，,\n]{1,10})(?=也(?:容易|会|要|常常|经常))', r'\1，', history)
    plan = re.sub(r'(?<=[。！!])\s+(?=[一-鿿])', '', plan)
    plan = plan.replace('再决定要不要', '再决定是否')
    return prose(history+'\n\n'+plan, 'paragraphs')


# An explicit retraction between an abandoned weekday and a complete final
# weekday + time. Never infer a week, a relative shift or an unstated clock.
DAY_REPAIR=re.compile(
    rf'(?P<event>(?:产品|项目|技术|需求|设计)?(?:会议|评审会?|例会|周会|晨会|讨论会|培训|面试|演示))'
    rf'(?:改到|改在|换到|定在|调整到|安排在)(?P<old>{DAY})[？?，,。！! ]+'
    rf'(?:不对|我说错了|口误)[，,。！! ]+(?:最后)?(?:还是|仍然是|还是定在|仍定在|按原定的?)'
    rf'(?P<final>{DAY})(?P<time>[^，。！？?；;! ]{{2,12}})[。！! ]*')


def confirmed_day(m):
    when=m['time']
    if not CLOCK.fullmatch(when) or m['old']==m['final']:
        return None
    values=clocks(when)
    if len(values)!=1 or values[0].period not in ('上午','下午','早上','晚上','凌晨','中午','傍晚'):
        return None
    return prose(m['event']+'仍定在'+m['final']+values[0].display()+'。','weekday')


def resolve(text):
    if len(text) > 600 or HEADING.search(text):
        return None
    m = LIST.match(text)
    if m:
        return numbered(text, m)
    m = HANDOFF.search(text)
    if m:
        return assignment(text, m)
    for pattern, assemble in ((MOVE, deferred), (ROLLBACK, rollback), (BRANCH, conditional),
                              (DAY_REPAIR, confirmed_day)):
        m = pattern.fullmatch(text)
        if m:
            return assemble(m)
    return retrospective(text)
