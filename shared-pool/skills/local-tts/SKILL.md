---
name: local-tts
version: 1.1.0
category: domain
level: L1
description: A voice synthesis path that actually works on machines with no NVIDIA GPU / CPU only: Piper (22.05k, Chinese-only batches, RTF 0.15~0.9) and MOSS-TTS-Nano (48k stereo, mixed Chinese-English, 18 built-in voices, cloneable, RTF≈3), with on-machine ASR transcription to check the content. Use this Skill when the user says "synthesize a clip / need mixed Chinese-English / want 48kHz / clone this voice / which voices are available / batch out narration" and the machine has no usable GPU; "describe a voice in one sentence and create it" is VoxCPM2's job (needs a GPU).
inputs:
  - Text (what to read out; Chinese / mixed Chinese-English)
  - Optional: voice name (one of MOSS's 18 built-in voices, see knowledge/wiki/tts/voice-catalog.md)
  - Optional: reference recording, 4~10 seconds of clean speech (for cloning; must be converted to 48k first, and requires the speaker's own authorization)
  - Optional: seed (default 20261120; change the seed when a long sentence gets truncated)
outputs:
  - wav: MOSS = 48kHz stereo PCM_16; Piper = 22.05kHz mono PCM_16
  - Verification verdict: the ASR transcript (the only evidence of "read right / read wrong"), not a self-reported success
dependencies:
  - Piper's venv (host 14X: /data/tts/venv, Python 3.12 + piper-tts + the torch-free g2pW front end)
  - MOSS's venv (host 14X: /data/tts/venv-moss, torch cpu + pynini + wetext; **no pip**)
  - MOSS's own entry point /data/tts/moss_tts.py and source /data/tts/moss-src (with 730MB ONNX weights)
  - ASR: on host 14X use /home/u/apps/wy-voiceinput (SenseVoice-Small ONNX, ships its own venv); don't download a whisper-family model separately
next_skills:
  - job-ops
  - peer-collab
---

# CPU-Only Voice Synthesis (Piper / MOSS-TTS-Nano)

## 0. Know the Machine First, Don't Copy Someone Else's RTF and Paths

This Skill comes from "host 14X", a machine with **no NVIDIA GPU / CUDA** (`/data/tts` already has the installs in place). On another machine, run the three probes first and install only what is missing; do **not** reinstall from memory:

```sh
nvidia-smi 2>/dev/null | head -3          # output here = there is a GPU; prefer VoxCPM2 (skills/voxcpm)
ls -d /data/tts/{venv,venv-moss,moss_tts.py} 2>/dev/null   # where the engines are installed
ls /home/u/apps/wy-voiceinput 2>/dev/null               # whether the ASR checker is there
```

Models and venvs always go on the data disk (`/data`), never on the root partition.

| Engine | Sample rate / channels | Local RTF | Cloning | Mixed Chinese-English | License |
|---|---|---|---|---|---|
| Piper `huayan-medium` | 22.05k mono | **0.19** (fastest) | No | **No** ("voice workshop" gets read as "voice supply workshop") | GPL-3.0 |
| MOSS-TTS-Nano built-in voices | **48k stereo** | ≈**3.0** | Yes (built-in voice / `--ref`) | mostly right; English words still distort | Apache-2.0 |

In one line, how to choose: **lots of Chinese-only narration and you want speed → Piper; want 48kHz / mixed Chinese-English / a specific voice → MOSS; want "describe a voice and create it" → not possible on this machine (needs a GPU).**

## 1. Voice Catalog (check the catalog every time; don't invent names from memory)

- Full catalog (the 18 built-in voices' style, measured RTF, colloquialness ranking) + voice selection decision table: `knowledge/wiki/tts/voice-catalog.md`
- Look it up live (the single source of truth; names change with model versions):

```sh
cd /data/tts && venv-moss/bin/python -c "
import sys; sys.path.insert(0,'/data/tts/moss-src')
from pathlib import Path
from ort_cpu_runtime import OrtCpuRuntime
rt=OrtCpuRuntime(model_dir=Path('/data/tts/moss-src/models/MOSS-TTS-Nano-100M-ONNX'),thread_count=4,sample_mode='fixed')
[print(v['voice'],'|',v['display_name'],'|',v['group']) for v in rt.list_builtin_voices()]"
```

Piper has only 4 Chinese models (`ls /data/tts/piper/voices/*.onnx`): `huayan-medium` (female, first choice), `huayan-x_low` (16k lightweight), `chaowen-medium` (male), `xiao_ya-medium` (female).

## 2. Synthesis (measured working commands)

```sh
# MOSS: one process takes several --voice / several --ref and runs them all in a single load; no shell loop (each load ~10s)
cd /data/tts && venv-moss/bin/python moss_tts.py --out /abs/out --wetext \
  --voice Zhiming --voice Weiguo --text "text to read"

# cloning: the reference audio must first be converted to 48kHz stereo (the script takes the waveform as-is and does not resample; anything not 48k fails silently)
ffmpeg -y -i ref.mp3 -ar 48000 -ac 2 /tmp/ref48k.wav
cd /data/tts && venv-moss/bin/python moss_tts.py --out /abs/out --wetext --ref /tmp/ref48k.wav --text "..."

# Piper: stdin must end with a newline (otherwise wave.Error: # channels not specified)
printf "text to read\n" | /data/tts/venv/bin/piper -m /data/tts/piper/voices/zh_CN-huayan-medium.onnx -f /abs/out/piper.wav
```

Key points:

- `--wetext` uses the official WeTextProcessing (`128 yuan → one hundred twenty-eight yuan`); when the FST cache (`~/.cache/wetextprocessing/`) already exists it adds only 2s, the first run about 60s.
- `--seed` defaults to 20261120. **Long sentences get truncated (the tail is dropped) → re-run with another seed**, e.g. `--seed 777`.
- `--jobs` 8 vs 16 barely differs (2.94 vs 3.14): the bottleneck is autoregressive decoding; more cores do not make it faster.
- Long batches (RTF≈3, 1 minute of audio takes about 3 minutes) → register a background job; don't wait in the foreground until it times out (`skills/job-ops`).

## 3. Acceptance (mandatory; don't self-report success)

```sh
ffprobe -v error -show_entries stream=sample_rate,channels -show_entries format=duration -of default=nw=1 out.wav
# MOSS should be sample_rate=48000 channels=2; Piper should be 22050 channels=1

# content check: on-machine ASR (convert anything not 16k to 16k mono first)
/home/u/apps/wy-voiceinput/venv/bin/python /home/u/apps/wy-voiceinput/test/asr.py out.wav
```

Criterion: the transcript matches the source **sentence by sentence** (unit-reading differences such as how "kHz" is spoken are allowed); if it does not match, it was read wrong → change the seed / switch the voice / split into shorter sentences; **do not deliver**.

Measured baseline (the same sentence "Hello, welcome to the voice workshop, mixed Chinese-English test once.", 2026-11-20): MOSS×Zhiming mostly correct (English words distort); Piper huayan transcribes it with wrong characters ("ying-se gong-fang / zhong-ying hun-pai") — clearly misread.

## 4. Traps (high-frequency; the full 16 are in knowledge/wiki/voxcpm2/piper-vs-moss-tts-nano.md)

1. **The MOSS venv has no pip**: `uv pip install --python /data/tts/venv-moss/bin/python --index-url https://mirrors.aliyun.com/pypi/simple/ <pkg>`.
2. **Don't install g2pw's torch dependency**: Piper uses its bundled `piper/g2pw_onnx.py` and only needs the 3 lookup-table json files from the `g2pw` package (already copied into `piper/voices/g2pW/`); `pip install piper-tts[zh]` is what pulls the full Chinese front end.
3. **Check the byte count of downloaded models**: when the mirror hands over a half package, onnxruntime reports `INVALID_PROTOBUF`; compare with the official size using `stat -c%s`.
4. **A reference audio that is not 48k fails silently**: convert with ffmpeg first; the script reports no error but the voice comes out wrong.
5. **Sentence-final particles are a weak spot**: "ma / ne / bei" get read as "ma / le"; colloquialness comes from the voice itself (Beijing accent / storytelling / radio), not from the particles.
6. **Don't download ASR twice**: probe the machine for an existing ASR per §0 first; someone once downloaded faster-whisper by mistake and wasted 10 minutes.

## 5. Boundaries

- Never clone a voice without authorization; a real person's voice needs their own consent, and the delivery must be labelled "AI-generated".
- No music / sound effects / singing, and no voiceprint forensics.
- No "describe a voice in one sentence and create it" — that is VoxCPM2's job (needs a GPU); on this machine you can only pick a built-in voice or supply a reference recording.

## 6. Version

- 1.1.0 (2026-11-20): promoted from single-machine practice on "host 14X" to a Shared Pool Skill; added the §0 machine probe; paths / RTF now cite their source.
- 1.0.0 (2026-11-20): Piper + MOSS dual-engine flow, live voice lookup, ASR acceptance, 6 high-frequency traps.
