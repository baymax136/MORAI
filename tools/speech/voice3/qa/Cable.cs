// Offline QA on an explicit virtual endpoint. No microphone or speaker fallback.
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Linq;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Collections.Generic;
using Capture=MoraiVoice.Capture;
[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32 | DllImportSearchPath.ApplicationDirectory)]
class Cable {
    public static Capture.Device VirtualInput() {
        return Capture.Devices().Single(x=>x.Name.StartsWith("CABLE Output (VB-Audio", StringComparison.Ordinal));
    }
    static int Peak(byte[] block) {
        int peak=0;
        for(int i=0;i<block.Length;i+=2) peak=Math.Max(peak,Math.Abs((int)BitConverter.ToInt16(block,i)));
        return peak;
    }
    static string KnownSample(string id) {
        if(!Regex.IsMatch(id,"^S[0-9]{2}$"))throw new ArgumentException();
        string dir=Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
        if(!dir.StartsWith(@"D:\Temp\",StringComparison.OrdinalIgnoreCase))throw new Exception("QA directory only");
        string wav=Path.Combine(dir,"synthetic",id+".wav");
        string hash;
        using(var sha=SHA256.Create())using(var input=File.OpenRead(wav))
            hash=BitConverter.ToString(sha.ComputeHash(input)).Replace("-","");
        if(!File.ReadAllLines(Path.Combine(dir,"synthetic.sha256")).Contains(hash+" "+id))throw new Exception("Unknown sample");
        return wav;
    }
    public static void Play(string id, bool test, string capturePath) {
        string path=KnownSample(id);
        dynamic speech=Activator.CreateInstance(Type.GetTypeFromProgID("SAPI.SpVoice"));
        dynamic outputs=speech.GetAudioOutputs();
        dynamic selected=null;
        int found=0;
        for(int i=0;i<outputs.Count;i++) {
            dynamic item=outputs.Item(i);
            string name=(string)item.GetDescription();
            if(name.StartsWith("CABLE Input (VB-Audio", StringComparison.Ordinal)) {selected=item;found++;}
        }
        if(found!=1)throw new Exception("Virtual output unavailable");
        speech.AudioOutput=selected;
        if(speech.AudioOutput.Id!=selected.Id)throw new Exception("Wrong endpoint");
        dynamic input=Activator.CreateInstance(Type.GetTypeFromProgID("SAPI.SpFileStream"));
        input.Open(path,0,false);
        try {
            using(var cap=new Capture())using(var samples=new MemoryStream()) {
                cap.Begin(VirtualInput());
                int peak=0,checks=0;
                Action<byte[]> measure=buf=>{peak=Math.Max(peak,Peak(buf));checks++;};
                while(cap.Clock.ElapsedMilliseconds<650) { cap.Read(measure,false); Thread.Sleep(12); }
                if(checks<4 || peak>8)throw new Exception("Cable is occupied or unavailable. Refusing to play.");
                Console.WriteLine("ready {0} {1} peak {2}",id,selected.GetDescription(),peak);
                if(!test)cap.Dispose();
                var timer=Stopwatch.StartNew();
                speech.SpeakStream(input,1);
                Action<byte[]> receive=buf=>{peak=Math.Max(peak,Peak(buf));samples.Write(buf,0,buf.Length);};
                while(!speech.WaitUntilDone(15)) {
                    if(test)cap.Read(receive,false);
                    if(timer.ElapsedMilliseconds>65000)throw new Exception("Timeout");
                }
                Console.WriteLine("audio finished {0} ms {1:O}",timer.ElapsedMilliseconds,DateTime.UtcNow);
                if(test) {
                    Thread.Sleep(360);
                    cap.Read(receive,true);
                    Console.WriteLine("capture {0} bytes peak {1}",samples.Length,peak);
                    if(peak<700 || samples.Length<File.ReadAllBytes(path).Length*.94)throw new Exception("Bad capture");
                    if(capturePath!=null){
                        using(var f=new FileStream(capturePath,FileMode.CreateNew))samples.WriteTo(f);
                    }
                }
            }
        } finally {input.Close();}
    }
    [STAThread]
    static int Main(string[] args) {
        try {
            if(args.Length<1 || args.Length>2)return 2;
            Play(args[0],args.Length==2,args.Length==2 ? Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"loop-"+args[0]+".pcm") : null);
            return 0;
        } catch(Exception e) {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }
}
