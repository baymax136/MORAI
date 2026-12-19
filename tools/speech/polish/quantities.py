"""Lossless, conservative typography for spoken dates, percentages and measurements."""
import re

DIGITS="零一二三四五六七八九"
CP="零〇一二两三四五六七八九十百千万亿幺"
NO=re.compile("端口|账号|账户|帐号|编号|单号|身份证|版本|密码|密钥|代码|号码|订单|银行卡|手机号|地址|门牌|楼层|房间|车牌|验证码|金额|付款|支付|退款|售价|价格|预算|人民币|元整|原文|汉字|中文数字|大写|照读|保留|不要|禁止|不对|口误|百分之百")
PATTERN=re.compile(r"(?<![a-zA-Z0-9"+CP+r"第几上近成点分之])"
   r"(?:(百分之)(["+CP+r"]{1,6})(?:点([零一二三四五六七八九]{1,4}))?(?![0-9"+CP+r"点多几])"
   r"|(["+CP+r"]{1,9})(平方公里|平方千米|平方米|公里|千米|厘米|毫米|公顷|英寸|英里|英尺|公斤|千克|毫升|分钟|小时|个月|世纪|年代|年|月|日|名|人|个|岁|米|吨|倍))")
YEAR=re.compile("[一二][零〇一二三四五六七八九]{3}")


def spoken(n):
    """Canonical nonnegative integer form. Reject shortened, ambiguous readings."""
    if n<10:
        return DIGITS[n]
    if n>=10000:
        high,low=divmod(n,10000)
        return spoken(high)+"万"+("零" if 0<low<1000 else "")+(spoken(low) if low else "")
    s=""
    for mult,unit in ((1000,"千"),(100,"百"),(10,"十"),(1,"")):
        a,n=divmod(n,mult)
        if a:
            if not (not s and a==1 and mult==10):
                s+=DIGITS[a]
            s+=unit
        elif s and n and not s.endswith("零"):
            s+="零"
    return s


def integer(word):
    # Colloquial omissions, fragments and adjacent digits are deliberately rejected.
    if any(c in word for c in "幺亿〇"):
        return None
    norm=re.sub("两(?=[百千万])","二",word)
    if "两" in norm:
        return None
    ho=lo=0
    prev=None
    for c in norm:
        if c in DIGITS:
            prev=DIGITS.index(c)
        elif c=="万":
            ho=(lo+(prev or 0))*10000
            lo=0
            prev=None
        else:
            lo+=(prev if prev is not None else 1)*{"千":1000,"百":100,"十":10}[c]
            prev=None
    val=ho+lo+(prev or 0)
    return val if 0<=val<=99999 and spoken(val)==norm else None


def typeset(text):
    if NO.search(text):
        return text
    def render(m):
        raw=m[0]
        pct,amount,fraction,quantity,unit=m.groups()
        left=text[max(m.start()-4,0):m.start()]
        right=text[m.end():m.end()+4]
        if left.endswith(("分之","一共只有一","上百","几","千分之")) or right.startswith(("多","左右不等","之","来","几","半","点几")):
            return raw
        if pct:
            v=integer(amount)
            if v is None or v>100:
                return raw
            decimal="."+"".join(str(DIGITS.index(ch)) for ch in fraction) if fraction else ""
            return str(v)+decimal+"%"
        if unit in ("年","年代") and YEAR.fullmatch(quantity):
            digits="".join(str(DIGITS.index(c)) for c in quantity.replace("〇","零"))
            return digits+unit if 1000<=int(digits)<=2099 else raw
        v=integer(quantity)
        if v is None:
            return raw
        if unit=="月":
            if v>12 or v==0 or not (left.endswith("年") or re.match("["+CP+"]{1,3}日",right)):
                return raw
        elif unit=="日":
            if not 1<=v<=31 or not left.endswith("月"):
                return raw
        elif unit=="世纪":
            if not 11<=v<=30:
                return raw
        elif v<=10 or (unit in ("年","年代") and v<1000):
            return raw
        return str(v)+unit
    return PATTERN.sub(render,text)
