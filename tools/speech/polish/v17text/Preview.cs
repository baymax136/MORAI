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
    Button run, copy, sample, clear, next, restore, examples;
    Reply shown;
    int current=-1;
    bool ready, busy, formatting;
    string device="CPU";
    CheckBox faithful, corrections;
    volatile bool preserve, explicitMode;
    int generation;
    const string Example="新版本发布之前，请先看看那台服务器的运行日记。\n我在，我在等，我在等他回复。\n\n另外，我想把标题改成灰色，不对，改成白色。发送按钮保持原样，先不要提交。";
    sealed class Reply {
        public string draft { get; set; }
        public int recovered { get; set; }
        public string device { get; set; }
        public bool ready { get; set; }
        public bool error { get; set; }
        public string text { get; set; }
        public int ms { get; set; }
        public int generated { get; set; }
        public int fallback { get; set; }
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
        Text="MORAI-Polish 1.7  ·  纯文字增强版";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font=new Font("Microsoft YaHei UI",10);
        StartPosition=FormStartPosition.CenterScreen;
        ClientSize=new Size(1080,680);
        MinimumSize=new Size(938,520);
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        BackColor=Page;
        KeyPreview=true;
        var page=new TableLayoutPanel{Dock=DockStyle.Fill,Padding=new Padding(28,16,28,20),ColumnCount=1,RowCount=4};
        page.RowStyles.Add(new RowStyle(SizeType.Absolute,82));
        page.RowStyles.Add(new RowStyle(SizeType.Percent,100));
        page.RowStyles.Add(new RowStyle(SizeType.Absolute,45));
        page.RowStyles.Add(new RowStyle(SizeType.Absolute,45));
        Controls.Add(page);
        var header=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=2,RowCount=2,Margin=Padding.Empty};
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,310));
        header.RowStyles.Add(new RowStyle(SizeType.Percent,57));
        header.RowStyles.Add(new RowStyle(SizeType.Percent,43));
        var heading=Caption("MORAI-Polish   /   纯文字",19,Ink,true);
        heading.Dock=DockStyle.Fill;
        header.Controls.Add(heading,0,0);
        var subtitle=Caption("粘贴初稿，按 Ctrl + Enter。补字仅依据文本，请逐处核对。",10,Muted,false);
        subtitle.Dock=DockStyle.Fill;
        header.Controls.Add(subtitle,0,1);
        badge=Caption("正在加载模型…",10,Accent,true);
        badge.Dock=DockStyle.Fill;
        badge.TextAlign=ContentAlignment.MiddleRight;
        header.Controls.Add(badge,1,0);
        var modes=new FlowLayoutPanel { Dock=DockStyle.Fill, FlowDirection=FlowDirection.RightToLeft, WrapContents=false, Margin=Padding.Empty };
        faithful=new CheckBox { Text="保真模式", AutoSize=true, ForeColor=Ink, Margin=new Padding(5,4,0,0) };
        corrections=new CheckBox { Text="只留明确改口后的值", AutoSize=true, ForeColor=Ink, Margin=new Padding(5,4,15,0) };
        faithful.CheckedChanged+=delegate {
            preserve=faithful.Checked;
            if(!preserve) corrections.Checked=false;
            corrections.Enabled=preserve && !busy;
            info.Text=preserve?"保真模式已启用。补字仅依据文字，请核对人名、数字和原意。":"下次整理将精简口误和重说。";
            Sync();
        };
        corrections.CheckedChanged+=delegate {
            explicitMode=corrections.Checked;
            info.Text=explicitMode?"只整理明确改口，暂停其他纠错。请核对人名、时间和数量。":"保留口述中的更正经过。";
            Sync();
        };
        modes.Controls.Add(faithful);
        modes.Controls.Add(corrections);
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
        page.Controls.Add(info,0,2);
        var actions=new TableLayoutPanel{Dock=DockStyle.Fill,RowCount=1,ColumnCount=7,Margin=Padding.Empty};
        foreach(int width in new[]{105,80,0,105,105,185,115})
            actions.ColumnStyles.Add(width==0?new ColumnStyle(SizeType.Percent,100):new ColumnStyle(SizeType.Absolute,width));
        sample=ActionButton("综合示例",false);
        clear=ActionButton("清空",false);
        examples=ActionButton("漏字示例",false);
        examples.Width=118;
        examples.Dock=DockStyle.Left;
        next=ActionButton("查看改动",false);
        restore=ActionButton("还原此处",false);
        run=ActionButton("整理文字   Ctrl + Enter",true);
        copy=ActionButton("复制结果",false);
        foreach(var b in new[]{sample,clear,next,restore,run,copy}) b.Dock=DockStyle.Fill;
        actions.Controls.Add(sample,0,0);
        actions.Controls.Add(clear,1,0);
        actions.Controls.Add(examples,2,0);
        actions.Controls.Add(next,3,0);
        actions.Controls.Add(restore,4,0);
        actions.Controls.Add(run,5,0);
        actions.Controls.Add(copy,6,0);
        page.Controls.Add(actions,0,3);
        sample.Click+=delegate { if(input.TextLength==0) input.Text=Example; };
        clear.Click+=delegate { input.Clear(); input.ClearUndo(); output.ClearUndo(); input.Focus(); };
        next.Click+=delegate { SelectChange(current+1); };
        restore.Click+=delegate { RestoreChange(); };
        run.Click+=async delegate { await Polish(); };
        examples.Click+=delegate {
            if(input.TextLength!=0) return;
            if(!preserve) faithful.Checked=true;
            input.Text=explicitMode?"封面用淡黄色，不对，蓝色，哦不，还是改成紫色。":"那台全机一直没有排水。";
        };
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
            shown=null;
            current=-1;
            generation++;
            output.Clear();
            leftCount.Text=input.TextLength+" 字";
            rightCount.Text="0 字";
            if(ready) { badge.Text="●  "+device+" 就绪   /   1.7"; info.Text="可按 Ctrl + Enter 整理。原文会完整保留在左侧。"; }
            Sync();
        };
        KeyDown+=async delegate(object sender,KeyEventArgs e) {
            if(e.Control && e.KeyCode==Keys.Enter) { e.SuppressKeyPress=true; await Polish(); }
            if(!input.ReadOnly && input.Focused && ((e.Control && e.KeyCode==Keys.V) || (e.Shift && e.KeyCode==Keys.Insert))) {
                e.SuppressKeyPress=true;
                try {
                    var format=DataFormats.GetFormat(DataFormats.UnicodeText);
                    if(input.CanPaste(format)) input.Paste(format);
                } catch(ExternalException) { info.Text="剪贴板正忙，请稍后再试。"; }
            }
        };
        FormClosed+=delegate { CloseWorker(); };
        faithful.Checked=true;
        Sync();
    }

    void Sync() {
        corrections.Enabled=preserve && !busy;
        examples.Text=explicitMode?"改口示例":"漏字示例";
        examples.Enabled=!busy && input.TextLength==0;
        faithful.Enabled=!busy;
        copy.Enabled=!busy && output.TextLength>0;
        sample.Enabled=!busy && input.TextLength==0;
        clear.Enabled=!busy && input.TextLength>0;
        run.Enabled=ready && !busy && !String.IsNullOrWhiteSpace(input.Text);
        next.Enabled=!busy && shown!=null && shown.spans.Length>0;
        next.Text=current<0?"查看改动":shown.spans.Length==1?"定位改动":"下一处";
        restore.Enabled=next.Enabled && current>=0;
    }

    void OpenWorker() {
        var python=Path.GetFullPath(Path.Combine(Folder,@"..\open-speech\runtime\python\python.exe"));
        if(!File.Exists(python)) python=Path.Combine(Folder,@"runtime\python\python.exe");
        if(!File.Exists(python)) throw new FileNotFoundException("Python");
        var config=new ProcessStartInfo(python,"-B -X utf8 local.py --preview") {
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

    Reply Request(string draft) {
        var data=Encoding.UTF8.GetBytes(json.Serialize(new { draft=draft, verbatim=preserve, @explicit=explicitMode })+"\n");
        worker.StandardInput.BaseStream.Write(data,0,data.Length);
        worker.StandardInput.BaseStream.Flush();
        var r=json.Deserialize<Reply>(worker.StandardOutput.ReadLine());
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
        info.Text="第 "+(current+1)+" / "+shown.spans.Length+" 处改动     “还原此处”只撤销这一处修改。请核对数字和原意。";
        Sync();
    }

    void RestoreChange() {
        if(current<0 || shown==null || shown.text!=output.Text) return;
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
        Display(new Reply{text=revised,spans=rest,ms=shown.ms,generated=shown.generated,fallback=shown.fallback});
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
        badge.Text=r.fallback>0?"●  部分复核不可用":r.recovered>0?"●  建议补入 "+r.recovered+" 字":r.generated>0?"●  "+device+" 复核  ·  "+r.generated+" 段":"●  快速整理";
        rightCount.Text=output.TextLength+" 字   ·   "+r.ms+" 毫秒";
        info.Text=input.Text==output.Text?"已保留原文。":r.spans.Length>0?
            "已整理 "+r.spans.Length+" 处。浅红色标出原文改动，浅绿色标出整理后的内容。请核对数字和原意。":
            "长文已整理。请仔细核对数字、否定和操作要求。";
    }

    async Task Polish() {
        if(!run.Enabled) return;
        var revision=generation;
        string draft=input.Text;
        busy=true;
        info.Text="正在本机整理…";
        Sync();
        try {
            var result=await Task.Run(()=>Request(draft));
            if(!IsDisposed && revision==generation) Display(result);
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
            badge.Text="●  "+device+" 就绪   /   1.7";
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
            if(args.Length==2 && args[0]=="--check") {
                try {
                    window.Opacity=0;
                    window.ShowInTaskbar=false;
                    window.Show();
                    Application.DoEvents();
                    window.OpenWorker();
                    window.ready=true;
                    window.badge.Text="●  "+window.device+" 就绪   /   1.7";
                    if(!window.faithful.Checked) throw new Exception("Expected faithful default");
                    window.faithful.Checked=false;
                    window.sample.PerformClick();
                    var result=window.Request(Example);
                    window.Display(result);
                    window.Sync();
                    if(!window.copy.Enabled || window.input.Text.Replace("\r\n","\n")!=Example ||
                        !result.text.Contains("白色") || result.text.Contains("灰色") ||
                        result.generated==0 || !result.text.Contains("我在等他回复") || !result.text.Contains("运行日志") || window.output.Text.Replace("\r\n","\n")!=result.text ||
                        result.spans.Length<2) throw new Exception("Unsuccessful sample or display");
                    window.PerformLayout();
                    Application.DoEvents();
                    using(var bmp=new Bitmap(window.Width,window.Height)) {
                        window.DrawToBitmap(bmp,new Rectangle(0,0,window.Width,window.Height));
                        window.PrintRichEdit(bmp,window.input);
                        window.PrintRichEdit(bmp,window.output);
                        bmp.Save(args[1],System.Drawing.Imaging.ImageFormat.Png);
                    }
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
                    if(window.Request("这瓶果汁一升半，哦不，是半升，给俩人分。").text!="这瓶果汁半升，给俩人分。")
                        throw new Exception("Whole units must be replaced");
                    if(window.Request("那台全机一直没有排水。").text!="那台全机一直没有排水。")
                        throw new Exception("Unexpected edit outside a correction");
                    window.corrections.Checked=false;
                    const string verbatim="我在，我在等，我在等他回复。";
                    if(window.Request(verbatim).text!=verbatim) throw new Exception("Style selection failed");
                    window.clear.PerformClick();
                    window.examples.PerformClick();
                    var missing=window.Request(window.input.Text);
                    if(!missing.text.Contains("全自动洗衣机")) throw new Exception("Span example failed");
                    window.Display(missing);
                    window.Sync();
                    window.SelectChange(0);
                    window.restore.PerformClick();
                    if(window.output.Text!=window.input.Text) throw new Exception("Insertion could not be undone");
                    window.clear.PerformClick();
                    window.corrections.Checked=true;
                    window.examples.PerformClick();
                    if(window.Request(window.input.Text).text!="封面用紫色。") throw new Exception("Revision example failed");
                    window.corrections.Checked=false;
                    window.faithful.Checked=false;
                    if(window.Request(verbatim).text==verbatim) throw new Exception("Style reset failed");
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

