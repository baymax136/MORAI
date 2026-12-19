"""Short, frequent bigrams with training-side coverage. No text completion table."""
WORDS=tuple((
    '这个 我们 就是 咱们 一个 什么 然后 那个 '
    '可以 的话 因为 问题 这种 还有 现在 一下 '
    '怎么 是吧 你们 一点 一定 他们 时候 部门 '
    '活动 这些 自己 准备 还是 那种 比如 一些 '
    '其实 一般 处理 一块 项目 刚才 没有 东西 '
    '所以 比较 可能 需要 应该 觉得 但是 如果 '
    '时间 工作 方面 这样 大家 或者 进行 目前 '
    '情况 已经 主要 公司 市场 也是 这边 很多 '
).split())
NAME='voicing.bin'
COUNT=138208
if len(set(WORDS))!=len(WORDS) or len(WORDS)!=64 or any(len(x)!=2 for x in WORDS):
    raise RuntimeError('Invalid spotter vocabulary')

