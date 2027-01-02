# Run locally on the paired computer with CPython 3.11 or 3.12.
param([string] $Python = 'python')
$ErrorActionPreference = 'Stop'
$Data = if ($env:MORAI_DATA_DIR) { $env:MORAI_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'MORAI' }
$Root = if ($env:MORAI_ASR_GPU_DIR) { $env:MORAI_ASR_GPU_DIR } else { Join-Path $Data 'asr-models\qwen-gpu' }
if (-not [IO.Path]::IsPathRooted($Root)) { throw 'Use an absolute GPU directory.' }
& $Python -c "import sys; assert sys.implementation.name == 'cpython' and (3,11) <= sys.version_info[:2] <= (3,12) and sys.maxsize > 2**32"
if ($LASTEXITCODE) { throw 'Specify -Python with a 64-bit CPython 3.11 or 3.12 executable.' }
& nvidia-smi --query-gpu=name,memory.free --format=csv
if ($LASTEXITCODE) { throw 'Check your NVIDIA driver.' }
Write-Output "Installing the isolated CUDA runtime and Qwen3-ASR-1.7B to $Root"
New-Item -ItemType Directory -Force -Path $Root | Out-Null
$Venv = Join-Path $Root 'venv'
& $Python -m venv $Venv
if ($LASTEXITCODE) { throw 'Could not create the isolated environment.' }
$Interpreter = Join-Path $Venv 'Scripts\python.exe'
function Invoke-SpeechPython {
    & $Interpreter @args
    if ($LASTEXITCODE) { throw 'Speech setup failed. Check the output and retry.' }
}
$env:HF_HOME = Join-Path $Root 'cache'
Invoke-SpeechPython -m pip install --no-cache-dir 'torch==2.8.0' 'torchaudio==2.8.0' --index-url https://download.pytorch.org/whl/cu128
Invoke-SpeechPython -m pip install --no-cache-dir 'qwen-asr==0.0.6'
Invoke-SpeechPython -c "import torch, qwen_asr; assert torch.cuda.is_available(); print(torch.cuda.get_device_name(0))"
Invoke-SpeechPython -c "from huggingface_hub import snapshot_download; import sys; snapshot_download('Qwen/Qwen3-ASR-1.7B', revision='7278e1e70fe206f11671096ffdd38061171dd6e5', local_dir=sys.argv[1], allow_patterns=['*.safetensors','*.json','*.txt','*.model'])" (Join-Path $Root 'model')
Write-Output 'Ready. Select Qwen3-ASR 1.7B in MORAI and save the settings.'
