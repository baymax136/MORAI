"""Prove explicitly narrowed estimates and a restated inclusive alternative.

Never applied to automatic dictation. The last categorical value must
itself be spoken. No arithmetic result is inserted into the output.
An approximate question followed by an exact answer for a different
unit or a different speaker is not an answer to the same question.
"""
import re
import turnrules19 as p,dialogrule19,reported19,nounedge19,respect19,groundedit19 as g

PACKS=('一两','二三','两三','三四','四五','五六','六七','七八','八九')
ITEM=r'(?:[个家间台张名本支套块条份座组门次只件位辆所种排层]?)'
SUBJECT=r'(?:组别|小组|部门|代表队|团队|班级|教室|场馆|展馆|区域|车间|分组|分会场|赛区|会场|会议室|房间|项目|模块|节目|展台|桌子|活动|栏目|课程|环节|岗位|作品|场次|部分|批次|学校|单位|选手|成员|老师|同学|学生|队员|嘉宾|摊位|题目|问题|方案|页面|文件|图片|照片|视频|短片)'
LEAD=r'(?:(?:然后|还有|那个|就是|这个|对|呃|那|嗯|好|哎|啊)[，,]?){0,4}'
RANGE=re.compile(
    r'(?P<lead>'+LEAD+r')(?P<pair>'+r'|'.join(PACKS)+r')(?P<unit>'+ITEM+r')(?P<noun>'+SUBJECT+r')[，,。]'
    r'(?P<actor>(?:我们|咱们|这边|我们这边|咱|全班|全校|公司|我们公司|我们组|咱这边|咱们这边)'
    r'(?:本身|本来|现在|这次|总共|一共|目前|一共是|加起来)?(?:只有|会有|有|是|就有|就)?)(?P<old>(?P=pair)(?P=unit))'
    r'(?:[，,]|[啊呃哦哎嗯][，,]?)?(?P<new>(?P<count>[一二两三四五六七八九])(?P=unit)(?P=noun))'
    r'(?P<end>[，,。](?:那就|那|然后|所以|接下来|咱们|我们|就|这样的话|到时候|就是|现在)?每一?(?P=unit)(?P=noun)[一-鿿]{1,14}(?:一|各)[一-鿿，,。]{1,44}[。！]?)')
BASE=r'(?:十|[一二三四五六七八九两](?:十|百))'
EXACT=re.compile(
    r'(?P<actor>'+LEAD+r'(?:咱们|我们|我们这边|我们那个|咱|咱们这边|本|这|这个|全)(?:的)?'
    r'(?:公司|部门|班|班级|学校|车间|小组|代表团|代表队|队伍|项目组|年级|团队|会场|组|社团|分部|剧组|单位|工作室|协会|学院|社区|活动|大会|地区|班组|年会))'
    r'(?:不是|大概有|是不是有|不是有|有|有个|一共|大概|好像有)?(?P<base>'+BASE+r')多(?P<u>个?人|名[一-鿿]{2}|位[一-鿿]{2}|个|份|个项目|间教室|个班|个部门|户|个小组)'
    r'(?:吗|吧|呢|来着)?[？?。，,](?:这儿|这里|这边|大概|就|嗯|啊|一共|就是|呃|有|一共有|差不多|那)?[，,]?'
    r'(?P<old>(?P=base)(?P=u)?)(?P<cue>[，,。](?:准确的(?:是|数字是|人数是|数目是)|确切的(?:是|数字是|人数是)|准确地说(?:是)?|准确来说(?:是)?|具体的数字是)[，,]?)'
    r'(?P<new>(?P<n>[一二三四五六七八九两十百零]{2,6})(?P=u))(?P<final>[。！]?)')
INCLUSIVE=re.compile(
    r'(?P<prefix>(?:[一-鿿]{1,18}[，,]){0,2})(?P<old>(?P<a>[一-鿿]{2,6})(?:只)?(?P<verb>要|用|收|来|带|拿|选|留|放|想要|需要)(?P<one>[男女红蓝黑白大小长短新旧左右])的)'
    r'(?P<cue>[，,。][啊唉哎诶呃哦嗯，,]{0,3}(?:不对|说错了|不对不对|我说错了)[，,](?:就|那个|改成|我是说|换成|是)?)'
    r'(?P<new>[一-鿿]{2,6})[，,](?P<both>男女|女男|红蓝|蓝红|黑白|白黑|大小|长短|新旧|左右)(?:的)?都(?P=verb)(?:吧|啊|了)?[。！]?')
SAFETY=re.compile(
    r'不是不|举例|例子|比方|假如|比如|例句|听到|好像|名单|报名|费用|付款|工资|打款|名额|借款|账号|验证码|无效|'
    r'改回|其它|其他|还没|还要看|不算|不同|可能|后来|上次|原来|上回|以往|其实|去掉|各种|以前|当时|一共才|除外|'
    r'有的|每人|额外|还剩|申请|另外|也有|也要|还要|有人|分开|排除|减去|减掉|不是说|截止|建议|初步|大约|本来是|'
    r'不知道|还是|依然|估算|超过|最多|至多|少于|至少|不够|取决于|似乎|应该|不一定|讲过|地区内|等下|听说|公司说|明确要求|仅仅')
UNSUITABLE=re.compile(r'我|你|他|她|还|也|各|前|后|[不没别否又和或首再只有都就被把并同去]|从|想|两|那个|这个|是|但|[一二三四五六七八九十]')
QUESTION=re.compile(r'[?？]')


def match(editor,t,initial,pending):
    if (not isinstance(t,str)or not 11<=len(t)<=94 or not all(k in editor.heads.text for k in ('turn','dialog'))):return
    kind,m=None,None
    for label,pattern in [('interval',RANGE),('precise',EXACT),('inclusive',INCLUSIVE)]:
        found=pattern.fullmatch(t)
        if found:kind,m=label,found;break
    if m is None:return
    held=t,dict(revisionDeferred=1,keepEstimate=1)
    inspect=QUESTION.sub('，',t) if kind=='precise'else t
    if kind=='inclusive':
        # 只要 + adjective + 的 + noun is a preference within the
        # retained prefix. A conditional 只要...就... is still blocked.
        prefix=re.sub(r'只要(?=[男女红蓝黑白大小长短新旧左右]{1,2}的[一-鿿]{1,6}[，,]$)','要',m['prefix'])
        inspect=prefix+t[len(m['prefix']):]
    if (initial[0]!=t or any(v and 'fallback'in k.lower()for k,v in initial[1].items())
            or p.avoid(t,initial) or pending.search(inspect) or g.BLOCK.search(inspect) or SAFETY.search(t)
            or nounedge19.literal(t,'') or reported19.retain(t) or respect19.EXACT.search(t)):return held
    a=p.predict(editor,t)
    b=dialogrule19.predict(editor,t)
    plans=(a,b)
    if not g.corroborated(plans,m,'new',p.NEW,.75 if kind=='interval' else .78):return held
    if kind=='precise':
        if (a.mode not in (p.REPEAT,p.IMPLICIT,p.DIRECT) or b.mode not in (p.REPEAT,p.IMPLICIT,p.DIRECT)
                or min(a.score,b.score)<.51 or max(a.score,b.score)<.94 or min(a.minimum,b.minimum)<.74
                or not g.corroborated(plans,m,'old',p.OUT,1.) or not g.corroborated(plans,m,'cue',p.CUE,.90)):return held
        first,second=g.value(m['base']),g.value(m['n'])
        if not first or not second or not m['n'].startswith(m['base']):return held
        order=100 if m['base'].endswith('百')else 10
        if not first<second<first+order:return held
        # Preserve the self-answer; the question restates the same estimate.
        out=m['actor']+t[m.start('new'):]
    elif kind=='interval':
        if (not m['unit'] or m['count'].replace('两','二')!=m['pair'][-1].replace('两','二')
                or not all(y.mode in (p.REPEAT,p.DIRECT,p.IMPLICIT)and y.score>.83 and y.minimum>.46 for y in plans)
                or not any(p.tight(y,*m.span('old'),p.OUT,.8)for y in plans)
                or re.search(r'除|每人|不|别|没|只要|那边|条件|至于|几|算了|还得|要是|另|几个|共计|有人|或者|也可以',m['end'])):return held
        out=t[m.start('actor'):m.start('old')]+t[m.start('new'):]
    else:
        if (m['one']not in m['both'] or m['new']==m['a'] or UNSUITABLE.search(m['new']) or UNSUITABLE.search(m['a'])
                or not all(y.mode==p.DIRECT and y.score>.975 and y.minimum>.53 for y in plans)
                or not g.corroborated(plans,m,'cue',p.CUE,.9) or not g.corroborated(plans,m,'old',p.OUT,.5)
                or re.search('只选|只是|刚才|但是|原先|之前|条件|昨天|刚刚|用来|对比|刚才|以前|分别|不要|不是|和|至于|[或但说问]',m['prefix'])):return held
        out=m['prefix']+t[m.start('new'):]
    if not out or out==t or re.search('[。，,]{2}',out):return held
    return p.result(out,min(plans,key=lambda z:z.score),kind,dualPlan=1,dialogPlan=1,checkedEstimate=1)

