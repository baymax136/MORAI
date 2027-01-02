// Open the installed, unmodified release assembly in a hidden STA harness.
// No window.Show(), microphone, clipboard, keystrokes, network or audio playback.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

class ReleaseTest {
    const BindingFlags Instance=BindingFlags.Instance|BindingFlags.NonPublic;
    static Type type;
    static object app;
    static Window window;
    static object Field(string name) { return type.GetField(name,Instance).GetValue(app); }
    static void Invoke(string name,params object[] args) {
        type.GetMethod(name,Instance).Invoke(app,args);
    }
    static void Check(bool ok,string name) { if(!ok) throw new InvalidDataException(name); }
    static T Control<T>(string name) { return (T)window.FindName(name); }
    static void Click(string name) {
        var b=Control<Button>(name);
        Check(b.IsEnabled,name+" disabled");
        b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
    }
    static void Ready() {
        var t=Stopwatch.StartNew();
        var frame=new DispatcherFrame();
        var pump=new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(25) };
        pump.Tick+=delegate {
            var state=Field("stage").ToString();
            if(state=="Free" || state=="Offline" || t.Elapsed.TotalSeconds>105)frame.Continue=false;
        };
        pump.Start();
        try { Dispatcher.PushFrame(frame); }
        finally { pump.Stop(); }
        Check(Field("stage").ToString()=="Free","worker not ready");
        Check((bool)Field("llm") && (bool)Field("vad"),"missing model");
    }
    static void Configure(bool exact) {
        Click("Settings");
        var terms=Control<TextBox>("Terms");
        terms.Text="<invalid>";
        Click("Confirm");
        Check(Control<TextBlock>("DialogError").Text.Length>0,"validation");
        terms.Text=exact?"紫藤,工单B":"";
        Control<ComboBox>("Policy").SelectedIndex=exact?1:0;
        Control<ComboBox>("Silence").SelectedIndex=exact?2:1;
        Control<CheckBox>("AutoStop").IsChecked=!exact;
        Control<CheckBox>("Brand").IsChecked=!exact;
        Click("Confirm");
        Check((bool)Field("brand")==!exact && (bool)Field("autoStop")==!exact,"options");
        Check((int)Field("silenceIndex")== (exact?2:1),"silence");
        Check((int)Field("policy")== (exact?1:0),"policy");
    }
    static void Run(string root,string work) {
        var home=Path.Combine(root,"morai-voice-30");
        var assembly=Assembly.LoadFrom(Path.Combine(home,"MORAI-Voice.exe"));
        Check(assembly.GetName().Version.ToString()=="3.0.0.0","version");
        type=assembly.GetType("MoraiVoice.App",true);
        Check(type.GetMethod("QaReady",Instance)==null,"expected non-QA binary");
        app=Activator.CreateInstance(type,Instance,null,new object[]{home,root},null);
        window=(Window)Field("window");
        window.ApplyTemplate();
        var view=(Grid)window.Content;
        view.Measure(new Size(1120,736));
        view.Arrange(new Rect(0,0,1120,736));
        view.UpdateLayout();
        Invoke("Connect");
        Ready();
        Configure(true);
        Click("Paste");
        Click("Confirm");
        Check(Control<TextBlock>("DialogError").Text.Length>0,"blank text accepted");
        string src="紫藤，跟说把四B做个对比。";
        Control<TextBox>("Input").Text=src;
        Click("Confirm");
        Ready();
        var output=Control<TextBox>("Output");
        Check(output.Text==src && !(bool)Field("canCheck") && !output.IsReadOnly,"literal");
        Click("Clear");
        Check(output.Text=="" && !Control<Button>("Copy").IsEnabled,"clear");
        Configure(false);
        Invoke("LoadFile",Path.Combine(work,"synthetic","S03.wav"));
        Ready();
        string result=output.Text;
        foreach(string token in new[]{"RTX 4080","说吧 4B","80","16","开发组"})
            Check(result.Contains(token),"missing "+token);
        Check(Control<Button>("Copy").IsEnabled && (bool)Field("canCheck"),"actions");
        Click("Check");
        Ready();
        Check(output.Text==result && Control<TextBox>("Notices").Text.Length>0,"review");
        Click("Dismiss");
        Click("Reedit");
        Ready();
        Check(output.Text.Contains("RTX 4080") && (bool)Field("canCheck"),"re-edit");
        var edited=output.Text;
        Click("Revert");
        Check(output.Text.Replace("\r","")==((string)Field("draft")).Replace("\r",""),"revert");
        Check(output.CanUndo,"undo unavailable");
        output.Undo();
        Check(output.Text==edited,"undo");
        Check(!window.IsVisible,"unexpected window");
        Console.WriteLine("Release 3.0: models, settings, typed input, clear, import, review, re-edit, restore, undo OK");
    }
    [STAThread]
    static int Main(string[] args) {
        var application=new Application { ShutdownMode=ShutdownMode.OnExplicitShutdown };
        try {
            if(args.Length!=2 || !Path.GetFullPath(args[1]).StartsWith(@"D:\Temp\",StringComparison.OrdinalIgnoreCase))return 2;
            Run(Path.GetFullPath(args[0]),Path.GetFullPath(args[1]));
            return 0;
        } catch(Exception e) {
            Console.Error.WriteLine(e);
            return 1;
        } finally {
            if(app!=null) { Invoke("Shutdown");Invoke("Shutdown"); }
            application.Shutdown();
        }
    }
}
