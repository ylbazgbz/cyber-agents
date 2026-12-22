# Knowledge Log

## 2026-08-26 二元分工机制沉淀
- 从历史工作流沉淀核心运行模式为 concepts/agent-executes-script-judges.md
- 核心机制：Agent 负责执行与方法论，脚本/Gate 负责逐步验收；不达标同会话修复并重查。

## 2026-08-26 机制评审与二元分工对齐
- 完成执行入口、配置单一来源、会话续接、Experience/Evaluation 记录等机制修复。

## 2026-08-27 Pi Runtime 知识入库
- 入库 Pi Runtime 架构与集成分析。

## 2026-08-27 TypeScript Workflow 实现
- 完成 TypeScript Workflow 原型与 Pi SDK 集成探索。

## 2026-10-31 Workflow 机制升到 spec 3（2 动作 × 4 判定）
- 工作流写法统一为 `spec: 3`：动作只有 run/skill，判定只有 exit/ai/panel/human；写错键、skill 缺 outputs、检查名不存在均在加载期报错。
- 平台自带 `platform check|commit|rollback`，检查项 7 个；判据库内置 7 条，可在 `<agent>/criteria/*.yaml` 扩展。
- 提交 ⊆ 写集、历史只追加、定义改动即作废、失败即回退由引擎负责；写集由 `writeset: human|panel` 决定。
- 旧方言（无 spec）继续支持但只读兼容；`skills/workflow-ops` 升到 3.0.0，附迁移映射表。

## 2026-11-20 新增技能 local-tts（纯 CPU 出音频）+ 音色清单知识
- 来源：宿主 14X 单机实践（无 GPU，Piper 安装在 `/data/tts`、MOSS-TTS-Nano 随后落地并实测），由音色工坊贡献入池。
- 技能：`skills/local-tts`（池根）——Piper/MOSS 选路表、音色现查命令、合成命令、ASR 转写验收口径、6 条高频坑、§0 换机探测。
- 知识：`knowledge/wiki/tts/voice-catalog.md`（MOSS 18 内置音色 + Piper 4 个 + 克隆 + 选音色决策表，标了来源与置信度）。
- 池 v33→v34。

---

## 2026-12-19 新增知识：A2A 协议（出站 + 入站）
- 来源：平台源码 `common/engine/a2a/`、`common/server/routes/a2a.ts`（2026-12-19 核对行号），加单机与家里 14X ↔ 办公室 office-host 跨机实测。
- 知识：`knowledge/wiki/platform/a2a-protocol.md` —— 出站/入站端点、Bearer 鉴权与默认关、v0.3 线格式 + v1.0 方法名兼容、ssh -R/-L 跨机配方、限制与测试出处。
- 池 v56→v57。
