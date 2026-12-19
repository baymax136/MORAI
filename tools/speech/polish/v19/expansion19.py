"""Attach a text-only expansion choice to the offline preview and JSON API."""
from pathlib import Path
import shutil


def configure(home,edit):
    base=Path(__file__).resolve().parent
    shutil.copyfile(base/'termreview19.py',home/'model/termreview19.py')
    edit(home/'local.py',[('''        if has_audio and self.args.preview:
            reply.update(verified=checked_text,deep=full)''','''        if (not has_audio and mode=='faithful' and out==text and not reply['fallback'] and
                (self.args.preview or payload.get('termReview') is True)):
            from termreview19 import inspect
            hint=inspect(self.editor,text,context,terms)
            if hint:reply['expansion']=hint
            reply['ms']=round(1000*(perf_counter()-start))
        if has_audio and self.args.preview:
            reply.update(verified=checked_text,deep=full)''')])

    path=home/'Preview.cs'
    body=path.read_text('utf8')
    def sub(needle,value):
        nonlocal body
        if body.count(needle)!=1:raise ValueError(needle[:128])
        body=body.replace(needle,value)
    sub('    sealed class Reply {',(base/'expansion19.cs.in').read_text('utf8')+'''

    sealed class Reply {
        public Expansion expansion {get;set;}''')
    sub('''            if(heardPair!=null) {ConfirmPair();return;}''','''            if(heardPair!=null) {ConfirmPair();return;}
            if(Offer()!=null) {ConfirmTerm();return;}''')
    sub('''            if(e.KeyCode==Keys.F9''','''            if(e.KeyCode==Keys.F7 && !e.Alt && !e.Control && !e.Shift && Offer()!=null) {
                e.SuppressKeyPress=true;
                ConfirmTerm();
                return;
            }
            if(e.KeyCode==Keys.F9''')
    sub('''        sample.Text=pairReady?"用前文词":"试用示例";
        sample.Enabled=!busy && (pairReady || input.TextLength==0);
        sample.AccessibleDescription=pairReady?"按 F9 确认是否在右侧结果中替换本段的词。":"空白时填入示例。";''','''        bool hasTerm=Offer()!=null;
        sample.Text=pairReady?"用前文词":hasTerm?"核对 F7":"试用示例";
        sample.Enabled=!busy && (pairReady || hasTerm || input.TextLength==0);
        sample.AccessibleDescription=pairReady?"按 F9 确认是否在右侧结果中替换本段的词。":
            hasTerm?"按 F7 核对两处用词，只有确认后才会补全。":"空白时填入示例。";''')
    sub('''        input.Select(0,0);
        output.Select(0,0);
        input.ScrollToCaret();''','''        var hint=Offer();
        if(hint!=null) {
            Mark(input,hint.location,hint.shorter.Length,Color.FromArgb(255,239,180));
            if(!hint.prior) Mark(input,hint.donor,hint.longer.Length,Color.FromArgb(219,239,252));
        }
        input.Select(0,0);
        output.Select(0,0);
        input.ScrollToCaret();''')
    sub('''            "长文已整理。请仔细核对数字、否定和操作要求。";''','''            "长文已整理。请仔细核对数字、否定和操作要求。";
        if(hint!=null) info.Text="已保留原稿。“"+hint.shorter+"”可能是简称，按 F7 核对是否补成“"+hint.longer+"”。";''')
    sub('''                    window.CheckPair();''','''                    window.CheckPair();
                    window.CheckExpansion();''')
    path.write_text(body,'utf8',newline='\n')
