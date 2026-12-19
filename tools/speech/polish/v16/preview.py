"""Build the standalone preview from the shared local window without modifying 0.6."""
from pathlib import Path
import shutil
import sys


def create(folder):
    parent=Path(__file__).resolve().parent.parent
    py=(parent/'local.py').read_text('utf8')
    cs=(parent/'Preview.cs').read_text('utf8')
    shutil.copyfile(Path(__file__).with_name('document16.py'),folder/'model'/'document16.py')
    py=py.replace('from polish import Editor','from document16 import Editor').replace(
        'out=editor.polish(text)','out,trace=editor.analyze(text)').replace(
        'ms=elapsed,spans=spans','ms=elapsed,spans=spans,generated=trace.get("generated",0),fallback=trace.get("fallback",0)')
    cs=cs.replace('0.6','1.6').replace('本地听写整理','分级听写整理').replace(
        '粘贴一段听写原文，核对改动后再复制。文字只在本机处理。',
        '文字试用 · 粘贴听写稿后按 Ctrl + Enter。此窗口仅处理文字，不采集音频。')
    cs=cs.replace('public int ms { get; set; }','public int ms { get; set; }\n'
        '        public int generated { get; set; }\n        public int fallback { get; set; }').replace(
        'spans=rest,ms=shown.ms','spans=rest,ms=shown.ms,generated=shown.generated,fallback=shown.fallback')
    cs=cs.replace('        rightCount.Text=output.TextLength',
        '        badge.Text=r.fallback>0?"●  已回退到快速模式":r.generated>0?"●  生成复核  ·  "+r.generated+" 段":"●  快速整理";\n'
        '        rightCount.Text=output.TextLength').replace(
        'if(ready) info.Text="可按 Ctrl + Enter 整理。原文会完整保留在左侧。";',
        'if(ready) { badge.Text="●  本机就绪   /   1.6"; info.Text="可按 Ctrl + Enter 整理。原文会完整保留在左侧。"; }')
    cs=cs.replace('新版本发布之前，请先看看那台服务器的运行日记。',r'新版本发布之前，请先看看那台服务器的运行日记。\n我在，我在等，我在等他回复。')
    cs=cs.replace('!result.text.Contains("运行日志")','result.generated==0 || !result.text.Contains("我在等他回复") || !result.text.Contains("运行日志")')
    # One initial undo has already been tested. Undo the remaining edits,
    # including the extra restart in this version's preview.
    cs=cs.replace('                    window.restore.PerformClick();\n                    if(window.output.Text!=window.input.Text ||',
                  '                    for(int i=1;i<result.spans.Length;i++) window.restore.PerformClick();\n                    if(window.output.Text!=window.input.Text ||')
    if '0.6' in cs or 'result.generated==0' not in cs or 'from document16 import Editor' not in py:
        raise ValueError('Unexpected preview source')
    # Report ready only after the optional GPU layer has completed a real forward pass.
    py=py.replace('    print(\'{"ready":true}\',flush=True)',
        '    editor.warm()\n    editor.semantic.load()\n    editor.polish("从地站出来再往前走。")\n'
        '    print(json.dumps(dict(ready=True,device=editor.semantic.provider.device)),flush=True)')
    py=py.replace('fallback=trace.get("fallback",0)', 'device=editor.semantic.provider.device,fallback=sum(trace.get(k,0) for k in ("fallback","semanticFallback","proposalFallback"))')
    cs=cs.replace('bool ready, busy, formatting;','bool ready, busy, formatting;\n    string device="CPU";').replace(
        'public bool ready { get; set; }','public string device { get; set; }\n        public bool ready { get; set; }').replace(
        'if(!json.Deserialize<Reply>(worker.StandardOutput.ReadLine()).ready)',
        'var loaded=json.Deserialize<Reply>(worker.StandardOutput.ReadLine());\n        device=loaded.device=="cuda"?"CUDA":"CPU";\n        if(!loaded.ready)').replace(
        'badge.Text="●  本机就绪   /   1.6";','badge.Text="●  "+device+" 就绪   /   1.6";').replace(
        'window.badge.Text="●  "+device','window.badge.Text="●  "+window.device').replace(
        'badge.Text=r.fallback>0?', 'if(r.device!=null) device=r.device=="cuda"?"CUDA":"CPU";\n        badge.Text=r.fallback>0?').replace(
        '"●  生成复核  ·  "+r.generated', '"●  "+device+" 复核  ·  "+r.generated').replace(
        '●  已回退到快速模式','●  部分复核不可用')
    if 'editor.semantic.load()' not in py or 'var loaded=' not in cs:raise ValueError('Missing warmup')
    # Both styles share the same warmed editor. Snapshot the checkbox per request.
    py=py.replace('from document16 import Editor','from document16 import Editor\nfrom sixteenth import Editor as Turn\nfrom faithful16 import decision').replace(
        r'text=json.loads(raw).replace', 'payload=json.loads(raw)\n            keep=isinstance(payload,dict) and payload.get("verbatim") is True\n            text=(payload["draft"] if isinstance(payload,dict) else payload).replace').replace(
        'out,trace=editor.analyze(text)', 'if keep:\n                out,trace=Turn.analyze(editor,text)\n                if decision(text,out,trace):out=text\n            else:\n                out,trace=editor.analyze(text)')
    cs=cs.replace('string device="CPU";','string device="CPU";\n    CheckBox faithful;\n    volatile bool preserve;').replace(
        'header.Controls.Add(badge,1,0);','header.Controls.Add(badge,1,0);\n'
        '        faithful=new CheckBox { Text="保真模式 · 保留重说", Dock=DockStyle.Fill, ForeColor=Ink, TextAlign=ContentAlignment.MiddleLeft, Margin=new Padding(5,0,0,0) };\n'
        '        faithful.CheckedChanged+=delegate { preserve=faithful.Checked; info.Text=preserve?"下次整理将保留重说和数字原写法。":"下次整理将使用默认模式。"; };\n'
        '        header.Controls.Add(faithful,1,1);').replace(
        'json.Serialize(draft)', 'json.Serialize(new { draft=draft, verbatim=preserve })').replace(
        'copy.Enabled=!busy','faithful.Enabled=!busy;\n        copy.Enabled=!busy').replace(
        '                    return 0;', '                    window.faithful.Checked=true;\n'
        '                    const string verbatim="我在，我在等，我在等他回复。";\n'
        '                    if(window.Request(verbatim).text!=verbatim) throw new Exception("Style selection failed");\n'
        '                    window.faithful.Checked=false;\n'
        '                    if(window.Request(verbatim).text==verbatim) throw new Exception("Style reset failed");\n'
        '                    return 0;')
    if 'verbatim=preserve' not in cs or 'if keep:' not in py:raise ValueError('No style switch')
    (folder/'local.py').write_text(py,'utf8')
    (folder/'Preview.cs').write_text(cs,'utf8')
    shutil.copyfile(parent/'MORAI-Polish.cmd',folder/'MORAI-Polish.cmd')


if __name__=='__main__':
    create(Path(sys.argv[1]))
