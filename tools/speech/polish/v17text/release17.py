"""Public entry points for the text release. Only explicit changes are opt-in."""
from pathlib import Path
import re
import sys

HOME = Path(__file__).resolve().parent
if (HOME/'model'/'generator.json').exists():
    sys.path.insert(0,str(HOME/'model'))
from refined17 import Editor
from transfer17 import resolve as propose

# “不对” inside a predicate may be part of an ordinary negative statement.
# A following pause or clear replacement phrase is required for this marker.
ATTACHED=re.compile(r'不对(?!(?:[\s，、。！？,!?；;]|$|不对|应该|改成|改为|换成|换为|是))')
# An unprocessed late correction invalidates an earlier intermediate choice.
LATE=re.compile(r'(?:^|[，,；;。])(?:哎|哦|啊|欸|诶|呃|嗯|唉)?(?:我|我们)?'
                r'(?:最后|最终|还是|想了想|改口|决定|重来|再改|重新)(?:决定|选|用|要|定|换|写|改|去|给|叫|订|买|留)')
UNRESOLVED=re.compile(r'说了?不算|作废|我收回|刚才.{0,5}错了|也不对|说反了|讲反了|我又改|再改一次|我又想')


def resolve(text):
    if not 5<=len(text)<=256 or ATTACHED.search(text):
        return text
    value=propose(text)
    if value!=text and (LATE.search(value) or UNRESOLVED.search(value)):
        return text
    return value


def revise(editor,text):
    """Explicit-only mode leaves everything else, including punctuation, untouched."""
    value=resolve(text)
    return value,{'explicitRevision' if value!=text else 'revisionDeferred':1}

