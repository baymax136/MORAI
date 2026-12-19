"""Build the standalone preview from the shared local window without modifying 0.6."""
from pathlib import Path
import shutil
import sys


def create(folder):
    parent=Path(__file__).resolve().parent.parent
    py=(parent/'local.py').read_text('utf8')
    cs=(parent/'Preview.cs').read_text('utf8')
    shutil.copyfile(Path(__file__).with_name('document15.py'),folder/'model'/'document15.py')
    py=py.replace('from polish import Editor','from document15 import Editor').replace(
        'out=editor.polish(text)','out,trace=editor.analyze(text)').replace(
        'ms=elapsed,spans=spans','ms=elapsed,spans=spans,generated=trace.get("generated",0),fallback=trace.get("fallback",0)')
    cs=cs.replace('0.6','1.5').replace('本地听写整理','分级听写整理').replace(
        '粘贴一段听写原文，核对改动后再复制。文字只在本机处理。',
        '文字试用 · 粘贴听写稿后按 Ctrl + Enter。此窗口仅处理文字，不采集音频。')
    cs=cs.replace('public int ms { get; set; }','public int ms { get; set; }\n'
        '        public int generated { get; set; }\n        public int fallback { get; set; }').replace(
        'spans=rest,ms=shown.ms','spans=rest,ms=shown.ms,generated=shown.generated,fallback=shown.fallback')
    cs=cs.replace('        rightCount.Text=output.TextLength',
        '        badge.Text=r.fallback>0?"●  已回退到快速模式":r.generated>0?"●  生成复核  ·  "+r.generated+" 段":"●  快速整理";\n'
        '        rightCount.Text=output.TextLength').replace(
        'if(ready) info.Text="可按 Ctrl + Enter 整理。原文会完整保留在左侧。";',
        'if(ready) { badge.Text="●  本机就绪   /   1.5"; info.Text="可按 Ctrl + Enter 整理。原文会完整保留在左侧。"; }')
    cs=cs.replace('新版本发布之前，请先看看那台服务器的运行日记。',r'新版本发布之前，请先看看那台服务器的运行日记。\n我在，我在等，我在等他回复。')
    cs=cs.replace('!result.text.Contains("运行日志")','result.generated==0 || !result.text.Contains("我在等他回复") || !result.text.Contains("运行日志")')
    # One initial undo has already been tested. Undo the remaining edits,
    # including the extra restart in this version's preview.
    cs=cs.replace('                    window.restore.PerformClick();\n                    if(window.output.Text!=window.input.Text ||',
                  '                    for(int i=1;i<result.spans.Length;i++) window.restore.PerformClick();\n                    if(window.output.Text!=window.input.Text ||')
    if '0.6' in cs or 'result.generated==0' not in cs or 'from document15 import Editor' not in py:
        raise ValueError('Unexpected preview source')
    (folder/'local.py').write_text(py,'utf8')
    (folder/'Preview.cs').write_text(cs,'utf8')
    shutil.copyfile(parent/'MORAI-Polish.cmd',folder/'MORAI-Polish.cmd')


if __name__=='__main__':
    create(Path(sys.argv[1]))

