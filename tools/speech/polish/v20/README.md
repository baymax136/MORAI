# MORAI-Polish 2.0 工程入口

本版在 1.9 运行目录上构建。启动入口、桌面窗口和默认听写链路使用 2.0 的版本标记。模型变体保持 1.9，原有 12 个预算文件逐字节不变。

- `build20.py` 校验原部署、应用入口调整并验证代码语法。`compile20.ps1` 编译 Windows 窗口。
- `notation20.py` 在输出时整理数字、字母和带型号的产品名。`check_notation.py` 检查数字读法、保护词、音频和各模式。`local_models20.py` 只用于本地开源模型的独立评测。
- `sound20.py` 处理默认语音复核。`meaning20.py` 复核同音候选。`turn20.py` 只处理显式预览。`safety20.py` 对命名、否定和限定条件做最终检查。
- `audio_eval.py`、`textbench.py`、`context_eval.py`、`timing_eval.py` 分开做内容、前文与端到端延迟测试。`quality20.py`、`live_check.py` 检查新增保护逻辑和本地调用。
- `probe.py`、`detailed.py`、`development.py`、`local_scores.py`、`audit_text.py`、`echo_audit.py`、`calibrate.py` 仅用于开发录音排查，不被运行程序引用。`deliver20.py` 从本次保留的多阶段数据生成交付清单，日常重建无需执行。

参阅 [复现步骤](REPRODUCE.md) 和 [本轮实测](report.md)。测试数据只保留汇总，机器上的结果与校验文件在 `D:\MORAI-Models\morai-polish-20\evaluation`。
