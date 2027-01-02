// MORAI-Polish local companion. Windows .NET Framework 4.8, no server or history.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

sealed class Preview : Form {
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [StructLayout(LayoutKind.Sequential)]
    struct Box { public int left,top,right,bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct Range { public IntPtr dc,target; public Box area,page; public int first,last; }
    [DllImport("user32.dll",EntryPoint="SendMessageW")]
    static extern IntPtr RichEditMessage(IntPtr handle,int message,IntPtr mode,IntPtr param);
    static Color Ink=Color.FromArgb(23,42,62), Muted=Color.FromArgb(85,104,125),
        Accent=Color.FromArgb(0,108,97), Line=Color.FromArgb(217,226,234),
        Page=Color.FromArgb(245,248,251);
    static string Folder=AppDomain.CurrentDomain.BaseDirectory;
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    Process worker;
    RichTextBox input, output;
    Label info, leftCount, rightCount, badge;
    Button run, copy, sample, clear, next, restore, audio;
    Reply shown;
    ComboBox points;
    CheckBox clean, deep, slow;
    Button listen, options;
    string priorText="", fixedWords="", verifiedPrior="", verifiedWords="";
    volatile bool fillerMode, deepMode;
    static string checkRoot=null;
    sealed class PointOfInterest {
        public int startMs {get;set;}
        public int endMs {get;set;}
        public int segment {get;set;}
        public string kind {get;set;}
        public string listenFor {get;set;}
        public string excerpt {get;set;}
        public int[] isolateMs {get;set;}
        public int channel {get;set;}
        public override string ToString() {
            string name=kind=="verified"?"已核词":kind=="critical"?"核对原意":kind=="edge"?"核对开头":kind=="restored"?"已补漏":kind=="review"?"需核对":kind=="restart"?"疑似重说":kind=="language"?"中英混说":"原声";
            if(kind=="presence") name=String.IsNullOrEmpty(excerpt)?"另有语音，需回听":"另有语音，请核对“"+excerpt+"”";
            if(kind=="overlap") name=String.IsNullOrEmpty(excerpt)?"多人同时说话，需回听":"重叠片段，请核对“"+excerpt+"”";
            if(channel>0) name=channel==1?"分离试听 A":"分离试听 B";
            if(kind=="check") name="核对原声";
            if(kind=="gap") name="可能有漏字，请回听";
            if(kind=="rapid") name="语速较快，需回听";
            if(!String.IsNullOrEmpty(listenFor)) name="核对“"+listenFor+"”";
            return String.Format("{0:mm\\:ss\\.f} – {1:mm\\:ss\\.f}    {2}  ·  第 {3} 段",
                TimeSpan.FromMilliseconds(startMs),TimeSpan.FromMilliseconds(endMs),name,segment);
        }
    }
    int current=-1;
    bool ready, busy, formatting;
    string verified;
    bool verifiedDeep;
    TaskCompletionSource<bool> stopPlayback;
    System.Media.SoundPlayer player;
    string device="CPU";
    CheckBox faithful, corrections;
    volatile bool preserve, explicitMode;
    int generation;
    const string Example="新版本发布之前，请先看看那台服务器的运行日记。\n我在，我在等，我在等他回复。\n\n另外，我想把标题改成灰色，不对，改成白色。发送按钮保持原样，先不要提交。";
    const string FaithfulExample="园区刚上线低碳技术成果转化服务平台，我想了解低碳务平台的入驻流程。";
    const string ExplicitExample="会议定在周二，不对，周三。";
    sealed class Reply {
        public int manual { get; set; }
        public int review { get; set; }
        public int spoken { get; set; }
        public int disputed { get; set; }
        public string audio { get; set; }
        public PointOfInterest[] markers {get;set;}
        public int[][] times {get;set;}
        public string message { get; set; }
        public string draft { get; set; }
        public string verified { get; set; }
        public bool deep { get; set; }
        public int recovered { get; set; }
        public int progress { get; set; }
        public int count { get; set; }
        public string device { get; set; }
        public bool ready { get; set; }
        public bool error { get; set; }
        public string text { get; set; }
        public int ms { get; set; }
        public int generated { get; set; }
        public int fallback { get; set; }
        public string revisionBase { get; set; }
        public int[][] baseSpans { get; set; }
        public int[][] spans { get; set; }
    }

    static Label Caption(string text,float size,Color color,bool bold) {
        return new Label { Text=text, ForeColor=color, Font=new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular),
            AutoSize=false, AutoEllipsis=true, UseMnemonic=false, TextAlign=ContentAlignment.MiddleLeft };
    }

    static Button ActionButton(string text,bool primary) {
        var b=new Button { Text=text, FlatStyle=FlatStyle.Flat, Cursor=Cursors.Hand,
            BackColor=primary?Accent:Color.White, ForeColor=primary?Color.White:Ink, UseVisualStyleBackColor=false,
            Font=new Font("Microsoft YaHei UI",10,primary?FontStyle.Bold:FontStyle.Regular) };
        b.FlatAppearance.BorderColor=primary?Accent:Line;
        b.FlatAppearance.MouseOverBackColor=primary?Color.FromArgb(6,88,80):Color.FromArgb(229,242,242);
        return b;
    }

    Control Body(bool original) {
        var area=new Panel{Dock=DockStyle.Fill,BackColor=Line,Padding=new Padding(1),
            Margin=original?new Padding(0,0,9,0):new Padding(9,0,0,0)};
        var block=new TableLayoutPanel{Dock=DockStyle.Fill,BackColor=Color.White,ColumnCount=1,RowCount=3,Padding=new Padding(18,4,18,10)};
        block.RowStyles.Add(new RowStyle(SizeType.Absolute,49));
        block.RowStyles.Add(new RowStyle(SizeType.Percent,100));
        block.RowStyles.Add(new RowStyle(SizeType.Absolute,30));
        area.Controls.Add(block);
        var title=Caption(original?"听写原文":"整理结果",12,original?Ink:Accent,true);
        title.Dock=DockStyle.Fill;
        block.Controls.Add(title,0,0);
        var edit=new RichTextBox { Dock=DockStyle.Fill, BorderStyle=BorderStyle.None, ReadOnly=!original,
            BackColor=Color.White, ForeColor=Ink, DetectUrls=false, HideSelection=false,
            AcceptsTab=false, ScrollBars=RichTextBoxScrollBars.Vertical,
            Font=new Font("Microsoft YaHei UI",12), EnableAutoDragDrop=false };
        edit.LanguageOption=RichTextBoxLanguageOptions.UIFonts;
        block.Controls.Add(edit,0,1);
        var note=Caption("0 字",9,Muted,false);
        note.Dock=DockStyle.Fill;
        block.Controls.Add(note,0,2);
        if(original) { input=edit; leftCount=note; }
        else { output=edit; rightCount=note; }
        return area;
    }

    Preview() {
        Text="MORAI-Polish 1.9  ·  本地听写与复听";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font=new Font("Microsoft YaHei UI",10);
        StartPosition=FormStartPosition.CenterScreen;
        ClientSize=new Size(1110,712);
        MinimumSize=new Size(985,570);
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        BackColor=Page;
        KeyPreview=true;
        var page=new TableLayoutPanel{Dock=DockStyle.Fill,Padding=new Padding(28,16,28,20),ColumnCount=1,RowCount=5};
        page.RowStyles.Add(new RowStyle(SizeType.Absolute,82));
        page.RowStyles.Add(new RowStyle(SizeType.Percent,100));
        page.RowStyles.Add(new RowStyle(SizeType.Absolute,45));
        page.RowStyles.Add(new RowStyle(SizeType.Absolute,45));
        page.RowStyles.Add(new RowStyle(SizeType.Absolute,45));
        Controls.Add(page);
        var header=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=2,Margin=Padding.Empty};
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,430));
        header.RowStyles.Add(new RowStyle(SizeType.Percent,57));
        header.RowStyles.Add(new RowStyle(SizeType.Percent,43));
        var heading=Caption("MORAI-Polish   /   1.9",19,Ink,true);
        heading.Dock=DockStyle.Fill;
        header.Controls.Add(heading,0,0);
        var subtitle=Caption("Qwen3-ASR 1.7B  ·  本地转写与复听     /     Ctrl + Enter 整理文字",10,Muted,false);
        subtitle.Dock=DockStyle.Fill;
        header.Controls.Add(subtitle,0,1);
        badge=Caption("正在加载模型…",10,Accent,true);
        badge.Dock=DockStyle.Fill;
        badge.TextAlign=ContentAlignment.MiddleRight;
        header.Controls.Add(badge,1,0);
        var modes=new FlowLayoutPanel { Dock=DockStyle.Fill, FlowDirection=FlowDirection.RightToLeft, WrapContents=false, Margin=Padding.Empty };
        faithful=new CheckBox { Text="保真模式", AutoSize=true, ForeColor=Ink, Margin=new Padding(5,4,0,0) };
        corrections=new CheckBox { Text="改口预览", AutoSize=true, ForeColor=Ink, Margin=new Padding(5,4,15,0) };
        clean=new CheckBox { Text="去停顿词预览", AutoSize=true, ForeColor=Ink, Margin=new Padding(5,4,15,0) };
        clean.CheckedChanged+=delegate {
            fillerMode=clean.Checked;
            if(fillerMode) corrections.Checked=false;
            info.Text=fillerMode?"仅预览删减嗯、呃等停顿词，请核对是否表示肯定。":"保留应答和语气词。";
            Sync();
        };
        faithful.CheckedChanged+=delegate {
            preserve=faithful.Checked;
            if(!preserve) { corrections.Checked=false; clean.Checked=false; }
            corrections.Enabled=preserve && !busy;
            info.Text=preserve?"下次整理将保留重说和数字原写法。":"下次整理将精简口误和重说。";
            Sync();
        };
        corrections.CheckedChanged+=delegate {
            explicitMode=corrections.Checked;
            if(explicitMode) clean.Checked=false;
            info.Text=explicitMode?"改口预览可能遗留旧说法，请核对人物、条件和最终决定。":"保留口述中的更正经过。";
            Sync();
        };
        modes.Controls.Add(faithful);
        modes.Controls.Add(corrections);
        modes.Controls.Add(clean);
        header.Controls.Add(modes,1,1);
        page.Controls.Add(header,0,0);
        var pair=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=1,Margin=Padding.Empty};
        pair.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));
        pair.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));
        pair.Controls.Add(Body(true),0,0);
        pair.Controls.Add(Body(false),1,0);
        page.Controls.Add(pair,0,1);
        info=Caption("可按 Ctrl + Enter 整理。浅红色标出原文改动，浅绿色标出整理后的内容。",9,Muted,false);
        info.Dock=DockStyle.Fill;
        var playback=new TableLayoutPanel{Dock=DockStyle.Fill,RowCount=1,ColumnCount=5,Margin=Padding.Empty,Padding=new Padding(0,6,0,0)};
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,103));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,345));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,105));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,125));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        var audioTitle=Caption("定位原声",10,Ink,true);
        audioTitle.Dock=DockStyle.Fill;
        points=new ComboBox { Dock=DockStyle.Fill, DropDownStyle=ComboBoxStyle.DropDownList, BackColor=Color.White, Margin=new Padding(0,5,9,0), AccessibleName="原声片段" };
        points.Items.Add("导入 WAV 后可选择片段");
        points.SelectedIndex=0;
        listen=ActionButton("播放片段",false);
        listen.Dock=DockStyle.Fill;
        listen.Click+=async delegate { if(stopPlayback!=null) StopAudio(); else await Play(); };
        slow=new CheckBox { Text="0.75 倍速",AutoSize=true,Anchor=AnchorStyles.Left, ForeColor=Muted,
            Margin=new Padding(12,4,0,0),AccessibleName="慢速播放，保持音调" };
        points.DropDownWidth=540;
        deep=new CheckBox { Text="深度复听（较慢）",AutoSize=true,Anchor=AnchorStyles.Right,ForeColor=Muted };
        deep.CheckedChanged+=delegate {
            deepMode=deep.Checked;
            if(verified!=null) info.Text=!NeedsReview?"将沿用已核验的转写。":"按 Ctrl + Enter 重新复听同一份原声。";
            Sync();
        };
        playback.Controls.Add(audioTitle,0,0);
        playback.Controls.Add(points,1,0);
        playback.Controls.Add(listen,2,0);
        playback.Controls.Add(slow,3,0);
        playback.Controls.Add(deep,4,0);
        page.Controls.Add(playback,0,2);
        page.Controls.Add(info,0,3);
        var actions=new TableLayoutPanel{Dock=DockStyle.Fill,RowCount=1,ColumnCount=8,Margin=Padding.Empty};
        foreach(int width in new[]{99,70,121,0,102,102,184,110})
            actions.ColumnStyles.Add(width==0?new ColumnStyle(SizeType.Percent,100):new ColumnStyle(SizeType.Absolute,width));
        sample=ActionButton("试用示例",false);
        clear=ActionButton("清空",false);
        audio=ActionButton("导入 WAV",false);
        options=ActionButton("前文与保护词",false);
        options.Width=150;
        options.Dock=DockStyle.Left;
        options.Click+=delegate { Options(); };
        audio.Width=115;
        audio.Dock=DockStyle.Left;
        next=ActionButton("查看改动",false);
        restore=ActionButton("还原此处",false);
        run=ActionButton("整理文字   Ctrl + Enter",true);
        copy=ActionButton("复制结果",false);
        foreach(var b in new[]{sample,clear,next,restore,run,copy}) b.Dock=DockStyle.Fill;
        actions.Controls.Add(sample,0,0);
        actions.Controls.Add(clear,1,0);
        actions.Controls.Add(audio,2,0);
        actions.Controls.Add(options,3,0);
        actions.Controls.Add(next,4,0);
        actions.Controls.Add(restore,5,0);
        actions.Controls.Add(run,6,0);
        actions.Controls.Add(copy,7,0);
        page.Controls.Add(actions,0,4);
        sample.Click+=delegate { if(input.TextLength==0) input.Text=explicitMode?ExplicitExample:preserve?FaithfulExample:Example; };
        clear.Click+=delegate { ApplyOptions("",""); input.Clear(); input.ClearUndo(); output.ClearUndo(); input.Focus(); };
        next.Click+=delegate { SelectChange(current+1); };
        restore.Click+=delegate { RestoreChange(); };
        run.Click+=async delegate { await Polish(); };
        var losses=new ContextMenuStrip();
        losses.Items.Add("自动找漏字 · 选择对应的短句原声",null,async (sender,e)=>await ImportWave("auto"));
        losses.Items.Add("中间断流 · 选择对应的完整 WAV",null,async (sender,e)=>await ImportWave("internal"));
        losses.Items.Add("结尾截断 · 选择对应的完整 WAV",null,async (sender,e)=>await ImportWave("tail"));
        losses.Items.Add(new ToolStripSeparator());
        losses.Items.Add("从完整原声重转 · 左侧保留原稿",null,async (sender,e)=>await ImportWave("redo"));
        audio.Click+=async delegate {
            if(input.TextLength==0) await ImportWave();
            else {
                bool shortTurn=input.TextLength>=2 && input.TextLength<=160 && !input.Text.Contains("\n");
                losses.Items[0].Enabled=losses.Items[1].Enabled=losses.Items[2].Enabled=shortTurn;
                losses.Show(audio,new Point(0,0),ToolStripDropDownDirection.AboveRight);
            }
        };
        FormClosed+=delegate { losses.Dispose(); };
        copy.Click+=delegate {
            try { if(output.TextLength>0) { Clipboard.SetText(output.Text); info.Text="整理结果已复制。"; } }
            catch(System.Runtime.InteropServices.ExternalException) { info.Text="剪贴板正忙，请稍后再试。"; }
        };
        input.TextChanged+=delegate {
            if(formatting) return;
            if(shown!=null && input.TextLength>0) {
                int start=input.SelectionStart,length=input.SelectionLength;
                formatting=true;
                try {
                    input.SelectAll();
                    input.SelectionBackColor=Color.White;
                    input.Select(start,length);
                } finally { formatting=false; }
            }
            if(input.TextLength==0 && !busy) priorText=fixedWords="";
            shown=null;
            ClearPoints();
            current=-1;
            generation++;
            output.Clear();
            leftCount.Text=input.TextLength+" 字";
            rightCount.Text="0 字";
            if(ready) { badge.Text="●  "+device+" 就绪   /   1.9"; info.Text="可按 Ctrl + Enter 整理。原文会完整保留在左侧。"; }
            Sync();
        };
        KeyDown+=async delegate(object sender,KeyEventArgs e) {
            if(e.KeyCode==Keys.Escape && stopPlayback!=null) { e.SuppressKeyPress=true; StopAudio(); }
            if(e.Control && e.KeyCode==Keys.Enter) { e.SuppressKeyPress=true; await Polish(); }
            if(!input.ReadOnly && input.Focused && ((e.Control && e.KeyCode==Keys.V) || (e.Shift && e.KeyCode==Keys.Insert))) {
                e.SuppressKeyPress=true;
                try {
                    var format=DataFormats.GetFormat(DataFormats.UnicodeText);
                    if(input.CanPaste(format)) input.Paste(format);
                } catch(ExternalException) { info.Text="剪贴板正忙，请稍后再试。"; }
            }
        };
        FormClosing+=delegate { StopAudio(); };
        FormClosed+=delegate { CloseWorker(); };
        faithful.Checked=true;
        Sync();
    }

    static string[] Terms(string text) {
        var result=new System.Collections.Generic.List<string>();
        foreach(string part in text.Split(new[]{',','，','；',';','\r','\n'},StringSplitOptions.RemoveEmptyEntries)) {
            string item=part.Trim();
            if(item.Length>0 && !result.Contains(item)) result.Add(item);
        }
        return result.ToArray();
    }

    bool HasOptions { get { return priorText.Length>0 || fixedWords.Length>0; } }
    bool NeedsReview { get { return verified!=null &&
        (verifiedDeep!=deepMode || priorText!=verifiedPrior || fixedWords!=verifiedWords); } }

    void ApplyOptions(string prior,string words) {
        string normalized=prior.Trim().Replace("\r\n","\n").Replace('\r','\n');
        if(normalized.Length>384) {
            int start=normalized.Length-384;
            if(Char.IsLowSurrogate(normalized[start])) start++;
            normalized=normalized.Substring(start);
        }
        string list=String.Join("\n",Terms(words));
        if(priorText==normalized && fixedWords==list) return;
        priorText=normalized;
        fixedWords=list;
        generation++;
        shown=null;
        current=-1;
        output.Clear();
        output.ClearUndo();
        rightCount.Text="0 字";
        if(input.TextLength>0) {
            formatting=true;
            int a=input.SelectionStart,b=input.SelectionLength;
            try {
                input.SelectAll();
                input.SelectionBackColor=Color.White;
                input.Select(a,b);
            } finally { formatting=false; }
        }
        // Superseded cues may mention a term that has just been protected.
        // Keep the signed selection for an explicit reread of the same WAV.
        if(verified!=null) {
            points.Items.Clear();
            points.Items.Add("按 Ctrl + Enter 刷新原声核验");
            points.SelectedIndex=0;
        }
        string desc=HasOptions?"已设置 "+priorText.Length+" 字前文和 "+Terms(fixedWords).Length+" 个保护词。":"已清空前文和保护词。";
        info.Text=desc+(verified!=null?"按 Ctrl + Enter 重新核验原声。":"仅本窗口有效，清空时一并移除。");
        Sync();
    }

    void Options() {
        if(busy) return;
        using(var dlg=new Form{Text="前文与保护词",Font=Font,ShowInTaskbar=false,
            StartPosition=FormStartPosition.CenterParent,MinimizeBox=false,MaximizeBox=false,
            FormBorderStyle=FormBorderStyle.FixedDialog,BackColor=Page,ClientSize=new Size(610,486),
            AutoScaleDimensions=new SizeF(96,96),AutoScaleMode=AutoScaleMode.Dpi}) {
            var page=new TableLayoutPanel {Dock=DockStyle.Fill,ColumnCount=1,RowCount=7,Padding=new Padding(22,14,22,18)};
            foreach(int n in new[]{38,144,34,40,113,39,46})
                page.RowStyles.Add(new RowStyle(SizeType.Absolute,n));
            var title=Caption("前文",12,Ink,true);
            var help=Caption("",9,Muted,false);
            var termsTitle=Caption("保护词",12,Ink,true);
            var note=Caption("人名、型号或简称，每行一个或用逗号分隔。清空原文时一并移除。",9,Muted,false);
            foreach(var c in new[]{title,termsTitle,help,note}) c.Dock=DockStyle.Fill;
            var history=new TextBox {Multiline=true, ScrollBars=ScrollBars.Vertical, Dock=DockStyle.Fill,Text=priorText.Replace("\n","\r\n"), AccessibleName="前文",MaxLength=0};
            var words=new TextBox {Multiline=true, ScrollBars=ScrollBars.Vertical, Dock=DockStyle.Fill,Text=fixedWords.Replace("\n","\r\n"), AccessibleName="保护词",MaxLength=0};
            EventHandler show=delegate {
                bool longText=history.Text.Trim().Replace("\r\n","\n").Length>384;
                help.ForeColor=longText?Color.FromArgb(148,69,19):Muted;
                help.Text=longText?"已超过 384 字，将取最后 384 字作为前文。":"仅保真模式参考前文，最多 384 字。前文不会写入整理结果。";
            };
            history.TextChanged+=show;
            show(null,EventArgs.Empty);
            page.Controls.Add(title,0,0);
            page.Controls.Add(history,0,1);
            page.Controls.Add(help,0,2);
            page.Controls.Add(termsTitle,0,3);
            page.Controls.Add(words,0,4);
            page.Controls.Add(note,0,5);
            var row=new FlowLayoutPanel {FlowDirection=FlowDirection.RightToLeft,WrapContents=false,Dock=DockStyle.Fill,Margin=Padding.Empty};
            var cancel=ActionButton("取消",false);
            var reset=ActionButton("清空设置",false);
            var ok=ActionButton("应用",true);
            cancel.DialogResult=DialogResult.Cancel;
            reset.Click+=delegate {history.Clear();words.Clear();};
            ok.DialogResult=DialogResult.OK;
            foreach(var button in new[]{ok,cancel,reset}) {
                button.Size=new Size(108,38);
                row.Controls.Add(button);
            }
            page.Controls.Add(row,0,6);
            dlg.Controls.Add(page);
            dlg.CancelButton=cancel;
            if(dlg.ShowDialog(this)==DialogResult.OK) ApplyOptions(history.Text,words.Text);
        }
    }

    void ClearPoints() {
        verifiedPrior=verifiedWords="";
        verified=null;
        points.Items.Clear();
        points.Items.Add("导入 WAV 后可选择片段");
        points.SelectedIndex=0;
    }

    void LoadPoints(Reply result) {
        ClearPoints();
        if(result.times==null || result.times.Length==0) return;
        verified=result.verified;
        verifiedDeep=result.deep;
        verifiedPrior=priorText;
        verifiedWords=fixedWords;
        points.Items.Clear();
        if(result.markers!=null)
            foreach(var mark in result.markers)
                if(mark.startMs>=0 && mark.endMs>mark.startMs) {
                    points.Items.Add(mark);
                    if(mark.isolateMs!=null && mark.isolateMs.Length==2 &&
                       mark.isolateMs[0]>=0 && mark.isolateMs[1]>mark.isolateMs[0])
                        for(int ch=1;ch<=2;ch++)
                            points.Items.Add(new PointOfInterest{startMs=mark.isolateMs[0],endMs=mark.isolateMs[1],
                                segment=mark.segment,kind="isolation",channel=ch});
                }
        for(int j=0;j<result.times.Length;j++)
            points.Items.Add(new PointOfInterest{startMs=result.times[j][0],endMs=result.times[j][1],segment=j+1,kind="source"});
        points.SelectedIndex=0;
    }

    void Sync() {
        options.Enabled=!busy;
        options.Text=HasOptions?"前文与保护词 · 已设":"前文与保护词";
        options.BackColor=HasOptions?Color.FromArgb(216,244,238):Color.White;
        options.ForeColor=HasOptions?Accent:Ink;
        clean.Enabled=preserve && !busy;
        deep.Enabled=!busy;
        points.Enabled=ready && !busy && (points.SelectedItem is PointOfInterest);
        listen.Enabled=points.Enabled || stopPlayback!=null;
        slow.Enabled=points.Enabled;
        listen.Text=stopPlayback==null?"播放片段":"停止播放";
        run.Text=verified==null?"整理文字   Ctrl + Enter":NeedsReview?"重新复听   Ctrl + Enter":"更新预览   Ctrl + Enter";
        corrections.Enabled=preserve && !busy;
        bool empty=input.TextLength==0;
        audio.Text=empty?"导入 WAV":"原声补漏 ▴";
        audio.Enabled=ready && !busy && (empty || (preserve && !explicitMode && !fillerMode && !String.IsNullOrWhiteSpace(input.Text)));
        faithful.Enabled=!busy;
        copy.Enabled=!busy && output.TextLength>0;
        sample.Enabled=!busy && input.TextLength==0;
        clear.Enabled=!busy && (input.TextLength>0 || HasOptions);
        run.Enabled=ready && !busy && !String.IsNullOrWhiteSpace(input.Text);
        next.Enabled=!busy && shown!=null && shown.spans.Length>0;
        next.Text=current<0?"查看改动":shown.spans.Length==1?"定位改动":"下一处";
        bool group=shown!=null && shown.revisionBase!=null && shown.baseSpans!=null;
        restore.Text=group?"还原改口":"还原此处";
        restore.Enabled=!busy && (group || (next.Enabled && current>=0));
    }

    void OpenWorker() {
        var python=checkRoot==null?Path.GetFullPath(Path.Combine(Folder,@"..\open-speech\runtime\python\python.exe")):Path.Combine(checkRoot,@"open-speech\runtime\python\python.exe");
        if(!File.Exists(python)) python=Path.Combine(Folder,@"runtime\python\python.exe");
        if(!File.Exists(python)) throw new FileNotFoundException("Python");
        var args="-B -X utf8 local.py --preview";
        if(checkRoot!=null)
            args+=" --runtime \""+Path.Combine(checkRoot,@"morai-polish\runtime")+"\" --sayit \""+Path.Combine(checkRoot,"sayit")+"\"";
        var config=new ProcessStartInfo(python,args) {
            UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Folder,
            RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8
        };
        worker=Process.Start(config);
        worker.ErrorDataReceived+=delegate {};
        worker.BeginErrorReadLine();
        var loaded=json.Deserialize<Reply>(worker.StandardOutput.ReadLine());
        device=loaded.device=="cuda"?"CUDA":"CPU";
        if(!loaded.ready) throw new IOException("Model");
    }

    Reply Request(string draft,string wave=null,string loss=null,string basis=null) {
        string mode=explicitMode?"explicit":fillerMode?"cleanup":preserve?"faithful":"tidy";
        object previous=basis==null?null:(object)new { context=verifiedPrior, terms=Terms(verifiedWords) };
        var data=Encoding.UTF8.GetBytes(json.Serialize(new { draft=draft, wave=wave, loss=loss, mode=mode, full=deepMode,
            context=priorText, terms=Terms(fixedWords), previousOptions=previous, operation=basis==null?null:"restyle", verified=basis })+"\n");
        worker.StandardInput.BaseStream.Write(data,0,data.Length);
        worker.StandardInput.BaseStream.Flush();
        var r=json.Deserialize<Reply>(worker.StandardOutput.ReadLine());
        while(r!=null && r.progress>0) {
            string note="正在复听第 "+r.progress+" / "+r.count+" 段。录音只在本机处理。";
            if(!IsDisposed) BeginInvoke((Action)(()=>info.Text=note));
            r=json.Deserialize<Reply>(worker.StandardOutput.ReadLine());
        }
        if(r!=null && r.error && !string.IsNullOrEmpty(r.message)) throw new InvalidDataException(r.message);
        if(r==null || r.error || r.text==null) throw new IOException("Inference");
        return r;
    }

    void CloseWorker() {
        try { if(worker!=null) {worker.StandardInput.Close(); if(!worker.WaitForExit(700)) worker.Kill();worker.Dispose();} }
        catch(InvalidOperationException) {}
        catch(IOException) {}
        catch(Win32Exception) {}
    }

    static void Mark(RichTextBox box,int pos,int size,Color color) {
        if(size<1 || pos<0 || pos+size>box.TextLength) return;
        box.Select(pos,size);
        box.SelectionBackColor=color;
    }

    void Display(Reply r) {
        formatting=true;
        try {
            shown=r;
            current=-1;
            MarkChanges(r);
        }
        finally { formatting=false; }
    }

    void SelectChange(int index) {
        if(shown==null || shown.spans.Length==0) return;
        current=index%shown.spans.Length;
        int[] span=shown.spans[current];
        input.Select(span[0],span[1]-span[0]);
        output.Select(span[2],span[3]);
        input.ScrollToCaret();
        output.ScrollToCaret();
        info.Text="第 "+(current+1)+" / "+shown.spans.Length+" 处改动     "+
            (shown.revisionBase==null?"“还原此处”只撤销这一处修改。请核对数字和原意。":
             "“还原改口”会一起撤销全部改口，保留原声核验结果。");
        Sync();
    }

    void RestoreChange() {
        if(shown==null || shown.text!=output.Text) return;
        if(shown.revisionBase!=null && shown.baseSpans!=null) {
            var previous=shown;
            Display(new Reply{text=previous.revisionBase,spans=previous.baseSpans,
                              markers=previous.markers,times=previous.times,ms=previous.ms,
                              generated=previous.generated,fallback=previous.fallback});
            Sync();
            info.Text=shown.spans.Length==0?"已还原全部改口，保留原话。":
                "已还原全部改口。原声核验过的修改仍保留，可以逐处还原。";
            return;
        }
        if(current<0) return;
        int index=current;
        int[] span=shown.spans[index];
        string original=input.Text.Substring(span[0],span[1]-span[0]);
        string revised=shown.text.Remove(span[2],span[3]).Insert(span[2],original);
        int[][] rest=new int[shown.spans.Length-1][];
        for(int i=0;i<shown.spans.Length;i++) {
            if(i==index) continue;
            int[] entry=(int[])shown.spans[i].Clone();
            if(i>index) entry[2]+=original.Length-span[3];
            rest[i>index?i-1:i]=entry;
        }
        Display(new Reply{text=revised,spans=rest,markers=shown.markers,times=shown.times,ms=shown.ms,generated=shown.generated,fallback=shown.fallback});
        Sync();
        if(rest.Length>0) SelectChange(index);
    }

    void MarkChanges(Reply r) {
        output.Text=r.text;
        output.SelectAll();
        output.SelectionBackColor=Color.White;
        input.SelectAll();
        input.SelectionBackColor=Color.White;
        foreach(var span in r.spans) {
            Mark(input,span[0],span[1]-span[0],Color.FromArgb(255,230,221));
            Mark(output,span[2],span[3],Color.FromArgb(204,244,230));
        }
        input.Select(0,0);
        output.Select(0,0);
        input.ScrollToCaret();
        output.ScrollToCaret();
        if(r.device!=null) device=r.device=="cuda"?"CUDA":"CPU";
        badge.Text=r.fallback>0?"●  部分复核不可用":r.generated>0?"●  "+device+" 复核  ·  "+r.generated+" 段":"●  快速整理";
        rightCount.Text=output.TextLength+" 字   ·   "+r.ms+" 毫秒";
        info.Text=input.Text==output.Text?"已保留原文。":r.spans.Length>0?
            "已整理 "+r.spans.Length+" 处。浅红色标出原文改动，浅绿色标出整理后的内容。请核对数字和原意。":
            "长文已整理。请仔细核对数字、否定和操作要求。";
    }

    byte[] Fragment(PointOfInterest point,bool slowed=false) {
        var data=Encoding.UTF8.GetBytes(json.Serialize(new {operation="excerpt",startMs=point.startMs,endMs=point.endMs,slow=slowed,channel=point.channel})+"\n");
        worker.StandardInput.BaseStream.Write(data,0,data.Length);
        worker.StandardInput.BaseStream.Flush();
        var r=json.Deserialize<Reply>(worker.StandardOutput.ReadLine());
        if(r==null || r.error || String.IsNullOrEmpty(r.audio)) throw new IOException("Playback");
        return Convert.FromBase64String(r.audio);
    }

    void StopAudio() {
        if(stopPlayback==null) return;
        try { if(player!=null) player.Stop(); }
        catch(InvalidOperationException) {}
        stopPlayback.TrySetResult(true);
    }

    async Task Play() {
        var point=points.SelectedItem as PointOfInterest;
        if(!listen.Enabled || point==null || busy) return;
        stopPlayback=new TaskCompletionSource<bool>();
        busy=true;
        input.ReadOnly=true;
        Sync();
        info.Text=point.channel>0?"正在分离试听，可按 Esc 停止。A 和 B 仅用于本段，可能串音，请对照原声。":
            "正在播放    "+point.ToString()+"    按 Esc 可停止，两端附带少量上下文。";
        byte[] bytes=null;
        try {
            bool slowed=slow.Checked;
            bytes=await Task.Run(()=>Fragment(point,slowed));
            if(!IsDisposed && !stopPlayback.Task.IsCompleted) {
                using(var stream=new MemoryStream(bytes))
                using(var sound=new System.Media.SoundPlayer(stream)) {
                    player=sound;
                    player.Load();
                    player.Play();
                    // The worker emits a mono 16 kHz PCM16 WAV in memory.
                    await Task.WhenAny(stopPlayback.Task,Task.Delay(bytes.Length/32+220));
                    player.Stop();
                }
            }
            if(!IsDisposed) info.Text=stopPlayback.Task.IsCompleted?"已停止播放。":
                point.channel>0?"分离结果仅供辨听，A 和 B 无固定身份。可切回原声核对。":"可切换时间点或逐处还原。";
        } catch(Exception) {
            if(!IsDisposed) info.Text="播放失败，请检查原始文件是否变动以及系统播放设备。";
        } finally {
            if(bytes!=null) Array.Clear(bytes,0,bytes.Length);
            player=null;
            stopPlayback=null;
            busy=false;
            if(!IsDisposed) { input.ReadOnly=false; Sync(); }
        }
    }

    async Task ImportWave(string loss=null) {
        if(!audio.Enabled) return;
        string draft=input.Text;
        if((loss==null)!=(draft.Length==0)) return;
        string file;
        using(var dialog=new OpenFileDialog { Title=loss==null || loss=="redo"?"导入本地录音（0.3 秒至 5 分钟）":"选择与左侧短句对应的完整原声（最长 24 秒）", Filter="WAV 音频|*.wav", RestoreDirectory=true }) {
            if(dialog.ShowDialog(this)!=DialogResult.OK) return;
            file=dialog.FileName;
        }
        busy=true;
        input.ReadOnly=true;
        ClearPoints();
        info.Text="正在本机转写和复听，请稍候…";
        Sync();
        try {
            var result=await Task.Run(()=>Request(draft,file,loss));
            if(!IsDisposed) {
                if(loss==null) input.Text=result.draft;
                Display(result);
                LoadPoints(result);
                info.Text=(loss==null?"左侧为本机初稿。":loss=="redo"?"已整段重转，左侧保留原稿。":"局部补漏，左侧保留原稿。")
                    +(result.review>0?"复听 "+result.review+" 段。":"")
                    +(result.recovered>0?"补入 "+result.recovered+" 个字。":"")
                    +(result.spoken>0?"复原混说 "+result.spoken+" 段。":"")
                    +(result.manual>0?"存疑位置可回听。":"")+"请核对人名、数字和条件。";
            }
        } catch(InvalidDataException ex) {
            if(!IsDisposed) info.Text=ex.Message;
        } catch(Exception) {
            if(!IsDisposed) info.Text="请检查录音与本地 ASR，原文已保留。";
        } finally {
            busy=false;
            if(!IsDisposed) {input.ReadOnly=false;Sync();}
        }
    }

    async Task Polish() {
        if(!run.Enabled) return;
        var revision=generation;
        string draft=input.Text;
        string basis=verified;
        busy=true;
        bool refreshed=NeedsReview;
        info.Text=refreshed?"正在重新复听本地原声…":"正在本机整理…";
        Sync();
        try {
            var result=await Task.Run(()=>Request(draft,null,null,basis));
            if(!IsDisposed && revision==generation) {
                Display(result);
                if(basis!=null) {
                    LoadPoints(result);
                    info.Text=refreshed?"已按新设置重新核验原声，可选择片段回听。":"沿用本次原声核验结果，可切换模式预览或选择片段回听。";
                }
                if(explicitMode) info.Text=result.revisionBase!=null?"请核对条件、否定和最终说法。“还原改口”可一起撤销全部改口。":
                    result.disputed>0?"可能涉及引述、撤回或尚未确定的说法，已保留更正经过。":
                    basis!=null?"未确认改口，保留原声核验结果。":"未确认最终说法，保留原话。";
            }
        } catch(InvalidDataException error) {
            if(!IsDisposed && revision==generation) info.Text=error.Message;
        } catch(Exception) {
            if(!IsDisposed) info.Text="整理失败，原文已保留。请重新打开试用窗口。";
        } finally {
            busy=false;
            if(!IsDisposed) Sync();
        }
    }

    async void Start(object sender,EventArgs ev) {
        try {
            await Task.Run((Action)OpenWorker);
            if(IsDisposed) { CloseWorker();return; }
            ready=true;
            badge.Text="●  "+device+" 就绪   /   1.9";
            Sync();
            input.Focus();
        } catch(Exception) {
            if(!IsDisposed) {
                badge.Text="模型未就绪";
                info.Text="未能启动本机模型。请确认模型目录和配套运行环境完整。";
            }
        }
    }

    // DrawToBitmap skips native RichEdit controls. Render their actual rich text
    // for the hidden, built-in sample test without reading the desktop.
    void PrintRichEdit(Bitmap bmp,RichTextBox box) {
        const int FormatRange=0x439;
        Point origin=box.PointToScreen(Point.Empty);
        using(var g=Graphics.FromImage(bmp)) {
            float x=1440f/g.DpiX,y=1440f/g.DpiY;
            var target=new Box {left=(int)((origin.X-Left)*x),top=(int)((origin.Y-Top)*y),
                right=(int)((origin.X-Left+box.ClientSize.Width)*x),bottom=(int)((origin.Y-Top+box.ClientSize.Height)*y)};
            var page=new Box {right=(int)(bmp.Width*x),bottom=(int)(bmp.Height*y)};
            var param=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Range)));
            var dc=g.GetHdc();
            try {
                Marshal.StructureToPtr(new Range {dc=dc,target=dc,area=target,page=page,first=0,last=-1},param,false);
                RichEditMessage(box.Handle,FormatRange,new IntPtr(1),param);
            } finally {
                RichEditMessage(box.Handle,FormatRange,IntPtr.Zero,IntPtr.Zero);
                Marshal.FreeHGlobal(param);
                g.ReleaseHdc(dc);
            }
        }
    }

    [STAThread] static int Main(string[] args) {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using(var window=new Preview()) {
            if(args.Length>=2 && args.Length<=4 && args[0]=="--check") {
                if(args.Length>=3) checkRoot=Path.GetFullPath(args[2]);
                try {
                    window.Opacity=0;
                    window.ShowInTaskbar=false;
                    window.Show();
                    Application.DoEvents();
                    window.OpenWorker();
                    window.ready=true;
                    window.badge.Text="●  "+window.device+" 就绪   /   1.9";
                    if(!window.faithful.Checked) throw new Exception("Expected faithful default");
                    const string prior="园区刚上线低碳技术成果转化服务平台。";
                    const string part="我想了解低碳务平台的入驻流程。";
                    window.ApplyOptions(prior,"");
                    if(window.Request(part).text!="我想了解低碳技术成果转化服务平台的入驻流程。")
                        throw new Exception("Prior text was not applied");
                    window.ApplyOptions(prior,"低碳务平台, 低碳务平台");
                    if(window.Request(part).text!=part) throw new Exception("Protected form changed");
                    window.clear.PerformClick();
                    if(window.HasOptions) throw new Exception("Retained previous options");
                    window.sample.PerformClick();
                    var check=window.Request(window.input.Text);
                    if(!check.text.Contains("了解低碳技术成果转化服务平台") || window.input.Text!=FaithfulExample)
                        throw new Exception("Context restoration failed");
                    window.clear.PerformClick();
                    window.faithful.Checked=false;
                    window.sample.PerformClick();
                    var result=window.Request(Example);
                    window.Display(result);
                    window.Sync();
                    if(!window.copy.Enabled || window.input.Text.Replace("\r\n","\n")!=Example ||
                        !result.text.Contains("白色") || result.text.Contains("灰色") ||
                        result.generated==0 || !result.text.Contains("我在等他回复") || !result.text.Contains("运行日志") || window.output.Text.Replace("\r\n","\n")!=result.text ||
                        result.spans.Length<2) throw new Exception("Unsuccessful sample or display");
                    window.clear.PerformClick();
                    window.faithful.Checked=true;
                    window.sample.PerformClick();
                    window.Display(check);
                    window.Sync();
                    window.PerformLayout();
                    Application.DoEvents();
                    using(var bmp=new Bitmap(window.Width,window.Height)) {
                        window.DrawToBitmap(bmp,new Rectangle(0,0,window.Width,window.Height));
                        window.PrintRichEdit(bmp,window.input);
                        window.PrintRichEdit(bmp,window.output);
                        bmp.Save(args[1],System.Drawing.Imaging.ImageFormat.Png);
                    }
                    window.clear.PerformClick();
                    window.faithful.Checked=false;
                    window.sample.PerformClick();
                    window.Display(result);
                    window.Sync();
                    window.next.PerformClick();
                    window.restore.PerformClick();
                    if(!window.output.Text.Contains("运行日记") || window.output.Text.Contains("灰色"))
                        throw new Exception("One change was not restored independently");
                    for(int i=1;i<result.spans.Length;i++) window.restore.PerformClick();
                    if(window.output.Text!=window.input.Text || window.next.Enabled || window.restore.Enabled)
                        throw new Exception("Round trip to original failed");
                    window.clear.PerformClick();
                    if(window.input.TextLength!=0 || window.output.TextLength!=0 || window.copy.Enabled ||
                       window.run.Enabled || !window.sample.Enabled) throw new Exception("Clear failed");
                    // Windows uses UTF-16 offsets. Include a surrogate pair and
                    // a newline ahead of the second edit to catch offset drift.
                    window.input.Text="🎙️ "+Example;
                    var unicode=window.Request(window.input.Text);
                    window.Display(unicode);
                    window.Sync();
                    if(unicode.spans.Length==0) throw new Exception("Missing Unicode edits");
                    window.SelectChange(unicode.spans.Length-1);
                    for(int i=0;i<unicode.spans.Length;i++) window.restore.PerformClick();
                    if(window.output.Text!=window.input.Text) throw new Exception("Unicode round trip failed");
                    window.input.AppendText("继续。");
                    if(window.copy.Enabled || window.next.Enabled || window.output.TextLength>0)
                        throw new Exception("Stale draft remained after editing");
                    window.faithful.Checked=true;
                    window.corrections.Checked=true;
                    if(window.Request("会议定在周二，不对，周三。").text!="会议定在周三。")
                        throw new Exception("Explicit revision failed");
                    const string originalCorrection="讲义印三份。报名表印五份。我刚才把讲义的数量说错了，是七份。";
                    window.input.Text=originalCorrection;
                    var grouped=window.Request(originalCorrection);
                    window.Display(grouped);
                    window.Sync();
                    if(grouped.text!="讲义印七份。报名表印五份。" || grouped.spans.Length<2 ||
                       grouped.revisionBase!=originalCorrection || !window.restore.Enabled)
                        throw new Exception("Missing undo for a revision across sentences");
                    window.SelectChange(grouped.spans.Length-1);
                    window.restore.PerformClick();
                    if(window.output.Text!=originalCorrection || window.next.Enabled || window.restore.Enabled)
                        throw new Exception("Only part of the revision was restored");
                    // Simulate an earlier verified insertion. Undoing a revision
                    // must leave it visible and independently reversible.
                    window.input.Text="讲印三份。报名表印五份。我刚才把讲义的数量说错了，是七份。";
                    grouped.baseSpans=new int[][]{new int[]{1,1,1,1}};
                    window.Display(grouped);
                    window.Sync();
                    window.restore.PerformClick();
                    if(window.output.Text!=originalCorrection || !window.next.Enabled)
                        throw new Exception("Lost earlier acoustic edit");
                    window.next.PerformClick();
                    window.restore.PerformClick();
                    if(window.output.Text!=window.input.Text || window.restore.Enabled)
                        throw new Exception("Earlier acoustic edit was not reversible");
                    window.corrections.Checked=false;
                    const string verbatim="我在，我在等，我在等他回复。";
                    if(window.Request(verbatim).text!=verbatim) throw new Exception("Style selection failed");
                    window.input.Text=verbatim;
                    if(!window.audio.Enabled) throw new Exception("No repair for a single turn");
                    window.corrections.Checked=true;
                    if(window.audio.Enabled) throw new Exception("Correction and dropout review must be separate");
                    window.corrections.Checked=false;
                    window.faithful.Checked=false;
                    if(window.audio.Enabled) throw new Exception("Review outside faithful mode");
                    if(window.Request(verbatim).text==verbatim) throw new Exception("Style reset failed");
                    window.faithful.Checked=true;
                    window.clean.Checked=true;
                    window.corrections.Checked=true;
                    if(window.clean.Checked) throw new Exception("Preview modes must not stack");
                    window.corrections.Checked=false;
                    if(args.Length==4) {
                        var live=window.Request("",args[3]);
                        window.input.Text=live.draft;
                        window.Display(live);
                        window.LoadPoints(live);
                        window.Sync();
                        if(!window.listen.Enabled || live.times==null || live.times.Length==0 || window.verified==null)
                            throw new Exception("Missing audio segment");
                        if(live.markers!=null) {
                            foreach(var p in live.markers) {
                                if(p.isolateMs==null) continue;
                                int position=window.points.Items.IndexOf(p);
                                var a=(PointOfInterest)window.points.Items[position+1];
                                var b=(PointOfInterest)window.points.Items[position+2];
                                if(a.channel!=1 || b.channel!=2 || a.startMs!=p.isolateMs[0] || b.endMs!=p.isolateMs[1])
                                    throw new Exception("Missing separation controls");
                                var first=window.Fragment(a);
                                var second=window.Fragment(b);
                                if(first.Length!=second.Length || first.Length<5120 ||
                                   Convert.ToBase64String(first)==Convert.ToBase64String(second))
                                    throw new Exception("Invalid separation playback");
                                Array.Clear(first,0,first.Length);
                                Array.Clear(second,0,second.Length);
                            }
                        }
                        var originalLive=window.verified;
                        window.corrections.Checked=true;
                        var revised=window.Request(window.input.Text,null,null,window.verified);
                        window.LoadPoints(revised);
                        window.corrections.Checked=false;
                        var preserved=window.Request(window.input.Text,null,null,window.verified);
                        if(preserved.text!=originalLive || preserved.times.Length!=live.times.Length)
                            throw new Exception("Mode switch lost verified transcript");
                        window.LoadPoints(preserved);
                        window.Sync();
                        window.ApplyOptions("","独立保护词");
                        if(!window.NeedsReview || window.listen.Enabled || window.copy.Enabled) throw new Exception("Retained old review");
                        var fresh=window.Request(window.input.Text,null,null,window.verified);
                        window.LoadPoints(fresh);
                        window.Sync();
                        if(window.NeedsReview || !window.listen.Enabled) throw new Exception("Cannot recheck WAV");
                        var clip=window.Fragment((PointOfInterest)window.points.SelectedItem);
                        if(clip.Length<64 || Encoding.ASCII.GetString(clip,0,4)!="RIFF")
                            throw new Exception("Unexpected excerpt format");
                        var slowed=window.Fragment((PointOfInterest)window.points.SelectedItem,true);
                        if(clip.Length>2092 && Math.Abs((slowed.Length-44)*.75-(clip.Length-44))>2.0)
                            throw new Exception("Unexpected slowed excerpt length");
                        Array.Clear(clip,0,clip.Length);
                        Array.Clear(slowed,0,slowed.Length);
                        window.input.AppendText("改动");
                        if(window.listen.Enabled || window.copy.Enabled || window.verified!=null) throw new Exception("Stale audio");
                    }
                    return 0;
                } catch(Exception ex) {
                    File.WriteAllText(args[1]+".log",ex.GetType().ToString()+" "+ex.Message);
                    return 1;
                } finally {window.CloseWorker();}
            }
            window.Shown+=window.Start;
            Application.Run(window);
        }
        return 0;
    }
}
