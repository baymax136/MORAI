using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Threading;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32 | DllImportSearchPath.ApplicationDirectory)]

namespace MoraiVoice {
    // The Python worker and its ASR and LLM children share one lifetime.
    // Closing the last job handle also works if this UI is force-closed.
    sealed class ProcessGroup : IDisposable {
        [StructLayout(LayoutKind.Sequential)]
        struct Limits {
            public long PerProcess, PerJob;
            public uint Flags;
            public UIntPtr MinWS, MaxWS;
            public uint Active;
            public UIntPtr Affinity;
            public uint Priority, Scheduling;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct Extended {
            public Limits Basic;
            public ulong ReadCount, WriteCount, OtherCount, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMem, JobMem, PeakProcess, PeakJob;
        }
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
        static extern IntPtr CreateJobObject(IntPtr attrs, string name);
        [DllImport("kernel32.dll")]
        static extern bool SetInformationJobObject(IntPtr job,int info,ref Extended limits,uint len);
        [DllImport("kernel32.dll")]
        static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
        [DllImport("kernel32.dll")]
        static extern bool CloseHandle(IntPtr handle);
        IntPtr job;
        public ProcessGroup() {
            job=CreateJobObject(IntPtr.Zero,null);
            var info=new Extended();
            info.Basic.Flags=0x2000;
            if(job==IntPtr.Zero || !SetInformationJobObject(job,9,ref info,(uint)Marshal.SizeOf(typeof(Extended)))) {
                Dispose();
                throw new InvalidOperationException("无法创建本地进程组。");
            }
        }
        public void Add(Process process) {
            if(!AssignProcessToJobObject(job,process.Handle))
                throw new InvalidOperationException("无法托管本地推理进程。");
        }
        public void Dispose() {
            if(job!=IntPtr.Zero) CloseHandle(job);
            job=IntPtr.Zero;
        }
    }

    sealed class Engine : IDisposable {
        readonly BlockingCollection<string> queue = new BlockingCollection<string>(128);
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly ProcessGroup group = new ProcessGroup();
        readonly Process process = new Process();
        readonly Dispatcher dispatcher;
        volatile bool closing;
        public event Action<string> Received;
        public event Action Lost;

        public Engine(Dispatcher dispatcher) { this.dispatcher=dispatcher; }

        void OnLost() {
            if(!closing && !dispatcher.HasShutdownStarted) {
                dispatcher.BeginInvoke(new Action(delegate { if(!closing && Lost!=null) Lost(); }));
            }
        }

        public void Start(string folder, string root) {
            string python=Path.Combine(root,@"open-speech\runtime\python\python.exe");
            var utf8=new UTF8Encoding(false);
            process.StartInfo=new ProcessStartInfo {
                FileName=python, WorkingDirectory=folder,
                Arguments="-B -X utf8 -u \"voice.py\" --worker --root \""+root+"\"",
                RedirectStandardInput=true, RedirectStandardOutput=true, StandardOutputEncoding=utf8,
                RedirectStandardError=true, StandardErrorEncoding=utf8,
                UseShellExecute=false, CreateNoWindow=true
            };
            var env=process.StartInfo.EnvironmentVariables;
            env["MORAI_VOICE3_ASR"]=Path.Combine(root,@"morai-voice-30\asr");
            env["PYTHONIOENCODING"]="utf-8";
            env["PYTHONDONTWRITEBYTECODE"]="1";
            env["HF_HUB_OFFLINE"]="1";
            env["OPENBLAS_NUM_THREADS"]="1";
            if(Directory.Exists(@"D:\Temp")) env["TMP"]=env["TEMP"]=@"D:\Temp";
            process.OutputDataReceived+=delegate(object sender, DataReceivedEventArgs args) {
                string line=args.Data;
                if(closing || dispatcher.HasShutdownStarted) return;
                if(line==null) { OnLost(); return; }
                dispatcher.BeginInvoke(new Action(delegate {
                    if(!closing && Received!=null) Received(line);
                }));
            };
            // Drain diagnostics, never persist utterances or pipe payloads.
            process.ErrorDataReceived+=delegate {};
            if(!process.Start()) throw new InvalidOperationException();
            try {
                group.Add(process);
                var output=process.StandardInput.BaseStream;
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                new Thread(delegate() {
                    try {
                        foreach(string item in queue.GetConsumingEnumerable()) {
                            if(closing) break;
                            byte[] bytes=utf8.GetBytes(item+"\n");
                            output.Write(bytes,0,bytes.Length);
                            output.Flush();
                        }
                    } catch(Exception) { OnLost(); }
                }) { Name="MORAI-Pipe", IsBackground=true }.Start();
            } catch {
                try { process.Kill(); } catch(InvalidOperationException) {}
                throw;
            }
        }

        // The standalone recorder must never wait on its UI thread. The shared
        // engine's private pipe reader can instead apply bounded backpressure
        // while a phone replays many seconds of uncommitted audio at once.
        public void Post(object o, int waitMs=0) {
            if(closing || !queue.TryAdd(json.Serialize(o),waitMs))
                throw new InvalidOperationException("本地识别进程无响应，请重新连接。");
        }

        public void Dispose() {
            if(closing) return;
            closing=true;
            queue.CompleteAdding();
            group.Dispose();
            process.Dispose();
        }
    }
}
