// Included only in the QA binary. No microphone, global keystrokes or clipboard use.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace MoraiVoice {
    internal sealed partial class App {
        string qa, testcase, kind;
        Queue<string> todo;
        DispatcherTimer feed;
        byte[] source;
        int offset,endpoint;
        bool failed,shot;
        readonly List<int> updates=new List<int>();
        bool earlyStart;
        void QaListeningReady(Row row) {
            earlyStart=true;
            Result(row);
            window.Dispatcher.BeginInvoke(new Action(QaNext));
        }
        static int QaMain(string[] args) {
            if(args.Length<4)throw new ArgumentException("mode, work, app, modelRoot, [cases]");
            string work=Path.GetFullPath(args[1]);
            if(!work.StartsWith(@"D:\Temp\",StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("QA directory");
            var application=new Application { ShutdownMode=ShutdownMode.OnExplicitShutdown };
            var a=new App(args[2],args[3]) {
                qa=work,kind=args[0],todo=new Queue<string>(new List<string>(args).GetRange(4,args.Length-4))
            };
            try {
                a.window.ApplyTemplate();
                if(a.kind=="layout") {
                    a.stage=Stage.Free;a.vad=a.llm=true;
                    a.T("Engine").Text="Qwen3-ASR 1.7B   +   Qwen3.5 9B";
                    a.Get<System.Windows.Shapes.Ellipse>("Light").Fill=Color("#05835B");
                    a.Refresh();
                    a.Frame("empty");
                    a.Dialog(false);
                    a.Frame("prefs",920,570);
                    a.Dismiss();
                    a.Dialog(true);
                    a.Frame("input",920,570);
                    a.Dismiss();
                    a.stage=Stage.Speaking;
                    a.SetState("正在聆听");
                    a.Refresh();
                    a.RenderDraft("下午我们在一楼集合。","等一下，集合地点改到二楼，时间不变。");
                    a.Frame("listening",920,570);
                    return 0;
                }
                application.DispatcherUnhandledException+=delegate(object o,DispatcherUnhandledExceptionEventArgs ex) {
                    Console.Error.WriteLine(ex.Exception);ex.Handled=true;application.Shutdown(2);
                };
                application.Dispatcher.BeginInvoke(new Action(a.Connect));
                return application.Run();
            } finally { a.Shutdown(); }
        }
        void Frame(string name,int width=1136,int height=736) {
            var grid=(Grid)window.Content;
            var size=new Size(width,height);
            grid.Measure(size);
            grid.Arrange(new Rect(size));
            grid.UpdateLayout();
            var bmp=new RenderTargetBitmap(width,height,96,96,PixelFormats.Pbgra32);
            bmp.Render(grid);
            var png=new PngBitmapEncoder();
            png.Frames.Add(BitmapFrame.Create(bmp));
            using(var f=File.Create(Path.Combine(qa,name+".png")))png.Save(f);
        }
        void QaFailed(string why) {
            if(qa==null || failed)return;
            failed=true;
            if(feed!=null)feed.Stop();
            Console.Error.WriteLine(why);
            Application.Current.Shutdown(3);
        }
        void Result(object row) {
            Console.OutputEncoding=new UTF8Encoding(false);
            Console.WriteLine(json.Serialize(row));
            Console.Out.Flush();
        }
        void QaReady(Row row) {
            if(!llm || !vad) { QaFailed("local engine failed warmup");return; }
            Result(row);
            if(earlyStart)return;
            Frame("boot");
            window.Dispatcher.BeginInvoke(new Action(QaNext));
        }
        void QaNext() {
            if(failed)return;
            if(todo.Count==0) { Application.Current.Shutdown(0);return; }
            testcase=todo.Dequeue();
            if(!Regex.IsMatch(testcase,@"^[RSXHPNTUV]\d{2}$"))throw new ArgumentException(testcase);
            if(kind=="files" || kind=="reviewfiles") {
                autoStop=false;
                LoadFile(Path.Combine(qa,"synthetic",testcase+".wav"));
                return;
            }
            autoStop=kind=="cold" || kind=="automatic" || kind=="quick" || kind=="patient";
            silenceIndex=kind=="quick"?0:kind=="patient"?2:1;
            string path=Path.Combine(qa,testcase+".pcm");
            source=File.ReadAllBytes(path);
            if(autoStop)Array.Resize(ref source,Math.Min(source.Length+4*32000,Capture.Limit));
            if(source.Length>Capture.Limit || source.Length%2!=0)throw new InvalidDataException();
            offset=endpoint=0;
            updates.Clear();
            shot=false;
            BeginCapture();
            feed=new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(kind=="fast"?2:12) };
            feed.Tick+=EmitBlocks;
            feed.Start();
        }
        void EmitBlocks(object sender,EventArgs args) {
            if(!Listening || failed) { feed.Stop();return; }
            long due=kind=="fast"?offset+32000:since.ElapsedMilliseconds*32;
            while(offset<source.Length) {
                int n=Math.Min(kind=="fast"?32000:Capture.Chunk,source.Length-offset);
                if(offset+n>due)break;
                var part=new byte[n];
                Buffer.BlockCopy(source,offset,part,0,n);
                offset+=n;Block(part);
            }
            if(offset>=source.Length) { feed.Stop();FinishCapture(); }
        }
        void QaPreview(Row row) {
            if(!Listening || String.IsNullOrEmpty(Str(row,"live")))return;
            updates.Add((int)since.ElapsedMilliseconds);
            if(testcase=="R01" && !shot && (int)row["audioMs"]>=22500) {
                shot=true;Frame("stream");
            }
        }
        void QaEndpoint(int ms) {
            endpoint=ms;
            if(Listening && autoStop) { feed.Stop(); FinishCapture(); }
        }
        string savedText, savedDraft;
        void QaReport(Row row) {
            if(Out.Text!=savedText || !canCheck || !Free)throw new InvalidDataException("review damaged draft");
            Result(row);
            if(reviewSpans.Count==0 && Get<ComboBox>("ClipSelector").Items.Count!=0)
                throw new InvalidDataException("Stale audio");
            for(int i=0;i<reviewSpans.Count;i++) {
                Get<ComboBox>("ClipSelector").SelectedIndex=i;
                var span=reviewSpans[i];
                byte[] original=File.ReadAllBytes(Path.Combine(qa,testcase+".pcm"));
                using(var audio=SelectedClip()){
                    if(audio.Length!=44+32*(span.Item2-span.Item1))throw new InvalidDataException("Incorrect clip size");
                    for(int p=44;p<audio.Length;p++)
                        if(audio.GetBuffer()[p]!=original[span.Item1*32+p-44])throw new InvalidDataException("Clip mismatch");
                }
            }
            Frame("review");
            Dismiss();
            if(reviewSpans.Count!=0 || reviewAudio.Count!=0)throw new InvalidDataException("Review audio not cleared");
            window.Dispatcher.BeginInvoke(new Action(QaNext));
        }
        void QaDone(Row row,long latency) {
            if(draft.Length==0 || Out.Text.Length==0 || !B("Copy").IsEnabled || Out.IsReadOnly ||
                    Str(row,"text").Replace("\r","")!=Out.Text.Replace("\r",""))
                throw new InvalidDataException("Missing UI result");
            row.Add("case",testcase); row.Add("uiMs",latency);
            row.Add("firstMs",first); row.Add("draftUpdates",updates.ToArray());
            row.Add("endpointMs",endpoint);
            row.Add("elapsedMs",since.ElapsedMilliseconds);
            row.Add("sentMs",offset/32);
            Result(row);
            if(testcase=="R01" || testcase=="S01" || testcase=="S16" || testcase=="S21" || testcase=="S22" || kind=="cold")Frame("result-"+testcase);
            if(kind=="again") {
                if(savedDraft==null) {
                    savedDraft=draft;
                    window.Dispatcher.BeginInvoke(new Action(delegate { RunText(draft,true); }));
                    return;
                }
                if(!canCheck || draft!=savedDraft)throw new InvalidDataException("Lost audio on re-edit");
                savedDraft=null;
            }
            if(kind=="review" || kind=="reviewfiles") {
                savedText=Out.Text;
                window.Dispatcher.BeginInvoke(new Action(Review));
                return;
            }
            if(autoStop && endpoint==0)throw new InvalidDataException("auto stop missed");
            window.Dispatcher.BeginInvoke(new Action(QaNext));
        }
    }
}
