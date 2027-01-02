// Compile only in QA together with global/InputApp.cs and global/Shortcut.cs.
// No recording, foreground control, clipboard or injection into other windows.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace MoraiVoice {
    sealed class ParentPipe {
        internal static readonly List<object> Log=new List<object>();
        internal static Action<Row> Send;
        public void Listen(Action<Row> command,Action lost) { Send=command; }
        public void Write(object value) { Log.Add(value); }
        public static object Get(object o,string key) { return o.GetType().GetProperty(key).GetValue(o,null); }
        public static int Count(string kind) { return Log.Count(o=>(string)Get(o,"event")==kind); }
    }
    static class EngineHost { public static int Run(string root=null) { throw new NotSupportedException(); } }
    sealed class Target {
        public const string Missing="missing",Moved="moved";
        public static bool Focus=true;
        public static Task<string> Wait;
        public static Target Start() { return new Target(); }
        public bool Foreground() { return Focus; }
        public Task<string> Check(bool begin) { return Wait??Task.FromResult<string>(null); }
    }
    sealed class Overlay {
        // Invalid HWND prevents registering a real Esc hotkey during headless tests.
        public readonly IntPtr Handle=new IntPtr(0x7fffffff);
        public static string Hint="",Preview="";
        public Overlay(HwndSourceHook callback,Action finish,Action dismiss) {}
        public void State(string title,string cue,bool on,bool cancel) { Hint=cue; }
        public void Show(Target place) {}
        public void Audio(int ms,double level) {}
        public void Draft(string stable,string live) { Preview=stable+live; }
        public void Hide() {}
    }
    static class TextDelivery {
        public enum Result { Sent,Moved,Unknown }
        public static string Last;
        public static int Writes;
        public static string SafeText(string text) { return text.Trim(); }
        public static bool Modifiers() { return false; }
        public static Result Commit(Target target,string value) { Last=value;Writes++;return Result.Sent; }
    }
    sealed class Capture : IDisposable {
        public const int Limit=300*32000;
        public sealed class Device { public uint Id=UInt32.MaxValue;public string Name="QA"; }
        public static List<Device> Devices() { return new List<Device>{new Device()}; }
        public static int Opened,Active,Remaining;
        public readonly Stopwatch Clock=new Stopwatch();
        public void Begin(Device device) { Opened++;Active++; }
        public void Read(Action<byte[]> write,bool stop) {
            while(Remaining>0 && (stop || Remaining>=3200)) {
                int n=Math.Min(Remaining,3200);write(new byte[n]);Remaining-=n;
            }
        }
        public void Dispose() { Active--; }
    }

    static class PushToTalk {
        static int checks;
        static void Check(bool pass,string note) {
            if(!pass)throw new Exception(note);
            checks++;
        }
        const BindingFlags Private=BindingFlags.Instance|BindingFlags.NonPublic;
        static object Field(object o,string name) { return o.GetType().GetField(name,Private).GetValue(o); }
        static object Call(object o,string name,params object[] args) {
            return o.GetType().GetMethod(name,Private).Invoke(o,args);
        }
        static void Configure(bool hold) {
            ParentPipe.Send(new Row{{"op","configure"},{"enabled",true},{"mic","default"},
                {"shortcut","Ctrl+Win"},{"trigger",hold?"hold":"toggle"},{"silenceMs",2300}});
            var reply=ParentPipe.Log.Last();
            Check((string)ParentPipe.Get(reply,"error")=="" && (bool)ParentPipe.Get(reply,"hold")==hold,"configure");
        }
        static void Result(int id,string kind,string text="") {
            ParentPipe.Send(new Row{{"op","engine"},{"id",id},{"event",kind},{"live",text},{"text",text},
                {"llm",true},{"vad",true},{"audioMs",1000}});
        }
        static void Keys() {
            foreach(string name in new[]{"Ctrl+Alt+Space","Ctrl+Shift+F8","Ctrl+Alt+Shift+F24","Ctrl+F",
                    "Alt+2","F8","Mouse4","Mouse5","Ctrl+Win"})Check(Shortcut.Parse(name)!=null,name);
            foreach(string name in new[]{"Ctrl+Win+A","Alt+F4","F12","Ctrl+F12","Shift+Space","Space","A",
                    "Ctrl+Ctrl+K","Mouse3","Mouse6","Ctrl+1\n","F25","Ctrl+",null})Check(Shortcut.Parse(name)==null,name);
            var k=Shortcut.Parse("Ctrl+Shift+K");
            foreach(int omitted in new[]{17,16,75}) Check(!k.Held(v=>v!=omitted),"release any member");
            Check(k.Held(v=>v==17 || v==16 || v==75),"all members");
            var pair=new ModifierPair();
            Check(pair.Step(true,false,0)==0 && pair.Step(true,false,300)==0,"ignore inherited chord");
            pair.Step(false,false,310);
            Check(pair.Step(true,false,400)==0 && pair.Step(true,false,540)==0,"modifier debounce");
            Check(pair.Step(true,false,590)==1 && pair.Step(true,false,790)==0,"long press once");
            Check(pair.Step(false,false,800)==-1 && pair.Step(false,false,820)==0,"release once");
            Check(pair.Step(true,false,900)==0 && pair.Step(true,true,970)==0 &&
                pair.Step(true,false,1400)==0 && pair.Step(false,false,1420)==0,"desktop shortcut");
            for(int side=1;side<=2;side++) {
                Check(SideButton.Edge(side,0x20b,side<<16)==1 && SideButton.Edge(side,0x20c,side<<16)==-1,"xbutton");
                Check(SideButton.Edge(side,0x20b,(3-side)<<16)==0 && SideButton.Edge(side,0x200,side<<16)==0,"unrelated events");
            }
        }
        static void NativeRegistration() {
            using(var b=new DictationBinding(IntPtr.Zero,delegate{},delegate{})) {
                Check(b.Configure("Ctrl+Shift+F23",true)=="","Windows RegisterHotKey");
                Check(b.Configure("Alt+F4",true)=="invalid" && b.Label=="Ctrl+Shift+F23","keep previous");
                Check(b.Configure("Mouse4",true)=="","Windows XBUTTON1 hook");
                Check(b.Configure("Mouse5",true)=="","Windows XBUTTON2 hook");
                Check(b.Configure("",false)=="" && b.Label=="","disable");
            }
        }
        static void Turns(InputApp input) {
            var binding=(DictationBinding)Field(input,"binding");
            Action<bool> edge=down=>Call(binding,"Edge",down);
            Func<int> id=()=>(int)Field(input,"turn");
            Func<string> phase=()=>(string)Field(input,"phase");
            Configure(true);
            var pending=new TaskCompletionSource<string>();
            Target.Wait=pending.Task;
            edge(true);
            Check(phase()=="checking","focus verification");
            edge(false);pending.SetResult(null);Target.Wait=null;
            Check(phase()=="idle" && Capture.Opened==0,"release during verification");
            edge(true);edge(true);
            int first=id();
            Check(phase()=="listening" && Capture.Active==1 && ParentPipe.Count("start")==1,"no repeat");
            Check(binding.Configure("Mouse5",true)=="active","no rebind mid-utterance");
            Capture.Remaining=32000+114;
            Call(input,"Poll");
            Result(first,"begun");
            Result(first,"draft","第一句");
            Check(Overlay.Preview=="第一句" && Overlay.Hint.Contains("松开"),"live overlay");
            Result(first,"endpoint");
            Check(phase()=="listening" && ParentPipe.Count("finish")==0,"ignore silence");
            edge(false);edge(false);
            Check(phase()=="finishing" && Capture.Active==0 && ParentPipe.Count("finish")==1,"finish once");
            Check((int)ParentPipe.Get(ParentPipe.Log.Last(),"bytes")==32114 && Capture.Remaining==0,"read tail");
            Result(first,"done","成稿");
            Result(first,"done","重复");
            Check(phase()=="idle" && TextDelivery.Last=="成稿" && TextDelivery.Writes==1,"commit once");
            edge(true);Capture.Remaining=1000;edge(false);
            Check(phase()=="idle" && ParentPipe.Count("cancel")==1 && Capture.Active==0,"short tap");
            edge(true);
            int cancelled=id();
            Call(input,"Cancel");edge(false);
            Result(cancelled,"done","延迟结果");
            Check(phase()=="idle" && Capture.Active==0 && TextDelivery.Writes==1,"cancel before release");
            edge(true);Capture.Remaining=16000;edge(false);
            int abandoned=id();Call(input,"Cancel");
            edge(true);
            Result(abandoned,"done","串入下一段");
            Check(phase()=="listening" && TextDelivery.Writes==1,"cancel during editing");
            Target.Focus=false;Capture.Remaining=32000;
            Call(input,"Poll");edge(false);Result(id(),"done","待写入");
            Check(phase()=="pending" && TextDelivery.Writes==1,"changed focus never auto-inserts");
            Target.Focus=true;edge(true);edge(false);
            Check(phase()=="idle" && TextDelivery.Writes==2 && TextDelivery.Last=="待写入","confirmed retry");
            edge(true);
            Call(input,"Hook",IntPtr.Zero,0x2b1,new IntPtr(7),IntPtr.Zero,false);
            Check(phase()=="idle" && !binding.Pressed && Capture.Active==0,"session lock");
            Configure(false);
            edge(true);Capture.Remaining=32000;edge(false);
            Check(phase()=="listening","toggle release ignored");
            Call(input,"Poll");Result(id(),"endpoint");
            Check(phase()=="finishing","toggle silence stop");
            Result(id(),"done","点按成稿");
            Check(TextDelivery.Last=="点按成稿" && TextDelivery.Writes==3 && Capture.Active==0,"toggle commit");
        }
        [STAThread]
        static int Main(string[] args) {
            try {
                var app=new Application{ShutdownMode=ShutdownMode.OnExplicitShutdown};
                Keys();
                if(args.Contains("--register"))NativeRegistration();
                using(var input=new InputApp(app))Turns(input);
                Console.WriteLine("PASS "+checks+" checks");
                return 0;
            } catch(Exception e) { Console.Error.WriteLine(e);return 1; }
        }
    }
}
