"""MORAI-Polish 1.8. A request-scoped context, never a global transcript."""
from pathlib import Path
import sys
HERE=Path(__file__).resolve().parent
MODEL=HERE/'model' if (HERE/'model/generator.json').is_file() else HERE
sys.path[:0]=[str(MODEL),str(HERE)]
from refined17 import Editor as Base
from phonetic13 import clean


class Editor(Base):
    edition='1.8'

    def analyze(self,text,*,context='',terms=None,faithful=None,segments=None,pcm=None,reviews=None):
        if not isinstance(context,str):
            raise TypeError('context must be plain text')
        keep=self.faithful if faithful is None else faithful
        plain=keep and not terms and segments is None and pcm is None and reviews is None
        value,stats=super().analyze(text,terms=terms,faithful=faithful,segments=segments,pcm=pcm,reviews=reviews)
        if not plain or not isinstance(text,str) or not text.strip():
            return value,stats
        from context18 import apply
        return apply(self.semantic,context[-160:],text,value,stats)


def revise(editor,text):
    from revision18 import revise as run
    return run(editor,text)

