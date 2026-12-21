# 作为本机评测脚本入口，命令行提供 Python 脚本和它的参数。
param([Parameter(Position=0,Mandatory=$true)][string]$ScriptName,
    [Parameter(Position=1,ValueFromRemainingArguments=$true)][string[]]$Arguments)
$ErrorActionPreference='Stop'
$root='D:\MORAI-Models'
$work=if($env:MORAI_TEST_WORK){$env:MORAI_TEST_WORK}else{'D:\Temp\morai20-local'}
[void][IO.Directory]::CreateDirectory($work)
$env:TMP=$env:TEMP=$work
$env:CUDA_CACHE_PATH="$work\cuda"
$env:TORCH_HOME="$work\torch"
$env:HF_HOME="$work\hf"
$env:PYTHONIOENCODING='utf8'
$env:OPENBLAS_NUM_THREADS='1'
$src=Split-Path -Parent $PSScriptRoot
$script=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot $ScriptName)).Path
$python="$root\open-speech\runtime\python\python.exe"
$boot=@'
import sys,runpy
from pathlib import Path
p,rt,dep=map(Path,sys.argv[1:4])
sys.path[:0]=[str(p/'v19'),str(p/'v18'),str(p/'v17text')]+[str(p/('v'+str(i))) for i in range(17,6,-1)]+[str(p),str(rt),str(dep)]
sys.argv=sys.argv[4:]
runpy.run_path(sys.argv[0],run_name='__main__')
'@
& $python -B -X utf8 -u -c $boot $src "$root\morai-polish\runtime" "$work\dependencies" $script @Arguments
if($LASTEXITCODE){throw "脚本失败 $ScriptName"}
