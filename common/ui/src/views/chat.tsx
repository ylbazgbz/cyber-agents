import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AlertTriangle, Bot, Brain, Check, ChevronDown, ChevronUp, Download, Eye, FileText, Paperclip, RefreshCw, Send, Sparkles, Square, X } from "lucide-react";
import type { LiveSegment, PermissionPreset, Session, SessionAttachment, SessionMessage, SessionUsage, ThinkingEffort, WorkflowRun } from "../types";
import { api, attachmentUrl } from "../api";
import { sameJson } from "../data-equality";
import { PeerPanel } from "../peer/PeerPanel";
import { JobsPanel } from "../jobs/JobsPanel";
import { connectionStatus, isReportAbandonment, isServerRestartInterruption, isSystemReportCancellation, isUserCancellation, subscribeConnection } from "../connection";
import { Markdown } from "../components/Markdown";
import { CopyButton } from "../components/CopyButton";
import { PreviewDrawer } from "../components/PreviewDrawer";
import { ImageViewer } from "../components/ImageViewer";
import { MediaCaption } from "../components/MediaCaption";
import { isPreviewable, previewKind } from "../preview";
import { previewStore, shouldClosePreviewForSession } from "../preview-store";
import { imageViewer } from "../image-viewer";
import { splitAssistantText } from "../message-split";
import { splitTurnText } from "../toolPreview";
import { turnDurationLabel } from "../turnDuration";
import { newQueueId, type QueuedSend } from "../sendQueue";
import { playVoice } from "../cyber-sfx";
import { draftAttachmentsKey as attachmentsDraftKeyOf, readDraftAttachments, writeDraftAttachments } from "../composer-draft";
import { wantsUrgentDelivery } from "../urgency";
import { decideStick } from "../chat-scroll";
import type { JobCounts } from "../jobActivity";
import { awaitingReplyExecutionId, liveTraceOwner, liveTurnSegments, subscribeUsagePush, turnStartAt, type LiveTurns } from "../live";
import { formatDuration, runStage } from "../runActivity";
import { currentLocale, type MsgKey } from "../i18n";
import { describeError, productErrorMessage } from "../error-text";
import { runtimeLabel } from "../catalog";
import { useT } from "../i18n/locale";
import { formatTime } from "../i18n/format";
import { TraceBlocks } from "./TraceBlocks";
import { MicButton } from "../components/MicButton";
import { ModelPicker } from "../components/model-picker";
import type { ProviderGroup } from "../catalog";

interface ChatProps {
  session: Session | null;
  /**
   * The tab is still finding out which session it shows.
   *
   * `session === null` means two very different things: "this agent has no conversation yet" (show
   * the empty state, offer 新对话) and "the answer has not arrived yet". Without this flag the second
   * one renders as the first — which is why opening an agent, or reloading the page after a restart,
   * briefly flashed a brand-new conversation before the real one appeared.
   */
  loading?: boolean;
  /**
   * 会话的全部过程投影，**按执行分桶**（见 ../live 的 `LiveTurns`）：思考/工具/插话按 Runtime
   * 发出的顺序排列，每个桶只属于一轮。界面按 `message.executionId` 把它们挂到各自那条回复上，
   * 从不反过来推断 Runtime 做了什么。
   */
  turns?: LiveTurns;
  /**
   * 会话权限档，只给两档：`read-only`（只读）与 `danger-full-access`（完全访问）。
   *
   * 三档里的 `workspace-write` 对没有路径沙箱的运行时（pi-sdk）与「完全访问」等价，摆出来等于宣称一个
   * 不存在的隔离；对真有沙箱的运行时它又是另一个东西 —— 两档消除了这种「同名不同义」。默认即「完全访问」
   * （见 permissions.ts 的 `DEFAULT_PERMISSION_PRESET`）：一个要动手干活的智能体默认得够得着工作区外
   * 的文件与命令，要收敛时由用户主动切「只读」。
   */
  permission: PermissionPreset;
  onPermissionChange: (preset: PermissionPreset) => void | Promise<void>;
  /** Request modalities the session's model is known to accept; undefined means unknown. */
  modelInput?: string[];
  /** Current thinking level; a session always runs at a concrete level. */
  thinkingEffort: ThinkingEffort;
  onThinkingChange: (effort: ThinkingEffort) => void | Promise<void>;
  /**
   * 模型选择器：放在输入框右下角、与思考档同一排。
   *
   * 页头只回答「这条会话绑的是哪个运行时」；模型是发消息时最常改的东西，应该离手更近——
   * 页头那个位置与用户敲字的地方隔了一整个对话区。没有可选项（运行时不在、目录没回来）时不给这份 prop。
   */
  modelPicker?: {
    groups: ProviderGroup[];
    value?: string;
    currentLabel: string;
    disabled?: boolean;
    onSelect: (modelId: string) => void;
  };
  onSend: (text: string, attachments?: Array<{ id: string; name: string }>, interrupt?: boolean) => Promise<boolean>;
  onAbort: () => void;
  onNew: () => void;
  /**
   * 正在跑的这轮是不是平台自己起的（后台任务结果汇报、重启后续跑）。
   *
   * 只用来说明**停止键停的是什么**、以及计时从哪算起：这类轮次没有 user 消息当锚，从转录反推
   * 会得到「上一轮发言到现在」。别再拿它另造一个状态徽标——同一个事实在两个地方各画一遍，
   * 正是之前界面变乱的原因。
   */
  systemTurn?: boolean;
  /**
   * 刚刚结束、但转录可能还没刷回来的一轮 executionId（见 App 的 `finishedTurns`）。
   *
   * 终态时服务端已经清空 activeExecutionId；没有用户消息当锚的平台轮只能靠它找到自己刚流出来的
   * 过程与正文，否则会先消失、等刷新回来再从下面跳出来（刷新失败则一直不显示）。
   */
  finishedExecutionId?: string;
  /** 当前会话的排队消息（App 级管理：离开对话页后仍会继续发）。 */
  queued?: QueuedSend[];
  onEnqueue?: (item: QueuedSend) => void;
  onDropQueued?: (itemId: string) => void;
  /**
   * 这个智能体还没结束的后台任务（数量 + 逐条标题）。
   *
   * 放在输入框正上方而不是侧栏：Agent 说「任务在后台跑着」时，用户的眼睛在对话框里，
   * 角标要出现在他正看的地方。这里只说「有几条、叫什么」，Job 的 id 永远不给用户看。
   */
  jobs?: JobCounts;
  /**
   * 这个智能体的工作区。只影响**显示**：过程块里的绝对路径写成相对路径（`artifacts/x.md`），
   * 命令与工具参数里的完整原文仍在展开后的详情里（见 `path-display.ts`）。
   */
  root?: string | null;
  /**
   * 这个智能体挂着密码。
   *
   * 只给抽屉用：附件与面板的字节要过服务端那道锁，而 `iframe` 带不了 `x-agent-token`，也不能把令牌拼进
   * 地址（被预览的页面读得到 `location.href`）——只能降级成一句说明 + 在新标签里打开（设计 31 §11）。
   */
  agentLocked?: boolean;
}

/** Platform levels; each Runtime maps them onto its own native reasoning levels. */
/**
 * 两档，不是三档。中档 `workspace-write` 在不同运行时含义不同（pi-sdk 上等于完全访问），无法诚实地
 * 用一个标签表达；只读与完全访问则处处成立 —— 只读靠收窄工具集实现，完全访问就是平台默认。
 */
const PERMISSION_OPTIONS = [
  { value: "read-only", labelKey: "chat.permission.readOnly", descriptionKey: "chat.permission.readOnly.desc", icon: Eye },
  { value: "danger-full-access", labelKey: "chat.permission.full", descriptionKey: "chat.permission.full.desc", icon: AlertTriangle },
] as const satisfies ReadonlyArray<{ value: PermissionPreset; labelKey: MsgKey; descriptionKey: MsgKey; icon: typeof Eye }>;

const DEFAULT_THINKING_EFFORT: ThinkingEffort = "medium";
const THINKING_OPTIONS = [
  { value: "off", labelKey: "chat.thinking.off", descriptionKey: "chat.thinking.off.desc" },
  { value: "low", labelKey: "chat.thinking.low", descriptionKey: "chat.thinking.low.desc" },
  { value: "medium", labelKey: "chat.thinking.medium", descriptionKey: "chat.thinking.medium.desc" },
  { value: "high", labelKey: "chat.thinking.high", descriptionKey: "chat.thinking.high.desc" },
  { value: "max", labelKey: "chat.thinking.max", descriptionKey: "chat.thinking.max.desc" },
] as const satisfies ReadonlyArray<{ value: ThinkingEffort; labelKey: MsgKey; descriptionKey: MsgKey }>;

/** Format a timestamp as a compact clock time（跟随界面语言：`14:05` / `2:05 PM`）。 */
function formatClock(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return formatTime(parsed, currentLocale());
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Whether a browser can render this type on its own. Everything else has no in-browser viewer, so
 * "opening" it means handing it to the OS: the click downloads instead of opening a blank tab that
 * flashes and vanishes.
 */
/**
 * 浏览器自己能放出来吗——**只留“能不能开新标签”这一条用途**。
 *
 * 以前这张白名单还包括“这个类型要不要当文件卡片”，于是和 `preview.ts` 的 `previewKind` 悬着两张表。
 * 现在“怎么画”一律走 `previewKind`（唯一的判定点），这里只剩一件事：不交给下载时，新标签能不能打开它。
 */
function opensInBrowser(mime: string): boolean {
  return previewKind(mime) !== "unsupported";
}

/**
 * One attachment chip.
 *
 * 图片在消息里不走这个形状了（见 `MessageAttachment`：直接铺开看），这里剩下的用途是**输入框上方的
 * 待发送附件**和**消息里的非图片文件**。
 *
 * 两种入口的差别只有主区点击行为：给了 `onOpen` 就交给它（消息里的文件走「本机软件打开」），没给就
 * 保持锚点语义——浏览器能渲染的开新标签，其余按下载。右侧那个按钮永远只下载。
 */
function AttachmentChip({ attachment, sessionId, onRemove, onOpen, actionLabel }: { attachment: SessionAttachment; sessionId: string; onRemove?: () => void; onOpen?: () => void; actionLabel?: string }) {
  const t = useT();
  const url = attachmentUrl(sessionId, attachment.id, attachment.direction);
  const isImage = attachment.mime.startsWith("image/");
  const inline = opensInBrowser(attachment.mime);
  const action = actionLabel ?? (onOpen ? t("chat.attachment.openWithApp") : inline ? t("chat.attachment.open") : t("chat.attachment.download"));
  const body = (
    <>
      {isImage
        ? <img className="attachment-chip-thumb" src={url} alt="" loading="lazy" />
        : <span className="attachment-chip-icon" aria-hidden="true"><FileText size={16} /></span>}
      <span className="attachment-chip-text">
        <span className="attachment-chip-name" title={attachment.name}>{attachment.name}</span>
        <span className="attachment-chip-size">
          {formatBytes(attachment.size)}{attachment.direction === "out" ? t("chat.attachment.out") : ""}
        </span>
      </span>
    </>
  );
  return (
    <div className={`attachment-chip ${isImage ? "is-image" : "is-file"} ${attachment.direction}`}>
      {onOpen
        ? <button type="button" className="attachment-chip-main" onClick={onOpen} title={`${action} ${attachment.name}`} aria-label={`${action} ${attachment.name}`}>{body}</button>
        : <a
          className="attachment-chip-main"
          href={url}
          {...(inline ? { target: "_blank", rel: "noopener noreferrer" } : { download: attachment.name })}
          title={`${action} ${attachment.name}`}
          aria-label={`${action} ${attachment.name}`}
        >{body}</a>}
      <a
        className="attachment-chip-action"
        href={url}
        download={attachment.name}
        title={t("chat.attachment.download")}
        aria-label={`${t("chat.attachment.download")} ${attachment.name}`}
      ><Download size={14} /></a>
      {onRemove && (
        <button type="button" className="attachment-chip-action remove" aria-label={t("chat.attachment.remove", { name: attachment.name })} onClick={onRemove}>
          <X size={13} />
        </button>
      )}
    </div>
  );
}

/**
 * 消息里的一个附件：图片直接铺在气泡里，其它类型交给本机软件打开。
 *
 * 以前图片在这张列表里也只是一个 34×34 的方块，等于「传上去了，但你看不到」——图片是唯一一类
 * 用户真正想一眼看到内容的东西，所以它单独一条路：内联显示 + 点击看原图（灯箱在 `Chat` 里）。
 *
 * 文件走 `openAttachment`：系统默认程序打不开（没关联程序 / 无桌面）就**自动下载并说一句**，
 * 不能点了没反应。
 */
function MessageAttachment({ attachment, sessionId, agent, siblings }: { attachment: SessionAttachment; sessionId: string; agent: string; siblings: SessionAttachment[] }) {
  const t = useT();
  const [hint, setHint] = useState<string | undefined>(undefined);
  const url = attachmentUrl(sessionId, attachment.id, attachment.direction);
  const download = (): void => {
    const link = document.createElement("a");
    link.href = url;
    link.download = attachment.name;
    link.click();
  };
  /**
   * 打开右侧抽屉看这一份。定义在所有早返回之前：图片/视频/音频三条分支都要用它做图注入口。
   *
   * 只对能预览的类型有意义（Office/压缩包进了抽屉也只能看到「读不了」），所以按钮那边用
   * `isPreviewable` 把住。
   */
  const openPreview = (): void => previewStore.open({
    source: "attachment",
    sessionId,
    agent,
    id: attachment.id,
    name: attachment.name,
    mime: attachment.mime,
    direction: attachment.direction,
  });
  /**
   * 图片：铺开看，点一下进大图查看器。
   *
   * 查看器拿的是**同一条消息里的所有图片**：这样左右方向键能在这一组里翻，不用退回对话再点下一张。
   * 本来只有一个本地 state 的灯箱。现在改走模块 store（`image-viewer.ts`）：富文本里的图也要能点开，
   * 而 `Markdown` 的渲染结果被缓存、传回调进去会被冻住。
   */
  if (previewKind(attachment.mime) === "image") {
    const album = siblings.filter((item) => previewKind(item.mime) === "image");
    const mine = { url, name: attachment.name };
    const open = (): void => {
      const images = album.map((item) => ({ url: attachmentUrl(sessionId, item.id, item.direction), name: item.name }));
      const index = Math.max(album.findIndex((item) => item.id === attachment.id), 0);
      imageViewer.open(images, index);
    };
    return (
      <figure className="message-image">
        <span className="message-image-main">
          <button type="button" className="message-image-open" onClick={open} aria-label={t("chat.image.view", { name: attachment.name })}>
            <img src={mine.url} alt={attachment.name} loading="lazy" />
          </button>
        </span>
        <MediaCaption
          name={attachment.name}
          sizeText={`${formatBytes(attachment.size)}${attachment.direction === "out" ? t("chat.attachment.out") : ""}`}
          downloadUrl={url}
          onOpenDrawer={openPreview}
        />
      </figure>
    );
  }
  /**
   * 视频与音频：也铺在消息里、带控制条。
   *
   * 以前它们只以文件卡片的形状存在（要么进抽屉、要么交给本机软件），用户想“听/看一眼产出” 得先点一下
   * 才知道里面是什么。两类的控件尺寸不一样，所以分开画；共性是不自动播（自动播只能静音）。
   * 视频不设 `preload="auto"`：几十 MB 的片子不能因为它在消息列表里就把整条拉下来，`metadata` 足够
   * 拿到时长与首帧，拖进度条时服务端按 Range 续取。
   */
  const kind = previewKind(attachment.mime);
  if (kind === "video" || kind === "audio") {
    return (
      <figure className={`message-media ${kind}`}>
        <span className="message-media-main">
          {kind === "video"
            ? <video src={url} controls playsInline preload="metadata" onError={() => setHint(t("chat.media.failed"))}>{t("chat.media.noVideo")}</video>
            : <audio src={url} controls preload="metadata" onError={() => setHint(t("chat.media.failed"))} />}
        </span>
        <MediaCaption
          name={attachment.name}
          sizeText={`${formatBytes(attachment.size)}${attachment.direction === "out" ? t("chat.attachment.out") : ""}`}
          downloadUrl={url}
          onOpenDrawer={openPreview}
        />
        {hint && <div className="attachment-hint">{hint}</div>}
      </figure>
    );
  }
  const open = async (): Promise<void> => {
    setHint(undefined);
    try {
      const result = await api.sessions.openAttachment(sessionId, attachment.id, attachment.direction);
      if (result.opened) return;
      download();
      // 「不是你本机的页面」「这类文件不交给桌面程序」「这台机器没有能打开它的程序」是三件事，
      // 说清是哪一种（以前一律说最后那种，用户以为装的程序坏了）。
      setHint(t(result.reason === "remote"
        ? "chat.attachment.remoteDownload"
        : result.reason === "not-openable"
          ? "chat.attachment.notOpenable"
          : "chat.attachment.openedAsDownload"));
    } catch {
      // 接口本身不可用（旧版服务端 / 网络）——退化成和以前一样的下载，别让点击变成静默失败。
      download();
      setHint(t("chat.attachment.openedAsDownload"));
    }
  };
  /**
   * 能在这里看的类型，主区点击先开右侧抽屉（一边聊一边看）；「用本机软件打开」留在下载按钮旁边
   * 的行为不变（抽屉里也有这一项）。看不了的（Office、压缩包）仍然走系统程序。
   */
  const previewable = isPreviewable(attachment.mime);
  return (
    <div className="message-attachment-file">
      <AttachmentChip
        attachment={attachment}
        sessionId={sessionId}
        onOpen={previewable ? openPreview : () => void open()}
        actionLabel={previewable ? t("preview.open") : undefined}
      />
      {hint && <div className="attachment-hint">{hint}</div>}
    </div>
  );
}

/** sessionStorage 在部分隐私模式下光取用就抛错，取不到就当没有草稿。 */
const draftStorage = (): Storage | null => {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
};

export function Chat({ session, loading, turns, permission, onPermissionChange, modelInput, thinkingEffort, onThinkingChange, modelPicker, onSend, onAbort, onNew, systemTurn = false, finishedExecutionId, queued = [], onEnqueue, onDropQueued, jobs, root = null, agentLocked = false }: ChatProps) {
  const t = useT();
  const [input, setInputState] = useState("");
  /**
   * 草稿按会话存 sessionStorage：发布/重启后页面会自动刷新一次去拿新界面，不能把用户正在
   * 敲的半句话弄丢。函数名保持 `setInput`，调用处不用改。
   */
  const draftKey = session ? `cyber-agents:draft:${session.id}` : null;
  const setInput = (value: string): void => {
    setInputState(value);
    if (!draftKey) return;
    try { if (value) sessionStorage.setItem(draftKey, value); else sessionStorage.removeItem(draftKey); } catch { /* 隐私模式等：忽略 */ }
  };
  /**
   * 附件也按会话存一份草稿：粘贴/选中的文件上传后字节就落进了会话目录，附件表只剩元数据，
   * 存进 sessionStorage 就能在 `Chat` 被整个卸载后再读回来（切页面、切会话都会卸载）。
   * 没有这一步时，文字草稿能恢复、附图却凭空消失——2026-12-13 用户报的正是这个。
   */
  const draftAttachmentsKey = attachmentsDraftKeyOf(session?.id ?? null);
  const [attachments, setAttachmentsState] = useState<SessionAttachment[]>([]);
  /** 与 state 同步的当前值：存储要在同一次点击里写完，不能等下一次渲染读到旧值。 */
  const attachmentsRef = useRef<SessionAttachment[]>([]);
  const setAttachments = (update: SessionAttachment[] | ((prev: SessionAttachment[]) => SessionAttachment[])): void => {
    const next = typeof update === "function" ? update(attachmentsRef.current) : update;
    attachmentsRef.current = next;
    setAttachmentsState(next);
    writeDraftAttachments(draftStorage(), draftAttachmentsKey, next);
  };
  useEffect(() => {
    if (!draftKey) { setInputState(""); setAttachments([]); return; }
    try { setInputState(sessionStorage.getItem(draftKey) ?? ""); } catch { setInputState(""); }
    // 附件按会话分开存：切走再切回来能接着发，换了会话也只会读出自己那一份，
    // 不会把上一个会话目录下的文件当成本条会话的附件发出去。
    setAttachments(readDraftAttachments(draftStorage(), draftAttachmentsKey));
  }, [draftKey, draftAttachmentsKey]);
  // 排队消息由 App 级 effect 管理（切走对话页/智能体也会继续发）；Chat 只负责显示与入队。
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [approval, setApproval] = useState<WorkflowRun | null>(null);
  // A Workflow running inside this Session can park on a human gate. The Session itself looks idle
  // then — only the run knows — so the pending decision is polled from the run list.
  useEffect(() => {
    if (!session?.agent) { setApproval(null); return; }
    let disposed = false;
    const check = async () => {
      try {
        const runs = await api.workflows.runs(session.agent);
        if (!disposed) setApproval(runs.find((item) => item.sessionId === session.id && item.status === "blocked") ?? null);
      } catch { /* the run list is best-effort */ }
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [session?.id, session?.agent]);
  const fileRef = useRef<HTMLInputElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** 输入框那一块：麦克风的波形要悬在它的正中央，所以要它的真实位置。 */
  const composerRef = useRef<HTMLDivElement>(null);
  const permissionRef = useRef<HTMLDivElement>(null);
  const thinkingRef = useRef<HTMLDivElement>(null);
  const running = session?.executionStatus === "running";
  /** 回复结束叮一声：只在 running → succeeded/failed 的翻转上响；用户自己按停止（cancelled）不响。 */
  const prevRunningRef = useRef(false);
  useEffect(() => {
    const status = session?.executionStatus;
    if (prevRunningRef.current && (status === "succeeded" || status === "failed")) playVoice("send");
    prevRunningRef.current = running;
  }, [session?.executionStatus, running]);
  /**
   * 输入框下面那一行读数（见 ../types SessionUsage）。
   *
   * 主路是服务端事件推送：meter 每变一次（一次模型往返完、一个工具完、轮收尾）就推一条
   * `usage` 事件（见 ../live 的推送总线），数字随数据变当场跳，不等轮询周期。运行中 2s 轮询是
   * 兑底：断连期间那些临时事件错过了，读数行不能停在断连那一刻。转空闲时再读一次，
   * 「上一轮」才拿得到收尾后的最终速率。读不到就不显示，不拿估数充数。
   */
  const [usage, setUsage] = useState<SessionUsage | null>(null);
  useEffect(() => {
    const id = session?.id;
    if (!id) { setUsage(null); return; }
    let disposed = false;
    const read = async (): Promise<void> => {
      try { const next = await api.sessions.usage(id); if (!disposed) setUsage(next); }
      catch { /* 尽力而为：读数行没读到就不显示，不打扰用户 */ }
    };
    void read();
    const offPush = subscribeUsagePush((sessionId, next) => { if (sessionId === id && !disposed) setUsage(next); });
    if (!running) return () => { disposed = true; offPush(); };
    const timer = window.setInterval(() => { void read(); }, 2000);
    return () => { disposed = true; offPush(); window.clearInterval(timer); };
  }, [session?.id, running]);
  /**
   * 平台连接状态（见 ../connection）。
   *
   * 断连时后台已经不在了，但 `session.executionStatus` 仍停在 "running"——状态事件的唯一来源
   * 就是那条已经断掉的 SSE。不自己读这个状态，界面就会一直画「正在思考 · 12m」，把「平台死了」
   * 显示成「模型很慢」：2026-11-02 用户报的正是这个（后台起不来，聊天计时照走，一句提示都没有）。
   */
  // 第三个参数是 SSR 快照：界面渲染测试用 react-dom/server 跑到这里，缺了会抛
  // "Missing getServerSnapshot"。服务端渲染没有连接可探，按「在线」渲染即可。
  const online = useSyncExternalStore(subscribeConnection, connectionStatus, connectionStatus).online;
  /** 需要空闲才能改的设置（权限/思考强度）用它；**不要**拿它去禁输入框。 */
  const busy = !session || running;
  // Only a known absence of image support is worth saying. Unknown has to stay quiet, or every
  // model whose modalities could not be resolved would carry a warning that may well be false.
  const imagesUnsupported = modelInput !== undefined && !modelInput.includes("image");
  const hasImageAttachment = attachments.some((attachment) => attachment.mime.startsWith("image/"));
  /** 某一轮的过程投影；没缓存（旧会话、页面刚打开）就是 undefined。 */
  const turnOf = (executionId: string | undefined): LiveSegment[] | undefined => liveTurnSegments(turns, executionId);
  // 正在跑的那一轮：优先看会话当前执行，其次看投影自己记的（服务端快照滞后时也能对上）。
  const runningSegments = turnOf(session?.activeExecutionId) ?? turnOf(turns?.running);
  const lastMessage = session?.messages[session.messages.length - 1];
  const answer = lastMessage?.role === "assistant" ? lastMessage : undefined;
  const earlierMessages = answer && session ? session.messages.slice(0, -1) : session?.messages ?? [];
  /**
   * 还没落盘的投影，**只有它就是当前这一轮**时才配画在底部：终态事件比转录刷新早到的那一百多毫秒里，
   * 它是答案的唯一拷贝。
   *
   * 判据必须是 executionId，而不是「最近一个没落盘、又有内容的桶」。被打断的轮次（用户点停止、
   * 平台重启）永远不会有回复落盘，它的桶就一直留在内存里；按「最近一个没落盘的」去找，此后每发一条
   * 新消息，底部都会先把**上一次**的思考画出来，等新一轮的第一个事件到了再换掉——看着就像「刚发出去
   * 就翻出旧思考」。所以：最后一条消息是这一轮的 user 消息、回复还没来，才是它。
   */
  const pending = turnOf(awaitingReplyExecutionId(lastMessage, Boolean(answer)));
  // 刚结束、但转录还没刷回来的那一轮。平台轮没有 user 消息当锚，旧逻辑（只认最后一条 user 消息）
  // 找不到它；终态 status 现在会带上 finishedExecutionId，用它把内存里的过程/正文继续画在底部。
  const finishing = !running && finishedExecutionId && answer?.executionId !== finishedExecutionId
    ? turnOf(finishedExecutionId)
    : undefined;
  // 过程投影现在有唯一的归属——它自己那一轮，而不是「最后进来的那些段」。正在跑的那一轮才在
  // 底部画成活的投影；已经结束的轮次挂在它自己的回复行上（见下方的 `answerTrace` 与历史行）。
  const live = runningSegments?.length ? runningSegments : finishing?.length ? finishing : (answer ? undefined : pending);
  // 这份投影是不是已经落在转录里的那条回答自己的桶：是的话由 `answerTrace` 渲染，底部不能再画一遍。
  const liveFromAnswer = Boolean(answer?.executionId && (session?.activeExecutionId === answer.executionId || turns?.running === answer.executionId));
  const currentThinking = THINKING_OPTIONS.find((option) => option.value === thinkingEffort) ?? THINKING_OPTIONS.find((option) => option.value === DEFAULT_THINKING_EFFORT)!;
  // 会话可能存着旧的 `workspace-write`（老默认）。界面只有两档，一律把它按它所等价的那一档呈现：
  // 对 pi-sdk 它就等于「完全访问」；对真有沙箱的运行时，那也是它下一次动开关之前的实际档位。
  const effectivePermission: PermissionPreset = permission === "read-only" ? "read-only" : "danger-full-access";
  const currentPermission = PERMISSION_OPTIONS.find((option) => option.value === effectivePermission)!;
  const CurrentPermissionIcon = currentPermission.icon;

  useEffect(() => {
    if (!permissionOpen) return;
    const close = (event: MouseEvent): void => {
      if (!permissionRef.current?.contains(event.target as Node)) setPermissionOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [permissionOpen]);

  useEffect(() => {
    if (!thinkingOpen) return;
    const close = (event: MouseEvent): void => {
      if (!thinkingRef.current?.contains(event.target as Node)) setThinkingOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [thinkingOpen]);

  // 「思考 Ns」的起点是**这一轮本身**开始的时间，不是这个组件开始观察它的时间。用本地时钟（挂载时
  // 记一下时间戳）会在切 tab 时清零：切到非对话视图会卸载 Chat，再切回来就是全新的 `running` ——
  // 同一轮却像刚起步。所以锚在发起这一轮的那条 user 消息上（服务端时间），重挂载 / 刷新都还是同一个数。
  const turnStartedAt = ((): number => {
    if (!running) return Date.now();
    // 平台自己起的轮没有 user 消息：从转录是推不出起点的，只能用它这一轮**被第一次看到在跑**的时刻。
    // 用「最后一条 user 消息」会算成上一轮发言到现在——闲置两小时后后台汇报，屏幕上就是「思考 2h」。
    if (systemTurn) return turnStartAt(session?.activeExecutionId);
    const lastUser = [...(session?.messages ?? [])].reverse().find((message) => message.role === "user");
    const parsed = lastUser ? Date.parse(lastUser.createdAt) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : turnStartAt(session?.activeExecutionId);
  })();
  // 计时器不在这里：秒表属于活动行那一行，由 `TraceBlocks` 里的 `Elapsed` 自己走。放在这里等于每秒
  // 把整个会话（每段 markdown、每份工具输出）重渲染两次——用户看到的「正在思考 · 15s」抽动就是它。
  // 当前在做什么由 ../runActivity 判定（React-free，可单测）；这里只取结果。
  const activeSegment = running ? live?.[live.length - 1] : undefined;
  const activity = running ? runStage(activeSegment) : undefined;
  // A finished turn's trace belongs to the answer row it explains — above that answer's own text,
  // not floating above the whole row where it reads as belonging to nothing. While the run is in
  // flight there is no answer row yet, so the trace renders in the projection instead.
  // Declared here, after `activity`: the elements read it, and a closure that runs before this point
  // would hit the temporal dead zone.
  // 一轮的文本在数据里是**一条**消息，但在时间线上分几段：过程中的插话由过程块就地渲染，末尾那段
  // 才是答案。段与落库文本对得上（`exact`）时才这么分；对不上——中途才打开这个会话，段是残缺的
  // ——就把文本整体交给转录：不能在这里渲染一半、又在那里渲染一遍。
  // 答案那一轮自己的过程投影。用**它自己的桶**（而不是「最近进来的段」）：一轮结束后桶还在，
  // 所以回调、续跑回合插进来也抢不走它，过程块不会跑到新回复上去。
  /**
   * 一条助手消息的过程块**和**它自己该渲染的那段正文。
   *
   * 两种模式的区别只在「过程中的插话由谁画」：
   * - 段和落库文本对得上（`exact`）→ `transcript`：插话按时间位置就地成泡，消息行只留末尾那段答案；
   * - 对不上（中途才打开会话，段是残缺的）→ `none`：插话不在这里画，整条文本交给消息行。
   *
   * 这个判定必须对**每一条**助手消息都做，而不是只给最后一条做。历史行原先一律用 `none`，
   * 而它刚跑完时用的是 `transcript`：`none` 不画插话，插话两侧的思考就并进同一个过程块——
   * 块数从 2 变 1，块的键（执行 id + 段下标）跟着变，用户展开的那块整块缩回去。用户看到的是
   * 「我发一句话，思考块就缩到一起了」（2026-11-12 报的就是这个）。
   */
  const traceFor = (message: SessionMessage): { leading?: ReactNode; displayText?: string } => {
    if (message.role !== "assistant") return {};
    const segments = turnOf(message.executionId);
    // 过程投影不在了（重新打开旧会话、超过 `LIVE_TURN_LIMIT` 轮的旧回复）：这一轮的插话与答案是
    // 同一段 text 里的许多个 `\n\n` 块，整段交给文档流会读成一坨「被合并的消息」。按文本自己拆开
    // （`../message-split`）：短句成一条条插话气泡，长段落/列表/代码留在答案里。
    if (!segments?.length) {
      const split = splitAssistantText(message.text, message.steps);
      if (!split.asides.length) return {};
      return {
        leading: <div className="said-list">{split.asides.map((text, index) => <SaidLine key={`${message.id}-${index}`} text={text} />)}</div>,
        displayText: split.answer,
      };
    }
    const pieces = splitTurnText(segments);
    // 比两边**去掉首尾空白**：claude / codex / dsh 落库前会 `.trim()`，拿原文直接比会因一个结尾换行
    // 判定「对不上」而退回整条气泡——那正是要修的旧行为。trim 只动首尾，不会掩盖内容差异。
    const exact = (pieces.inline.map((item) => item.text).join("") + pieces.trailing).trim() === message.text.trim();
    return {
      leading: <TraceBlocks segments={segments} running={false} text={exact ? "transcript" : "none"} nested keyPrefix={message.executionId} root={root} />,
      displayText: exact ? pieces.trailing : message.text,
    };
  };
  /** 最后一条回复：过程块挂在它自己的行上（运行中的投影见下方 `traceOwner`）。 */
  const answerTrace = answer ? traceFor(answer) : {};
  /** 正在跑的这一轮的实时投影由谁渲染：底部（`live`）还是转录取代（`transcript`）。 */
  const traceOwner = liveTraceOwner({ running: Boolean(running), runningExecutionId: session?.activeExecutionId, answerExecutionId: answer?.executionId });
  /**
   * 「用户按了停止」之后那句解释。
   *
   * 停自己那一轮和停平台的自动汇报是两件不同的事：后者那句「直接重新发送即可继续」对从来没发过
   * 东西的人是句空话，而这批后台结果也确实还留着——服务端不会因为这次停止就把它结清。
   */
  const stopNotice = !session || session.executionStatus === "running" ? null
    : isSystemReportCancellation(session.lastError)
      ? { name: t("chat.stop.report.name"), body: t("chat.stop.report.body") }
      : isUserCancellation(session.lastError)
        ? { name: t("chat.stop.user.name"), body: t("chat.stop.user.body") }
        : null;
  /**
   * 失败那一格的文案：分类标题 + 人话正文 + 可折叠原文（见 `../error-text`）。
   *
   * 原文（英文 SDK 报错、本机 docs 路径）默认收起：它是排障材料，不是给等结果的人读的。
   */
  const failure = session?.lastError ? describeError(session.lastError) : null;
  /**
   * 贴底跟随：**只有**用户本来就贴着底部时才自动滚到底部。
   *
   * 这个 effect 的依赖里有 `live`，而流式输出每来一个 delta 都会改它——无条件滚的话，用户根本
   * 没法往上翻（正在思考/生成时尤其明显）。所以：用户自己往上滚了就停止跟随，只在这三种情况下
   * 继续跟——刚切会话、用户刚发出一条**新**消息、用户又滚回底部。
   *
   * 判据的细节与为什么不能写成「最后一条是 user」见 `../chat-scroll` 的 `decideStick`。那边的坑
   * 是这个 effect 曾经踩过的：回复整轮跑完才落盘，于是「最后一条是 user」在整个思考/生成期间恒真，
   * 每个流式分片都把上翻的人拽回底部。
   */
  const pinnedRef = useRef(true);
  const lastSessionRef = useRef<string | undefined>(undefined);
  /** 上一帧看到的最后一条消息 id：用来认出**新出现**的 user 消息，而不是「最后一条是 user」。 */
  const seenLastMessageIdRef = useRef<string | undefined>(undefined);
  const [showJump, setShowJump] = useState(false);
  /** 正把文件拖在输入框上：只认「拖的是文件」，拖选中的文字/链接不改外观。 */
  const [dropActive, setDropActive] = useState(false);
  /** dragenter/dragleave 每进出一个子元素都会触发，用计数区分「真的离开了输入框」。 */
  const dragDepthRef = useRef(0);
  // 拖到输入框以外的地方时，浏览器默认会直接打开这个文件、把聊天页顶掉。整个窗口拦掉默认动作；
  // 输入框自己的 onDrop 照常收文件（这里只 preventDefault，不 stopPropagation）。
  useEffect(() => {
    const blockFileDrop = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", blockFileDrop);
    window.addEventListener("drop", blockFileDrop);
    return () => {
      window.removeEventListener("dragover", blockFileDrop);
      window.removeEventListener("drop", blockFileDrop);
    };
  }, []);
  const nearBottom = (el: HTMLDivElement): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  useLayoutEffect(() => {
    const container = messagesRef.current;
    if (!container) return;
    const messages = session?.messages ?? [];
    const decision = decideStick({
      sessionSwitched: lastSessionRef.current !== session?.id,
      pinned: pinnedRef.current,
      lastMessage: messages[messages.length - 1],
      seenLastMessageId: seenLastMessageIdRef.current,
    });
    lastSessionRef.current = session?.id;
    seenLastMessageIdRef.current = decision.seenLastMessageId;
    if (decision.stick) container.scrollTop = container.scrollHeight;
    pinnedRef.current = nearBottom(container);
    setShowJump(!pinnedRef.current);
  }, [session?.id, session?.messages.length, session?.messages[session.messages.length - 1]?.id, session?.messages[session.messages.length - 1]?.text, session?.executionStatus, session?.lastError, live]);

  const onMessagesScroll = (): void => {
    const container = messagesRef.current;
    if (!container) return;
    pinnedRef.current = nearBottom(container);
    setShowJump(!pinnedRef.current);
  };

  /**
   * 列的**宽度**变了要重算一次贴底：打开/关闭预览抽屉会让正文重新折行（变窄一般变高），
   * 屏幕就会停在旧位置、看着像往下掉了一截。上面那条 `useLayoutEffect` 的依赖全是内容，宽度不在其中。
   */
  useEffect(() => {
    const container = messagesRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) container.scrollTop = container.scrollHeight;
      setShowJump(!nearBottom(container));
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  /** 切了会话就把抽屉里的附件关掉：它属于上一个会话，留着等于看串了。切到**别的 Agent** 不关：
   *  那份附件仍按旧会话 id 读得到（`/api/sessions/:id/attachments/...` 与当前 Agent 无关），
   *  用户切回来还想接着看；`session` 为空只在切换途中（`openTab` 把 `tab.session` 置空等加载），
   *  那不是「换了会话」，更不能当依据——否则切一次就再也回不来了。 */
  useEffect(() => {
    if (session?.agent) previewStore.setActiveAgent(session.agent);
    if (shouldClosePreviewForSession(previewStore.get(session?.agent), session)) previewStore.close(session?.agent);
  }, [session?.id, session?.agent]);

  // Grow the composer with its content, from a two-line minimum up to the CSS cap.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
  }, [input, session?.id]);

  /**
   * Uploads as soon as a file is chosen, because the send request carries only attachment metadata.
   * One file failing does not discard the others, and the reason is shown rather than logged.
   */
  const pickFiles = async (files: FileList | null) => {
    if (!files || !session) return;
    setUploading(true);
    setUploadError(null);
    const rejected: string[] = [];
    for (const file of Array.from(files)) {
      try {
        const stored = await api.sessions.uploadAttachment(session.id, file.name, file);
        setAttachments((prev) => [...prev, stored]);
      } catch (error) {
        rejected.push(t("chat.upload.error", { name: file.name, message: error instanceof Error ? error.message : String(error) }));
      }
    }
    if (rejected.length) setUploadError(rejected.join(t("chat.upload.sep")));
    setUploading(false);
  };

  const addPastedFiles = async (clipboard: DataTransfer | null) => {
    const files = clipboard ? Array.from(clipboard.files) : [];
    if (files.length) await pickFiles(files as unknown as FileList);
  };

  /** 拖着文件进来、经过、离开、松手：走进度量与选文件同一条路（`pickFiles`），不另写上传。 */
  const isFileDrag = (transfer: DataTransfer | null): boolean => !!transfer?.types.includes("Files");
  const onDragEnter = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    if (session && !uploading) setDropActive(true);
  };
  const onDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = session && !uploading ? "copy" : "none";
  };
  const onDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isFileDrag(event.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDropActive(false);
  };
  const onDropFiles = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDropActive(false);
    if (uploading) return;
    void pickFiles(event.dataTransfer.files);
  };

  const choosePermission = (next: PermissionPreset): void => {
    setPermissionOpen(false);
    // 比的是**存下来的**档位，不是折叠后的显示档位。存量 `workspace-write` 会话在界面上按它等价
    // 的那一档显示（见上面的 effectivePermission），若拿折叠值来比，「完全访问」永远等于「当前值」
    // → 点了没反应，这一档就再也改不掉了。
    if (next === permission) return;
    void onPermissionChange(next);
  };

  /**
   * 把转写结果插入输入框的**光标处**，并在它后面补一个空格：
   * 用户常常是先打了半句再说后半句（「把这段翻译成英文：」+ 说一段中文），直接 `setInput(text)`
   * 会把他已经打的字覆盖掉；追加到末尾又会插在错误的上下文里。
   *
   * 读光标要用 DOM（`selectionStart`），React 的受控值里没有这个信息；所以先算好新值与新光标位置，
   * 再在下一帧（DOM 已按新值画好）把光标放回去。
   */
  const insertTranscript = (text: string): void => {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? input.length;
    const end = textarea?.selectionEnd ?? start;
    const before = input.slice(0, start);
    const after = input.slice(end);
    // 两边都是中文时不要硬塞空格（「你好」+「世界」中间加空格反而奇怪）；只有挨着英文/数字才补。
    const needsSpace = before.length > 0 && /[A-Za-z0-9]$/.test(before) && !/^\s/.test(text);
    const inserted = `${needsSpace ? " " : ""}${text}${/\s$/.test(text) || !after ? "" : " "}`;
    const next = `${before}${inserted}${after}`;
    setInput(next);
    const caret = before.length + inserted.length;
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(caret, caret);
    });
  };

  const submit = async (viaKeyboard = false) => {
    const text = input.trim();
    if ((!text && !attachments.length) || uploading || !session) return;
    const urgent = text ? wantsUrgentDelivery(text) : false;
    // Only metadata travels from here; the bytes are already on disk.
    const payload = attachments.map((attachment) => ({ id: attachment.id, name: attachment.name }));
    setInput("");
    setAttachments([]);
    // 正在跑的是**平台自己起的汇报轮**：这句话直接发。服务端会让汇报让位（它要说的那件事正好跟着
    // 用户这句话一起说掉），用户永远排在最前面。跑的若是用户自己那一轮，才排队——一个会话同时只
    // 跑一轮是硬约束，不排队就会两边抢同一个回合。排队不报错、不回滚输入，本轮结束自动接着发。
    if (running && !systemTurn && !urgent) {
      onEnqueue?.({ id: newQueueId(), text, attachments: payload });
      // 键盘发送不产生按钮点击事件，委托听不到——程序化补一声（按钮点击已由委托发声，不双响）。
      if (viaKeyboard) playVoice("cta");
      return;
    }
    const sent = await onSend(text, payload, urgent);
    if (viaKeyboard) playVoice("cta");
    // 没发出去（多半是这一轮刚被后台汇报占住）：排进队列，别把字退回输入框。App 级发送器会重试。
    if (!sent) onEnqueue?.({ id: newQueueId(), text, attachments: payload, ...(urgent ? { urgent: true } : {}) });
  };

  if (!session && loading) {
    // A skeleton, not the empty state: the conversation exists, we just have not read it back yet.
    return (
      <div className="chat-page-empty" aria-busy="true">
        <div className="chat-loading" aria-label={t("chat.loading")}>
          <span /><span /><span />
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="chat-page-empty">
        <div className="chat-empty-card">
          <div className="chat-empty-icon"><Sparkles size={22} /></div>
          <div>
            <strong>{t("chat.empty.title")}</strong>
            <span>{t("chat.empty.body")}</span>
          </div>
          <button className="primary" onClick={onNew}>{t("chat.empty.new")}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="chat-layout">
      <PreviewDrawer agent={session?.agent ?? ""} locked={agentLocked} />
      {/* 大图查看器挂在会话根（而不是某条消息里）：它要盖住整个窗口，且富文本里的图也用它。 */}
      <ImageViewer />
      <div className="chat-panel">
        {approval && (
          <div className="approval-bar" role="status">
            <span>{t("chat.approval", { workflow: approval.workflow, unit: approval.blockedUnit ?? "" })}</span>
          </div>
        )}
        <div className="messages" ref={messagesRef} onScroll={onMessagesScroll}>
          <div className="messages-inner">
            {/* 历史行：过程投影还在内存里（最近 `LIVE_TURN_LIMIT` 轮）就带过程块，更早的没有——
                投影不落盘，重新打开会话时历史行的过程块本来就不存在。发一句话就让上一轮的思考整块
                消失是另一回事，那才是要修的。 */}
            {earlierMessages.map((message) => {
              const trace = traceFor(message);
              // 每条回答后面挂一句「用了多久」：取这一轮用户消息到这条回答之间的真实时间。
              const duration = message.role === "assistant" ? turnDurationLabel(session.messages, message, t("chat.duration"), formatDuration) : undefined;
              return <MessageRow key={message.id} message={message} sessionId={session.id} agent={session.agent} leading={trace.leading} displayText={trace.displayText} durationText={duration} />;
            })}
            {/* Once the transcript holds the answer, its row takes over: the thinking and the tools
                move inside it and this text would be the same words a second time. Until that row
                exists this projection is the only copy, so it is what keeps the answer on screen.
                一回合刚开始、还没有任何事件时它也要在——那时里面只有一行活动头，而“还活着”正是
                推理期唯一需要说的事。 */}
            {answer && (
              <MessageRow
                key={answer.id}
                message={answer}
                sessionId={session.id}
                agent={session.agent}
                leading={answerTrace.leading}
                displayText={answerTrace.displayText}
                durationText={turnDurationLabel(session.messages, answer, t("chat.duration"), formatDuration)}
              />
            )}
            {/* 正在跑的这一轮**永远画在转录的最后**，哪怕最后一条消息是上一轮的回答。

                顺序必须由位置表达，不能只由「要不要画」表达：平台自己起的轮（后台结果汇报、重启
                续跑）不产生 user 消息，最后一条消息就是上一轮的回答——把实时块写在它前面时，新的
                思考与正文会长在旧回答**上方**，而贴底滚动让屏幕一直停在旧回答上，整轮看起来像
                什么都没发生，结束时新内容才从上面跳下来。

                它自己的回复已经落进转录时（终态比刷新早到的那一下），由那条消息带头渲染
                （`answerTrace`），这里再画一遍就是同一段正文出现两次。 */}
            {traceOwner === "live" && <TraceBlocks segments={live ?? []} running activity={activity} elapsedSince={activity ? turnStartedAt : undefined} elapsedPaused={!online} text="here" keyPrefix={session?.activeExecutionId} root={root} />}
            {/* 断连时这一轮不会再有任何事件进来：给一条就地提示，别让「停在最后的思考」看起来
                像正常进行中。提示条顶上还有一条全局的（见 notices.ts）。 */}
            {running && !online && (
              <div className="run-notice chat-offline-note" role="status">
                <AlertTriangle size={13} aria-hidden="true" />
                <span>{t("chat.offline.runNotice")}</span>
              </div>
            )}
            {/* 轮次刚结束、转录还没刷回来的那一瞬：这段正文还只存在于内存里，是屏幕上的唯一拷贝。
                平台轮的最后一条消息往往是**上一轮**的回答，所以判据不能再要求「没有 answer」——
                只要这一轮刚结束（finishedExecutionId，见上）且还没被转录接管，就画在底部。 */}
            {!running && live?.length && !liveFromAnswer ? <TraceBlocks segments={live} running={false} text="here" root={root} /> : null}
            {session.lastError && session.executionStatus !== "running" && (
              /* 用户按了停止：本轮是被叫停的，不是失败——给一条中性提示，不摆 Runtime/模型的报错原文。
                 判据只认「停」的那句话本身（见 `stopNotice`）：状态是 cancelled、但平台上留下的是
                 **别的原因**（比如后台结果重试用尽），那件事必须照实显示，不能被一句「本轮已停止」盖掉。 */
              stopNotice ? (
                <div className="message-row stop-notice" key="execution-error">
                  <div className="message-avatar restart" aria-hidden="true"><Square size={13} /></div>
                  <div className="message-body">
                    <div className="message-meta"><span className="message-name">{stopNotice.name}</span></div>
                    <div className="message-bubble restart-bubble">{stopNotice.body}</div>
                  </div>
                </div>
              ) : isServerRestartInterruption(session.lastError) ? (
                /* 平台主动重启必然打断正在跑的那一轮，这不是“执行失败”：给一条中性提示，不要红字。 */
                <div className="message-row restart-notice" key="execution-error">
                  <div className="message-avatar restart" aria-hidden="true"><RefreshCw size={15} /></div>
                  <div className="message-body">
                    <div className="message-meta"><span className="message-name">{t("chat.restart.name")}</span></div>
                    <div className="message-bubble restart-bubble">{t("chat.restart.body")}</div>
                  </div>
                </div>
              ) : isReportAbandonment(session.lastError) ? (
                /* 平台放弃了自动汇报：模型/运行时都没错，别用「执行失败 + 运行时/模型」的红字。 */
                <div className="message-row stop-notice" key="execution-error">
                  <div className="message-avatar restart" aria-hidden="true"><Square size={13} /></div>
                  <div className="message-body">
                    <div className="message-meta"><span className="message-name">{t("chat.reportFailed")}</span></div>
                    <div className="message-bubble restart-bubble">{session.lastError}</div>
                  </div>
                </div>
              ) : (
                <div className="message-row system-error" key="execution-error">
                  <div className="message-avatar error" aria-hidden="true"><AlertTriangle size={15} /></div>
                  <div className="message-body">
                    <div className="message-meta"><span className="message-name">{failure?.title ? t(failure.title) : t("chat.failed")}</span><span className="message-runtime">{runtimeLabel(session.runtime)}{session.model ? ` · ${session.model}` : ""}</span></div>
                    <div className="message-bubble error-bubble">
                      {failure?.body ?? session.lastError}
                      {failure?.detail && (
                        <details className="error-detail">
                          <summary>{t("error.detail.label")}</summary>
                          <pre>{failure.detail}</pre>
                        </details>
                      )}
                    </div>
                  </div>
                </div>
              )
            )}
          </div>
          {showJump && (
            <button className="jump-bottom" type="button" onClick={() => { const container = messagesRef.current; if (container) { container.scrollTop = container.scrollHeight; pinnedRef.current = true; setShowJump(false); } }}>
              <ChevronDown size={14} /> {t("chat.jumpBottom")}
            </button>
          )}
        </div>
        <div className="composer-wrap">
          {session && <PeerPanel sessionId={session.id} />}
          {jobs && jobs.total > 0 && <JobsPanel counts={jobs} agent={session?.agent ?? ""} />}
          {queued.length > 0 && (
            <div className="composer-queue" aria-label={t("chat.queue.label")}>
              <div className="composer-queue-head">
                {t("chat.queue.head", {
                  n: queued.length,
                  note: queued[0]?.urgent ? t("chat.queue.noteUrgent") : systemTurn ? t("chat.queue.noteNow") : t("chat.queue.noteAfter"),
                })}
              </div>
              {queued.map((item, index) => (
                <div className="composer-queue-item" key={item.id}>
                  <span className="composer-queue-index">{index + 1}</span>
                  <span className="composer-queue-text">{item.text || t("chat.queue.attachments", { n: item.attachments.length })}</span>
                  <button
                    type="button"
                    className="composer-queue-drop"
                    title={t("chat.queue.drop")}
                    aria-label={t("chat.queue.drop")}
                    onClick={() => onDropQueued?.(item.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div
            ref={composerRef}
            className={`composer${dropActive ? " is-dropping" : ""}`}
            onDragEnter={onDragEnter}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDropFiles}
          >
            {dropActive && (
              <div className="composer-drop-hint" aria-hidden="true">
                <Paperclip size={15} />
                <span>{t("chat.dropHint")}</span>
              </div>
            )}
            {(attachments.length > 0 || uploading || uploadError) && (
              <div className="composer-attachments">
                {attachments.map((attachment) => (
                  <AttachmentChip
                    key={attachment.id}
                    attachment={attachment}
                    sessionId={session.id}
                    onRemove={() => setAttachments((prev) => prev.filter((item) => item.id !== attachment.id))}
                  />
                ))}
                {uploading && <span className="composer-uploading"><span className="run-spinner small" aria-hidden="true" />{t("chat.uploading")}</span>}
                {uploadError && <span className="composer-upload-error">{productErrorMessage(uploadError)}</span>}
                {imagesUnsupported && hasImageAttachment && (
                  <span className="composer-warning">
                    <AlertTriangle size={12} aria-hidden="true" />
                    {t("chat.imagesUnsupported")}
                  </span>
                )}
              </div>
            )}
            <textarea
              ref={textareaRef}
              value={input}
              disabled={!session}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(true); }
                if (e.key === "Escape" && running) onAbort();
              }}
              onPaste={(e) => void addPastedFiles(e.clipboardData)}
              placeholder={running
                ? systemTurn
                  ? t("chat.placeholder.system")
                  : t("chat.placeholder.running")
                : t("chat.placeholder.idle")}
              rows={2}
            />
            <div className="composer-actions">
              <div className="composer-left">
                <button className="attach" title={t("chat.attach")} aria-label={t("chat.attach")} onClick={() => fileRef.current?.click()} disabled={!session || uploading}>
                  <Paperclip size={18} />
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => { void pickFiles(e.target.files); e.target.value = ""; }}
                />
                <div className="permission-switch-wrap" ref={permissionRef}>
                  <button
                    type="button"
                    className={`permission-switch ${permissionOpen ? "open" : ""}`}
                    disabled={busy}
                    title={t("chat.permission.switchTitle")}
                    aria-haspopup="menu"
                    aria-expanded={permissionOpen}
                    onClick={() => setPermissionOpen((open) => !open)}
                  >
                    <CurrentPermissionIcon size={14} />
                    <span>{t(currentPermission.labelKey)}</span>
                    <ChevronUp size={13} />
                  </button>
                  {permissionOpen && (
                    <div className="permission-menu" role="menu">
                      {PERMISSION_OPTIONS.map((option) => {
                        const Icon = option.icon;
                        const selected = option.value === effectivePermission;
                        return (
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            key={option.value}
                            className={`menu-item ${selected ? "selected" : ""}`}
                            onClick={() => choosePermission(option.value)}
                          >
                            <Icon size={15} />
                            <span className="menu-item-text">
                              <strong>{t(option.labelKey)}</strong>
                              <small>{t(option.descriptionKey)}</small>
                            </span>
                            {selected && <Check size={14} />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
              <div className="composer-right">
                {/* 模型选择器与思考档共用一个描边框（composer-pair，样式见 chat.css）：
                    视觉上一枚盒子，中间一条分隔线；两个快切都保持一键可达。 */}
                <div className="composer-pair">
                {modelPicker && (
                  <ModelPicker
                    groups={modelPicker.groups}
                    value={modelPicker.value}
                    currentLabel={modelPicker.currentLabel}
                    disabled={modelPicker.disabled || busy}
                    probe={(connectionId) => api.modelConnections.models(connectionId)}
                    onSelect={modelPicker.onSelect}
                  />
                )}
                <div className="thinking-switch-wrap" ref={thinkingRef}>
                  <button
                    type="button"
                    className={`thinking-switch ${thinkingOpen ? "open" : ""}`}
                    disabled={busy}
                    title={t("chat.thinking.switchTitle")}
                    aria-haspopup="menu"
                    aria-expanded={thinkingOpen}
                    onClick={() => setThinkingOpen((open) => !open)}
                  >
                    <Brain size={14} />
                    <span>{t(currentThinking.labelKey)}</span>
                    <ChevronUp size={13} />
                  </button>
                  {thinkingOpen && (
                    <div className="thinking-menu" role="menu">
                      {THINKING_OPTIONS.map((option) => {
                        const selected = option.value === thinkingEffort;
                        return (
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            key={option.value}
                            className={`menu-item ${selected ? "selected" : ""}`}
                            onClick={() => { setThinkingOpen(false); void onThinkingChange(option.value); }}
                          >
                            <span className="menu-item-text">
                              <strong>{t(option.labelKey)}</strong>
                              <small>{t(option.descriptionKey)}</small>
                            </span>
                            {selected && <Check size={14} />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                </div>
                <MicButton sessionId={session?.id} disabled={!session || uploading} onText={insertTranscript} anchor={composerRef} />
                {running && (
                  <button className="send stop" title={systemTurn ? t("chat.stopReport.title") : t("chat.stop.title")} aria-label={systemTurn ? t("chat.stopReport.aria") : t("chat.stop.title")} onClick={onAbort}>
                    <Square size={14} fill="currentColor" />
                  </button>
                )}
                {/* 运行中只留一枚「停止」：另一枚是「排队发送」，两个同形按钮并排时用户直接问“为什么有两个按钮”。
                    排队能力不丢——输入框里按 Enter 就是排队（submit() 在 running 时走 onEnqueue），提示语里写明。 */}
                {!running && (
                  <button
                    className="send"
                    title={t("chat.send.title")}
                    aria-label={t("chat.send.title")}
                    onClick={() => void submit()}
                    disabled={(!input.trim() && !attachments.length) || uploading}
                  >
                    <Send size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="composer-foot">
            <UsageLine usage={usage} />
            <span className="composer-hint">{running ? (systemTurn ? t("chat.hint.system") : t("chat.hint.running")) : t("chat.hint.idle")}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 输入框下面那一行读数：上下文占用 + 输出 token 速率（`GET /api/sessions/:id/usage`）。
 * 缺项就不显示；两项都没有时整条不渲染——运行时不回报用量（外部 CLI 那一类）宁可不摆一行 0。
 */
function UsageLine({ usage }: { usage: SessionUsage | null }) {
  const t = useT();
  if (!usage) return null;
  const speed = usage.speed
    ? (usage.speed.tokensPerSecond >= 100 ? usage.speed.tokensPerSecond.toFixed(0) : usage.speed.tokensPerSecond.toFixed(1))
    : null;
  if (!usage.context && speed === null) return null;
  return (
    <div className="composer-usage">
      {usage.context && (
        <>
          {t("chat.usage.context")}{" "}
          <span className="composer-usage-num">
            {usage.context.estimated ? "≈" : ""}
            {compactTokens(usage.context.tokens)}
            {usage.context.contextWindow !== undefined ? `/${compactTokens(usage.context.contextWindow)}` : ""}
          </span>
        </>
      )}
      {usage.context && speed !== null && " · "}
      {speed !== null && (
        // 流式中是眼前这条的即时速率，落账后是上一条回复的真实结算值。不加任何前缀（用户要求）：
        // 估算是内部实现细节，界面只给一个能判断「卡了没有」的数。
        <span className="composer-usage-num">{speed} tok/s</span>
      )}
    </div>
  );
}

/** `45k` / `1.16M`：给人看的量级，粗精度就够——末两位读数用户不会拿它做判断。 */
function compactTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

/**
 * 过程中的插话：这一轮在过程中说过的一句话（过程投影不在了，由 `../message-split` 从正文里拆出）。
 *
 * 它是助手说的一段正文，只是位置落在过程中间，所以是一条气泡——不是脊上的灰色注解。不重复头像和
 * 「助手」：外层那行已经交代了是谁在说（与 `TraceBlocks` 里折进答案行的 `SaidBubble` 同一口径）。
 */
function SaidLine({ text }: { text: string }) {
  return (
    <div className="said-line">
      <Markdown text={text} />
    </div>
  );
}

function MessageRow({ message, sessionId, agent, leading, displayText, durationText }: { message: SessionMessage; sessionId: string; agent: string; leading?: ReactNode; displayText?: string; durationText?: string }) {
  const t = useT();
  const isUser = message.role === "user";
  const attachments = message.attachments ?? [];
  // 插话已经在过程块里按时间位置渲染过了：这里只留末尾那段答案（`displayText`）。
  // 没传就是整条消息（旧路径 / 段与转录对不上时的兜底）。
  const text = displayText ?? message.text;
  return (
    <div className={`message-row ${message.role}`}>
      {!isUser && (
        <div className="message-avatar" aria-hidden="true"><Bot size={16} /></div>
      )}
      <div className="message-body">
        {!isUser && (
          <div className="message-meta">
            <span className="message-name">{t("chat.assistant")}</span>
            <span className="message-time">{formatClock(message.createdAt)}</span>
          </div>
        )}
        {leading}
        {(text || attachments.length > 0) && (
          <div className="message-bubble">
            {attachments.length > 0 && (
              <div className="message-attachments">
                {attachments.map((attachment) => (
                  <MessageAttachment key={attachment.id} attachment={attachment} sessionId={sessionId} agent={agent} siblings={attachments} />
                ))}
              </div>
            )}
            {text && (isUser
              ? <p className="user-text">{text}</p>
              : <Markdown text={text} agent={agent} />)}
          </div>
        )}
        {text?.trim() && (
          <div className="message-actions">
            {durationText && <span className="message-duration">{durationText}</span>}
            {/* 复制给**整条消息**（`message.text`）：屏幕上分成插话与答案是为了好读，用户要复制的是全文。 */}
            <CopyButton text={message.text} />
          </div>
        )}
      </div>
    </div>
  );
}
