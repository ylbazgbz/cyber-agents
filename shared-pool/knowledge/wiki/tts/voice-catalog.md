# 纯 CPU 音色清单（MOSS-TTS-Nano 18 个内置 + Piper 4 个 + 克隆）

> 出处：宿主 14X 的 `/data/tts/moss-src/models/MOSS-TTS-Nano-100M-ONNX` 的 `list_builtin_voices()` 直读 + 本机实测音频（16 核 CPU、无 GPU），2026-11-20。表里「官方标注」列是模型自带的 `display_name` 原文；「本机结论」列是本机听测 / SenseVoice 转写核对的结论。
> 置信度：音色名单=高（模型直读）；「本机结论」=中（单机单次听测 + ASR 核对，换参考音质/seed 会有差异）。
> 用在别的机器上：先 `ls -d /data/tts/venv-moss` 确认装了 MOSS；没装就先按 `skills/local-tts` §0 探测再装。

## 怎么现查（唯一权威，别凭记忆报名字）

```sh
cd /data/tts && venv-moss/bin/python -c "
import sys; sys.path.insert(0,'/data/tts/moss-src')
from pathlib import Path
from ort_cpu_runtime import OrtCpuRuntime
rt=OrtCpuRuntime(model_dir=Path('/data/tts/moss-src/models/MOSS-TTS-Nano-100M-ONNX'),thread_count=4,sample_mode='fixed')
[print(v['voice'],'|',v['display_name'],'|',v['group']) for v in rt.list_builtin_voices()]"
```

## MOSS-TTS-Nano 内置 18 音色（48kHz 立体声，用法 `--voice <名>`）

### 中文男声 3

| 音色名 | 官方标注 | 本机结论 / 推荐用途 |
|---|---|---|
| `Zhiming` | CN 京味胡同闲聊 | **口语感最强**，京腔、像真人闲聊；5 句口语文案全部读对 |
| `Weiguo` | CN 说书 | 节奏感强、起伏大，讲故事的默认选择 |
| `Junhao` | CN 欢迎关注模思智能 | 明亮男声，通用旁白/口播；首个跑通的中文音色 |

### 中文女声 3

| 音色名 | 官方标注 | 本机结论 / 推荐用途 |
|---|---|---|
| `Lingyu` | CN 深夜电台 | 低语感、温柔；注意 **seed 20261120 下长句会丢尾句，seed 777 完整** |
| `Yuewen` | CN 机车 | 偏飒的女声，中速；RTF 2.94（本机较快的中文音色） |
| `Xiaoyu` | CN 明星 | 甜、亮，通用女声；口语试听时曾因 seed 丢尾句，换 seed 后完整 |

### 英文 5（`Trump` `Ava` `Bella` `Adam` `Nathan`）

- `Trump`（EN Trump，男）、`Ava`（EN The Bitter Lesson，女）、`Bella`（EN A Gentle Reminder，女）、`Adam`（EN English News，男）、`Nathan`（EN The Quiet Motion of the World，男）。
- 本机未做英文实测（中文场景优先）；要英文成品先小样核对再批量。

### 日文 7（`Soyo` `Saki` `Mortis` `Umiri` `Mei` `Anon` `Arisa`，全部女声）

- 本机未实测；`moss_tts.py` 文本规范化默认按中英处理，日文请加 `--raw` 或先自行确认读音。

## 本机实测 RTF（同一句 55 token 中英混排，2026-11-20）

| 音色 | 音频时长 | RTF |
|---|---|---|
| Junhao | 15.28s | 2.94 |
| Xiaoyu | 14.00s | 3.15 |
| Yuewen | 12.24s | 2.94 |
| Weiguo | 21.12s | 3.07 |
| 克隆（参考=Piper 音色转 48k） | 13.44s | 3.14 |
| Zhiming（短句 18 token） | 4.16s | 3.14 |

结论：**各音色 RTF 都在 3 附近**，别用「哪个音色更快」选音色；选音色只看音色本身，耗时按 3 倍实时估（1 分钟音频 ≈3 分钟）。

## Piper 4 个中文音色（22.05kHz 单声道，用法 `-m <onnx>`）

| 模型文件 | 性别 | RTF（22 字中文） | 备注 |
|---|---|---|---|
| `zh_CN-huayan-medium.onnx` | 女 | **0.19** | 首选：最快、口齿清楚 |
| `zh_CN-huayan-x_low.onnx` | 女 | 0.15 | **16kHz**，明显更薄，只适合占位试听 |
| `zh_CN-chaowen-medium.onnx` | 男 | 0.89 | 冷启动要取 BERT 分词器（~8s） |
| `zh_CN-xiao_ya-medium.onnx` | 女 | 0.91 | 同上冷启动 |

Piper 的限制（实测）：**不能克隆、不能按描述造音色、中英混排读错**（「音色工坊→音色供坊」「中英混合→中阴婚合」）。纯中文长批量仍是最优解。

## 试听样本（宿主 14X 上已交付的真实音频）

> 这些文件在产生它们的那个 Agent 的附件目录里（宿主 14X：`sessions/attachments/8f29ee34-…/`），换机器不一定在；找不到就按 §怎么现查 + §合成 现场跑一条自己的样本，别拿别人的音频当自己的验收证据。

- `moss-Junhao-48k.wav` — Junhao，11.5s（首条通过 SenseVoice 核对的 MOSS 成品）
- `moss-cmp/` — Junhao / Xiaoyu / Yuewen / Weiguo 同句（中英混排）对比
- `moss-oral/` — Zhiming / Weiguo / Lingyu / Junhao / Xiaoyu 同句**口语文案**对比（挑口语感看这个）
- `piper-huayan.wav` `piper-huayan-fast.wav` `piper-chaowen.wav` `piper-xiaoya.wav` — Piper 四条
- 原始输出备份：`/data/tts/moss_cmp`、`/data/tts/moss_oral`、`/data/tts/moss_oral2`（同宿主）

## 克隆（`--ref`，从参考录音造音色）

- 不是「库里存一把音色」，而是每条用参考音频现算 audio codes：**参考录音 4~10 秒、干净单人、无背景音乐**，先 `ffmpeg -ar 48000 -ac 2` 转。
- 实测：用 Piper 的 huayan 音频转 48k 做参考，克隆出的声音与源音色接近，RTF 3.14 → 能用，但**不如同语种真人录音像**（参考音质决定上限）。
- 边界：真人音色需本人同意；跨语种参考（中文参考念英文）会带口音。

## 选音色决策（最短路径）

| 场景 | 选 |
|---|---|
| 中英混排 / 要 48kHz / 给人听成品 | MOSS：通用旁白 `Junhao`(男) `Xiaoyu`(女)；口语 `Zhiming`；故事 `Weiguo`；电台/温柔 `Lingyu` |
| 「像某个具体的人」 | 克隆（要授权录音） |
| 纯中文、几十分钟批量、要快 | Piper `huayan-medium` |
| 「一句话描述的音色」 | 本机做不到（需 VoxCPM2 + GPU，见 `skills/voxcpm`） |
