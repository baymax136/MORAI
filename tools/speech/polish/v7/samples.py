"""Generate supervised repairs and difficult cases that must stay unchanged."""
from pathlib import Path
from random import Random
import hashlib
import re
from clause6 import aligned, produce, HES, INTRO, OTHER, ENDINGS, ATTR, MISC, CONTRAST
from codec import BLANK, DELETE, split
from restarts import clauses, intentional, PRONOUN, OPEN, FOLLOW
from selfrepair import drop
from focus import clean, edits
from cadence import inputs
from judge import letters

SEED = 725087
# Support before and after the confused word, plus literal counterexamples.
CONTEXT = [
    ('服务器','服务区','机房 主机 磁盘 集群 带宽 网卡 宕机 电脑 内存 端口',
     '高速 休息 自驾 加油 公路 车辆 停车'),
    ('日志','日记','排障 崩溃 运行 进程 启动 服务器 异常 报错 后台',
     '小时候 随笔 放学 生活 老师 私人 心情'),
    ('接口','借口','调用 返回 服务端 请求 鉴权 文档 参数 开发 网关',
     '迟到 偷懒 逃避 推脱 解释 拒绝'),
    ('权限','全线','授权 访问 用户 管理员 权限组 系统 写入',
     '公路 施工 铁路 地铁 交通 通车 恢复运营'),
    ('重试','重视','失败 请求 连接 间隔 次数 超时 网络 服务',
     '安全 教育 人才 孩子 健康 建议 领导'),
    ('响应','相应','请求 延迟 服务 等待 时间 速度 鼠标 按钮',
     '对应 负责 文件 说明 规定 措施 区域'),
    ('连接','链接','蓝牙 无线 设备 网络 断开 配对 宽带 信号 数据库',
     '网址 网页 下载 分享 复制 点击 发送 地址'),
    ('超时','超市','请求 网关 网络 连接 等待 服务端 超过 秒',
     '买菜 附近 开门 关门 水果 打折 逛'),
    ('缓存','缓冲','本地 文件 读取 磁盘 清理 空间 过期',
     '队列 视频 播放 进度 加载 流媒体'),
    ('登录','登陆','密码 身份 账号 认证 验证 用户 应用 设备',
     '台风 海岸 沿海 岸边 岛屿 军队'),
    ('配置','配制','文件 环境 应用 启动 端口 参数 路径 服务',
     '药物 试剂 比例 饮料 溶液 药水'),
    ('语音','语言','听写 录音 麦克风 识别 输入 说话 播放',
     '外语 方言 英语 中文 表达 翻译 编程'),
]


def context(r):
    p = r.choice
    good,bad,a,b = p(CONTEXT)
    cue = p((a if r.random()<.62 else b).split())
    correct = good if cue in a.split() else bad
    src = bad if r.random()<.86 else good
    lead = p(['我又发现','我们要讨论','我说的是','有人提起','你看看','你刚刚问的','刚才提到了',''])
    hint = p(['关于','这里在说','因为涉及','再看看','要注意','重点是','主要是',''])+cue+p(['的问题','的情况','这件事',''])
    phrase = clean(lead)+edits(src,correct)+clean(p(['这件事','的问题','的状态','到底怎么了','这块','该怎么办','']))
    dot = p(['。','，','。','，'])
    if r.random()<.5:
        return clean(hint+dot)+phrase+clean('。')
    return phrase+clean(dot+hint+'。')


def restart(r, source, dev):
    p = r.choice
    line = p(source)
    if r.random()<.48:
        line = p((OTHER if dev else INTRO)+OPEN)+p(ENDINGS+FOLLOW)
    if len(line)<7:
        return clean(line)
    i = 0 if r.random()<.45 else r.randint(0,len(line)-6)
    n = r.randint(2,min(len(line)-3-i,13))
    h = line[i:i+n]
    # Restart after a truncated suffix, a false start or several fillers.
    tail = p(['','','','的','在','有','那个','是','能','我','可能','准备','刚','还','去','还没','应该','呢'])
    if r.random()<.36 and n>=4:
        a = r.randint(2,n-1)
        tail = p(['','我','呢','是','个','有','他们','要'])
        h = h[:a]
    failed = h + tail + p(HES)
    if r.random()<.43:
        failed = h[:r.randint(1,len(h))]+p(HES)+failed
    lead = line[:i]
    keep = line[i:]
    if r.random()<.20 and i>1:
        lead = line[:i-1]
        failed = line[i-1]+failed
    return clean(lead)+drop(failed)+clean(keep+'。')


def cue(r):
    p=r.choice
    verb,opts=p(ATTR)
    a,b=r.sample(opts.split(),2)
    head=p(['','马上','请帮我','还想','准备','麻烦你','上次说','你说','他刚才说','我们还是','先'])
    correction=p(['不对','啊不','呃不','说错了','抱歉说错了','我是说','我说的是','应该是','哦不','口误','更正一下','改口','算了还是'])
    if r.random()<.22:
        return clean(head+verb+a+p(['，你说的','。后来又','，他打算','，不要','，如果明天','，还是'])+verb+b+p(['？','。']))
    return clean(head+verb)+drop(a+p(['，','。',''])+correction+p(['，','，',''])+p([verb,verb,'']))+clean(b+p(['。','吧。','，就这样。','，你看行吗？']))


def counter(r):
    p = r.choice
    v = p(['准备','需要','决定','觉得','说','希望','认为','记得','支持','打算','明天','要去','一定要'])
    h = p(PRONOUN)+v
    a,b = r.sample(ENDINGS,2)
    phrase=p(['注意安全','别着急','再考虑一下','好好想想','等我一下','慢点走','小心','停下来','快回来','记清楚','再试试','特别重要'])
    return clean(p([h+a+'，'+h+b+'。',h+a+'，'+p(PRONOUN)+v+a+'。',h+a+'，'+h+'也要'+b+'。',
                   '你说'+h+a+'吗？'+h+a+'。',h+a+'。'+a+'以后再'+b+'。',a+'的时候，'+a+'的步骤别忘了。',
                   '请记住，'+phrase+'，'+phrase+'。',phrase+'，'+phrase+'，听到了吗？',
                   '他说的是“'+h+'，'+h+a+'”。','原话就是'+a+'，'+a+'。',
                   '我不'+v+a+'，我'+v+a+'。',h+'自己的'+a+'，'+h+'他的'+a+'。']))


def mix(work, part, total, audio):
    dev = part=='dev'
    seed = SEED + 43*dev + 110*audio
    r = Random(seed)
    pool = clauses(work/'mt5'/(part+'.tsv'))
    real = aligned(work,part) if audio else []
    for row in real:
        yield row
        for _ in range(9 if not dev else 0):
            yield clean(r.choice(OPEN)+'，')+row
    yield from produce(work,part,seed+981,total//3,[])
    for _ in range(total//2):
        x = r.random()
        if x<.37:
            row = restart(r,pool,dev)
        elif x<.50:
            row = cue(r)
        elif x<.69:
            row = context(r)
        elif x<.91:
            row = counter(r)
        else:
            row = clean(r.choice(pool)+'。')
        if r.random()<.24:
            other = restart(r,pool,dev) if r.random()<.32 else clean(r.choice(pool)+'。')
            row = row+other if r.random()<.5 else other+row
        if r.random()<.20:
            for t in row:
                t[1] = ''
        yield row


def encode(row, rng, vocab, chars):
    words,marks,labels,_ = zip(*row)
    if not 3<=len(words)<=112 or any(a.startswith('+') or a not in (DELETE,BLANK) and a not in chars for a in labels):
        return
    # Decoder vocabulary [0=EOS, replacements, source pointers].
    seq,roles = [],[]
    i=0
    while i<len(row):
        if labels[i]==BLANK:
            i+=1
            continue
        a=i
        while i<len(row) and labels[i]!=BLANK and (labels[i]==DELETE)==(labels[a]==DELETE):
            i+=1
        seq.extend((len(chars)+a,len(chars)+i-1))
        roles.extend((1,2))
        for t in labels[a:i]:
            if t!=DELETE:
                seq.append(chars[t])
                roles.append(0)
    if len(seq)>=19:
        return
    gaps = [None]*len(words)
    # Synthetic pause augmentation. Missing features are common by design.
    if rng.random()<.54:
        for j in range(1,len(words)):
            if labels[j-1]==DELETE and labels[j]!=DELETE and rng.random()<.65:
                gaps[j] = rng.choice([0,80,120,180,300,440,640,900,1200])
            elif marks[j-1] and rng.random()<.84 or rng.random()<.046:
                gaps[j] = rng.choice([0,125,200,405,530,800,1200,2100])
    aux = [0 if a==BLANK else 1 if a==DELETE else 2 for a in labels]
    return inputs(words,marks,gaps,vocab),[0]+seq,[0]+roles,seq+[0],aux


def sets(work,spec,audio):
    chars = {x:i for i,x in enumerate(['<end>']+sorted({c for c in spec['actions'] if len(c)==1} |
         {c for good,*_ in CONTEXT+CONTRAST+MISC for c in good}))}
    seen = set()
    result = []
    registry = {}
    for part,n in [('dev',2400),('train',19000 if audio else 44500)]:
        rng = Random(SEED+len(seen))
        rows = []
        keys = set()
        for row in mix(work,part,n,audio):
            key = letters(''.join(t[0] for t in row))
            if not key or key in seen:
                continue
            data = encode(row,rng,spec['vocab'],chars)
            if data is None:
                continue
            seen.add(key)
            rows.append(data)
            for label in (key,letters(''.join(t[0] if t[2]==BLANK else '' if t[2]==DELETE else t[2] for t in row))):
                keys.add(hashlib.sha256(label.encode()).hexdigest())
        registry[part] = sorted(keys)
        result.append(rows)
    return *result,chars,registry
