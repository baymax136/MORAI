using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Media;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using Microsoft.Win32;
using Path=System.IO.Path;
using Row=System.Collections.Generic.Dictionary<string,object>;

[assembly: AssemblyTitle("MORAI Voice")]
[assembly: AssemblyProduct("MORAI Voice 3.0")]
[assembly: AssemblyVersion("3.0.0.0")]

namespace MoraiVoice {
    internal sealed partial class App {
        enum Stage { Boot, Free, Speaking, Waiting, Writing, Checking, Offline }
        readonly Window window;
        readonly string folder,root;
        readonly JavaScriptSerializer json=new JavaScriptSerializer();
        readonly DispatcherTimer pulse=new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(40) };
        readonly Stopwatch since=new Stopwatch(), ending=new Stopwatch();
        readonly MemoryStream pcm=new MemoryStream();
        readonly List<Rectangle> bars=new List<Rectangle>();
        readonly Dictionary<int,byte[]> reviewAudio=new Dictionary<int,byte[]>();
        readonly List<Tuple<int,int>> reviewSpans=new List<Tuple<int,int>>();
        Engine worker;
        Capture mic;
        SoundPlayer player;
        MemoryStream track;
        Stage stage;
        bool llm,vad,editorLoading,editing,closing,typing,uncommitted,autoStop=true,brand=true,played;
        string terms="",draft="",message="",deviceName="",file="",startup="";
        string[] modes={"auto","exact","edit"},labels={"智能整理","逐字初稿","整段整理"};
        int auditPos=-1;
        readonly int[] silenceOptions={1200,2300,3500};
        int silenceIndex=1;
        bool canCheck;
        int policy,id,seq,first=-1,elapsed,previewCount;
        long lastBlock,warningAt;
        readonly Stopwatch time=Stopwatch.StartNew();
        Capture.Device input;
        Run stable,live;

        T Get<T>(string name) where T:FrameworkElement { return (T)window.FindName(name); }
        FrameworkElement El(string n) { return Get<FrameworkElement>(n); }
        Button B(string n) { return Get<Button>(n); }
        TextBlock T(string n) { return Get<TextBlock>(n); }
        TextBox Out { get { return Get<TextBox>("Output"); } }
        TextBox TextEntry { get { return Get<TextBox>("Input"); } }
        static Brush Color(string hex) {
            var value=(SolidColorBrush)new BrushConverter().ConvertFrom(hex);
            value.Freeze();
            return value;
        }
        void Show(string name,bool show) { El(name).Visibility=show?Visibility.Visible:Visibility.Collapsed; }
        static string Str(Row row, string key) { object o;return row.TryGetValue(key,out o)?Convert.ToString(o):""; }
        bool Free { get { return stage==Stage.Free; } }
        bool Idle { get { return Free || stage==Stage.Offline; } }
        bool Listening { get { return stage==Stage.Speaking; } }
        bool Overlay { get { return El("Cover").Visibility==Visibility.Visible; } }
        static string Seconds(long ms) { return (ms/1000.0).ToString("0.00")+" 秒"; }

        App(string dir,string modelRoot) {
            folder=dir;
            root=modelRoot;
            using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("Window.xaml"))
                window=(Window)XamlReader.Load(stream);
            var inputBox=Get<RichTextBox>("Draft");
            var underline=new TextDecoration {
                Location=TextDecorationLocation.Underline,
                Pen=new Pen(Color("#1A9D7E"),1.15) { DashStyle=new DashStyle(new double[]{2,2},0) },
                PenOffset=2, PenOffsetUnit=TextDecorationUnit.Pixel, PenThicknessUnit=TextDecorationUnit.Pixel
            };
            stable=new Run();
            live=new Run { Foreground=Color("#00664F"), TextDecorations=new TextDecorationCollection {underline} };
            var para=new Paragraph { Margin=new Thickness(0),LineHeight=29 };
            para.Inlines.Add(stable);
            para.Inlines.Add(live);
            inputBox.Document=new FlowDocument(para) {
                FontSize=16, FontFamily=window.FontFamily, PagePadding=new Thickness(5,2,8,8),
                Foreground=Color("#334C49")
            };
            for(int i=0;i<27;i++) {
                var bar=new Rectangle { Width=3, Height=4, RadiusX=1.5, RadiusY=1.5,Margin=new Thickness(0,0,3,0),
                    Fill=Color("#56A992"),VerticalAlignment=VerticalAlignment.Center };
                Get<StackPanel>("Wave").Children.Add(bar);
                bars.Add(bar);
            }
            input=Capture.Devices()[0];
            deviceName=input.Name;
            B("Record").Click+=delegate { Toggle(); };
            B("Cancel").Click+=delegate { Abort(""); };
            B("Open").Click+=delegate {
                var fileDialog=new OpenFileDialog { Filter="WAV 录音 (*.wav)|*.wav",Multiselect=false,
                    CheckFileExists=true,AddExtension=false,DereferenceLinks=false,Title="导入 5 分钟以内的 WAV" };
                if(fileDialog.ShowDialog(window)==true) LoadFile(fileDialog.FileName);
            };
            B("Settings").Click+=delegate { Dialog(false); };
            B("Paste").Click+=delegate { Dialog(true); };
            B("Dismiss").Click+=delegate { Dismiss(); };
            B("Confirm").Click+=delegate { Accept(); };
            B("Retry").Click+=delegate { Connect(); };
            B("Clear").Click+=delegate { if(Replace()) { Reset(); Refresh(); SetState("等待录音"); } };
            B("Reedit").Click+=delegate { if(Free && draft.Length>0 && Replace()) RunText(draft,true); };
            B("Listen").Click+=delegate { Listen(); };
            B("PlayClip").Click+=delegate { Listen(true); };
            Get<ComboBox>("ClipSelector").SelectionChanged+=delegate {
                if(played && Overlay)StopPlayback();
            };
            B("Check").Click+=delegate { Review(); };
            B("Revert").Click+=delegate {
                if(draft.Length==0) return;
                Out.SelectAll();
                Out.SelectedText=draft;
                Out.CaretIndex=0;
                Out.ScrollToHome();
                SetState("已还原");
                Alert("");
                Note("已还原初稿，按 Ctrl+Z 可撤回");
                Out.Focus();
            };
            B("Copy").Click+=delegate { Copy(Out.Text,true); };
            B("CopyDraft").Click+=delegate { Copy(draft,false); };
            Out.TextChanged+=delegate {
                if(!editing && Idle) { uncommitted=true; SetState("已编辑"); Refresh(); }
            };
            TextEntry.TextChanged+=delegate {
                T("Length").Text=TextEntry.Text.Length+" / 20000 字   ·   只在本机整理";
            };
            window.PreviewKeyDown+=delegate(object sender,KeyEventArgs e) {
                if(e.Key==Key.F8 && !Overlay && Keyboard.Modifiers==ModifierKeys.None) {
                    e.Handled=true;
                    if(!e.IsRepeat)Toggle();
                } else if(e.Key==Key.Escape && Overlay) {
                    e.Handled=true; Dismiss();
                }
            };
            window.PreviewDragOver+=delegate(object sender,DragEventArgs e) {
                if(!e.Data.GetDataPresent(DataFormats.FileDrop)) return;
                e.Effects=Free && !Overlay?DragDropEffects.Copy:DragDropEffects.None;
                e.Handled=true;
            };
            window.PreviewDrop+=delegate(object sender,DragEventArgs e) {
                if(!e.Data.GetDataPresent(DataFormats.FileDrop))return;
                e.Handled=true;
                if(!Free || Overlay)return;
                var paths=e.Data.GetData(DataFormats.FileDrop) as string[];
                if(paths==null || paths.Length!=1) Alert("请每次拖入一个本地 WAV 文件。");
                else LoadFile(paths[0]);
            };
            window.Closing+=delegate(object sender,System.ComponentModel.CancelEventArgs e) {
                if(!closing && (Listening || !Idle && stage!=Stage.Boot || uncommitted)) {
                    e.Cancel=MessageBox.Show(window,"当前内容未自动保存，确定退出？","MORAI Voice",
                        MessageBoxButton.YesNo,MessageBoxImage.Question,MessageBoxResult.No)!=MessageBoxResult.Yes;
                }
            };
            window.Closed+=delegate { Shutdown(); };
            pulse.Tick+=Tick;
            pulse.Start();
            Refresh();
        }

        void Shutdown() {
            if(closing)return;
            closing=true;
            pulse.Stop();
            CloseMic();
            StopPlayback();
            if(worker!=null) worker.Dispose();
            ClearExcerpts();
            Wipe();
            pcm.Dispose();
        }
        bool Replace() {
            return !uncommitted || MessageBox.Show(window,"替换尚未复制的手动修改？","保留编辑",
                MessageBoxButton.YesNo,MessageBoxImage.Question,MessageBoxResult.No)==MessageBoxResult.Yes;
        }
        void SetState(string text,bool warn=false) {
            T("State").Text=text;
            T("State").Foreground=Color(warn?"#8C550F":"#156E57");
            Get<Border>("StateBox").Background=Color(warn?"#FFF0D8":"#ECF4F1");
        }
        void Note(string text) {
            T("Footer").Text=text;
            warningAt=time.ElapsedMilliseconds+3200;
        }
        void Alert(string text) {
            T("Warning").Text=text;
            Show("Alert",!String.IsNullOrWhiteSpace(text));
        }
        void Copy(string text,bool final) {
            try {
                Clipboard.SetText(text);
                if(final) uncommitted=false;
                Note(final?"成稿已复制":"初稿已复制");
            } catch(Exception) { Note("剪贴板正被占用，请重试"); }
        }
        void Wipe() {
            Array.Clear(pcm.GetBuffer(),0,(int)pcm.Length);
            pcm.SetLength(0); pcm.Position=0;
        }
        void RenderDraft(string front,string tail) {
            if(stable.Text!=front) stable.Text=front;
            live.Text=tail.Length>0 && front.Length>0?"\n"+tail:tail;
            Show("DraftHint",front.Length+tail.Length==0);
            Get<RichTextBox>("Draft").ScrollToEnd();
        }
        void SetOutput(string value) {
            editing=true;
            Out.IsUndoEnabled=false;
            Out.Text=value;
            Out.IsUndoEnabled=true;
            Out.ScrollToHome();
            editing=uncommitted=false;
        }
        void Reset() {
            StopPlayback();
            ClearExcerpts();
            Wipe();
            file=draft=message="";
            canCheck=false;
            auditPos=-1;
            first=-1;
            previewCount=elapsed=seq=0;
            ending.Reset(); since.Reset();
            warningAt=0;
            RenderDraft("","");
            SetOutput("");
            T("Time").Text="00:00";
            T("Footer").Text="录音不自动保存";
            Alert("");
            foreach(var bar in bars)bar.Height=4;
        }
        void Refresh() {
            B("Record").IsEnabled=Free || Listening;
            B("Record").Background=Color(Listening?"#AA4434":"#006E5A");
            T("Mic").Text=Listening?"\uE71A":"\uE720";
            T("Action").Text=Listening?"结束录音":"开始录音";
            T("Mode").Text=labels[policy];
            B("Open").IsEnabled=B("Paste").IsEnabled=Free;
            B("Settings").IsEnabled=Idle;
            B("Reedit").IsEnabled=Free && llm && draft.Length>0;
            B("Revert").IsEnabled=B("CopyDraft").IsEnabled=Idle && draft.Length>0;
            B("Copy").IsEnabled=Idle && Out.Text.Trim().Length>0;
            B("Clear").IsEnabled=Idle && (Out.Text.Length+draft.Length+pcm.Length>0 || file!="");
            B("Check").IsEnabled=Free && canCheck && draft.Length>0;
            B("Listen").IsEnabled=Idle && (pcm.Length>0 || file!="");
            Show("Cancel",Listening);
            Show("Open",!Listening);Show("Paste",!Listening);
            Show("Retry",Idle && (stage==Stage.Offline || (!llm && !editorLoading)));
            Show("ResultHint",!Idle && Out.Text.Length==0 || Idle && draft.Length==0 && !uncommitted && Out.Text.Length==0);
            Out.IsReadOnly=!Idle || (Out.Text.Length==0 && draft.Length==0 && !uncommitted);
            T("DraftTag").Text=Listening?"虚线部分仍在更新":"Qwen3-ASR 1.7B";
            string end=autoStop && vad?"停顿约 "+(silenceOptions[silenceIndex]/1000.0).ToString("0.0")+" 秒后结束":"按 F8 或点按钮结束";
            string note=deviceName+"   ·   "+end+"   ·   最长 5 分钟";
            if(Listening) note=end+"   ·   最长 5 分钟";
            if(stage==Stage.Boot) note="正在加载本地模型，请稍候…";
            if(stage==Stage.Offline) note="连接已中断，仍可查看和复制当前内容";
            if(stage==Stage.Waiting) note="正在核对剩余语音…";
            if(stage==Stage.Checking) note="正在复核原声，初稿和成稿保持不变…";
            if(stage==Stage.Writing) note="正在整理全文，并核对数字、时间和限制条件…";
            T("CaptureInfo").Text=note;
            T("CaptureInfo").ToolTip=note;
            T("DraftHint").Text=Listening?"正在聆听…":"开始说话后，初稿会显示在这里。\n虚线下的文字还会随语音更新。";
            T("ResultHint").Text=stage==Stage.Writing?"正在核对初稿中的关键信息…":
                stage==Stage.Waiting?"正在识别语音…":Listening?"录音结束后，整段口述会在这里成稿。":
                policy==1?"已选逐字初稿，保留识别原文。":
                (autoStop && vad?"说完后自动整理，也可以按 F8 立即结束。":"按 F8 或点击结束录音后自动整理。")+"\n成稿可以直接编辑和复制。";
        }

        void Dialog(bool text) {
            if(!Idle || Overlay)return;
            typing=text;
            Show("Cover",true); El("Shell").IsEnabled=false;
            Show("Options",!text); Show("InputPanel",text); Show("ReviewPanel",false); Show("Confirm",true); B("Dismiss").Content="取消";
            T("DialogError").Text="";
            T("DialogTitle").Text=text?"输入初稿":"听写设置";
            B("Confirm").Content=text?"开始整理":"应用";
            if(text) {
                TextEntry.Text=""; TextEntry.Focus();
            } else {
                var devices=Capture.Devices();
                var c=Get<ComboBox>("Device");
                c.ItemsSource=devices;
                c.SelectedItem=devices.Find(x=>x.Id==input.Id && x.Name==input.Name);
                Get<ComboBox>("Policy").SelectedIndex=policy;
                Get<ComboBox>("Silence").SelectedIndex=silenceIndex;
                Get<CheckBox>("AutoStop").IsChecked=autoStop && vad;
                Get<CheckBox>("AutoStop").IsEnabled=vad;
                Get<CheckBox>("AutoStop").Content=vad?"停顿后自动结束录音":"静音检测不可用，请手动结束录音";
                Get<CheckBox>("Brand").IsChecked=brand;
                Get<TextBox>("Terms").Text=terms;
                c.Focus();
            }
        }
        void Dismiss() {
            if(reviewSpans.Count>0)StopPlayback();
            ClearExcerpts();
            Show("Cover",false);
            TextEntry.Clear();
            Get<TextBox>("Notices").Clear();
            El("Shell").IsEnabled=true;
            B("Record").Focus();
        }
        void Accept() {
            if(!Overlay)return;
            if(typing) {
                string text=TextEntry.Text.Trim();
                if(text.Length==0 || text.Length>20000) {
                    T("DialogError").Text="请输入 1 至 20000 字的有效文字。";
                    return;
                }
                if(!Free || !Replace()) return;
                Dismiss();
                RunText(text,false);
                return;
            }
            string values=Get<TextBox>("Terms").Text;
            string[] words=Regex.Split(values,@"[，,、\n\r;；]+");
            var selected=Get<ComboBox>("Device").SelectedItem as Capture.Device;
            if(selected==null) {
                T("DialogError").Text="所选设备不可用，请重新选择。";return;
            }
            int count=0;
            foreach(string raw in words) {
                string word=raw.Trim();
                if(word.Length==0)continue;
                if(++count>80 || !Regex.IsMatch(word,@"^[\p{L}\p{N}_ \-+#./()（）·]{1,40}$")) {
                    T("DialogError").Text="保护词最多 80 个，每个不超过 40 字，请检查符号。";
                    return;
                }
            }
            var parts=Array.FindAll(Array.ConvertAll(words,w=>w.Trim()),s=>s.Length>0);
            terms=String.Join(",",parts);
            input=selected;deviceName=selected.Name;
            policy=Get<ComboBox>("Policy").SelectedIndex;
            autoStop=Get<CheckBox>("AutoStop").IsChecked==true;
            silenceIndex=Math.Max(0,Get<ComboBox>("Silence").SelectedIndex);
            brand=Get<CheckBox>("Brand").IsChecked==true;
            Dismiss();
            Refresh();
        }
        void Connect() {
            canCheck=false;
            if(worker!=null) { worker.Dispose(); worker=null; }
            stage=Stage.Boot;
            editorLoading=true;
            llm=vad=false;
            since.Restart();
            Alert("");
            T("Engine").Text="本地模型加载中";
            Get<Ellipse>("Light").Fill=Color("#B88330");
            Refresh();
            try {
                worker=new Engine(window.Dispatcher);
                worker.Lost+=delegate { Fault("本地处理进程已退出，请重新连接。"); };
                worker.Received+=Receive;
                worker.Start(folder,root);
            } catch(Exception) { Fault("无法启动本地模型，请确认模型目录、运行库和显卡可用。"); }
        }
        void Fault(string msg) {
            if(closing)return;
            CloseMic();
            ClearExcerpts();
            stage=Stage.Offline;
            editorLoading=false;
            if(worker!=null) { worker.Dispose(); worker=null; }
            llm=false;
            T("Engine").Text="本地模型离线";
            Get<Ellipse>("Light").Fill=Color("#BB5D32");
            SetState("未完成",true);
            Alert(msg);
            Refresh();
#if QA
            QaFailed(msg);
#endif
        }
        void Post(object payload) {
            if(worker==null)return;
            try { worker.Post(payload); }
            catch(Exception) { Fault("连接中断或处理积压，未生成不完整成稿。"); }
        }
        void LoadFile(string path) {
            if(!Free || Overlay)return;
            try {
                path=Path.GetFullPath(path);
                if(!String.Equals(Path.GetExtension(path),".wav",StringComparison.OrdinalIgnoreCase)
                    || path.StartsWith(@"\\") || !File.Exists(path)
                    || new DriveInfo(Path.GetPathRoot(path)).DriveType==DriveType.Network
                    || (File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0) {
                    Alert("请选择一个本地 WAV 文件。"); return;
                }
            } catch(Exception) { Alert("请检查本地 WAV 文件路径。");return; }
            if(!Replace())return;
            Reset();
            file=path;
            id++;
            stage=Stage.Waiting;
            since.Restart();ending.Restart();
            SetState("识别中"); Refresh();
            Post(new { op="wav",id,path,mode=modes[policy],terms,brand });
        }
        void RunText(string value,bool again) {
            if(!Free)return;
            if(again && canCheck) { Review(true);return; }
            if(!again) Reset();
            else { StopPlayback(); SetOutput(""); Alert(""); }
            draft=value;
            RenderDraft(draft,"");
            id++;
            stage=Stage.Writing;
            since.Restart(); ending.Restart();
            SetState("整理中"); Refresh();
            Post(new { op="text",id,text=value,mode=again?"edit":modes[policy],terms,brand });
        }
        void Receive(string line) {
            if(closing)return;
            try {
                var row=json.Deserialize<Row>(line);
                string kind=Str(row,"event");
                if(kind=="fatal") { Fault(Str(row,"message"));return; }
                if(kind=="loading") {
                    T("Engine").Text="识别已连接，整理模型正在加载";
                    if(stage==Stage.Boot && row.ContainsKey("streaming") && (bool)row["streaming"]) {
                        vad=(bool)row["vad"];
                        stage=Stage.Free;
                        Refresh();
#if QA
                        if(qa!=null && this.kind=="cold") QaListeningReady(row);
#endif
                        if(startup!="") { string path=startup;startup="";LoadFile(path); }
                    }
                    return;
                }
                if(kind=="ready") {
                    // Editor readiness must not end an active recording.
                    if(stage==Stage.Boot) stage=Stage.Free;
                    editorLoading=false;
                    llm=(bool)row["llm"];vad=(bool)row["vad"];
                    string backend=Str(row,"asr");
                    T("Engine").Text=llm?"Qwen3-ASR 1.7B   +   Qwen3.5 9B":"仅语音识别";
                    Get<Ellipse>("Light").Fill=Color(llm?"#05835B":"#C68215");
                    T("Engine").ToolTip="识别后端 "+backend+"   ·   加载 "+Seconds((int)row["ms"]);
                    if(!llm) Alert("通用模型未能加载。当前只能转写和规范型号，可点击重新连接。");
                    else if(!vad) Alert("自动停录不可用，请按 F8 或点击结束录音。");
                    Refresh();
#if QA
                    if(qa!=null) { QaReady(row);return; }
#endif
                    if(startup!="") { string path=startup;startup="";LoadFile(path); }
                    return;
                }
                if((int)row["id"]!=id)return;
                if(kind=="error") {
                    CloseMic();
                    ClearExcerpts();
                    stage=Stage.Free;
                    Alert(Str(row,"message")); SetState("未完成",true);
                    id++;
                    Refresh();
#if QA
                    QaFailed(Str(row,"message"));
#endif
                    return;
                }
                if(kind=="begun" || kind=="aborted") return;
                if(kind=="endpoint") {
                    if(autoStop && Listening && mic!=null && mic.Length/32-(int)row["audioMs"]<=400)
                        FinishCapture();
#if QA
                    if(qa!=null) QaEndpoint((int)row["audioMs"]);
#endif
                    return;
                }
                if(kind=="draft") {
                    string a=Str(row,"stable"),b=Str(row,"live");
                    RenderDraft(a,b);
                    if(!String.IsNullOrWhiteSpace(b)) {
                        previewCount++;
                        if(first<0)first=(int)since.ElapsedMilliseconds;
                    }
#if QA
                    if(qa!=null) QaPreview(row);
#endif
                    return;
                }
                if(kind=="checking") {
                    T("CaptureInfo").Text="原声复核   ·   第 "+Str(row,"part")+" / "+Str(row,"count")+" 段";
                    ending.Restart();return;
                }
                if(kind=="excerpt") { AcceptExcerpt(row); return; }
                if(kind=="reviewed") {
                    Report(row);return;
                }
                if(kind=="writing") {
                    draft=Str(row,"draft");
                    RenderDraft(draft,"");
                    stage=Stage.Writing;
                    SetState("全段整理中"); Refresh();
                    Get<RichTextBox>("Draft").ScrollToHome();
                    return;
                }
                if(kind!="done")throw new InvalidDataException();
                stage=Stage.Free;
                string mode=Str(row,"mode"),reason=Str(row,"reason");
                draft=Str(row,"draft");
                SetOutput(Str(row,"text"));
                if(row.ContainsKey("audioMs")) {
                    SetClock((int)row["audioMs"]);
                    canCheck=true;
                }
                string status=mode=="review"?"已保留初稿":mode=="edited"?"已整理":
                    mode=="spelling"?"同音校对":mode=="direct"?"快速成稿":mode=="exact"?"逐字保留":"已排版";
                SetState(status,mode=="review");
                if(Str(row,"acoustic")!="" && !reason.Contains(Str(row,"acoustic")))
                    reason=Str(row,"acoustic")+(reason==""?"":"。"+reason);
                Alert(reason);
                Refresh();
                long latency=ending.ElapsedMilliseconds;
                if(!llm && policy!=1 && reason.Length==0)Alert("本地通用模型未加载，本次仅转写。");
                string what=seq>0?"停录后 ":file!=""?"整段处理 ":"处理 ";
                message=what+Seconds(latency)+"   ·   整理 "+Seconds((int)row["editMs"])+"   ·   "+Out.Text.Trim().Length+" 字";
                T("Footer").Text=message;
                T("Footer").ToolTip=first>=0?"首个非空初稿 "+Seconds(first)+"，共更新 "+previewCount+" 次":message;
#if QA
                if(qa!=null) QaDone(row,latency);
#endif
            } catch(Exception ex) {
#if QA
                QaFailed(ex.ToString());
#else
                Debug.WriteLine(ex.GetType().Name);
#endif
                Fault("未完整收到本地结果，请重新连接后再试。");
            }
        }

        void Toggle() {
            if(Listening) { FinishCapture(); return; }
            if(!Free || Overlay || !Replace())return;
            StopPlayback();
            try {
                mic=new Capture();
                mic.Begin(input);
            } catch(Exception) {
                CloseMic();
                Alert("无法打开所选麦克风。请确认设备可用、访问权限已开启，或在设置中选择其他设备。");
                return;
            }
            BeginCapture();
        }
        void BeginCapture() {
            Reset();
            stage=Stage.Speaking;
            id++;
            lastBlock=0;
            since.Restart();
            SetState("正在聆听");
            Refresh();
            Post(new {op="begin",id,mode=modes[policy],terms,brand,auto=autoStop,silenceMs=silenceOptions[silenceIndex]});
        }
        void Block(byte[] block) {
            if(!Listening)return;
            if(block.Length+pcm.Length>Capture.Limit)throw new InvalidOperationException();
            pcm.Write(block,0,block.Length);
            int peak=0;
            for(int i=0;i<block.Length;i+=2)
                peak=Math.Max(peak,Math.Abs((int)BitConverter.ToInt16(block,i)));
            for(int i=0;i<bars.Count-1;i++)bars[i].Height=bars[i+1].Height;
            bars[bars.Count-1].Height=4+22*Math.Min(1,Math.Sqrt(peak/24576.0));
            lastBlock=since.ElapsedMilliseconds;
            Post(new {op="pcm",id,seq=seq++,data=Convert.ToBase64String(block)});
            SetClock((int)pcm.Length/32);
        }
        void SetClock(int milliseconds) {
            elapsed=milliseconds;
            T("Time").Text=(elapsed/60000).ToString("00")+":"+((elapsed/1000)%60).ToString("00");
        }
        void CloseMic() {
            if(mic==null)return;
            var old=mic;mic=null;
            try { old.Dispose(); } catch(Exception) { Alert("设备未能正常关闭，请退出应用。"); }
        }
        void Abort(string reason) {
            if(!Listening)return;
            CloseMic();
            Post(new {op="abort",id});
            if(stage==Stage.Offline)return;
            id++;
            stage=Stage.Free;
            Reset(); Refresh(); SetState("等待录音");
            if(reason!="") Alert(reason);
            else Note("已取消本次录音");
        }
        void FinishCapture() {
            if(!Listening)return;
            ending.Restart();
            try {
                if(mic!=null)mic.Read(Block,true);
            } catch(Exception) {
                Abort("录音设备中断。为避免漏字，请检查设备后重新录制。");
                return;
            } finally { CloseMic(); }
            if(!Listening)return;
            if(pcm.Length<9600) { Abort("请至少录制 0.3 秒。");return; }
            stage=Stage.Waiting; SetState("收尾识别中"); Refresh();
            Post(new {op="finish",id,seq,bytes=(int)pcm.Length});
        }
        void Tick(object sender,EventArgs e) {
            if(closing)return;
            if(warningAt>0 && time.ElapsedMilliseconds>=warningAt) {
                warningAt=0;T("Footer").Text=message!=""?message:"录音不自动保存";
            }
            if(Listening && mic!=null) {
                try {
                    mic.Read(Block,false);
                    if(!Listening)return;
                    if(pcm.Length>=Capture.Limit || mic.Clock.ElapsedMilliseconds>=300000)FinishCapture();
                    else if(since.ElapsedMilliseconds-lastBlock>3000)
                        Abort("没有收到麦克风数据，请确认当前录音设备。");
                } catch(Exception) { Abort("录音设备异常或缓冲已满，请重新录制。"); }
            } else if(stage==Stage.Checking && auditPos>=0) {
                SubmitNext();
            } else if((stage==Stage.Boot && since.ElapsedMilliseconds>125000) ||
                      (stage==Stage.Writing && ending.ElapsedMilliseconds>135000) ||
                      ((stage==Stage.Waiting || stage==Stage.Checking) && ending.ElapsedMilliseconds>210000)) {
                Fault("本地处理超时，当前内容已保留，请重新连接。");
            }
        }
        void Review() { Review(false); }
        void Review(bool reedit) {
            if(!Free || !canCheck || draft.Length==0)return;
            StopPlayback();
            ClearExcerpts();
            id++;ending.Restart();
            stage=Stage.Checking;
            SetState(reedit?"重新整理":"正在复核");
            Refresh();
            if(file!="") {
                Post(new {op="wav",path=file,id,audit=true,draft,auto=false,reedit,excerpts=!reedit,mode="edit",terms,brand});
            } else {
                Post(new {op="begin",id,audit=true,draft,auto=false,reedit,mode="edit",terms,brand});
                auditPos=0;
                SubmitNext();
            }
        }
        void SubmitNext() {
            if(stage!=Stage.Checking || auditPos<0)return;
            int count=Math.Min(64000,(int)pcm.Length-auditPos);
            if(count>0) {
                Post(new {op="pcm",id,seq=auditPos/64000,data=Convert.ToBase64String(pcm.GetBuffer(),auditPos,count)});
                auditPos+=count;
            }
            if(auditPos==pcm.Length) {
                auditPos=-1;
                Post(new {op="finish",id,seq=((int)pcm.Length+63999)/64000,bytes=(int)pcm.Length});
            }
        }
        static string Stamp(int ms) {
            return (ms/60000).ToString("00")+":"+((ms/1000)%60).ToString("00")+"."+(ms%1000/100);
        }
        void Report(Row row) {
            stage=Stage.Free;
            SetState("复核完成");
            Refresh();
            var text=new StringBuilder();
            int total=0;
            foreach(var value in (System.Collections.IEnumerable)row["items"]) {
                Row change=(Row)value;
                ++total;
                int lo=(int)change["lo"],hi=(int)change["hi"];
                string period=Stamp(lo)+" – "+Stamp(hi);
                if(reviewSpans.Count==0 || reviewSpans[reviewSpans.Count-1].Item1!=lo) {
                    reviewSpans.Add(Tuple.Create(lo,hi));
                    Get<ComboBox>("ClipSelector").Items.Add("片段 "+reviewSpans.Count+"      "+period);
                }
                text.Append(period);
                text.Append("    ").AppendLine(Str(change,"kind"));
                text.Append("初稿    ").AppendLine(Str(change,"before"));
                text.Append("复听    ").AppendLine(Str(change,"after")).AppendLine();
            }
            if(total==0) text.AppendLine("复听没有发现值得提示的文字差异。仍建议回听核对人名、数字和关键决定。");
            Show("Cover",true); El("Shell").IsEnabled=false;
            Show("Options",false); Show("InputPanel",false); Show("ReviewPanel",true);
            T("DialogTitle").Text="原声复核   ·   "+total+" 处差异";
            T("DialogError").Text="";
            Get<TextBox>("Notices").Text=text.ToString();
            Show("ClipPanel",reviewSpans.Count>0);
            if(reviewSpans.Count>0)Get<ComboBox>("ClipSelector").SelectedIndex=0;
            Show("Confirm",false);
            B("Dismiss").Content="关闭";
            B("Dismiss").Focus();
#if QA
            if(qa!=null) QaReport(row);
#endif
        }
        void ClearExcerpts() {
            foreach(byte[] audio in reviewAudio.Values)Array.Clear(audio,0,audio.Length);
            reviewAudio.Clear();
            reviewSpans.Clear();
            Get<ComboBox>("ClipSelector").Items.Clear();
        }
        void AcceptExcerpt(Row row) {
            if(stage!=Stage.Checking || file=="")throw new InvalidDataException();
            int lo=(int)row["lo"],hi=(int)row["hi"];
            if(lo<0 || hi<=lo || hi>300000 || hi-lo>19000 || reviewAudio.ContainsKey(lo))
                throw new InvalidDataException();
            byte[] block=Convert.FromBase64String(Str(row,"pcm"));
            if(block.Length!=(hi-lo)*32)throw new InvalidDataException();
            reviewAudio.Add(lo,block);
        }
        void StopPlayback() {
            if(player!=null) {
                try { player.Stop();player.Dispose(); } catch(Exception) {}
                player=null;
            }
            if(track!=null) {
                Array.Clear(track.GetBuffer(),0,(int)track.Length);
                track.Dispose(); track=null;
            }
            played=false;
            B("Listen").Content="回听原声";
            B("PlayClip").Content="回听此段";
        }
        static MemoryStream Wav(byte[] audio,int offset,int size) {
            if(offset<0 || size<=0 || size%2!=0 || size>Capture.Limit || offset>audio.Length-size)
                throw new InvalidDataException();
            var track=new MemoryStream(44+size);
            using(var writer=new BinaryWriter(track,Encoding.ASCII,true)) {
                writer.Write(Encoding.ASCII.GetBytes("RIFF"));
                writer.Write(36+size);
                writer.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
                writer.Write(16);writer.Write((short)1);writer.Write((short)1);
                writer.Write(Capture.Rate);writer.Write(Capture.Rate*2);
                writer.Write((short)2);writer.Write((short)16);
                writer.Write(Encoding.ASCII.GetBytes("data"));writer.Write(size);
                writer.Write(audio,offset,size);
            }
            track.Position=0;
            return track;
        }
        MemoryStream SelectedClip() {
            int selected=Get<ComboBox>("ClipSelector").SelectedIndex;
            if(selected<0 || selected>=reviewSpans.Count)throw new InvalidDataException();
            var span=reviewSpans[selected];
            int lo=span.Item1,hi=span.Item2;
            if(lo<0 || hi<=lo || hi>300000 || hi-lo>19000)throw new InvalidDataException();
            if(file!="") {
                byte[] chunk;
                if(!reviewAudio.TryGetValue(lo,out chunk) || chunk.Length!=(hi-lo)*32)
                    throw new InvalidDataException();
                return Wav(chunk,0,chunk.Length);
            }
            if(hi*32>pcm.Length)throw new InvalidDataException();
            return Wav(pcm.GetBuffer(),lo*32,(hi-lo)*32);
        }
        void Listen(bool clip=false) {
            if(played) { StopPlayback();return; }
            try {
                int duration=elapsed;
                if(clip) {
                    T("DialogError").Text="";
                    track=SelectedClip();
                    duration=((int)track.Length-44)/32;
                    player=new SoundPlayer(track);
                } else if(file!="") {
                    if(!File.Exists(file) || new FileInfo(file).Length>256*1024*1024 ||
                       (File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException();
                    player=new SoundPlayer(file);
                } else {
                    track=Wav(pcm.GetBuffer(),0,(int)pcm.Length);
                    player=new SoundPlayer(track);
                }
                player.Load();player.Play();
                played=true;
                B(clip?"PlayClip":"Listen").Content="停止回听";
                SoundPlayer token=player;
                var timer=new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(Math.Max(1000,duration+260)) };
                timer.Tick+=delegate { timer.Stop(); if(token==player) StopPlayback(); };
                timer.Start();
            } catch(Exception) {
                StopPlayback();
                if(clip)T("DialogError").Text="无法回听该段，请检查声音输出设备。";
                else Note("无法回听该文件，可尝试 PCM 格式 WAV");
            }
        }

        [STAThread]
        static int Main(string[] args) {
            string dir=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string modelRoot=Directory.GetParent(dir).FullName;
            try {
#if QA
                if(args.Length>=2) return QaMain(args);
#endif
                bool created;
                using(var mutex=new Mutex(true,@"Local\MORAI_Voice_30_Desktop",out created)) {
                    if(!created) {
                        MessageBox.Show("已有一个 MORAI Voice 窗口，请从任务栏打开。","MORAI Voice 3.0");
                        return 1;
                    }
                    try {
                        var application=new Application();
                        var app=new App(dir,modelRoot);
                        app.window.Width=Math.Max(app.window.MinWidth,Math.Min(app.window.Width,SystemParameters.WorkArea.Width-20));
                        app.window.Height=Math.Max(app.window.MinHeight,Math.Min(app.window.Height,SystemParameters.WorkArea.Height-20));
                        if(args.Length==1) app.startup=args[0];
                        app.window.Loaded+=delegate { app.Connect(); };
                        return application.Run(app.window);
                    } finally { mutex.ReleaseMutex(); }
                }
            } catch(Exception ex) {
#if QA
                Console.Error.WriteLine(ex);return 2;
#else
                Debug.WriteLine(ex.GetType().Name);
                MessageBox.Show("请核对 .NET Framework 4.8 与本机模型目录。","MORAI Voice 3.0 无法继续");
                return 2;
#endif
            }
        }
    }
}
