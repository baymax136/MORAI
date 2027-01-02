using System;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Shapes;

namespace MoraiVoice {
    sealed class Overlay {
        [DllImport("user32.dll",EntryPoint="GetWindowLongW")]
        static extern int GetStyle(IntPtr h,int i);
        [DllImport("user32.dll",EntryPoint="SetWindowLongW")]
        static extern int SetStyle(IntPtr h,int i,int value);
        [DllImport("user32.dll")]
        static extern bool SetWindowPos(IntPtr h,IntPtr other,int x,int y,int cx,int cy,uint flags);
        [DllImport("user32.dll")]
        static extern IntPtr MonitorFromRect(ref Target.Rect rect,uint fallback);
        [StructLayout(LayoutKind.Sequential)]
        struct Monitor { public int size; public Target.Rect bounds,work; public int flags; }
        [DllImport("user32.dll",CharSet=CharSet.Unicode)]
        static extern bool GetMonitorInfo(IntPtr display,ref Monitor info);
        [DllImport("user32.dll")]
        static extern uint GetDpiForWindow(IntPtr hwnd);

        internal readonly Window Window;
        internal readonly IntPtr Handle;
        readonly TextBlock title,clock,hint;
        readonly Run stable,live;
        readonly Border stop,cancel;
        readonly ScrollViewer view;
        readonly Rectangle[] meter=new Rectangle[5];
        readonly double[] shape={.36,.8,1,.65,.43};
        Target.Rect anchor;
        bool anchored;

        T Part<T>(string id) where T:class { return (T)Window.FindName(id); }
        static SolidColorBrush Ink(string value) {
            var ink=new SolidColorBrush((Color)ColorConverter.ConvertFromString(value));
            ink.Freeze();
            return ink;
        }
        internal Overlay(HwndSourceHook hook,Action finish,Action dismiss) {
            using(var resource=Assembly.GetExecutingAssembly().GetManifestResourceStream("Overlay.xaml"))
                Window=(Window)XamlReader.Load(resource);
            title=Part<TextBlock>("TitleLabel");
            clock=Part<TextBlock>("Duration");
            hint=Part<TextBlock>("Hint");
            view=Part<ScrollViewer>("View");
            stop=Part<Border>("Stop");
            cancel=Part<Border>("Cancel");
            stop.MouseLeftButtonUp+=delegate { finish(); };
            cancel.MouseLeftButtonUp+=delegate { dismiss(); };
            var panel=Part<StackPanel>("Meter");
            for(int i=0;i<meter.Length;i++) {
                meter[i]=new Rectangle { Width=2,Height=4+9*shape[i],Margin=new Thickness(1,0,1,0),
                    RadiusX=1,RadiusY=1,VerticalAlignment=VerticalAlignment.Center,Fill=Ink("#8FB9FF") };
                panel.Children.Add(meter[i]);
            }
            var line=new TextDecoration {
                Location=TextDecorationLocation.Underline, PenOffset=2.2,
                PenOffsetUnit=TextDecorationUnit.Pixel,PenThicknessUnit=TextDecorationUnit.Pixel,
                Pen=new Pen(Ink("#8EAEE7"),1.15) {DashStyle=new DashStyle(new double[]{2,2},0)}
            };
            var block=Part<TextBlock>("Draft");
            block.Inlines.Add(stable=new Run());
            block.Inlines.Add(live=new Run {
                Foreground=Ink("#CCE1FF"),TextDecorations=new TextDecorationCollection{line}
            });
            Handle=new WindowInteropHelper(Window).EnsureHandle();
            SetStyle(Handle,-20,GetStyle(Handle,-20)|0x08000080); // NOACTIVATE | TOOLWINDOW
            HwndSource.FromHwnd(Handle).AddHook(hook);
            Window.SizeChanged+=delegate { if(Window.IsVisible)Place(); };
        }
        void Place() {
            var rect=anchor;
            var monitor=new Monitor {size=Marshal.SizeOf(typeof(Monitor))};
            if(!GetMonitorInfo(MonitorFromRect(ref rect,2),ref monitor))return;
            var work=monitor.work;
            double scale=GetDpiForWindow(Handle)/96.0;
            int w=(int)(Window.Width*scale), h=(int)(Math.Max(88,Window.ActualHeight)*scale);
            int margin=(int)(9*scale);
            int x=anchored ? rect.left-margin : (work.left+work.right-w)/2;
            int y=anchored ? rect.bottom+margin/2 : work.bottom-h-2*margin;
            if(anchored && y+h>=work.bottom-margin)y=rect.top-h-margin/2;
            x=Math.Max(work.left,Math.Min(work.right-w,x));
            y=Math.Max(work.top,Math.Min(work.bottom-h,y));
            SetWindowPos(Handle,new IntPtr(-1),x,y,0,0,0x11);
        }
        internal void Show(Target target) {
            anchor=target!=null?target.Position():new Target.Rect();
            anchored=anchor.Valid;
            Place();
            if(!Window.IsVisible)Window.Show();
            Window.UpdateLayout();
            Place();
        }
        internal void State(string label,string caption,bool recording,bool canCancel) {
            title.Text=label;
            hint.Text=caption;
            stop.Visibility=recording?Visibility.Visible:Visibility.Collapsed;
            cancel.Visibility=canCancel?Visibility.Visible:Visibility.Collapsed;
            clock.Visibility=recording?Visibility.Visible:Visibility.Collapsed;
            if(!recording)for(int i=0;i<meter.Length;i++)meter[i].Height=4+9*shape[i];
        }
        internal void Audio(int ms,double peak) {
            string elapsed=String.Format("{0:00}:{1:00}",ms/60000,ms/1000%60);
            if(clock.Text!=elapsed)clock.Text=elapsed;
            for(int i=0;i<meter.Length;i++) {
                double level=Math.Min(1,peak*(1.95+Math.Sin(i*7.3+ms*.02)));
                meter[i].Height=4+16*shape[i]*level;
            }
        }
        internal void Draft(string front,string tail) {
            stable.Text=front+(front!="" && tail!=""?"\n":"");
            live.Text=tail;
            view.Visibility=front!="" || tail!=""?Visibility.Visible:Visibility.Collapsed;
            view.ScrollToEnd();
        }
        internal void Hide() {
            Window.Hide();
            Draft("","");
        }
    }
}
