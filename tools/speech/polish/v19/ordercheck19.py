"""Authored paired tests. Reverse order and selected ordinal independently."""
PAIRS=[
('智能设备管理平台','智能资产管理平台','智能理平台','智能管理平台'),
('校园餐饮服务中心','校园后勤服务中心','校园务中心','校园中心'),
('园区车辆登记系统','园区访客登记系统','园区记系统','园区登记系统'),
('办公楼消防控制面板','办公楼照明控制面板','办公楼制面板','办公楼控制面板'),
('科技成果转化服务平台','科技成果发布服务平台','科技成果务平台','科技成果平台'),
('在线课程测评工具','在线作业测评工具','在线评工具','在线测评工具'),
('港口货物调度中心','港口船舶调度中心','港口度中心','港口调度中心'),
('空气质量检测仪','空气湿度检测仪','空气测仪','空气检测仪'),
('电池容量测试设备','电池寿命测试设备','电池试设备','电池测试设备'),
('社区青少年活动中心','社区老年人活动中心','社区动中心','社区活动中心'),
('自动售票服务终端','自动取号服务终端','自动务终端','自动服务终端'),
('图书馆文献检索系统','图书馆期刊检索系统','图书馆索系统','图书馆检索系统')
]


def cases():
    rows=[]
    for i,(a,b,gap,alias) in enumerate(PAIRS):
        def add(kind,head,term,answer):
            line='请查一下'+term+'的介绍。'
            target='请查一下'+answer+'的介绍。'
            rows.append(dict(anchor=i,group=kind,context=head,draft=line,target=target))
        enumeration='候选是'+a+'和'+b+'。'
        for j,(x,y) in enumerate(((a,b),(b,a))):
            head='候选是'+x+'和'+y+'。' if not j else '第一个是'+x+'，第二个是'+y+'。'
            for rank,t in enumerate((x,y)):
                key=(('前者','后者') if not j else ('第一个','第二个'))[rank]
                prior=head+'我选'+key+'。'
                add('select',prior,gap,t)
                add('alias',prior,alias,alias)
                add('complete',prior,t,t)
        for group,extra in [('ambiguous',''),('undecided','我还没选。'),('negation','我不选前者。'),
                            ('joint','我两个都要。'),('changed','我选后者。等等，我选前者。'),
                            ('literal','我选前者。下一句按原话记录。'),
                            ('switch','我选后者。换个话题。'),('question','我选前者吗？')]:
            add(group,enumeration+extra,gap,gap)
    assert len(set(z['context']+z['draft'] for z in rows))==len(rows)
    return rows


def choice(row,value):
    """Allow a shorter paraphrase if the distinguishing modifier survives."""
    from field19 import letters
    a,b,*_=PAIRS[row['anchor']]
    i=0
    while a[i]==b[i]:
        i+=1
    j=1
    while a[-j-1]==b[-j-1]:
        j+=1
    choices=(a[i:-j],b[i:-j])
    assert min(map(len,choices))>=2
    expected=int(b in row['target'])
    assert a in row['target'] or expected
    result=letters(value)
    if '查' not in result:
        return 'unparsed'
    question=result.rsplit('查',1)[-1]
    same=choices[expected] in question
    other=choices[1-expected] in question
    return ('both' if other else 'intended') if same else 'opposite' if other else 'neither'

