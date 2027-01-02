"""Public 1.8 entry points. The last gate can only abstain, never add an edit."""
import re
from final18 import Editor,revise as candidate

KEEP=re.compile(r'(?<!先)保留|都要记|都要写|都要录|都别动|都要留|全记|全部记|不要删|别删|如实|原话|照抄|原封|如原|逐字|'
                r'照录|一字不差|前后都|别省|原样记|不许改|别替我|不要整理|先不改|两个都|两者都|两次都|一并记|按原文')
CONFLICT=re.compile(r'(?:等一下|等一等|稍等|等下|等会儿?|等等)(?:我|看|先|又|再|就|按|还|这|让)|'
                    r'(?:写|改成|改为|选|要|叫|寄到|交给|送到)(?:先|只能|再|暂时)(?:写|换|拿|给|选|改|做|去)|'
                    r'(?:一点|点|一下|先|到|给|在|让|把|再|去|拿|放|要|用|买|选|送)(?:只能|不能再|必须先)|'
                    r'(来[一-鿿])[^，。！？,!\n]{1,6}\1|(?:先|暂时)[^，。！？,!\n]{0,16}[，,](?:哎|哦|啊)?(?:等下|等等|不行|还是再)')
CONTRAST=re.compile(r'刚才.*改口.*(?:保|留)|第一种.*第二种|两版|都别删|都不要删|两种说法')


def revise(editor,text):
    if not isinstance(text,str):
        raise TypeError('Expected a text draft')
    if not 5<=len(text)<=256 or KEEP.search(text) or CONTRAST.search(text):
        return text,dict(revisionDeferred=1)
    out,trace=candidate(editor,text)
    if out!=text and (CONFLICT.search(out) or
            any(out.count(m)>text.count(m) for m in ('不要','不能','只能','必须','禁止','未','没有','别'))):
        return text,dict(revisionDeferred=1)
    return out,trace

