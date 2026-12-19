"""Build the console and native UI on the immutable desktop base."""
from pathlib import Path
from field19 import digest


def console(home,edit):
    edit(home/'local.py',[
        ("MODES=('faithful','explicit','cleanup','tidy')",
         "MODES=('faithful','explicit','readable','cleanup','tidy')"),
        ('可选择 faithful、explicit、cleanup 或 tidy。','可选择 faithful、explicit、readable、cleanup 或 tidy。'),
        ("    def analyze(self,text,*,context='',terms=()):","    def analyze(self,text,*,context='',terms=(),audit=None):"),
        ("        elif self.mode=='explicit':","""        elif self.mode=='readable':
            from fluent19 import readable
            result,stats=readable(session.editor,text,terms=terms,context=self.context,audit=audit)
        elif self.mode=='explicit':"""),
        ("out,trace=turn.analyze(checked_text)","out,trace=turn.analyze(checked_text,audit=stats)"),
        ("if turn.mode=='explicit' and not allow_revision(stats,trace):",
         "if turn.mode in ('explicit','readable') and not allow_revision(stats,trace):"),
        ("if self.args.preview and mode=='explicit':","if self.args.preview and mode in ('explicit','readable'):"),
        ("    style.add_argument('--cleanup',","""    style.add_argument('--readable',action='store_const',dest='mode',const='readable',
                       help='顺稿预览，尝试整理明确改口、结巴和停顿词，请核对原话')
    style.add_argument('--cleanup',""")])


PICKER="""        var modes=new FlowLayoutPanel { Dock=DockStyle.Fill, FlowDirection=FlowDirection.RightToLeft, WrapContents=false, Margin=Padding.Empty };
        style=new ComboBox { AccessibleName="整理方式", DropDownStyle=ComboBoxStyle.DropDownList,
            Width=233, Margin=new Padding(9,2,2,0), ForeColor=Ink, BackColor=Color.White };
        style.Items.AddRange(new object[] {
            "保真转写（默认）", "改口预览", "顺稿预览（含改口）", "去停顿词预览", "精简整理（请核对）"
        });
        var label=Caption("整理方式",10,Muted,false);
        label.AutoSize=true;
        label.Margin=new Padding(2,6,3,0);
        style.SelectedIndexChanged+=delegate {
            preserve=style.SelectedIndex!=4;
            explicitMode=style.SelectedIndex==1;
            readableMode=style.SelectedIndex==2;
            fillerMode=style.SelectedIndex==3;
            info.Text=readableMode?"顺稿会尝试合并改口和卡顿，保留原稿，按 Ctrl + Enter 预览。":
                explicitMode?"改口预览可能遗留旧说法，请核对人物、条件和最终决定。":
                fillerMode?"仅预览删减嗯、呃等停顿词，请核对是否表示肯定。":
                preserve?"下次整理将保留重说和数字原写法。":"下次整理将精简口误和重说，请核对原文。";
            Sync();
        };
        modes.Controls.Add(style);
        modes.Controls.Add(label);
"""


CHECK="""                    window.style.SelectedIndex=2;
                    if(window.explicitMode || window.fillerMode || !window.readableMode || window.audio.Enabled)
                        throw new Exception("Readable mode is not independent");
                    window.input.Text=ReadableExample;
                    var flowing=window.Request(ReadableExample);
                    window.Display(flowing);
                    window.Sync();
                    if(flowing.text!="我觉得今天下午可以去看看。" || flowing.revisionBase!=ReadableExample ||
                       !window.restore.Enabled || window.restore.Text!="还原顺稿")
                        throw new Exception("Expected a reversible stutter edit");
                    window.restore.PerformClick();
                    if(window.output.Text!=ReadableExample || window.next.Enabled || window.restore.Enabled)
                        throw new Exception("Readable undo failed");
                    const string response="你看我，我看你，最后还是决定不去。";
                    if(window.Request(response).text!=response || window.Request(originalCorrection).text!=grouped.text)
                        throw new Exception("Lost an argument or failed to correct in readable mode");
                    window.style.SelectedIndex=0;
                    if(window.Request(ReadableExample).text!=ReadableExample)
                        throw new Exception("Preview persisted in ordinary mode");
"""


def desktop(home):
    path=home/'Preview.cs'
    s=path.read_text('utf8')
    a=s.index('        var modes=new FlowLayoutPanel')
    b=s.index('        header.Controls.Add(modes,1,1);',a)
    s=s[:a]+PICKER+s[b:]
    def sub(a,b,n=1):
        nonlocal s
        if s.count(a)!=n:
            raise ValueError((a,n,s.count(a)))
        s=s.replace(a,b)
    sub('CheckBox clean, deep, slow;','CheckBox deep, slow;')
    sub('CheckBox faithful, corrections;','ComboBox style;')
    sub('volatile bool preserve, explicitMode;','volatile bool preserve, explicitMode, readableMode;')
    sub('    sealed class Reply {','''    const string ReadableExample="我我觉得今天下午可以去看看。";
    sealed class Reply {
        public string mode { get; set; }''')
    sub('input.Text=explicitMode?', 'input.Text=readableMode?ReadableExample:explicitMode?')
    sub('string mode=explicitMode?', 'string mode=readableMode?"readable":explicitMode?')
    sub('        faithful.Checked=true;', '        style.SelectedIndex=0;')
    sub('        clean.Enabled=preserve && !busy;','        style.Enabled=!busy;')
    sub('        corrections.Enabled=preserve && !busy;\n','')
    sub('        faithful.Enabled=!busy;\n','')
    sub('!explicitMode && !fillerMode &&','!explicitMode && !readableMode && !fillerMode &&')
    sub('restore.Text=group?"还原改口":"还原此处";','restore.Text=group?(shown.mode=="readable"?"还原顺稿":"还原改口"):"还原此处";')
    sub('             "“还原改口”会一起撤销全部改口，保留原声核验结果。");',
        '''             shown.mode=="readable"?"“还原顺稿”会一起撤销顺稿和改口，保留原声核验结果。":
             "“还原改口”会一起撤销全部改口，保留原声核验结果。");''')
    sub('info.Text=shown.spans.Length==0?"已还原全部改口，保留原话。":','''info.Text=previous.mode=="readable"?"已还原整次顺稿，原声核验过的修改仍会保留。":
                shown.spans.Length==0?"已还原全部改口，保留原话。":''')
    sub('                if(explicitMode) info.Text=result.revisionBase', '''                if(readableMode) info.Text=result.revisionBase!=null?"顺稿仅供核对，留意应答、否定和最终说法。“还原顺稿”可整组撤销。":
                    result.manual>0?"原声有待核对的片段，跳过顺稿。":"未发现可稳妥整理的口误或重复，保留原话。";
                if(explicitMode) info.Text=result.revisionBase''')
    sub('if(!window.faithful.Checked)','if(!window.preserve || window.style.SelectedIndex!=0)')
    sub('window.faithful.Checked=false;','window.style.SelectedIndex=4;',3)
    sub('window.faithful.Checked=true;','window.style.SelectedIndex=0;',3)
    sub('window.clean.Checked=true;','window.style.SelectedIndex=3;')
    sub('window.corrections.Checked=true;','window.style.SelectedIndex=1;',4)
    sub('window.corrections.Checked=false;','window.style.SelectedIndex=0;',4)
    sub('if(window.clean.Checked)','if(window.fillerMode || window.readableMode || !window.explicitMode)')
    sub('                    if(args.Length==4) {',CHECK+'                    if(args.Length==4) {')
    sub('                        window.LoadPoints(revised);','''                        window.LoadPoints(revised);
                        window.style.SelectedIndex=2;
                        var smooth=window.Request(window.input.Text,null,null,window.verified);
                        if(smooth.verified!=originalLive || (smooth.manual>0 && smooth.text!=originalLive))
                            throw new Exception("Readable mode bypassed an acoustic veto");
                        window.LoadPoints(smooth);''')
    path.write_text(s,'utf8',newline='\n')


def configure(home,edit):
    for key,sha in (('local.py','0bc74c3722384794a2f56cf6dc8e391b0986abefa08344a7ec48d9e8a597947e'),
                    ('Preview.cs','08b29980a1c79e8af3cd9eedd24ea88584408978328e8eff8f3f94fb54b28526')):
        if digest(home/key)!=sha.lower():raise ValueError('Incompatible preview base')
    console(home,edit)
    desktop(home)

