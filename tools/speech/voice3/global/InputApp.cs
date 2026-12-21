using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;

namespace MoraiVoice {
    sealed class InputApp : IDisposable {
        [DllImport("user32.dll")]
        static extern bool RegisterHotKey(IntPtr hwnd,int id,uint modifiers,uint key);
        [DllImport("user32.dll")]
        static extern bool UnregisterHotKey(IntPtr hwnd,int id);
        [DllImport("wtsapi32.dll")]
        static extern bool WTSRegisterSessionNotification(IntPtr hwnd,int flags);
        [DllImport("wtsapi32.dll")]
        static extern bool WTSUnRegisterSessionNotification(IntPtr hwnd);

        const int CancelId=13;
        readonly Application app;
        readonly ParentPipe pipe=new ParentPipe();
        readonly Overlay overlay;
        readonly DictationBinding binding;
        readonly DispatcherTimer tick=new DispatcherTimer(DispatcherPriority.Normal);
        readonly DispatcherTimer hide=new DispatcherTimer();
        string mic="default",phase="idle",finished="";
        int sequence,turn,bytes;
        bool listening,escape,changed,checking,disposed,autoStop,hasEditor=true;
        DateTime nextCheck,deadline;
        Target target;
        Capture capture;

        static string Str(Dictionary<string,object> map,string key) {
            object value;
            return map.TryGetValue(key,out value)?value as string??"":"";
        }
        static int Num(Dictionary<string,object> map,string key) {
            object value;
            return map.TryGetValue(key,out value) && value is int?(int)value:0;
        }
        static bool Yes(Dictionary<string,object> map,string key) {
            object value;
            return map.TryGetValue(key,out value) && value is bool && (bool)value;
        }
        static string DeviceKey(Capture.Device item) {
            return item.Id==UInt32.MaxValue?"default":item.Id+"|"+item.Name;
        }
        void Devices() {
            pipe.Write(new { @event="devices", devices=Capture.Devices().Select(
                item=>new { id=DeviceKey(item), name=item.Name }).ToArray() });
        }
        void SetPhase(string value) {
            phase=value;
            pipe.Write(new { @event="status", status=value });
        }
        void Configure(Dictionary<string,object> msg) {
            string next=Yes(msg,"enabled")?Str(msg,"shortcut"):"", device=Str(msg,"mic");
            string trigger=msg.ContainsKey("trigger")?Str(msg,"trigger"):"toggle";
            string error="";
            if(phase!="idle")error="active";
            else if((Yes(msg,"enabled") && next=="") || (trigger!="hold" && trigger!="toggle"))error="invalid";
            else if(next!="" && !Capture.Devices().Any(item=>DeviceKey(item)==device))error="device";
            else error=binding.Configure(next,trigger=="hold");
            if(error=="") {
                mic=device;
                autoStop=!binding.Hold && Num(msg,"silenceMs")>0;
            }
            pipe.Write(new { @event="configured", request=Num(msg,"request"), error=error, hold=binding.Hold });
        }
        void Command(Dictionary<string,object> msg) {
            if(disposed)return;
            switch(Str(msg,"op")) {
                case "configure": Configure(msg); break;
                case "devices": Devices(); break;
                case "quit": app.Shutdown(); break;
                case "engine":
                    if(turn!=0 && Num(msg,"id")==turn)Result(msg);
                    break;
            }
        }
        IntPtr Hook(IntPtr hwnd,int message,IntPtr w,IntPtr l,ref bool handled) {
            if(message==0x21) { handled=true; return new IntPtr(3); } // WM_MOUSEACTIVATE
            if(disposed)return IntPtr.Zero;
            if(message==0x312) {
                handled=true;
                int hot=w.ToInt32();
                if(hot==CancelId && escape)Cancel();
                else if(binding!=null)binding.Hotkey(hot);
            }
            if(binding!=null && ((message==0x2b1 && (w.ToInt32()==7 || w.ToInt32()==4)) ||
               (message==0x218 && w.ToInt32()==4))) {
                binding.Suspend();
                Reset(true);
                overlay.Hide();
            }
            if(message==0x219 && w.ToInt32()==7)app.Dispatcher.BeginInvoke(new Action(Devices));
            return IntPtr.Zero;
        }
        internal InputApp(Application owner) {
            app=owner;
            overlay=new Overlay(Hook,Finish,Cancel);
            binding=new DictationBinding(overlay.Handle,Trigger,Released);
            WTSRegisterSessionNotification(overlay.Handle,0);
            tick.Interval=TimeSpan.FromMilliseconds(35);
            tick.Tick+=delegate { Poll(); };
            hide.Tick+=delegate { hide.Stop(); if(phase=="idle")overlay.Hide(); };
            pipe.Listen(Command,()=>app.Shutdown());
            Devices();
        }
        string KeyName { get { return binding.Label; } }
        string Cue() {
            if(binding.Hold)return "松开 "+KeyName+" 整理成稿"+(escape?"  ·  Esc 取消":"");
            string end=autoStop?"停顿自动完成，或再按 ":"结束请再按 ";
            return end+KeyName+(escape?"  ·  Esc 取消":"");
        }
        void Toast(Target place,string label,string hint,int delay) {
            hide.Stop();
            overlay.Draft("","");
            overlay.State(label,hint,false,false);
            overlay.Show(place);
            hide.Interval=TimeSpan.FromMilliseconds(delay);
            hide.Start();
        }
        void Error(string title) {
            var place=target;
            Reset(true);
            Toast(place,title,"MORAI Voice 3.0  ·  "+KeyName+" 重试",2800);
        }
        void ReleaseCapture() {
            var device=capture;
            capture=null;
            if(device!=null)device.Dispose();
        }
        void Reset(bool abort) {
            if(abort && listening)pipe.Write(new { @event="cancel",id=turn });
            listening=false;
            turn=0;
            tick.Stop();
            hide.Stop();
            if(escape)UnregisterHotKey(overlay.Handle,CancelId);
            escape=false;
            changed=false;
            target=null;
            finished="";
            bytes=0;
            try { ReleaseCapture(); } catch(InvalidOperationException) { app.Shutdown(); }
            if(phase!="idle")SetPhase("idle");
        }
        void Cancel() {
            if(phase=="idle")return;
            Reset(true);
            overlay.Hide();
        }
        void Released() {
            // The focus check can still be pending when a key is released.
            // Invalidate that turn before it can open the microphone.
            if(phase=="checking")Cancel();
            else if(phase=="listening")Finish();
        }
        async void Trigger() {
            if(disposed)return;
            if(phase=="listening") { if(!binding.Hold)Finish(); return; }
            if(phase=="pending") { await Deliver(true); return; }
            if(phase!="idle")return;
            hide.Stop();
            target=Target.Start();
            if(target==null) { Error(Target.Missing);return; }
            int id=turn=sequence=sequence%2147483646+1;
            escape=RegisterHotKey(overlay.Handle,CancelId,0x4000,27);
            SetPhase("checking");
            string error=await target.Check(true);
            if(id!=turn || disposed)return;
            if(binding.Hold && !binding.Pressed) { Cancel();return; }
            if(error!=null || !target.Foreground()) { Error(error??Target.Moved);return; }
            try {
                capture=new Capture();
                capture.Begin(Capture.Devices().Find(d=>DeviceKey(d)==mic));
                listening=true;
                pipe.Write(new { @event="start", id=turn });
                SetPhase("listening");
                overlay.State("正在听写",Cue(),true,true);
                overlay.Draft("","");
                overlay.Audio(0,0);
                overlay.Show(target);
                nextCheck=DateTime.UtcNow.AddMilliseconds(280);
                tick.Start();
            } catch(Exception) { Error("麦克风不可用，请检查设备"); }
        }
        void Audio(byte[] block) {
            bytes+=block.Length;
            pipe.Write(new { @event="pcm", id=turn, data=Convert.ToBase64String(block) });
            double sum=0;
            for(int i=0;i<block.Length;i+=2) {
                double sample=BitConverter.ToInt16(block,i);
                sum+=sample*sample;
            }
            overlay.Audio(bytes/32,Math.Sqrt(sum*2/block.Length)/3200);
            Array.Clear(block,0,block.Length);
        }
        void FocusLost() {
            if(changed || phase=="idle" || phase=="pending")return;
            changed=true;
            overlay.Draft("","");
            if(phase=="listening")Finish();
            if(phase=="finishing")overlay.State("输入位置已变化","正在整理，完成后请重新选择输入框",false,true);
        }
        async void Poll() {
            if(phase=="pending" || phase=="finishing") {
                if(DateTime.UtcNow>deadline) {
                    if(phase=="pending")Cancel();
                    else Error("整理超时，请重试");
                    return;
                }
                if(phase=="pending")return;
            }
            if(phase!="listening" && phase!="finishing")return;
            if(!changed && !target.Foreground()) { FocusLost();return; }
            if(capture!=null) {
                try {
                    capture.Read(Audio,false);
                    if(capture.Clock.ElapsedMilliseconds>bytes/32+3500) {Error("录音设备已中断");return;}
                    if(bytes>=Capture.Limit) { Finish();return; }
                } catch(Exception) { Error("录音设备已中断");return; }
            }
            if(!changed && !checking && DateTime.UtcNow>=nextCheck) {
                checking=true;
                int id=turn;
                string error=await target.Check(false);
                checking=false;
                nextCheck=DateTime.UtcNow.AddMilliseconds(260);
                if(error!=null && turn==id && (phase=="listening" || phase=="finishing"))FocusLost();
            }
        }
        void Finish() {
            if(phase!="listening")return;
            try {
                capture.Read(Audio,true);
                ReleaseCapture();
            } catch(Exception) { Error("未能完整读取录音");return; }
            if(bytes<9600) {
                if(binding.Hold)Cancel();
                else Error("语音太短，请重试");
                return;
            }
            SetPhase("finishing");
            deadline=DateTime.UtcNow.AddSeconds(95);
            overlay.State("正在核对原声",escape?"按 Esc 可取消本次输入":"正在处理最后一句",false,true);
            pipe.Write(new { @event="finish", id=turn, bytes=bytes });
        }
        void Hold(string note) {
            SetPhase("pending");
            deadline=DateTime.UtcNow.AddSeconds(60);
            overlay.Draft("","");
            overlay.State(note,"请在 60 秒内点选输入框，再按 "+KeyName+" 写入",false,true);
            overlay.Show(null);
        }
        async Task Deliver(bool retry) {
            int id=turn;
            SetPhase("delivering");
            if(retry)target=Target.Start();
            if(target==null || (!retry && changed)) {Hold(Target.Moved);return;}
            for(int i=0;i<50 && TextDelivery.Modifiers() && id==turn;i++)await Task.Delay(25);
            if(id!=turn || disposed)return;
            string issue=await target.Check(retry);
            if(id!=turn || disposed)return;
            if(issue!=null) {Hold(issue);return;}
            var result=TextDelivery.Commit(target,finished);
            if(result==TextDelivery.Result.Moved) {Hold("未写入，请确认输入位置");return;}
            var place=target;
            Reset(false);
            if(result==TextDelivery.Result.Unknown)
                Toast(place,"请核对当前输入框","应用未确认完整写入，已停止自动重试",4000);
            else {
                overlay.Hide();
                pipe.Write(new { @event="committed" });
            }
        }
        async void Result(Dictionary<string,object> msg) {
            if(!listening)return;
            switch(Str(msg,"event")) {
                case "warming":
                    if(phase=="listening")overlay.State("正在预热",binding.Hold?"已开始录音，松开后自动整理":"已开始录音，模型就绪后自动补转",true,true);
                    break;
                case "begun":
                    hasEditor=Yes(msg,"llm");
                    if(phase=="listening")overlay.State(hasEditor?"正在听写":"仅识别",
                        !binding.Hold && !Yes(msg,"vad")?"请再按 "+KeyName+" 结束":Cue(),true,true);
                    break;
                case "draft":
                    if(!changed)overlay.Draft(Str(msg,"stable"),Str(msg,"live"));
                    break;
                case "endpoint":
                    if(phase=="listening" && autoStop && bytes/32-Num(msg,"audioMs")<=450)Finish();
                    break;
                case "writing":
                    if(!changed) {
                        overlay.State(hasEditor?"正在整理成稿":"正在完成识别","保留原意与关键细节"+(escape?"  ·  Esc 取消":""),false,true);
                        overlay.Draft("",Str(msg,"draft"));
                    }
                    break;
                case "done":
                    if(phase!="finishing")return;
                    listening=false;
                    finished=TextDelivery.SafeText(Str(msg,"text"));
                    if(finished.Length==0) { Error("未听清语音，请重试");return; }
                    await Deliver(false);
                    break;
                case "error":
                    string reason=Str(msg,"reason");
                    Error(reason=="busy"?"配对设备正在听写":reason=="occupied"?"请先关闭独立版 MORAI Voice":
                        reason=="audio"?"没有听清，请再说一次":"本地模型不可用，请检查语音设置");
                    break;
            }
        }
        public void Dispose() {
            if(disposed)return;
            disposed=true;
            Reset(false);
            WTSUnRegisterSessionNotification(overlay.Handle);
            binding.Dispose();
        }
        [STAThread]
        static int Main(string[] args) {
            try {
                if(args.Length==2 && args[0]=="--engine")return EngineHost.Run(args[1]);
                if(args.Length!=1)return 2;
                if(args[0]=="--engine")return EngineHost.Run();
                if(args[0]!="--desktop")return 2;
                bool created;
                using(var mutex=new Mutex(true,@"Local\MORAI_Voice_30_Input",out created)) {
                    if(!created)return 3;
                    var app=new Application { ShutdownMode=ShutdownMode.OnExplicitShutdown };
                    using(var input=new InputApp(app))return app.Run();
                }
            } catch(Exception) { return 1; }
        }
    }
}
