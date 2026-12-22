# Pure-CPU Voice Catalog (MOSS-TTS-Nano 18 built-in + Piper 4 + clones)

> Provenance: read directly from `list_builtin_voices()` of `/data/tts/moss-src/models/MOSS-TTS-Nano-100M-ONNX` on host 14X + audio measured locally (16-core CPU, no GPU), 2026-11-20. The "official label" column is the model's own `display_name` verbatim; the "local verdict" column is the verdict from listening here / checking SenseVoice transcripts.
> Confidence: the voice list = high (read straight from the model); "local verdict" = medium (one machine, one listening pass + ASR check; a different reference quality / seed will differ).
> On another machine: first `ls -d /data/tts/venv-moss` to confirm MOSS is installed; if not, probe following `skills/local-tts` §0 and then install.

## How to Look It Up Live (the only authority; never report names from memory)

```sh
cd /data/tts && venv-moss/bin/python -c "
import sys; sys.path.insert(0,'/data/tts/moss-src')
from pathlib import Path
from ort_cpu_runtime import OrtCpuRuntime
rt=OrtCpuRuntime(model_dir=Path('/data/tts/moss-src/models/MOSS-TTS-Nano-100M-ONNX'),thread_count=4,sample_mode='fixed')
[print(v['voice'],'|',v['display_name'],'|',v['group']) for v in rt.list_builtin_voices()]"
```

## MOSS-TTS-Nano's 18 Built-in Voices (48kHz stereo, used via `--voice <name>`)

### Chinese Male 3

| Voice name | Official label | Local verdict / recommended use |
|---|---|---|
| `Zhiming` | CN 京味胡同闲聊 | **strongest colloquial feel**, Beijing accent, like real chatting; all 5 spoken-copy sentences read correctly |
| `Weiguo` | CN 说书 | strong rhythm, wide dynamics; the default pick for storytelling |
| `Junhao` | CN 欢迎关注模思智能 | bright male voice, general narration / voice-over; the first Chinese voice that worked |

### Chinese Female 3

| Voice name | Official label | Local verdict / recommended use |
|---|---|---|
| `Lingyu` | CN 深夜电台 | whispery, gentle; note **with seed 20261120 long sentences lose the tail, seed 777 is complete** |
| `Yuewen` | CN 机车 | a more dashing female voice, medium pace; RTF 2.94 (one of the faster Chinese voices on this machine) |
| `Xiaoyu` | CN 明星 | sweet, bright, general female voice; once lost the tail to a seed during a colloquial test, complete after switching seed |

### English 5 (`Trump` `Ava` `Bella` `Adam` `Nathan`)

- `Trump` (EN Trump, male), `Ava` (EN The Bitter Lesson, female), `Bella` (EN A Gentle Reminder, female), `Adam` (EN English News, male), `Nathan` (EN The Quiet Motion of the World, male).
- No English measurements were done on this machine (Chinese scenarios come first); for English output, check a short sample before going batch.

### Japanese 7 (`Soyo` `Saki` `Mortis` `Umiri` `Mei` `Anon` `Arisa`, all female)

- Not measured on this machine; `moss_tts.py` text normalization handles Chinese/English by default, so for Japanese add `--raw` or confirm the pronunciation yourself first.

## RTF Measured on This Machine (the same 55-token mixed Chinese/English sentence, 2026-11-20)

| Voice | Audio length | RTF |
|---|---|---|
| Junhao | 15.28s | 2.94 |
| Xiaoyu | 14.00s | 3.15 |
| Yuewen | 12.24s | 2.94 |
| Weiguo | 21.12s | 3.07 |
| clone (reference = a Piper voice converted to 48k) | 13.44s | 3.14 |
| Zhiming (short 18-token sentence) | 4.16s | 3.14 |

Conclusion: **every voice sits around RTF 3**, so don't choose a voice by "which one is faster"; choose by the voice itself, and estimate the elapsed time at 3× real time (1 minute of audio ≈ 3 minutes).

## Piper's 4 Chinese Voices (22.05kHz mono, used via `-m <onnx>`)

| Model file | Gender | RTF (22 Chinese characters) | Notes |
|---|---|---|---|
| `zh_CN-huayan-medium.onnx` | female | **0.19** | first choice: fastest, clear articulation |
| `zh_CN-huayan-x_low.onnx` | female | 0.15 | **16kHz**, noticeably thinner, only good for placeholder previews |
| `zh_CN-chaowen-medium.onnx` | male | 0.89 | the cold start pulls the BERT tokenizer (~8s) |
| `zh_CN-xiao_ya-medium.onnx` | female | 0.91 | same cold start as above |

Piper's limits (measured): **no cloning, no building a voice from a description, and it misreads mixed Chinese/English** ("音色工坊→音色供坊", "中英混合→中阴婚合"). For long pure-Chinese batches it is still the best answer.

## Sample Clips (real audio delivered on host 14X)

> These files live in the attachments directory of the Agent that produced them (host 14X: `sessions/attachments/8f29ee34-…/`) and may not be there on another machine; if you can't find them, run your own sample on the spot following §How to Look It Up Live + §Synthesis — don't use someone else's audio as your own acceptance evidence.

- `moss-Junhao-48k.wav` — Junhao, 11.5s (the first MOSS output that passed the SenseVoice check)
- `moss-cmp/` — Junhao / Xiaoyu / Yuewen / Weiguo on the same (mixed Chinese/English) sentence
- `moss-oral/` — Zhiming / Weiguo / Lingyu / Junhao / Xiaoyu on the same **spoken-copy** sentence (look here to judge colloquial feel)
- `piper-huayan.wav` `piper-huayan-fast.wav` `piper-chaowen.wav` `piper-xiaoya.wav` — the four Piper clips
- Raw output backups: `/data/tts/moss_cmp`, `/data/tts/moss_oral`, `/data/tts/moss_oral2` (same host)

## Cloning (`--ref`: build a voice from a reference recording)

- It is not "store one voice in a library"; audio codes are recomputed from the reference audio on every line: **reference recording 4–10 seconds, clean single speaker, no background music**, converted first with `ffmpeg -ar 48000 -ac 2`.
- Measured: using Piper's huayan audio converted to 48k as the reference, the clone comes close to the source voice at RTF 3.14 → usable, but **not as faithful as a same-language human recording** (the reference quality sets the ceiling).
- Boundary: a real person's voice needs that person's consent; a cross-language reference (a Chinese reference reading English) carries an accent.

## Choosing a Voice (the shortest path)

| Situation | Pick |
|---|---|
| mixed Chinese/English / need 48kHz / a finished piece for people to hear | MOSS: general narration `Junhao` (male), `Xiaoyu` (female); colloquial `Zhiming`; storytelling `Weiguo`; radio / gentle `Lingyu` |
| "sounds like one specific person" | cloning (needs an authorized recording) |
| pure Chinese, tens of minutes in batch, fast | Piper `huayan-medium` |
| "a voice described in one sentence" | not doable on this machine (needs VoxCPM2 + GPU, see `skills/voxcpm`) |
