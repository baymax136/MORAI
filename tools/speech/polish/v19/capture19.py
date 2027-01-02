"""Allow a GUI-initiated microphone recording to stay off disk.

The worker accepts a bounded binary body only over its local Preview
stdin pipe. The interface owns one recording, sends it again for every
excerpt, and clears it on edit, cancellation or exit. The worker retains
a digest and selection metadata, never a waveform, between requests.
"""
from pathlib import Path


def console(home,edit):
    edit(home/'local.py',[
        ('class Session:', '''# A non-serialisable marker, distinct from every user-supplied path.
_MEMORY=object()


def preview_samples(payload,stream):
    # Keep the ordinary JSON-lines and command-line protocols unchanged.
    check(not isinstance(payload,dict) or '_localAudio'not in payload,'audio','录音来源无效。')
    n=payload.get('samples16Bytes',0) if isinstance(payload,dict) else 0
    check(type(n) is int and (n==0 or 9600<=n<=9600000 and n%2==0),
          'audio','录音长度须在 0.3 秒至 5 分钟之间。')
    if n:
        raw=stream.read(n)
        check(len(raw)==n,'audio','录音不完整，请重新录制。')
        payload['_localAudio']=raw


def playback_pcm(path,payload):
    from audio18 import read_pcm
    pcm=payload.get('_localAudio')
    if path is _MEMORY:
        check(type(pcm) is bytes,'audio','请重新录音。')
        return pcm
    check(pcm is None,'audio','请重新选择原声。')
    return read_pcm(path)


class Session:'''),
        ("""        path=Path(file)
        check(path.suffix.lower()=='.wav' and path.is_file() and not path.is_symlink(),
              'wav','请选择本机 WAV 文件。')""",
         """        if file is _MEMORY:
            check(self.args.preview and type(verified_pcm) is bytes,'audio','请重新录音。')
            playback_key(verified_pcm)
            path=_MEMORY
        else:
            path=Path(file)
            check(path.suffix.lower()=='.wav' and path.is_file() and not path.is_symlink(),
                  'wav','请选择本机 WAV 文件。')"""),
        ("""        pcm=read_pcm(path)
        check(playback_key""","""        pcm=playback_pcm(path,payload)
        check(playback_key"""),
        ("""                verified_pcm=read_pcm(path)
                valid=""","""                verified_pcm=playback_pcm(path,payload)
                valid="""),
        ("""        if payload.get('operation')=='excerpt':""",
         """        if '_localAudio'in payload:
            check(self.args.preview and type(payload['_localAudio'])is bytes,
                  'audio','请使用本机录音窗口。')
        if payload.get('operation')=='excerpt':"""),
        ("""        verified_pcm=None
        if replay:""",
         """        verified_pcm=None
        if not replay and '_localAudio'in payload:
            check(not wave and not text and loss is None,'audio','请先清空原文再录音。')
            verified_pcm=payload['_localAudio']
            wave=_MEMORY
        if replay:"""),
        ("""            check(isinstance(wave,(str,Path)),'wav','请检查录音路径。')""",
         """            check(wave is _MEMORY or isinstance(wave,(str,Path)),'wav','请检查录音路径。')"""),
        ("""            payload=json.loads(line)
            emit(session.request(payload,progress))""",
         """            framed=not preview
            payload=json.loads(line)
            if preview:
                preview_samples(payload,sys.stdin.buffer)
                framed=True
            else:
                check(not isinstance(payload,dict) or 'samples16Bytes'not in payload,
                      'audio','请使用本机录音窗口。')
            emit(session.request(payload,progress))"""),
        ("""            emit(reply)


def main""",
         """            emit(reply)
            # A bad binary header leaves the next message boundary unknown.
            # A failed request *after* reading a frame is safe to retry.
            if not framed:
                return
        finally:
            payload=None


def main""")])


def configure(home,edit):
    console(home,edit)
    desktop(home)

def desktop(home):
    src=Path(__file__).resolve().parent
    path=home/'Preview.cs'
    body=path.read_text('utf8')
    def sub(old,new,count=1):
        nonlocal body
        if body.count(old)!=count:raise ValueError('Incompatible preview implementation '+old[:46])
        body=body.replace(old,new)
    sub('    Process worker;',(src/'recording19.cs.in').read_text('utf8')+'\n    Process worker;')
    sub('RowCount=1,ColumnCount=5,Margin=Padding.Empty,Padding=new Padding(0,6,0,0)',
        'RowCount=1,ColumnCount=6,Margin=Padding.Empty,Padding=new Padding(0,6,0,0)')
    sub('''        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,103));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,345));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,105));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,125));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));''','''        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,90));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,110));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,126));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,154));
        playback.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,135));''')
    sub('        page.Controls.Add(playback,0,2);','''        record=ActionButton("开始录音",false);
        record.Dock=DockStyle.Fill;
        record.Margin=new Padding(12,0,0,0);
        record.AccessibleDescription="选择开始录音后才使用默认麦克风，最长五分钟。按 Esc 可放弃。";
        record.Click+=async delegate {
            if(microphone!=null) await FinishRecording();
            else BeginRecording();
        };
        recordingTimer.Tick+=async delegate {
            if(microphone==null) return;
            if(microphone.clock.Elapsed.TotalSeconds>=300) await FinishRecording();
            else ShowTimer();
        };
        playback.Controls.Add(record,5,0);
        page.Controls.Add(playback,0,2);''')
    sub('导入 WAV 后可选择片段','录音或导入 WAV 后可选择片段',2)
    sub('            shown=null;\n            ClearPoints();','            shown=null;\n            ForgetRecording();\n            ClearPoints();')
    sub('            if(e.KeyCode==Keys.Escape && stopPlayback!=null)', '''            if(e.KeyCode==Keys.Escape && microphone!=null) {
                e.SuppressKeyPress=true;
                CancelRecording();
                return;
            }
            if(e.KeyCode==Keys.Escape && stopPlayback!=null)''')
    sub('        FormClosing+=delegate { StopAudio(); };','''        FormClosing+=delegate { StopAudio(); CancelRecording(); ForgetRecording(); };
        FormClosed+=delegate { recordingTimer.Dispose(); };''')
    sub('        audio.Text=empty?', '''        bool active=microphone!=null;
        record.Text=active?"结束并转写":"开始录音";
        record.Enabled=active || (ready && !busy && empty && !deviceFault);
        record.FlatAppearance.BorderColor=active?Color.FromArgb(163,46,53):Line;
        record.BackColor=active?Color.FromArgb(163,46,53):record.Enabled?Color.FromArgb(219,244,237):Color.White;
        record.ForeColor=active?Color.White:Accent;
        audio.Text=empty?''')
    sub('Reply Request(string draft,string wave=null,string loss=null,string basis=null) {',
        'Reply Request(string draft,string wave=null,string loss=null,string basis=null,byte[] samples=null) {')
    sub('''        var data=Encoding.UTF8.GetBytes(json.Serialize(new { draft=draft, wave=wave, loss=loss, mode=mode, full=deepMode,''',
        '''        var inline=samples!=null?(byte[])samples.Clone():basis!=null?AudioCopy():null;
        var data=Encoding.UTF8.GetBytes(json.Serialize(new { samples16Bytes=inline==null?0:inline.Length,
            draft=draft, wave=wave, loss=loss, mode=mode, full=deepMode,''')
    sub('        var data=Encoding.UTF8.GetBytes(json.Serialize(new {operation="excerpt",',
        '''        var inline=AudioCopy();
        var data=Encoding.UTF8.GetBytes(json.Serialize(new {operation="excerpt",samples16Bytes=inline==null?0:inline.Length,''')
    sub('''        worker.StandardInput.BaseStream.Write(data,0,data.Length);
        worker.StandardInput.BaseStream.Flush();''','''        WriteRequest(data,inline);''',2)
    sub('async Task ImportWave(string loss=null) {','async Task ImportWave(string loss=null,byte[] samples=null) {')
    sub('''        if(!audio.Enabled) return;
        string draft=input.Text;
        if((loss==null)!=(draft.Length==0)) return;''','''        string draft=input.Text;
        if(!audio.Enabled || (loss==null)!=(draft.Length==0)) {
            if(samples!=null) Array.Clear(samples,0,samples.Length);
            return;
        }''')
    sub('''        string file;
        using(var dialog=new OpenFileDialog''','''        string file=null;
        if(samples==null)
        using(var dialog=new OpenFileDialog''')
    sub('''        ClearPoints();
        info.Text="正在本机转写和复听，请稍候…";''','''        ForgetRecording();
        ClearPoints();
        info.Text="正在本机转写和复听，请稍候…";''')
    sub('var result=await Task.Run(()=>Request(draft,file,loss));','var result=await Task.Run(()=>Request(draft,file,loss,null,samples));')
    sub('''                LoadPoints(result);
                info.Text=(loss==null?''','''                LoadPoints(result);
                if(samples!=null && verified!=null) {
                    lock(audioLock) { recording=samples; }
                    samples=null;
                }
                info.Text=(loss==null?''')
    sub('''            if(!IsDisposed) info.Text="请检查录音与本地 ASR，原文已保留。";
        } finally {''','''            if(!IsDisposed) info.Text="请检查录音与本地 ASR，原文已保留。";
        } finally {
            if(samples!=null) Array.Clear(samples,0,samples.Length);''')
    sub('''                        if(window.listen.Enabled || window.copy.Enabled || window.verified!=null) throw new Exception("Stale audio");''','''                        if(window.listen.Enabled || window.copy.Enabled || window.verified!=null) throw new Exception("Stale audio");
                        window.RecordingCheck(args[3],live);''')
    sub('    int current=-1;', (src/'playturn19.cs.in').read_text('utf8')+'\n    int current=-1;')
    sub('        public string mode { get; set; }','        public string loss { get; set; }\n        public string mode { get; set; }')
    sub('    void ClearPoints() {','    void ClearPoints() {\n        audioLines=null;')
    sub('        verified=result.verified;','        audioLines=SourceLines(input.Text,result);\n        verified=result.verified;')
    sub('''        KeyDown+=async delegate(object sender,KeyEventArgs e) {''','''        KeyDown+=async delegate(object sender,KeyEventArgs e) {
            if(e.KeyCode==Keys.F8 && !e.Control && !e.Alt && listen.Enabled) {
                e.SuppressKeyPress=true;
                if(stopPlayback!=null) StopAudio();
                else if(e.Shift && !FromCaret())
                    info.Text="这份文字与原声没有逐段对应，请在上方选择时间点，按 F8 回听。";
                else await Play();
                return;
            }''')
    sub('''        byte[] bytes=null;
        try {
            bool slowed=slow.Checked;''','''        byte[] bytes=null;
        int[] focus=null;
        try {
            focus=FocusTurn(point);
            bool slowed=slow.Checked;''')
    sub('''            stopPlayback=null;
            busy=false;''','''            stopPlayback=null;
            if(!IsDisposed) EndFocus(focus);
            busy=false;''')
    sub('        listen.Text=stopPlayback==null?"播放片段":"停止播放";','''        listen.Text=stopPlayback==null?"回听 F8":"停止播放";
        listen.AccessibleDescription="按 F8 回听所选片段，Shift + F8 回听左侧光标所在段落，Esc 停止。";''')
    sub('''                    window.ready=true;''','''                    window.ready=true;
                    window.CheckTurns();''')
    sub('可切换时间点或逐处还原。','按 F8 重听。定位到左侧文字后，按 Shift + F8 回听所在段落。')
    sub('        public string listenFor {get;set;}','''        public string listenFor {get;set;}
        public int[] compareMs {get;set;}
        public string earlier {get;set;}
        public string current {get;set;}''')
    sub('            if(kind=="gap") name=', '''            if(Comparison(this)) name="对照上段“"+earlier+"”和本段“"+current+"”";
            if(kind=="gap") name=''')
    sub('    int[][] audioLines;', (src/'crosslisten19.cs.in').read_text('utf8')+'\n    int[][] audioLines;')
    sub('''        int[] selected=audioLines[point.segment-1];''','''        int[] selected=audioLines[point.segment-1];
        if(Comparison(point) || point.kind=="earlier") {
            int index=WordPosition(point.segment,point.current);
            if(index>=0) selected=new[]{index,point.current.Length};
        }''')
    sub('''        audioLines=null;''','''        heardPair=null;
        audioLines=null;''')
    sub('''        sample.Click+=delegate { if(input.TextLength==0)''','''        points.SelectedIndexChanged+=delegate {
            heardPair=null;
            if(ready && !busy && shown!=null && verified!=null) Sync();
            if(!busy && Comparison(points.SelectedItem as PointOfInterest))
                info.Text="按 F8 连续听前后两处。识别结果可能是不同的词，听完可自行决定是否沿用前文。";
        };
        sample.Click+=delegate {
            if(heardPair!=null) {ConfirmPair();return;}
            if(input.TextLength==0)''')
    sub('''        sample.Enabled=!busy && input.TextLength==0;''','''        bool pairReady=heardPair!=null && Reusable(heardPair)!=null;
        sample.Text=pairReady?"用前文词":"试用示例";
        sample.Enabled=!busy && (pairReady || input.TextLength==0);
        sample.AccessibleDescription=pairReady?"按 F9 确认是否在右侧结果中替换本段的词。":"空白时填入示例。";''')
    sub('            if(e.KeyCode==Keys.F8 &&','''            if(e.KeyCode==Keys.F9 && !e.Alt && !e.Control && !e.Shift && heardPair!=null) {
                e.SuppressKeyPress=true;
                ConfirmPair();
                return;
            }
            if(e.KeyCode==Keys.F8 &&''')
    sub('''        listen.Text=stopPlayback==null?"回听 F8":"停止播放";''','''        listen.Text=stopPlayback!=null?"停止播放":Comparison(points.SelectedItem as PointOfInterest)?"对照 F8":"回听 F8";''')
    sub('''            focus=FocusTurn(point);
            bool slowed=slow.Checked;
            bytes=await Task.Run(()=>Fragment(point,slowed));''','''            heardPair=null;
            bool slowed=slow.Checked;
            var sequence=Playlist(point);
            for(int part=0;part<sequence.Length;part++) {
            if(IsDisposed || stopPlayback.Task.IsCompleted) break;
            PointOfInterest item=sequence[part];
            if(sequence.Length==2)
                info.Text=(part==0?"先听上段":"再听本段")+"“"+item.current+"”  ·  Esc 停止";
            focus=FocusTurn(item);
            bytes=await Task.Run(()=>Fragment(item,slowed));''')
    sub('''            if(!IsDisposed) info.Text=stopPlayback.Task.IsCompleted?"已停止播放。":''','''            if(bytes!=null) Array.Clear(bytes,0,bytes.Length);
            bytes=null;
            player=null;
            if(!IsDisposed) EndFocus(focus);
            focus=null;
            }
            if(!IsDisposed && sequence.Length==2 && !stopPlayback.Task.IsCompleted)
                heardPair=point;
            if(!IsDisposed) info.Text=stopPlayback.Task.IsCompleted?"已停止播放。":
                Reusable(heardPair)!=null?"已听完两处。保留原稿，或按 F9 确认用前文的词。F8 可再听。":
                sequence.Length==2?"已听完两处。请核对原意，按 F8 可再听。":''')
    sub('''                    window.CheckTurns();''','''                    window.CheckTurns();
                    window.CheckPair();''')
    sub('''                    +(result.manual>0?"存疑位置可回听。":"")+"请核对人名、数字和条件。";''',
        '''                    +(result.manual>0?"存疑位置可回听。":"")+"请核对人名、数字和条件。";
                if(result.markers!=null && Array.Exists(result.markers,Comparison))
                    info.Text="前后两段可能说到同一个词。选中“对照”按 F8 连续回听，两处原文已保留。";''')
    sub('''                                if(p.isolateMs==null) continue;''','''                                if(Comparison(p)) {
                                    window.points.SelectedItem=p;
                                    foreach(var segment in Playlist(p)) {
                                        var priorSelection=window.FocusTurn(segment);
                                        if(window.input.SelectedText!=segment.current)
                                            throw new Exception("Live pair text selection");
                                        window.EndFocus(priorSelection);
                                        var audioPart=window.Fragment(segment);
                                        if(audioPart.Length<=44 || Encoding.ASCII.GetString(audioPart,0,4)!="RIFF")
                                            throw new Exception("Missing comparison audio");
                                        Array.Clear(audioPart,0,audioPart.Length);
                                    }
                                    window.heardPair=p;
                                    window.Sync();
                                    if(window.Reusable(p)==null || !window.sample.Enabled)
                                        throw new Exception("Real turn not bound");
                                    window.UsePair(p);
                                    if(window.input.Text!=live.draft || window.output.Text==live.text ||
                                       window.shown.spans.Length!=live.spans.Length+1)
                                        throw new Exception("Wrong pair confirmation");
                                    window.RestoreChange();
                                    if(window.output.Text!=live.text || window.verified!=live.verified)
                                        throw new Exception("Real pair undo");
                                }
                                if(p.isolateMs==null) continue;''')
    sub('''            shown=null;
            ForgetRecording();
            ClearPoints();
            current=-1;''','''            shown=null;
            current=-1;
            ForgetRecording();
            ClearPoints();''')
    sub('''        next.Text=current<0?''','''        next.Text=current<0 || shown==null || shown.spans==null?''')
    sub('''        Application.EnableVisualStyles();''','''        if(args.Length>=2 && args[0]=="--check")
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        Application.EnableVisualStyles();''')
    body+='\n'+(src/'LocalMicrophone.cs').read_text('utf8')
    path.write_text(body,'utf8',newline='\n')


