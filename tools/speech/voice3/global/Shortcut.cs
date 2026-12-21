using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Threading;

namespace MoraiVoice {
    // The configurable key set is shared with desktop/voice-shortcuts.js.
    // Ordinary key combinations remain OS-registered hotkeys. There is no
    // system-wide keyboard hook, history of typed keys or clipboard access.
    internal sealed class Shortcut {
        internal readonly string Name;
        internal readonly int Mouse,Modifiers,Key;
        internal bool Pair { get { return Name=="Ctrl+Win"; } }
        internal string Label {
            get { return Mouse==0?Name.Replace("Space","空格"):"鼠标侧键 "+Mouse; }
        }
        Shortcut(string name,int modifiers=0,int key=0,int mouse=0) {
            Name=name; Modifiers=modifiers; Key=key; Mouse=mouse;
        }
        internal static Shortcut Parse(string name) {
            if(String.IsNullOrEmpty(name) || name.Length>26)return null;
            if(name=="Ctrl+Win")return new Shortcut(name);
            if(name=="Mouse4" || name=="Mouse5")return new Shortcut(name,0,0,name=="Mouse4"?1:2);
            Match m=Regex.Match(name,@"\A(Ctrl\+)?(Alt\+)?(Shift\+)?(Space|[0-9A-Z]|F(?:[1-9]|1[0-9]|2[0-4]))\z");
            if(!m.Success)return null;
            int mod=(m.Groups[1].Success?2:0)|(m.Groups[2].Success?1:0)|(m.Groups[3].Success?4:0);
            string part=m.Groups[4].Value;
            bool function=part.Length>1 && part[0]=='F';
            if(part=="F12" || (part=="F4" && (mod&1)!=0) || (!function && (mod&3)==0))return null;
            int vk=function?111+Int32.Parse(part.Substring(1)):part=="Space"?32:(int)part[0];
            return new Shortcut(name,mod,vk);
        }
        internal bool Held(Func<int,bool> down) {
            return Key!=0 && down(Key) && ((Modifiers&2)==0 || down(17)) &&
                ((Modifiers&1)==0 || down(18)) && ((Modifiers&4)==0 || down(16));
        }
    }

    // A modifier-only chord has no ordinary WM_HOTKEY key. Give Windows
    // desktop switching and other Ctrl+Win chords time to disambiguate it.
    internal sealed class ModifierPair {
        long since=-1;
        bool active,blocked=true;
        internal int Step(bool held,bool other,long ms) {
            if(!held) {
                since=-1;
                blocked=false;
                if(!active)return 0;
                active=false;
                return -1;
            }
            if(other)blocked=true;
            if(active || blocked)return 0;
            if(since<0)since=ms;
            if(ms-since<170)return 0;
            active=true;
            return 1;
        }
    }

    // Suppress only the chosen X button, including its release. This prevents
    // browser history navigation. The hook has its own message pump and never
    // opens the microphone, touches UI Automation or waits for the recognizer.
    internal sealed class SideButton : IDisposable {
        const int MouseLL=14, Down=0x20B, Up=0x20C;
        delegate IntPtr Callback(int code,IntPtr message,IntPtr data);
        [DllImport("user32.dll",SetLastError=true)]
        static extern IntPtr SetWindowsHookExW(int type,Callback callback,IntPtr module,uint thread);
        [DllImport("user32.dll")]
        static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")]
        static extern IntPtr CallNextHookEx(IntPtr hook,int code,IntPtr message,IntPtr data);
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
        static extern IntPtr GetModuleHandle(string name);

        readonly int button;
        readonly Action<SideButton,bool> emit;
        readonly Dispatcher owner;
        readonly Callback callback;
        readonly Thread thread;
        readonly ManualResetEventSlim initialized=new ManualResetEventSlim();
        Dispatcher pump;
        IntPtr hook;
        volatile bool stopped,pressed;
        int generation;
        internal bool Pressed { get { return pressed; } }
        internal SideButton(int selected,Action<SideButton,bool> edge) {
            if(selected!=1 && selected!=2)throw new ArgumentOutOfRangeException("selected");
            button=selected; emit=edge;
            owner=Dispatcher.CurrentDispatcher;
            callback=Receive;
            thread=new Thread(Run){ IsBackground=true,Name="MORAI-SideButton" };
        }
        internal bool Start() {
            thread.Start();
            return initialized.Wait(2000) && hook!=IntPtr.Zero;
        }
        void Run() {
            try {
                pump=Dispatcher.CurrentDispatcher;
                hook=SetWindowsHookExW(MouseLL,callback,GetModuleHandle(null),0);
                initialized.Set();
                if(!stopped && hook!=IntPtr.Zero)Dispatcher.Run();
            } finally {
                if(hook!=IntPtr.Zero)UnhookWindowsHookEx(hook);
                initialized.Set();
            }
        }
        internal static int Edge(int selected,int message,int mouseData) {
            if((message!=Down && message!=Up) || (int)((uint)mouseData>>16)!=selected)return 0;
            return message==Down?1:-1;
        }
        IntPtr Receive(int code,IntPtr message,IntPtr data) {
            int kind=message.ToInt32();
            if(!stopped && code==0 && (kind==Down || kind==Up)) {
                int edge=Edge(button,kind,Marshal.ReadInt32(data,8));
                if(edge!=0) {
                    int token=Volatile.Read(ref generation);
                    bool down=edge>0;
                    // Never swallow a release for a press that predated setup.
                    if(!down && !pressed)return CallNextHookEx(IntPtr.Zero,code,message,data);
                    if(pressed!=down) {
                        pressed=down;
                        if(!owner.HasShutdownStarted)
                            owner.BeginInvoke(DispatcherPriority.Input,new Action(delegate {
                                if(!stopped && token==Volatile.Read(ref generation))emit(this,down);
                            }));
                    }
                    return new IntPtr(1);
                }
            }
            return CallNextHookEx(IntPtr.Zero,code,message,data);
        }
        internal void Reset() {
            // Lock/sleep may swallow the physical up event. Also discard
            // already queued presses so unlocking never starts a recording.
            Interlocked.Increment(ref generation);
            pressed=false;
        }
        public void Dispose() {
            if(stopped)return;
            stopped=true;
            var loop=pump;
            if(loop!=null && !loop.HasShutdownStarted)loop.BeginInvokeShutdown(DispatcherPriority.Send);
            if(thread.Join(1500))initialized.Dispose();
        }
    }

    internal sealed class DictationBinding : IDisposable {
        [DllImport("user32.dll")]
        static extern bool RegisterHotKey(IntPtr window,int id,uint mods,uint key);
        [DllImport("user32.dll")]
        static extern bool UnregisterHotKey(IntPtr window,int id);
        [DllImport("user32.dll")]
        static extern short GetAsyncKeyState(int key);
        readonly DispatcherTimer monitor=new DispatcherTimer(DispatcherPriority.Input);
        readonly IntPtr window;
        readonly Action press,release;
        readonly Stopwatch clock=Stopwatch.StartNew();
        int hotkey=1;
        bool down;
        Shortcut key;
        ModifierPair pair;
        SideButton mouse;
        internal bool Hold { get; private set; }
        internal string Label { get { return key==null?"":key.Label; } }
        internal bool Pressed { get { return down || (mouse!=null && mouse.Pressed); } }
        internal DictationBinding(IntPtr handle,Action start,Action end) {
            window=handle; press=start; release=end;
            monitor.Interval=TimeSpan.FromMilliseconds(18);
            monitor.Tick+=delegate { Poll(); };
        }
        internal string Configure(string name,bool hold) {
            if(Pressed)return "active";
            if(name==(key==null?"":key.Name)) { Hold=hold;return ""; }
            var next=Shortcut.Parse(name);
            if(name!="" && next==null)return "invalid";
            SideButton nextMouse=null;
            int nextId=3-hotkey;
            // Keep the active shortcut if registering its replacement fails.
            if(next!=null && next.Mouse!=0) {
                nextMouse=new SideButton(next.Mouse,OnButton);
                if(!nextMouse.Start()){nextMouse.Dispose();return "conflict";}
            }
            if(next!=null && next.Key!=0 &&
                !RegisterHotKey(window,nextId,(uint)next.Modifiers|0x4000,(uint)next.Key))return "conflict";
            Clear();
            key=next; Hold=hold; hotkey=nextId; mouse=nextMouse;
            if(key!=null && key.Pair) {
                pair=new ModifierPair();
                Poll();
                monitor.Start();
            }
            return "";
        }
        internal void Hotkey(int id) {
            if(key==null || key.Key==0 || id!=hotkey || down)return;
            if(!Hold){press();return;}
            if(!key.Held(IsDown))return;
            monitor.Start();
            Edge(true);
        }
        void OnButton(SideButton source,bool pushed) {
            if(source==mouse)Edge(pushed);
        }
        void Edge(bool pushed) {
            if(down==pushed)return;
            down=pushed;
            if(pushed)press();
            else if(Hold)release();
        }
        static bool IsDown(int vk) { return GetAsyncKeyState(vk)<0; }
        void Poll() {
            if(pair!=null) {
                bool held=IsDown(17) && (IsDown(91)||IsDown(92));
                bool other=held && (IsDown(16)||IsDown(18)||IsDown(37)||IsDown(39)||IsDown(68)||IsDown(115));
                int edge=pair.Step(held,other,clock.ElapsedMilliseconds);
                if(edge!=0)Edge(edge>0);
            } else if(key!=null && key.Key!=0 && down && !key.Held(IsDown)) {
                monitor.Stop();
                Edge(false);
            }
        }
        internal void Suspend() {
            down=false;
            if(mouse!=null)mouse.Reset();
            if(pair!=null)pair=new ModifierPair();
            else monitor.Stop();
        }
        void Clear() {
            monitor.Stop();
            if(key!=null && key.Key!=0)UnregisterHotKey(window,hotkey);
            if(mouse!=null)mouse.Dispose();
            key=null; mouse=null; pair=null; down=false;
        }
        public void Dispose() { Clear(); }
    }
}
