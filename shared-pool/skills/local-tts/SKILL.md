---
name: local-tts
version: 1.1.0
category: domain
level: L1
description: 无 NVIDIA GPU / 纯 CPU 机器上真实可用的语音合成路径：Piper（22.05k、纯中文批量、RTF 0.15~0.9）与 MOSS-TTS-Nano（48k 立体声、中英混排、内置 18 音色、可克隆、RTF≈3），并用本机 ASR 转写核对内容。当用户说「合成一段/要中英混排/要 48kHz/克隆这个声音/有哪些音色/批量出旁白」而本机没有可用 GPU 时用本技能；「一句话描述造音色」属于 VoxCPM2（需 GPU）的活。
inputs:
  - 文本（要念的内容，中文 / 中英混排）
  - 可选：音色名（MOSS 内置 18 个之一，见 knowledge/wiki/tts/voice-catalog.md）
  - 可选：参考录音 4~10 秒干净人声（克隆用，须先转 48k，且需本人授权）
  - 可选：seed（默认 20261120；长句被截断时换 seed）
outputs:
  - wav：MOSS = 48kHz 立体声 PCM_16；Piper = 22.05kHz 单声道 PCM_16
  - 核对结论：ASR 转写文本（判「念对/念错」的唯一证据），不是自报成功
dependencies:
  - Piper 的 venv（宿主 14X：/data/tts/venv，Python 3.12 + piper-tts + 免 torch 的 g2pW 前端）
  - MOSS 的 venv（宿主 14X：/data/tts/venv-moss，torch cpu + pynini + wetext；**无 pip**）
  - MOSS 自写入口 /data/tts/moss_tts.py 与源码 /data/tts/moss-src（含 730MB ONNX 权重）
  - ASR：宿主 14X 用 /home/u/apps/wy-voiceinput（SenseVoice-Small ONNX，自带 venv）；别另下 whisper 类模型
next_skills:
  - job-ops
  - peer-collab
---

# 纯 CPU 语音合成（Piper / MOSS-TTS-Nano）

## 0. 先认清机器，别照抄别人的 RTF 与路径

本技能来自「宿主 14X」这台**没有 NVIDIA GPU / CUDA**的机器（`/data/tts` 下有现成安装）。换机器先跑三步探测，缺什么再装，**不要**凭记忆重装：

```sh
nvidia-smi 2>/dev/null | head -3          # 有输出 = 有 GPU，优先走 VoxCPM2（skills/voxcpm）
ls -d /data/tts/{venv,venv-moss,moss_tts.py} 2>/dev/null   # 引擎装在哪
ls /home/u/apps/wy-voiceinput 2>/dev/null               # ASR 核对在不在
```

模型/venv 一律落数据盘（`/data`），别塞根分区。

| 引擎 | 采样率/声道 | 本机 RTF | 能否克隆 | 中英混排 | 许可 |
|---|---|---|---|---|---|
| Piper `huayan-medium` | 22.05k 单声道 | **0.19**（最快） | 否 | **不行**（「音色工坊→音色供坊」） | GPL-3.0 |
| MOSS-TTS-Nano 内置音色 | **48k 立体声** | ≈**3.0** | 是（内置音色 / `--ref`） | 基本对，英文单词仍会走形 | Apache-2.0 |

选路一句话：**纯中文大量旁白、要快 → Piper；要 48kHz / 中英混排 / 像某个声音 → MOSS；要「描述造音色」→ 本机做不到（需 GPU）。**

## 1. 音色清单（每次先看清单，别凭记忆编名字）

- 完整清单（18 个内置音色的风格、实测 RTF、口语感排序）+ 选音色决策表：`knowledge/wiki/tts/voice-catalog.md`
- 现查现用（唯一权威，命名随模型版本变化）：

```sh
cd /data/tts && venv-moss/bin/python -c "
import sys; sys.path.insert(0,'/data/tts/moss-src')
from pathlib import Path
from ort_cpu_runtime import OrtCpuRuntime
rt=OrtCpuRuntime(model_dir=Path('/data/tts/moss-src/models/MOSS-TTS-Nano-100M-ONNX'),thread_count=4,sample_mode='fixed')
[print(v['voice'],'|',v['display_name'],'|',v['group']) for v in rt.list_builtin_voices()]"
```

Piper 只有 4 个中文模型（`ls /data/tts/piper/voices/*.onnx`）：`huayan-medium`（女，首选）、`huayan-x_low`（16k 轻薄）、`chaowen-medium`（男）、`xiao_ya-medium`（女）。

## 2. 合成（实测可用命令）

```sh
# MOSS：一个进程带多个 --voice / 多个 --ref，一次加载全跑完；不要写 shell 循环（每次加载约 10s）
cd /data/tts && venv-moss/bin/python moss_tts.py --out /abs/out --wetext \
  --voice Zhiming --voice Weiguo --text "要念的文本"

# 克隆：参考音频必须先转 48kHz 立体声（脚本直接吃波形、不重采样，不是 48k 会静默出错）
ffmpeg -y -i ref.mp3 -ar 48000 -ac 2 /tmp/ref48k.wav
cd /data/tts && venv-moss/bin/python moss_tts.py --out /abs/out --wetext --ref /tmp/ref48k.wav --text "..."

# Piper：stdin 必须带换行（否则 wave.Error: # channels not specified）
printf "要念的文本\n" | /data/tts/venv/bin/piper -m /data/tts/piper/voices/zh_CN-huayan-medium.onnx -f /abs/out/piper.wav
```

要点：

- `--wetext` 走官方 WeTextProcessing（`128 元 → 一百二十八元`）；FST 缓存（`~/.cache/wetextprocessing/`）已存在时只多 2s，首次约 60s。
- `--seed` 默认 20261120。**长句会被截断（丢尾句）→ 换 seed 重跑**，例如 `--seed 777`。
- `--jobs` 8 与 16 差别不大（2.94 vs 3.14）：瓶颈在自回归解码，加核不提速。
- 长批量（RTF≈3，1 分钟音频约 3 分钟）→ 登记后台任务，别在前台等到超时（`skills/job-ops`）。

## 3. 验收（必做，别自报成功）

```sh
ffprobe -v error -show_entries stream=sample_rate,channels -show_entries format=duration -of default=nw=1 out.wav
# MOSS 应 sample_rate=48000 channels=2；Piper 应 22050 channels=1

# 内容核对：本机 ASR（非 16k 的先转 16k 单声道）
/home/u/apps/wy-voiceinput/venv/bin/python /home/u/apps/wy-voiceinput/test/asr.py out.wav
```

判据：转写与原文**逐句对得上**（允许「kHz→开赫兹」这类单位读法差异）；对不上就是没念对 → 改 seed / 换音色 / 拆短句，**不要交付**。

实测基线（同一句「你好，欢迎收听音色工坊，中英混排 test 一遍。」，2026-11-20）：MOSS×Zhiming 基本对（英文单词走形）；Piper huayan 转写「映色攻坊／中英婚排」明显错读。

## 4. 坑（高频；完整 16 条见 knowledge/wiki/voxcpm2/piper-vs-moss-tts-nano.md）

1. **MOSS venv 没有 pip**：`uv pip install --python /data/tts/venv-moss/bin/python --index-url https://mirrors.aliyun.com/pypi/simple/ <pkg>`。
2. **别装 g2pw 的 torch 依赖**：Piper 走自带 `piper/g2pw_onnx.py`，只需 `g2pw` 包里的 3 个查表 json（已拷进 `piper/voices/g2pW/`）；`pip install piper-tts[zh]` 才是完整中文前端。
3. **模型下载校验字节数**：镜像给半包时 onnxruntime 报 `INVALID_PROTOBUF`；用 `stat -c%s` 对官方 size。
4. **参考音频不是 48k 会静默出错**：先 ffmpeg 转；脚本不报错但音色不对。
5. **语气词是弱项**：`嘛/呢/呗` 会被读成 `吗/了`；口语感靠音色（京味/说书/电台），不靠语气词。
6. **别重复下载 ASR**：先按 §0 探测本机已有 ASR；现场曾误下 faster-whisper，白费 10 分钟。

## 5. 边界

- 不克隆未获授权的声音；真人音色要本人同意，交付标注「AI 合成」。
- 不做音乐 / 音效 / 歌声、不做声纹鉴伪。
- 不做「一句话描述造音色」——那是 VoxCPM2（需 GPU）的活；本机只能挑内置音色或要参考录音。

## 6. 版本

- 1.1.0（2026-11-20）：从「宿主 14X」单机实践升为池技能，加 §0 换机探测，路径/RTF 标注来源。
- 1.0.0（2026-11-20）：Piper + MOSS 双引擎流程、音色现查、ASR 验收、6 条高频坑。
