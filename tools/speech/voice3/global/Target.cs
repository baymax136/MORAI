using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace MoraiVoice {
    // No hooks into application input, screen capture or reading control values.
    // Hold an identity for the one control that owned focus when the user spoke.
    internal sealed class Target {
        [StructLayout(LayoutKind.Sequential)]
        internal struct Rect {
            internal int left,top,right,bottom;
            internal bool Valid { get { return bottom>top && bottom-top<4000 && right>=left; } }
        }
        [StructLayout(LayoutKind.Sequential)]
        struct ThreadInfo {
            public int size,flags;
            public IntPtr active,focus,capture,menu,move,caret;
            public Rect area;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct Point { public int x,y; }
        [DllImport("user32.dll")]
        static extern bool GetGUIThreadInfo(uint thread,ref ThreadInfo data);
        [DllImport("user32.dll")]
        static extern bool ClientToScreen(IntPtr window,ref Point point);
        [DllImport("user32.dll")]
        static extern bool GetWindowRect(IntPtr window,out Rect position);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)]
        static extern int GetClassName(IntPtr window,StringBuilder name,int capacity);
        [DllImport("user32.dll",EntryPoint="GetWindowLongW")]
        static extern int Style(IntPtr window,int index);
        [DllImport("user32.dll")]
        static extern bool IsWindowEnabled(IntPtr window);
        [DllImport("user32.dll")]
        static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")]
        internal static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]
        internal static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
        [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW")]
        static extern IntPtr Message(IntPtr h,int msg,IntPtr w,IntPtr l,int flags,int ms,out IntPtr result);
        [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW",CharSet=CharSet.Unicode)]
        static extern IntPtr Replace(IntPtr h,int msg,IntPtr undo,string text,int flags,int ms,out IntPtr result);

        [DllImport("kernel32.dll")]
        static extern IntPtr OpenProcess(uint access,bool inherit,uint id);
        [DllImport("advapi32.dll")]
        static extern bool OpenProcessToken(IntPtr handle,uint access,out IntPtr token);
        [DllImport("advapi32.dll")]
        static extern bool GetTokenInformation(IntPtr token,int kind,out int elevated,int size,out int length);
        [DllImport("kernel32.dll")]
        static extern bool CloseHandle(IntPtr handle);
        static bool Normal(uint pid) {
            IntPtr process=OpenProcess(0x1000,false,pid), token=IntPtr.Zero;
            if(process==IntPtr.Zero)return false;
            try {
                int raised,length;
                return OpenProcessToken(process,8,out token) &&
                    GetTokenInformation(token,20,out raised,4,out length) && raised==0;
            } finally {
                if(token!=IntPtr.Zero)CloseHandle(token);
                CloseHandle(process);
            }
        }

        internal readonly IntPtr Window,Focus;
        internal readonly uint ProcessId;
        internal readonly string Class;
        internal readonly bool Native;
        internal Rect Anchor;
        internal bool Multi;
        string identity;
        long selection;
        TextPatternRange range;
        internal const string Missing="请先点击可编辑的输入框";
        internal const string Private="密码框不能使用语音输入";
        internal const string Moved="输入位置已变化";
        internal const string ReadOnly="这里是只读内容";
        internal const string Timeout="无法确认输入框，请重试";
        static readonly string[] Terminals={"ConsoleWindowClass","CASCADIA_HOSTING_WINDOW_CLASS","VirtualConsoleClass","mintty","PuTTY"};

        static string WindowClass(IntPtr window) {
            var buffer=new StringBuilder(256);
            GetClassName(window,buffer,buffer.Capacity);
            return buffer.ToString();
        }
        static bool Find(out ThreadInfo info) {
            info=new ThreadInfo { size=Marshal.SizeOf(typeof(ThreadInfo)) };
            return GetGUIThreadInfo(0,ref info) && info.active!=IntPtr.Zero &&
                info.active==GetForegroundWindow() && info.focus!=IntPtr.Zero &&
                (info.flags&30)==0 && IsWindowEnabled(info.focus) && IsWindowVisible(info.focus);
        }
        Target(ThreadInfo info) {
            Window=info.active;
            Focus=info.focus;
            uint pid;
            GetWindowThreadProcessId(Window,out pid);
            ProcessId=pid;
            Class=WindowClass(Focus);
            Native=String.Equals(Class,"Edit",StringComparison.OrdinalIgnoreCase) ||
                Class.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase) ||
                Class.StartsWith("WindowsForms10.EDIT.",StringComparison.OrdinalIgnoreCase) ||
                Class.StartsWith("WindowsForms10.RichEdit",StringComparison.OrdinalIgnoreCase);
            if(info.caret!=IntPtr.Zero && info.area.Valid) {
                var point=new Point {x=info.area.left,y=info.area.top};
                if(ClientToScreen(info.caret,ref point))
                    Anchor=new Rect {left=point.x,right=point.x+1,top=point.y,bottom=point.y+info.area.bottom-info.area.top};
            }
        }
        internal static Target Start() {
            ThreadInfo info;
            if(!Find(out info))return null;
            var result=new Target(info);
            if(result.ProcessId==0 || result.ProcessId==Process.GetCurrentProcess().Id ||
               Array.IndexOf(Terminals,WindowClass(info.active))>=0)return null;
            return result;
        }
        internal bool Foreground() {
            ThreadInfo info;
            uint pid;
            return Find(out info) && info.active==Window && info.focus==Focus &&
                GetWindowThreadProcessId(Window,out pid)!=0 && ProcessId==pid;
        }
        internal Rect Position() {
            if(Anchor.Valid)return Anchor;
            Rect r;
            if(!GetWindowRect(Focus,out r) || !r.Valid || r.bottom-r.top>220) {
                if(GetWindowRect(Window,out r)) {
                    int x=r.left+(r.right-r.left)/2-216;
                    r.left=x;r.top=r.bottom-156;r.right=x+1;r.bottom=r.top+1;
                }
            }
            return r;
        }
        string Standard(bool first) {
            int style=Style(Focus,-16);
            IntPtr password,index;
            if((style&0x20)!=0)return Private;
            if((style&0x800)!=0)return ReadOnly;
            if(Message(Focus,0xD2,IntPtr.Zero,IntPtr.Zero,35,180,out password)==IntPtr.Zero)return Timeout;
            if(password!=IntPtr.Zero)return Private;
            if(Message(Focus,0xB0,IntPtr.Zero,IntPtr.Zero,35,180,out index)==IntPtr.Zero)return Timeout;
            if(unchecked((uint)index.ToInt64())==UInt32.MaxValue)return Timeout;
            if(!first && index.ToInt64()!=selection)return Moved;
            if(first) {
                selection=index.ToInt64();
                Multi=(style&4)!=0;
            }
            return null;
        }
        static bool Protected(AutomationElement element) {
            // AutomationElement.Current would return false for *unsupported* properties.
            object flag=element.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty,true);
            return !(flag is bool) || (bool)flag;
        }
        string Accessible(bool first) {
            var element=AutomationElement.FocusedElement;
            if(element==null)return Missing;
            if(Protected(element))return Private;
            var state=element.Current;
            if(!state.IsEnabled || state.IsOffscreen || !state.HasKeyboardFocus)return Missing;
            string key=state.ProcessId+"."+String.Join(".",element.GetRuntimeId());
            if(!first && key!=identity)return Moved;
            bool edit=state.ControlType==ControlType.Edit;
            bool document=state.ControlType==ControlType.Document;
            object raw;
            bool value=element.TryGetCurrentPattern(ValuePattern.Pattern,out raw);
            if(value && ((ValuePattern)raw).Current.IsReadOnly)return ReadOnly;
            bool editableText=false;
            TextPatternRange active=null;
            if(element.TryGetCurrentPattern(TextPattern.Pattern,out raw)) {
                var pattern=(TextPattern)raw;
                var positions=pattern.GetSelection();
                if(positions.Length>1)return Missing;
                if(positions.Length==1) {
                    active=positions[0];
                    object flag=active.GetAttributeValue(TextPattern.IsReadOnlyAttribute);
                    if(flag is bool && (bool)flag)return ReadOnly;
                    editableText=flag is bool && !(bool)flag;
                }
            }
            bool rich=state.ControlType==ControlType.Group && editableText;
            if(!edit && !document && !rich)return Missing;
            if(!value && !editableText)return ReadOnly;
            if(!edit && active==null)return Missing;
            if(!first) {
                if(range!=null && (active==null || !range.Compare(active)))return Moved;
                return null;
            }
            identity=key;
            range=active;
            Multi=document || rich || state.FrameworkId=="WPF" || state.BoundingRectangle.Height>=40;
            if(!Anchor.Valid && active!=null) {
                try {
                    var bounds=active.GetBoundingRectangles();
                    if(bounds.Length>0)Anchor=Box(bounds[bounds.Length-1]);
                } catch(InvalidOperationException) {}
            }
            if(!Anchor.Valid && state.BoundingRectangle.Height<=210)Anchor=Box(state.BoundingRectangle);
            return null;
        }
        static Rect Box(System.Windows.Rect rect) {
            if(rect.IsEmpty)return new Rect();
            return new Rect { left=(int)rect.Left,top=(int)rect.Top,right=(int)rect.Right,bottom=(int)rect.Bottom };
        }
        // UI Automation is always queried from an MTA worker, never the overlay thread.
        string CheckCore(bool first) {
            try {
                if(!Foreground())return Moved;
                if(first && !Normal(ProcessId))return "此窗口权限较高，无法写入";
                string issue=Native?Standard(first):Accessible(first);
                if(first && !Native && (issue==Missing || issue==Private || issue==ReadOnly)) {
                    // Chromium may expose just its tab for one frame while
                    // Windows accessibility is being initialized.
                    Thread.Sleep(90);
                    if(!Foreground())return Moved;
                    issue=Accessible(first);
                }
                return Foreground()?issue:Moved;
            } catch(Exception) { return Timeout; }
        }
        static readonly SemaphoreSlim gate=new SemaphoreSlim(1,1);
        internal async Task<string> Check(bool first) {
            if(!await gate.WaitAsync(650))return Timeout;
            var task=Task.Run(()=>{ try { return CheckCore(first); } finally { gate.Release(); } });
            if(await Task.WhenAny(task,Task.Delay(first?1800:850))!=task)return Timeout;
            return await task;
        }
        internal bool ReplaceSelection(string content) {
            if(!Native || !Foreground() || Standard(false)!=null || !Foreground())return false;
            IntPtr result;
            // EM_REPLACESEL is scoped to this exact HWND and records a single undo unit.
            return Replace(Focus,0xC2,(IntPtr)1,content,35,450,out result)!=IntPtr.Zero;
        }
    }
}
