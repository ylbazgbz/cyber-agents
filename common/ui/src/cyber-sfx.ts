/**
 * 赛博皮肤的操作音效：七段自合成短音，随包分发 mp3，不含第三方录音素材。
 *
 * 合成方式：对每段原形做短时谱分析，分离出正弦分量轨迹（频率 + 幅度包络）与宽带残差，
 * 再用正弦振荡器 + 噪声层重建。时长、峰值、包络与频段能量都与原形对齐，字节全部本仓自产。
 * 代码只负责「哪一下用哪一段 + 电平与限幅」。
 *
 * 素材纪律（重新生成时照这个来）：
 *   - 每段只留真正发声的部分，尾部淡出；最常按的 click 最长 0.18s，否则连点会叠糊；
 *   - 峰值按使用频率分档：click -14dBFS（一天按几百次）→ cta -8.5dBFS（主操作要重量），
 *     全都在 -14…-8.5 之间，笔记本扬声器和耳机都不炸；
 *   - 七段合计约 60KB，全部 mono 44.1k 96kbps——足够近的距离，不值得再压。
 *
 * 纪律：
 *   - 首次用户手势前不建 AudioContext（避免自动播放策略告警），但 mp3 字节先预取；
 *   - 首次 pointerdown/keydown 就把七个 buffer 解码好，后续点击零延迟；
 *   - 任何异常静默：没有音频设备、解码失败都不该影响按钮本身；
 *   - 开关存 localStorage，用户关掉后刷新仍然关着；
 *   - 事件委托挂在 window 捕获阶段（平台按钮几百个，且有些会 stopPropagation）；
 *   - 素材必须当**文件**取：内联成 `data:` 后 `fetch()` 归 CSP 的 `connect-src` 管，而那里只放行同源。
 *     2026-12-13 事故就是 click.mp3（2.8KB，低于 Vite 4KB 内联阈值）被内联——于是除它以外都有声，
 *     偏偏最常按的那一下（会话行、普通按钮）全哑。现在 mp3 在 `vite.config.ts` 里禁止内联，
 *     并且 `decodeBase64Audio()` 就地解码，双保险。
 */

import clickSrc from "./sfx/click.mp3?url";
import tabSrc from "./sfx/tab.mp3?url";
import ctaSrc from "./sfx/cta.mp3?url";
import glyphSrc from "./sfx/glyph.mp3?url";
import sendSrc from "./sfx/send.mp3?url";
import onSrc from "./sfx/on.mp3?url";
import offSrc from "./sfx/off.mp3?url";

const STORAGE_KEY = "cyber.sfx";

export function cyberSfxEnabled(): boolean {
  return localStorage.getItem(STORAGE_KEY) !== "0";
}

export function setCyberSfx(on: boolean): void {
  if (!on) voice("off");
  localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
  if (on) voice("on");
}

export type Voice = "click" | "tab" | "cta" | "glyph" | "send" | "on" | "off";

/**
 * 音色 → 素材：
 *   click 通用点击（最常用的一下）、tab 页签切换、glyph 智能体图标、
 *   send 收到新消息（备用素材）、cta 发送/主操作（最重的一下）、
 *   on 音效打开、off 音效关闭。
 */
const SOURCES: Record<Voice, string> = {
  click: clickSrc,
  tab: tabSrc,
  cta: ctaSrc,
  glyph: glyphSrc,
  send: sendSrc,
  on: onSrc,
  off: offSrc,
};

/** 总电平：素材峰值已经对齐，这里只留一点余量给叠音（连点、切页时两下会重叠）。 */
const MASTER_GAIN = 0.9;

type Ctx = AudioContext;

const buffers = new Map<Voice, AudioBuffer>();
const raw = new Map<Voice, Promise<ArrayBuffer | null>>();

/** `data:` 音频就地解码成字节：`fetch(data:…)` 会被 CSP 的 `connect-src` 拒掉。 */
export function decodeBase64Audio(src: string): ArrayBuffer | null {
  if (!src.startsWith("data:")) return null;
  const comma = src.indexOf(",");
  if (comma < 0 || !src.slice(0, comma).endsWith(";base64")) return null;
  try {
    const binary = atob(src.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  } catch {
    return null;
  }
}

function fetchBytes(kind: Voice): Promise<ArrayBuffer | null> {
  const cached = raw.get(kind);
  if (cached) return cached;
  const src = SOURCES[kind];
  const pending = src.startsWith("data:")
    ? Promise.resolve(decodeBase64Audio(src))
    : fetch(src, { cache: "force-cache" })
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .catch(() => null);
  raw.set(kind, pending);
  return pending;
}

let ctx: Ctx | null = null;
let master: GainNode | null = null;

/**
 * 总线：总电平 → 限幅。素材本身就是混好的成品，不能再串失真/滤波；
 * 只放一个阈值 -8dB、比 6:1 的压缩器当保险，防止两下叠在一起顶到削波。
 */
function bus(c: Ctx): GainNode {
  if (master) return master;
  const gain = c.createGain();
  gain.gain.value = MASTER_GAIN;
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.knee.value = 6;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;
  gain.connect(limiter).connect(c.destination);
  master = gain;
  return gain;
}

function audio(): Ctx | null {
  try {
    if (!ctx) ctx = new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** 取解码好的 buffer；没解码过就现取现解码（首次点击会比后续晚十几毫秒，仅一次）。 */
async function buffer(c: Ctx, kind: Voice): Promise<AudioBuffer | null> {
  const ready = buffers.get(kind);
  if (ready) return ready;
  const bytes = await fetchBytes(kind);
  if (!bytes) return null;
  try {
    // decodeAudioData 会「吃掉」传入的 ArrayBuffer，所以每次都复制一份，保留原件给重试。
    const decoded = await c.decodeAudioData(bytes.slice(0));
    buffers.set(kind, decoded);
    return decoded;
  } catch {
    return null;
  }
}

/** 预解码全部音色：首次手势后调用，让之后的每一次点击都零等待。 */
export async function warmCyberSfx(): Promise<void> {
  const c = audio();
  if (!c) return;
  await Promise.all((Object.keys(SOURCES) as Voice[]).map((kind) => buffer(c, kind)));
}

function play(c: Ctx, buf: AudioBuffer, gain = 1): void {
  const src = c.createBufferSource();
  src.buffer = buf;
  if (gain === 1) {
    src.connect(bus(c));
  } else {
    const quiet = c.createGain();
    quiet.gain.value = gain;
    src.connect(quiet).connect(bus(c));
  }
  src.start();
}

/** 音效只属于赛博皮肤：别的皮肤下所有入口都不发声。 */
export function skinAllowsSfx(skin: string | null | undefined): boolean {
  return skin === "cyber";
}

function voice(kind: Voice, gain = 1): void {
  // 音效属于赛博皮肤：非赛博皮肤下一次都不响（包括键盘发送、回复结束这些绕过事件委托的入口）。
  if (!skinAllowsSfx(document.documentElement.dataset.skin)) return;
  if (!cyberSfxEnabled()) return;
  const c = audio();
  if (!c) return;
  const ready = buffers.get(kind);
  if (ready) {
    try {
      play(c, ready, gain);
    } catch {
      // 音频设备被占用/策略拒绝：静默即可，按钮照常工作。
    }
    return;
  }
  void buffer(c, kind).then((buf) => {
    if (!buf) return;
    try {
      play(c, buf, gain);
    } catch {
      /* 同上 */
    }
  });
}

/** 给事件委托之外的场景编程发声（键盘发送、回复结束提示）。开关与素材纪律同上。 */
export function playVoice(kind: Voice): void {
  voice(kind);
}

/**
 * 可点元素。真控件之外还要认「整块 div 上挂 onClick」的行：目录卡片 `.tile`、会话行
 * `.session-row`、侧栏智能体 `.side-agent`——它们没有 role/标签语义，只靠类名认。
 */
const CLICKABLE = "button, a[href], [role='button'], [role='tab'], [role='menuitem'], [role='option'],"
  + " [role='switch'], summary, label, .tile, .session-row, .side-agent";

/** 按点击落点选音色，具体到通用；命中不到返回 null。 */
export function voiceFor(target: Element): Voice | null {
  if (target.closest(".tab, .tab-btn, .seg-tabs button, [role='tab']")) return "tab";
  if (target.closest(".agent-glyph, .tile-avatar, .tile-mascot")) return "glyph";
  // 发送消息用 cta（召唤载具）：最有「发射/启动」的重量；send 素材保留备用，不再挂事件。
  if (target.closest(".send:not(.stop)")) return "cta";
  if (target.closest(".primary, .new-chat, .danger")) return "cta";
  if (target.closest(CLICKABLE)) return "click";
  return null;
}

/**
 * 悬停豁免区：消息里的过程/思考类内容（思考轨迹、工具步骤、diff、运行摘要），
 * 以及对话列表与其菜单（会话行、⋮ 钮、session-menu 菜单项）——它们是扫着看/扫着选的，
 * 扫过一整片列表不该叮叮当当（用户反馈悬停太频繁）。
 * 只管悬停；真去点它们（点会话行、点菜单项）照旧有声。
 */
const HOVER_MUTE = ".run-trace, .run-tool-block, .run-diff, .run-actions, .session-row, .session-menu";

export function hoverMuted(target: Element): boolean {
  return target.closest(HOVER_MUTE) !== null;
}

/** 兜底：落点往上都是 `cursor: pointer` 就当可点（平台大量 onClick 挂在 div 上）。 */
function pointerAt(target: Element): boolean {
  for (let el: Element | null = target; el && el !== document.documentElement; el = el.parentElement) {
    if (getComputedStyle(el).cursor === "pointer") return true;
  }
  return false;
}

/** 按点击落点选音色；返回卸载函数。只有 `data-skin="cyber"` 时发声。 */
export function installCyberSfx(): () => void {
  let warmed = false;
  const warm = () => {
    if (warmed) return;
    if (!skinAllowsSfx(document.documentElement.dataset.skin)) return;
    warmed = true;
    void warmCyberSfx();
  };
  const onPointer = (event: MouseEvent) => {
    if (!skinAllowsSfx(document.documentElement.dataset.skin)) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const kind = voiceFor(target) ?? (pointerAt(target) ? "click" : null);
    if (kind) voice(kind);
  };
  /**
   * 悬停tick：扫过可点控件时低电平响一声 click。同一个可点块内部的子元素间移动不重响
   * （anchor 去重），扫过非可点区域才重置；120ms 节流防快速扫过糊成一片。
   */
  let lastHover: Element | null = null;
  let lastHoverAt = 0;
  const onPointerOver = (event: PointerEvent) => {
    if (!skinAllowsSfx(document.documentElement.dataset.skin)) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (hoverMuted(target)) {
      lastHover = null;
      return;
    }
    if (voiceFor(target) === null && !pointerAt(target)) {
      lastHover = null;
      return;
    }
    const anchor = target.closest(CLICKABLE) ?? target;
    if (anchor === lastHover) return;
    const now = performance.now();
    if (now - lastHoverAt < 120) return;
    lastHover = anchor;
    lastHoverAt = now;
    voice("click", 0.3);
  };
  // 捕获阶段：平台有些按钮会在冒泡阶段 stopPropagation，挂在冒泡上会漏掉。
  window.addEventListener("click", onPointer, true);
  window.addEventListener("pointerover", onPointerOver, true);
  // 首次手势只用来建上下文 + 解码，本身不发一声（用户没点任何可发声控件也可能走到这里）。
  window.addEventListener("pointerdown", warm, true);
  window.addEventListener("keydown", warm, true);
  return () => {
    window.removeEventListener("click", onPointer, true);
    window.removeEventListener("pointerover", onPointerOver, true);
    window.removeEventListener("pointerdown", warm, true);
    window.removeEventListener("keydown", warm, true);
  };
}
