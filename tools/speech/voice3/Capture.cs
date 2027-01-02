using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Threading;

namespace MoraiVoice {
    // PCM16 mono at the recognizer's native sampling rate. A queued header
    // stays allocated and untouched until the driver sets WHDR_DONE.
    public sealed class Capture : IDisposable {
        public const int Rate = 16000, Chunk = 3200, Limit = 300 * Rate * 2;
        const int Count = 24, Done = 1;
        [StructLayout(LayoutKind.Sequential, Pack=2)]
        struct Format {
            public ushort Tag, Channels;
            public uint SamplesPerSec, Avg;
            public ushort Align, Bits, Extra;
        }
        [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
        struct Caps {
            public ushort Vendor, Product;
            public uint Driver;
            [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string Name;
            public uint Formats;
            public ushort Channels, Reserved;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct Header {
            public IntPtr Data;
            public uint Size, Used;
            public UIntPtr User;
            public int Flags;
            public uint Loops;
            public IntPtr Next, Reserved;
        }
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInGetNumDevs();
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInGetDevCapsW(UIntPtr id,out Caps caps,uint cb);
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInOpen(out IntPtr h,uint id,ref Format format,IntPtr cb,IntPtr user,uint flags);
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInPrepareHeader(IntPtr h, IntPtr buffer, uint cb);
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInUnprepareHeader(IntPtr h, IntPtr buffer, uint cb);
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInAddBuffer(IntPtr h, IntPtr buffer, uint cb);
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInStart(IntPtr h);
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInReset(IntPtr h);
        [DllImport("winmm.dll",ExactSpelling=true)]
        static extern uint waveInClose(IntPtr h);
        public sealed class Device {
            public uint Id;
            public string Name;
            public override string ToString() { return Name; }
        }
        public static List<Device> Devices() {
            var list = new List<Device> { new Device { Id=UInt32.MaxValue, Name="系统默认麦克风" } };
            uint count=waveInGetNumDevs();
            for (uint i=0;i<count;i++) {
                Caps c;
                if(waveInGetDevCapsW((UIntPtr)i,out c,(uint)Marshal.SizeOf(typeof(Caps)))==0)
                    list.Add(new Device { Id=i, Name=c.Name });
            }
            return list;
        }

        readonly IntPtr[] heads = new IntPtr[Count], blocks = new IntPtr[Count];
        readonly bool[] ready = new bool[Count];
        readonly uint size = (uint)Marshal.SizeOf(typeof(Header));
        readonly int offset = (int)Marshal.OffsetOf(typeof(Header),"Flags");
        int index;
        IntPtr handle;
        bool active;
        public readonly Stopwatch Clock = new Stopwatch();
        public int Length { get; private set; }
        static void Check(uint error) {
            if(error!=0) throw new InvalidOperationException("录音设备不可用，请重新选择麦克风。");
        }
        public void Begin(Device device) {
            if (handle!=IntPtr.Zero || active || Length>0) throw new InvalidOperationException();
            // Re-enumerate by both name and ID to avoid opening a different device after hot-plug.
            if(device==null || !Devices().Exists(d=>d.Id==device.Id && d.Name==device.Name))
                throw new InvalidOperationException("音频设备已变更，请重新选择。");
            var format=new Format { Tag=1, Channels=1, SamplesPerSec=Rate, Avg=Rate*2, Align=2, Bits=16 };
            IntPtr h;
            Check(waveInOpen(out h,device.Id,ref format,IntPtr.Zero,IntPtr.Zero,0));
            handle=h;
            try {
                for(int i=0;i<Count;i++) {
                    blocks[i]=Marshal.AllocHGlobal(Chunk);
                    heads[i]=Marshal.AllocHGlobal((int)size);
                    Marshal.StructureToPtr(new Header{Data=blocks[i],Size=Chunk},heads[i],false);
                    Check(waveInPrepareHeader(h,heads[i],size));
                    ready[i]=true;
                    Check(waveInAddBuffer(h,heads[i],size));
                }
                Check(waveInStart(h));
                Clock.Start();
                active=true;
            } catch { Dispose(); throw; }
        }

        public void Read(Action<byte[]> receive, bool stop) {
            if(!active) throw new InvalidOperationException("录音未开始。");
            if((Marshal.ReadInt32(heads[(index+Count-1)%Count],offset)&Done)!=0)
                throw new InvalidOperationException("录音缓冲已满，请重新录制。");
            if(stop) {
                Check(waveInReset(handle));
                active=false;
                Clock.Stop();
            }
            for(int n=0;n<Count;n++) {
                IntPtr ptr=heads[index];
                if((Marshal.ReadInt32(ptr,offset)&Done)==0) break;
                Header data=(Header)Marshal.PtrToStructure(ptr,typeof(Header));
                if(data.Used>Chunk || data.Used%2!=0 || data.Data!=blocks[index])
                    throw new InvalidOperationException("采集数据异常。");
                int bytes=Math.Min((int)data.Used,Limit-Length);
                if(bytes>0) {
                    var sample=new byte[bytes];
                    Marshal.Copy(data.Data,sample,0,bytes);
                    Length+=bytes;
                    receive(sample);
                    // A failed IPC write may synchronously close this device.
                    if(handle==IntPtr.Zero)return;
                }
                if(!stop) Check(waveInAddBuffer(handle,ptr,size));
                index=(index+1)%Count;
                if(Length>=Limit) break;
            }
        }

        public void Dispose() {
            if(handle==IntPtr.Zero)return;
            Clock.Stop(); active=false;
            waveInReset(handle);
            bool release=true;
            for(int i=0;i<Count;i++) {
                if(ready[i]) {
                    uint err=waveInUnprepareHeader(handle,heads[i],size);
                    if(err!=0) {
                        waveInReset(handle);
                        err=waveInUnprepareHeader(handle,heads[i],size);
                    }
                    if(err!=0)release=false;
                }
            }
            uint closed=waveInClose(handle);
            handle=IntPtr.Zero;
            // Never free a native buffer until all driver references have gone.
            if(release || closed==0) {
                var zero=new byte[Chunk];
                for(int i=0;i<Count;i++) {
                    if(heads[i]!=IntPtr.Zero)Marshal.FreeHGlobal(heads[i]);
                    if(blocks[i]!=IntPtr.Zero) {
                        Marshal.Copy(zero,0,blocks[i],Chunk);
                        Marshal.FreeHGlobal(blocks[i]);
                    }
                    blocks[i]=heads[i]=IntPtr.Zero;
                    ready[i]=false;
                }
            }
            if(closed!=0) throw new InvalidOperationException("请退出应用以释放录音设备。");
        }
    }
}
