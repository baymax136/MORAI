using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Threading;
using System.Web.Script.Serialization;
using System.Collections.Generic;

namespace MoraiVoice {
    // Redirected handles only. No HTTP, listener, file history or console.
    internal sealed class ParentPipe {
        static readonly UTF8Encoding UTF8 = new UTF8Encoding(false);
        readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(),UTF8) { AutoFlush=true };
        readonly StreamReader input = new StreamReader(Console.OpenStandardInput(),UTF8);
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly Dispatcher dispatcher=Dispatcher.CurrentDispatcher;
        Action lost;

        public void Listen(Action<Dictionary<string,object>> handler,Action closed,bool ui=true) {
            lost=closed;
            new Thread(delegate() {
                try {
                    var reader=new JavaScriptSerializer();
                    for(;;) {
                        string line=input.ReadLine();
                        if(line==null || line.Length>262144)return;
                        var message=reader.Deserialize<Dictionary<string,object>>(line);
                        if(message==null)return;
                        if(ui)dispatcher.Invoke(new Action(()=>handler(message)));
                        else handler(message);
                    }
                } catch(Exception) {
                    // No request content is logged.
                } finally {
                    if(!dispatcher.HasShutdownStarted)dispatcher.BeginInvoke(closed);
                }
            }) {IsBackground=true, Name="MORAI-Control"}.Start();
        }
        public void Write(object message) { WriteLine(json.Serialize(message)); }
        public void WriteLine(string line) {
            try { output.WriteLine(line); }
            catch(IOException) { if(lost!=null)lost(); }
        }
    }

    // A job-bound inference process. Closing the parent pipe, including when
    // Electron is interrupted, releases Python, ASR and the model server.
    internal static class EngineHost {
        public static int Run(string modelRoot=null) {
            var pipe=new ParentPipe();
            bool created;
            using(var mutex=new Mutex(true,@"Local\MORAI_Voice_30_SharedEngine",out created)) {
                if(!created || Standalone()) {
                    pipe.Write(new { @event="fatal", reason="occupied" });
                    return 2;
                }
                var dispatcher=Dispatcher.CurrentDispatcher;
                Action close=delegate { dispatcher.BeginInvokeShutdown(DispatcherPriority.Send); };
                var folder=new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
                using(var engine=new Engine(dispatcher)) {
                    engine.Lost+=close;
                    engine.Received+=pipe.WriteLine;
                    // The Windows installer includes code only. Always take models from the
                // separately installed, owner-configured runtime.
                var root=modelRoot==null ? folder.Parent : new DirectoryInfo(modelRoot);
                if(!root.Exists || !File.Exists(Path.Combine(root.FullName,@"morai-voice-30\version.json")))return 2;
                engine.Start(folder.FullName,root.FullName);
                    pipe.Listen(delegate(Dictionary<string,object> request) {
                        object value;
                        if(!request.TryGetValue("op",out value)) {close();return;}
                        switch(value as string) {
                            case "begin": case "pcm": case "finish": case "abort":
                                engine.Post(request,15000);
                                break;
                            default: close(); break;
                        }
                    },close,false);
                    Dispatcher.Run();
                }
                mutex.ReleaseMutex();
            }
            return 0;
        }
        static bool Standalone() {
            Mutex app;
            if(!Mutex.TryOpenExisting(@"Local\MORAI_Voice_30_Desktop",out app))return false;
            app.Dispose();
            return true;
        }
    }
}
