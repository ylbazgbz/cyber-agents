import { randomUUID } from "node:crypto";

/**
 * 预览寄存器：把一段**文本形式的页面**（回答里的 ```html 代码块）变成一次真实响应，好让抽屉里的
 * `iframe` 拿到和附件预览**完全一致**的 CSP。
 *
 * 为什么不能直接用 `<iframe srcdoc>`：`srcdoc` 没有响应头，按规范继承**创建者文档**的策略。生产界面
 * 的 CSP 是 `script-src 'self'`（`static.ts`），而沙箱 iframe 是不透明源，`'self'` 永不匹配 —— 结果是
 * 代码块里的脚本、外链图片全被静默拦掉，而开发态（vite 不带那条 CSP）一切正常。这类"只有打包版才
 * 坏"的差异最难查，所以代码块预览也走服务端。
 *
 * 只在内存里：平台重启后旧链接 404，抽屉提示"重新生成"。上限与 TTL 都是为了让一次误点不会长期
 * 占内存 —— 这里存的是用户自己让 Agent 生成的内容，不落盘、不进日志。
 */
export interface PreviewEntry { id: string; html: string; name: string; createdAt: number }

const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 20;
export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

const entries = new Map<string, PreviewEntry>();

export function previewUrl(id: string, version?: string): string {
  return `/api/previews/${id}${version ? `?v=${encodeURIComponent(version)}` : ""}`;
}

/** 存一份页面，返回它的临时地址。超限抛 `RangeError`，由路由翻成 413。 */
export function createPreview(html: string, name = "preview.html"): PreviewEntry {
  const bytes = Buffer.byteLength(html, "utf8");
  if (bytes > MAX_PREVIEW_BYTES) throw new RangeError(`preview exceeds ${MAX_PREVIEW_BYTES} bytes`);
  evictExpired();
  while (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next();
    if (oldest.done) break;
    entries.delete(oldest.value);
  }
  const entry: PreviewEntry = { id: randomUUID(), html, name, createdAt: Date.now() };
  entries.set(entry.id, entry);
  return entry;
}

export function readPreview(id: string): PreviewEntry | null {
  const entry = entries.get(id);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > TTL_MS) { entries.delete(id); return null; }
  return entry;
}

function evictExpired(): void {
  const now = Date.now();
  for (const [id, entry] of entries) if (now - entry.createdAt > TTL_MS) entries.delete(id);
}

/**
 * 预览页面的 CSP。两条通道（附件 `?inline=1`、代码块寄存器、本机 HTML）共用这一份，避免"几条入口
 * 沙箱强弱不同"。
 *
 * 两档，判据只有一条：**这页是谁写的**。
 *
 * - `scripts: true`（本机 Agent 自己产出的页面）：按面板同一档放开——`allow-same-origin`（否则
 *   `localStorage`、`fetch('data.json')`、兄弟 `style.css`/`app.js` 全被拦，页面只能退化成一坨内联
 *   HTML）、`connect-src 'self'`、`worker-src`、`allow-modals`/`allow-downloads`/`allow-pointer-lock`。
 *   2026-12-06 用户明确要求「把抽屉的限制去掉」（贪吃蛇这类要键盘、要存档、要弹窗的页面原来跑不起来）。
 *   信任前提与面板相同：本机 Agent 本来就有 shell，能直接读写这台机器（见设计 32 §2）。
 * - `scripts: false`（**上传来的**页面，`direction: "in"`）：完全不透明源 + 不跑脚本 + 不发请求。
 *   它可能是从网上下载的任意 HTML，这是唯一需要防的一档，保持不变。
 *
 * 仍然守着的两条：`script-src` 只放行同源与内联（远程 CDN 脚本进不来）、`frame-ancestors 'self'`。
 */
export const PREVIEW_RICH_SANDBOX =
  "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock";

export function previewCsp(scripts: boolean): string {
  if (!scripts) {
    return [
      "sandbox",
      "default-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "media-src 'self' data: blob:",
      "script-src 'none'",
      "connect-src 'none'",
      "frame-src 'none'",
      "child-src 'none'",
      "object-src 'none'",
      "worker-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      "frame-ancestors 'self'",
    ].join("; ");
  }
  return [
    PREVIEW_RICH_SANDBOX,
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    "script-src 'self' 'unsafe-inline' blob:",
    "connect-src 'self'",
    "frame-src 'self' blob: data:",
    "child-src 'self' blob:",
    "object-src 'none'",
    "worker-src 'self' blob:",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

/** 预览响应的公共头（附件与寄存器都用它）。XFO 由调用方在 `writeHead` 前删掉。 */
export const PREVIEW_COMMON_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};
