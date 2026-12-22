import { createContext, Fragment, memo, useContext, useRef, type ReactNode } from "react";
import { splitMarkdownBlocks } from "../markdown-blocks";
import { fixSpaceTargets } from "../md-space-targets";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import type { Components } from "react-markdown";
import { Check, Copy, Eye } from "lucide-react";
import { useState } from "react";
import { useT } from "../i18n/locale";
import { activeAgentName, openCodePreview, openLocalPath, openPreviewUrl } from "../preview-store";
import { panelPageRef } from "../panel-url";
import { imageViewer } from "../image-viewer";
import { isRelativePathSrc, mediaKindOf, mediaName, mediaSrc, parseMediaSrc } from "../media-src";
import { MediaCaption } from "./MediaCaption";
import { MediaFallback } from "./MediaFallback";
import { api } from "../api";
import { previewKind } from "../preview";

/**
 * Renders assistant/user message text as GitHub-flavored Markdown. Kept as its own
 * module so any view that prints free text can share one consistent, safe renderer.
 * Raw HTML is never executed (react-markdown escapes it by default).
 *
 * `remark-breaks` makes a single newline render as a hard line break (chat semantics):
 * agents write lists as "1 …\n2 …\n3 …" without blank lines or `.`-numbered markers,
 * and plain GFM would fold that whole block into one run-on paragraph.
 */

/** One code block copy button (memoized so re-renders don't reset hover state per key). */
const CodeBlock = memo(({ language, children }: { language?: string; children?: React.ReactNode }) => {
  const t = useT();
  const [copied, setCopied] = useState(false);
  /**
   * HTML / SVG 代码块的「预览」：右边抽屉里按浏览器的方式画出来。
   *
   * 为什么这个按钮走**模块 store** 而不是 props 回调：`CodeBlock` 的渲染结果被 `blockCache` 缓存，
   * 缓存的键只有块文本。传进来的回调会被冻在缓存里的那个 element 上——切了会话再也改不掉。
   * 详见 `preview-store.ts`。
   */
  const [previewing, setPreviewing] = useState<"idle" | "busy" | "failed">("idle");
  const text = String(children ?? "").replace(/\n$/, "");
  const canPreview = language === "html" || language === "svg";
  const preview = async () => {
    setPreviewing("busy");
    try {
      await openCodePreview(text, language ?? "html");
      setPreviewing("idle");
    } catch {
      setPreviewing("failed");
      setTimeout(() => setPreviewing("idle"), 2000);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch { /* clipboard unavailable */ }
  };
  return (
    <div className="md-codeblock">
      <div className="md-codeblock-head">
        <span>{language || "code"}</span>
        <div className="md-codeblock-actions">
          {canPreview && (
            <button
              type="button"
              className="md-copy md-preview"
              onClick={() => void preview()}
              disabled={previewing === "busy"}
              aria-label={t("preview.open")}
              title={previewing === "failed" ? t("preview.failed.title") : t("preview.open")}
            >
              <Eye size={12} />
              {previewing === "failed" ? t("preview.failed.short") : t("preview.open")}
            </button>
          )}
          <button type="button" className="md-copy" onClick={() => void copy()} aria-label={t("copy.code")}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? t("copy.copied") : t("copy.copy")}
          </button>
        </div>
      </div>
      <pre><code className={language ? `language-${language}` : undefined}>{children}</code></pre>
    </div>
  );
});

/**
 * `react-markdown` 默认只放行 `https?|ircs?|mailto|xmpp`，`file:` 会被替换成空串——于是
 * "点本机路径进抽屉"那条路会静默失效（链接还在、`href` 已经是空的了）。
 *
 * 只对 file: 例外，其余一律交回默认实现：自己重写一遍协议判定就是第二张表，像 "a?b:c" 这种
 * 相对链接的边界（问号、井号、斜杠在冒号前就不算协议）抄漏一条就会把正常链接洗成空串。
 */
function transformUrl(value: string): string {
  return value.toLowerCase().startsWith("file:") ? value : defaultUrlTransform(value);
}

/** 带修饰键的点击是"我要新标签"，放行浏览器默认行为。 */
function modified(event: React.MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/** 渲染期的解码必须容错：一个坏百分号不该让整条回答崩掉（`URI malformed`）。 */
function safeDecodeHref(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 链接该不该当"本机文件"处理：绝对路径、`~/` 开头、以及带目录的相对路径。
 *
 * 页内锚点（`#x`）、带 scheme 的（`mailto:` 等）、纯文件名（`a.png`，更像是笔误）不动——
 * 只接住 Agent 真正在引用的那几种形态。
 */
function looksLikeLocalHref(href: string): boolean {
  if (!href || href.startsWith("#") || href.startsWith("/api/")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return false;
  return href.startsWith("/") || href.startsWith("~/") || href.includes("/");
}

/**
 * 回答里的视频：直接铺开、带控制条，不自动播（自动播只能静音，用户还得再找一次声音按钮）。
 *
 * 之所以是个单独组件而不是写在 `components.video` 里：**react-markdown 不渲染裸 HTML**（`<video>`
 * 在 Markdown 里会被当成文本转义），所以视频只能从 `img` 那一条路接过来（`![](...mp4)`）。
 * 写 `components.video` 只能应对 `remark-rehype` 的 raw 节点，而那种节点在当前的渲染设置下根本到不了
 * 组件层——留着就是个永远不被调用的死代码。
 *
 * `preload="metadata"`：只取时长/尺寸，几十 MB 的片子在消息列表一出现就整个拉下来是灾难；
 * 拖进度条时才按 Range 续取（两条字节通道都支持 `accept-ranges` + 单段 Range）。
 */
function MediaVideo({ src, title, onError }: { src: string; title?: string; onError?: () => void }) {
  return (
    <video
      className="md-video"
      src={src}
      controls
      playsInline
      preload="metadata"
      onError={onError}
      {...(title ? { title } : {})}
    >
      {title}
    </video>
  );
}

/** 音频同理：Markdown 只有 `![](...)` 一种媒体语法，`![](...mp3)` 得能听，不能画成一张破图。 */
function MediaAudio({ src, title, onError }: { src: string; title?: string; onError?: () => void }) {
  return (
    <audio
      className="md-audio"
      src={src}
      controls
      preload="metadata"
      onError={onError}
      {...(title ? { title } : {})}
    />
  );
}

/**
 * 当前这段 Markdown 属于哪个 Agent（相对路径的基准目录）。
 *
 * 为什么用 context 而不是一个模块级变量：渲染结果被 `blockCache` 缓存的是**元素**，组件函数要到
 * 真正渲染时才执行——比“设值→渲染→清值”晚。用模块变量的写法会拿到已经清空的值（实测：首帧
 * `src` 里就是没有 `agent`，相对路径依旧 404）。context 是渲染期读的，而且 provider 在缓存外面，
 * 同一条文本被两个 Agent 共用也只各自拿到自己的值。
 */
const MediaAgent = createContext<string>("");

/**
 * 载入失败的原因。分成四种而不是一句「失败了」：用户能做的下一步完全不同
 * （404 去改路径 / 413 去下载 / 403 去本机看 / 其它重试）。
 */
type FailureReason = "missing" | "tooLarge" | "remote";

/**
 * 回答里的一段媒体（图/视频/音频），加上失败后的降级。
 *
 * 为什么合成一个组件：这三种形态共用的东西太多了——名字、抽屉入口、失败降级后的卡片，
 * 分三处各写一遍就会漂移（音频当初就是因为没写这一支而被当成图片画成破图）。
 *
 * `kind` 的判断是两段式的（设计 34 §5）：
 * 1. 先看地址形状（`mediaKindOf`）——扩展名认得出来就直接用对的元素，不发任何请求；
 * 2. 认不出来时**先按图片画**，`onError` 再问一次服务端 meta 精判。反过来（先猜 unknown 就不画）
 *    会让没有扩展名的图全部变成卡片，而它们大多数本来能看。
 *
 * 每次失败只精判**一次**，且只取元数据（不发字节）。再失败就直接卡片——不做重试循环。
 */
function MarkdownMedia({ raw, alt, title }: { raw: string | undefined; alt?: string | undefined; title?: string | undefined }) {
  const agent = useContext(MediaAgent) || activeAgentName();
  const url = mediaSrc(raw, agent);
  const [failure, setFailure] = useState<FailureReason | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** 精判后改用的元素；`null` = 还没判出来（维持原判）。 */
  const [refined, setRefined] = useState<"video" | "audio" | "image" | "file" | null>(null);
  const judged = useRef(false);

  const name = alt || title || mediaName(raw) || "media";
  // 相对路径的基准 Agent 得从地址里反解回来，否则精判会 404（评审 B）。
  const parsed = parseMediaSrc(raw);
  const filePath = parsed?.path;
  const kind = mediaKindOf(raw);
  // 相对路径但拿不到 agent（极少的边缘：没有 provider 也没写 activeAgent）→ 不画破图，给卡片。
  if (!url && isRelativePathSrc(raw)) {
    return <MediaFallback name={alt || title || mediaName(raw) || "media"} reason="missing" />;
  }
  // 协议被 `urlTransform` 洗成空串：不画。
  if (!url) return null;
  /**
   * 抽屉入口：判据是「能不能在抽屉里打开」，不是「有没有本机路径」（评审 C 的 P0）。
   * - 本机路径 → `openLocalPath`（目录会自己进文件管理器）；
   * - http(s) → `openPreviewUrl`（先探可嵌性，拒框才开新标签）；
   * - `data:` / `blob:` → 真的没有抽屉可言，不给按钮。
   */
  const openDrawer = filePath
    ? () => { void openLocalPath(filePath); }
    : /^https?:/i.test(raw ?? "")
      ? () => { void openPreviewUrl(raw!) }
      : undefined;

  /**
   * 加载体失败：只问一次服务端「这到底是个什么」。
   *
   * 目的不是「知道它是什么」而是一个用户能接受的结局：能当视频/音频播的换元素重试，看不了的给卡片。
   * 精判失败（服务端也不确定 / 网络）→ 卡片，不再试。
   */
  const diagnose = (): void => {
    if (judged.current || !parsed) return;
    judged.current = true;
    void (async () => {
      try {
        const meta = await api.localFile.meta(parsed.path, parsed.agent);
        const next = previewKind(meta.mime);
        if (next === "video" || next === "audio") { setRefined(next); setAttempt((n) => n + 1); return; }
        if (next === "image") { setRefined("image"); setAttempt((n) => n + 1); return; }
        setRefined("file");
      } catch (error) {
        const status = (error as { status?: number }).status;
        setFailure(status === 413 ? "tooLarge" : status === 403 ? "remote" : "missing");
        setRefined("file");
      }
    })();
  };

  if (refined === "file" || failure) {
    return (
      <MediaFallback
        name={name}
        {...(failure ? { reason: failure } : {})}
        {...(parsed ? { downloadUrl: url } : {})}
        {...(openDrawer ? { onOpen: openDrawer } : {})}
        onRetry={() => { judged.current = false; setFailure(null); setRefined(null); setAttempt((n) => n + 1); }}
      />
    );
  }

  const shape = refined ?? kind;
  if (shape === "video" || shape === "audio") {
    return (
      <span className="md-figure">
        <span className="md-media-main">
          {shape === "video"
            ? <MediaVideo key={attempt} src={url} title={alt || title} onError={diagnose} />
            : <MediaAudio key={attempt} src={url} title={alt || title} onError={diagnose} />}
        </span>
        <MediaCaption name={name} {...(filePath ? { filePath } : {})} {...(openDrawer ? { onOpenDrawer: openDrawer } : {})} />
      </span>
    );
  }
  return (
    <span className="md-figure">
      <span className="md-media-main">
        <button
          type="button"
          className="md-image"
          onClick={() => imageViewer.open([{ url, name, ...(filePath ? { filePath } : {}) }])}
          aria-label={name}
        >
          <img key={attempt} src={url} alt={alt ?? ""} {...(title ? { title } : {})} loading="lazy" decoding="async" onError={diagnose} />
        </button>
      </span>
      {/* 图注在素材下方：名字 + 出口图标（没出口时 MediaCaption 自己返回 null，不用在这里再判一次）。 */}
      <MediaCaption name={name} {...(filePath ? { filePath } : {})} {...(openDrawer ? { onOpenDrawer: openDrawer } : {})} />
    </span>
  );
}

const components: Components = {
  /**
   * 回答里的图片：点一下就在大图查看器里看，进得去、放得大。
   *
   * 三件事在这里做掉：
   * - **地址改写**（`mediaSrc`）：`file:///…` 与裸绝对路径换成平台的本机文件通道。浏览器从 http 页面
   *   读不到 `file://` 的子资源，不改写的话「Agent 说图在哪」和「用户看得见」之间断着（实测见 media-src.ts）。
   * - **点开**：走模块 store `imageViewer`，不接 props。渲染结果被 `blockCache` 缓存——传回调进来会被
   *   冻在缓存里，切了会话仍然打到旧闭包（`CodeBlock` 的注释里记的就是这个坑）。
   * - **不传 `<a>` 包图**：Markdown 的 `[![img](x)](y)` 仍然保留链接（外层 `a` 会正常触发），但单张图点开
   *   不做成链接——预览器比跳走更符合「我先看看」。
   */
  img({ src, alt, title }) {
    const raw = typeof src === "string" ? src : undefined;
    // `urlTransform` 把不安全的协议洗成空串了：画一个坏图标不如什么都不画。
    if (!raw) return null;
    // 地址改写要等拿到了 agent 才能做（见 `MediaAgent`），所以放在 `MarkdownMedia` 里面算。
    return <MarkdownMedia raw={raw} alt={alt} title={title} />;
  },
  code({ className, children, ...props }) {
    const match = /language-(\w+)/.exec(className || "");
    const text = String(children ?? "");
    const isBlock = text.includes("\n");
    if (isBlock || match) {
      return <CodeBlock language={match?.[1]}>{children}</CodeBlock>;
    }
    return <code className="md-inline-code" {...props}>{children}</code>;
  },
  /**
   * 链接点开就进右侧抽屉（用户 2026-11-16：「agent 给我返回一个网址，我一点就可以在右侧预览」）。
   *
   * 三种链接：
   * - `http(s)://` → 抽屉里嵌那个页面（对方禁止被内嵌时抽屉给「在新标签打开」的出路）；
   * - `file:///abs/path` → 文件夹直接在本机文件管理器里打开，文件进抽屉预览（服务端只接受回环请求）；
   * - 其它（锚点、相对路径）→ 原样不动，别再给一个点了没反应的样子。
   *
   * 按住 Ctrl/Cmd/Shift 或中键点击时交出默认行为：那是用户明确要新标签，不该被我们拦下。
   * `target="_blank"` 保留：中键 / 右键「在新标签打开」仍然走浏览器原生那条路。
   */
  a({ href, children }) {
    if (!href) return <a>{children}</a>;
    if (href.startsWith("file://")) {
      // 解码必须容错：`file:///tmp/100%.png` 这类路径 `decodeURIComponent` 会抛 `URI malformed`，
      // 而它发生在**渲染期**——一条好端端的回答会因为里面一个百分号整段崩掉。
      const path = safeDecodeHref(href.replace(/^file:\/\//, ""));
      return <a href={href} onClick={(event) => { if (modified(event)) return; event.preventDefault(); void openLocalPath(path); }}>{children}</a>;
    }
    // 裸绝对路径 / 相对路径（`/home/a.md`、`artifacts/x.png`）：同样进抽屉，别让用户点了个死链接。
    if (!href.startsWith("http") && looksLikeLocalHref(href)) {
      const path = safeDecodeHref(href);
      return <a href={href} onClick={(event) => { if (modified(event)) return; event.preventDefault(); void openLocalPath(path); }}>{children}</a>;
    }
    if (!href.startsWith("http")) return <a href={href}>{children}</a>;
    /*
     * 平台自己的面板地址（`…/api/agents/x/panels/y/index.html`）：当网址开只会得到跨站沙箱，
     * `localStorage` / `window.origin` 全部失效。这里直接交给抽屉，它按面板那档打开（同源）。
     * 判定与 `urlTarget` 共用同一个纯函数，不另写第二套规则。
     */
    const origin = typeof location === "undefined" ? "" : location.origin;
    if (panelPageRef(href, origin)) {
      return <a href={href} onClick={(event) => { if (modified(event)) return; event.preventDefault(); void openPreviewUrl(href); }}>{children}</a>;
    }
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        onClick={(event) => { if (modified(event)) return; event.preventDefault(); void openPreviewUrl(href); }}
      >
        {children}
      </a>
    );
  },
  /**
   * 表格外面套一层横向滚动壳：宽表（4 列以上）在 1080px 列宽里会溢出，裸 `<table>`
   * 想横向滚动只能写成 `display:block`，那会让窄表不再铺满列宽、滚动偏移还会跟
   * 首列的 `padding-left:0` 打架。这层壳把滚动交给容器，表格自己仍是真正的表格盒。
   */
  table({ children }) {
    return <div className="md-table-scroll"><table>{children}</table></div>;
  },
};

/**
 * 逐块渲染结果的缓存。
 *
 * 流式回答时每个 delta 都让这条消息整段重渲染；不分块的话，`react-markdown` 每次都要把**全文**
 * 重新解析一遍（实测 10KB 正文一次 40–70ms，正文越长越慢），于是「回答越长、输入越滞」。按块
 * 切开之后只有正在追加的最后一块需要重新解析，前面的块直接命中这里。
 *
 * 键就是块的原文：同样的块永远得到同样的渲染结果，跨消息、跨会话切换都能复用。
 */
const blockCache = new Map<string, ReactNode>();
/** 上限只为别让一次长会话把内存顶起来；超了就整表清空（命中率会自己回来）。 */
const BLOCK_CACHE_MAX = 4000;

function renderBlock(text: string, agent: string): ReactNode {
  // 键必须带 agent：相对路径的地址是按 agent 拼的，不带的话切了 Agent 会命中上一份烘死的 element。
  const key = agent ? `${agent}\n${text}` : text;
  const hit = blockCache.get(key);
  if (hit !== undefined) return hit;
  const node = (
    <MediaAgent.Provider value={agent}>
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components} urlTransform={transformUrl}>
        {fixSpaceTargets(text)}
      </ReactMarkdown>
    </MediaAgent.Provider>
  );
  if (blockCache.size >= BLOCK_CACHE_MAX) blockCache.clear();
  blockCache.set(key, node);
  return node;
}

const MarkdownBlock = memo(({ text, agent }: { text: string; agent: string }) => <>{renderBlock(text, agent)}</>);

/**
 * 不走块缓存的渲染（预览抽屉专用）。
 *
 * `blockCache` 缓存的是**渲染好的 element**，键只有块文本：抽屉里的大段 Markdown 与对话里某段
 * 一字不差时会命中同一条，拿回来的 element 带着当时那份 props（例如代码块里冻住的回调）。
 * 抽屉一次只渲染一份文档、也没有逐分片重渲，不需要这层缓存。
 */
export const MarkdownUncached = memo(({ text, agent }: { text: string; agent?: string }) => (
  <MediaAgent.Provider value={agent || activeAgentName()}>
    <div className="md-body">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components} urlTransform={transformUrl}>{fixSpaceTargets(text)}</ReactMarkdown>
    </div>
  </MediaAgent.Provider>
));

export const Markdown = memo(({ text, agent }: { text: string; agent?: string }) => {
  // `agent` 参与缓存键：相对路径要按它拼（见 `renderBlock`）。
  const active = agent || activeAgentName();
  return (
    <div className="md-body">
      {splitMarkdownBlocks(text).map((block, index) => (
        // 块文本已包含分隔空行；用下标做 key 是安全的——块只会从尾部增长或整体替换。
        <Fragment key={index}><MarkdownBlock text={block} agent={active} /></Fragment>
      ))}
    </div>
  );
});
