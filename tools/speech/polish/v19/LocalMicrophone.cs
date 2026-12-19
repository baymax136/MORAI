// Included in Preview.cs. WinMM is opened only by the visible record button.
// Device buffers are owned by Windows from waveInAddBuffer until reset.
// https://learn.microsoft.com/windows/win32/api/mmeapi/nf-mmeapi-waveinreset
sealed class LocalMicrophone : IDisposable {
    const int Rate=16000;
    const int Limit=2*Rate*300;
    [StructLayout(LayoutKind.Sequential,Pack=2)]
    struct WaveFormat {
        public ushort format, channels;
        public uint rate, avg;
        public ushort align, bits, extra;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Header {
        public IntPtr samples;
        public uint bytes, used;
        public UIntPtr user;
        public uint flags, loops;
        public IntPtr next, reserved;
    }
    [DllImport("winmm.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern uint waveInOpen(out IntPtr handle,uint device,ref WaveFormat fmt,IntPtr callback,IntPtr instance,uint flags);
    [DllImport("winmm.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern uint waveInPrepareHeader(IntPtr h,IntPtr header,uint size);
    [DllImport("winmm.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern uint waveInUnprepareHeader(IntPtr h,IntPtr header,uint size);
    [DllImport("winmm.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern uint waveInAddBuffer(IntPtr h,IntPtr header,uint size);
    [DllImport("winmm.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern uint waveInStart(IntPtr h);
    [DllImport("winmm.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern uint waveInReset(IntPtr h);
    [DllImport("winmm.dll",ExactSpelling=true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern uint waveInClose(IntPtr h);
    static readonly uint size=(uint)Marshal.SizeOf(typeof(Header));
    IntPtr device, header;
    GCHandle pin;
    bool prepared;
    byte[] buffer;
    public readonly Stopwatch clock=new Stopwatch();

    static void Check(uint error) {
        if(error!=0) throw new InvalidOperationException("音频设备暂不可用");
    }
    void Allocate(int length) {
        if(length<1 || length>Limit) throw new InvalidDataException();
        buffer=new byte[length];
        pin=GCHandle.Alloc(buffer,GCHandleType.Pinned);
        header=Marshal.AllocHGlobal((int)size);
        Marshal.StructureToPtr(new Header { samples=pin.AddrOfPinnedObject(),bytes=(uint)length },header,false);
    }
    public void Begin() {
        if(buffer!=null || device!=IntPtr.Zero) throw new InvalidOperationException();
        var fmt=new WaveFormat {format=1,channels=1,rate=Rate,avg=Rate*2,align=2,bits=16};
        IntPtr opened;
        Check(waveInOpen(out opened,UInt32.MaxValue,ref fmt,IntPtr.Zero,IntPtr.Zero,0));
        device=opened;
        Allocate(Limit);
        Check(waveInPrepareHeader(device,header,size));
        prepared=true;
        Check(waveInAddBuffer(device,header,size));
        Check(waveInStart(device));
        clock.Start();
    }
    byte[] Bytes() {
        var h=(Header)Marshal.PtrToStructure(header,typeof(Header));
        if(h.used>buffer.Length || h.used<9600 || h.used%2!=0)
            throw new InvalidDataException("请录制至少 0.3 秒，最长 5 分钟。");
        var result=new byte[h.used];
        Buffer.BlockCopy(buffer,0,result,0,result.Length);
        return result;
    }
    public byte[] Complete() {
        clock.Stop();
        Check(waveInReset(device));
        return Bytes();
    }
    public void Dispose() {
        clock.Stop();
        uint closeError=0;
        if(device!=IntPtr.Zero) {
            waveInReset(device);
            if(prepared) {
                // Never free memory that a driver might still own.
                if(waveInUnprepareHeader(device,header,size)!=0) {
                    waveInReset(device);
                    if(waveInUnprepareHeader(device,header,size)!=0) {
                        // A successful close releases all driver references.
                        // Otherwise the form disables new captures and the OS
                        // will reclaim this one pinned buffer on process exit.
                        if(waveInClose(device)!=0)
                            throw new InvalidOperationException("无法释放录音设备，请关闭窗口。");
                        device=IntPtr.Zero;
                    }
                }
                prepared=false;
            }
            if(device!=IntPtr.Zero) closeError=waveInClose(device);
            device=IntPtr.Zero;
        }
        if(header!=IntPtr.Zero) { Marshal.FreeHGlobal(header);header=IntPtr.Zero; }
        if(pin.IsAllocated) pin.Free();
        if(buffer!=null) { Array.Clear(buffer,0,buffer.Length);buffer=null; }
        Check(closeError);
    }
    // Offline buffer/pipe check. No device query, initialisation or capture.
    public static byte[] Simulate(byte[] wave) {
        if(wave.Length<44 || Encoding.ASCII.GetString(wave,0,4)!="RIFF" ||
            Encoding.ASCII.GetString(wave,36,4)!="data" || BitConverter.ToInt32(wave,40)!=wave.Length-44 ||
            BitConverter.ToInt32(wave,24)!=Rate || BitConverter.ToInt16(wave,20)!=1 ||
            BitConverter.ToInt16(wave,22)!=1 || BitConverter.ToInt16(wave,34)!=16) throw new InvalidDataException();
        if(size!=(IntPtr.Size==8?48:32) || Marshal.SizeOf(typeof(WaveFormat))!=18) throw new InvalidOperationException();
        using(var mic=new LocalMicrophone()) {
            int n=wave.Length-44;
            mic.Allocate(Math.Min(n+1280,Limit));
            var h=(Header)Marshal.PtrToStructure(mic.header,typeof(Header));
            h.used=(uint)n;
            if(n>h.bytes) throw new InvalidDataException();
            Marshal.Copy(wave,44,h.samples,n);
            Marshal.StructureToPtr(h,mic.header,false);
            return mic.Bytes();
        }
    }
}

