/**
 * Slack 适配器 —— 用 Slack 官方的 Socket Mode + Web API SDK（`@slack/socket-mode` / `@slack/web-api`）
 * 接 Slack 应用。
 *
 * 传输是 Socket Mode 的 WebSocket 长连（出网建立），**不需要公网 IP、不需要回调地址**，和 QQ / 飞书一个性质。
 * 需要两个凭据：
 * - Bot Token（`xoxb-…`，OAuth & Permissions 里的 Bot User OAuth Token）→ 存在 `appSecret`；
 * - App-Level Token（`xapp-…`，scope 含 `connections:write`）→ 存在 `appToken`。
 *
 * 只有这个模块在真正启动一个 Slack 渠道时才被动态 import：SDK 缺失或加载失败只会让这个渠道进 `error`，
 * 不会把平台启动路径拖下水。
 *
 * 两条平台差异值得记一笔：
 * - 群聊要判断「有没有 @ 我」得先知道机器人自己的 user id（`auth.test` 的 `user_id`），拿不到就按
 *   **没 @** 处理（与飞书同口径）；
 * - Slack 在频道里被 @ 时会同时推 `app_mention` 与 `message` 两条事件，同一个 `ts`，靠去重收成一条。
 */
import { readFile } from "node:fs/promises";
import { allowInbound } from "./policy.js";
import type {
  ChannelAccount,
  ChannelAdapter,
  ChannelAdapterHooks,
  ChannelInbound,
  ChannelInboundFile,
  ChannelOutboundFile,
} from "./types.js";

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 下载/上传一条文件的最长等待（与 Manager 的下载超时同口径）。 */
const FILE_TIMEOUT_MS = 120_000;

/** 记住最近见过的事件：Slack 会重试（retry_num > 0），一条消息也可能既来 app_mention 又来 message。 */
const SEEN_LIMIT = 500;

/** 入站事件里我们用得到的字段（Slack 事件体很宽，这里只声明读到的那些）。 */
export interface SlackEventFields {
  type?: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
  channel?: string;
  channel_type?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  files?: Array<{ url_private?: string; name?: string; mimetype?: string; size?: number }>;
}

/** 抹平后、但还没挂上「怎么回」的一条 Slack 消息。纯函数产出，方便单测。 */
export interface SlackInboundMeta {
  conversationKey: string;
  senderId: string;
  text: string;
  sceneLabel: string;
  isGroup: boolean;
  channelId: string;
  eventTs: string;
  threadTs?: string;
  files: Array<{ url: string; name?: string; mime?: string; size?: number }>;
}

/** Slack 的 `<…>` 控制序列 + HTML 实体 → 可读文本。 */
function decodeSlackText(raw: string): string {
  return raw
    .replace(/<([^<>]+)>/g, (match, token: string) => {
      const [href, label] = token.split("|");
      if (href === undefined) return match;
      if (label === undefined) return href;
      if (href.startsWith("@")) return `@${label}`;
      if (href.startsWith("#")) return `#${label}`;
      if (href.startsWith("!")) return label;
      return `${label} (${href})`;
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * 入站文本：去掉 @机器人 自己（否则 `<@UBOT>` 会混进给 Agent 的 prompt），其余控制序列还原成可读文本。
 */
export function slackReadableText(raw: string, botUserId: string): string {
  const withoutBot = botUserId ? raw.replace(new RegExp(`<@${botUserId}(?:\\|[^>]*)?>`, "g"), " ") : raw;
  return decodeSlackText(withoutBot).trim();
}

/**
 * 把一个 Slack 事件抹平成渠道消息；不属于本渠道（机器人自己发的、改删事件、没放行）返回 null。
 *
 * 准入与飞书显式调同一个 {@link allowInbound}：私聊按发送者 user id 走私聊白名单，群/频道按
 * channel id 走群白名单。群里的「@ 了我」来源有三：`app_mention` 事件、正文里的 `<@botUserId>`、
 * 以及**机器人参与过的线程里的后续回复**（`botThreads` 记着 `channel:thread_ts`）。
 */
export function slackInboundMeta(
  account: ChannelAccount,
  event: SlackEventFields | undefined,
  context: { botUserId: string; botThreads?: ReadonlySet<string> },
): SlackInboundMeta | null {
  if (!event) return null;
  if (event.type !== "message" && event.type !== "app_mention") return null;
  if (event.bot_id || event.subtype === "bot_message") return null;
  // 只认普通消息与带文件的分享；message_changed / message_deleted / channel_join 这些不是用户说的话。
  if (event.subtype && event.subtype !== "file_share") return null;

  const channelId = event.channel ?? "";
  const senderId = event.user ?? "";
  if (!channelId || !senderId) return null;
  if (context.botUserId && senderId === context.botUserId) return null;

  // channel_type 有就信它；没有时按 Slack 的 id 前缀猜（D = 私聊，C/G = 频道/群）。
  const channelType = event.channel_type ?? (channelId.startsWith("D") ? "im" : "channel");
  const isDirect = channelType === "im";

  const raw = event.text ?? "";
  const threadTs = event.thread_ts;
  const mentionedBot =
    event.type === "app_mention" ||
    (Boolean(context.botUserId) &&
      (raw.includes(`<@${context.botUserId}>`) || raw.includes(`<@${context.botUserId}|`))) ||
    (Boolean(threadTs) && Boolean(context.botThreads?.has(`${channelId}:${threadTs}`)));

  const allowed = allowInbound(account, {
    scope: isDirect ? "dm" : "group",
    id: isDirect ? senderId : channelId,
    ...(isDirect ? {} : { mentionedBot }),
  });
  if (!allowed) return null;

  const text = slackReadableText(raw, context.botUserId);
  const files = (event.files ?? [])
    .filter((file): file is { url_private: string; name?: string; mimetype?: string; size?: number } => Boolean(file.url_private))
    .map((file) => ({
      url: file.url_private,
      ...(file.name ? { name: file.name } : {}),
      ...(file.mimetype ? { mime: file.mimetype } : {}),
      ...(file.size ? { size: file.size } : {}),
    }));
  if (!text && !files.length) return null;

  return {
    conversationKey: isDirect ? `c2c:${senderId}` : `group:${channelId}`,
    senderId,
    text,
    sceneLabel: isDirect ? "私聊" : "群聊",
    isGroup: !isDirect,
    channelId,
    eventTs: event.ts ?? "",
    ...(threadTs ? { threadTs } : {}),
    files,
  };
}

function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 纯文本段里做 Markdown → Slack mrkdwn 的轻量转换（粗体、链接、标题）。 */
function convertMarkdownSegment(segment: string): string {
  return escapeSlack(segment)
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, "<$2|$1>")
    .replace(/\*\*([^*\n]+)\*\*/g, "*$1*");
}

/**
 * Markdown → Slack mrkdwn。Slack 不认 `**粗体**` 和 `[字](链接)`，要换成 `*粗体*` 与 `<链接|字>`；
 * 代码块原样保留（只在代码块外做转换与实体转义）。其余语法（列表、行内代码）Slack 本来就认。
 */
export function toSlackText(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```)/g)
    .map((part, index) => (index % 2 === 1 ? part : convertMarkdownSegment(part)))
    .join("");
}

/** 装一个 Slack 应用（Socket Mode）。 */
export async function createSlackAdapter(account: ChannelAccount, hooks: ChannelAdapterHooks): Promise<ChannelAdapter> {
  const botToken = account.appSecret;
  const appToken = account.appToken ?? "";
  hooks.onState("connecting");
  if (!botToken) {
    hooks.onState("error", "Slack 渠道缺少 Bot Token（xoxb-…）");
    return { stop: async () => undefined };
  }
  if (!appToken) {
    hooks.onState("error", "Slack 渠道缺少 App-Level Token（xapp-…，需 connections:write 才能开 Socket Mode）");
    return { stop: async () => undefined };
  }

  const api = await import("@slack/web-api");
  const socketApi = await import("@slack/socket-mode");
  const { WebClient, LogLevel } = api;
  const { SocketModeClient } = socketApi;

  // SDK 日志只留 warn/error 并带渠道前缀：默认 ConsoleLogger 会把每次 ping/pong 都吐到 stdout。
  const logger = {
    debug: (..._msg: unknown[]) => undefined,
    info: (..._msg: unknown[]) => undefined,
    warn: (...msg: unknown[]) => console.warn(`[channel:${account.id}]`, ...msg),
    error: (...msg: unknown[]) => console.warn(`[channel:${account.id}]`, ...msg),
    setLevel: (_level: unknown) => undefined,
    getLevel: () => LogLevel.WARN,
    setName: (_name: string) => undefined,
  };

  const client = new WebClient(botToken, { logger, logLevel: LogLevel.WARN, timeout: 15_000 });

  // 机器人自己的 user id：只有它才能把正文里的 `<@U…>` 翻译成「@了我」。也用来滤掉自己发的消息。
  let botUserId = "";
  try {
    const auth = await client.auth.test();
    botUserId = typeof auth.user_id === "string" ? auth.user_id : "";
    if (!botUserId) throw new Error("auth.test 没有返回 user_id");
  } catch (error) {
    hooks.onState("error", `Slack 凭据校验失败（请核对 Bot Token；也可能是连不上 Slack）：${describe(error)}`);
    return { stop: async () => undefined };
  }

  const seen = new Set<string>();
  const markSeen = (key: string): boolean => {
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > SEEN_LIMIT) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    return true;
  };
  /** 机器人在里面发过言的线程：线程后续回复不再要求每个字都带 @（与 OpenClaw 的隐式提及同口径）。 */
  const botThreads = new Set<string>();
  const markBotThread = (channelId: string, threadTs: string): void => {
    const key = `${channelId}:${threadTs}`;
    if (botThreads.has(key)) return;
    botThreads.add(key);
    if (botThreads.size > SEEN_LIMIT) {
      const oldest = botThreads.values().next().value;
      if (oldest !== undefined) botThreads.delete(oldest);
    }
  };

  const postText = async (channelId: string, text: string, threadTs?: string): Promise<void> => {
    const payload = toSlackText(text);
    const response = threadTs
      ? await client.chat.postMessage({ channel: channelId, text: payload, thread_ts: threadTs })
      : await client.chat.postMessage({ channel: channelId, text: payload });
    if (response.ok === false) throw new Error(`Slack 发送失败：${response.error ?? "unknown"}`);
    if (threadTs) markBotThread(channelId, threadTs);
  };

  const uploadFile = async (channelId: string, file: ChannelOutboundFile, threadTs?: string): Promise<void> => {
    const data = await readFile(file.path);
    const response = threadTs
      ? await client.files.uploadV2({ channel_id: channelId, thread_ts: threadTs, file: data, filename: file.name })
      : await client.files.uploadV2({ channel_id: channelId, file: data, filename: file.name });
    if (response.ok === false) throw new Error("Slack 上传文件失败");
    if (threadTs) markBotThread(channelId, threadTs);
  };

  /** 入站文件：`url_private` 要带 Bot Token 才下得动，所以由适配器给 `load()`，不把 token 塞进 URL。 */
  const inboundFile = (file: SlackInboundMeta["files"][number]): ChannelInboundFile => ({
    ...(file.name ? { name: file.name } : {}),
    ...(file.mime ? { mime: file.mime } : {}),
    ...(file.size ? { size: file.size } : {}),
    load: async () => {
      const response = await fetch(file.url, {
        headers: { Authorization: `Bearer ${botToken}` },
        signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`从 Slack 下载文件失败：HTTP ${response.status}（应用需要 files:read 权限）`);
      return Buffer.from(await response.arrayBuffer());
    },
  });

  const toInbound = (meta: SlackInboundMeta): ChannelInbound => ({
    conversationKey: meta.conversationKey,
    senderId: meta.senderId,
    text: meta.text,
    sceneLabel: meta.sceneLabel,
    ...(meta.files.length ? { files: meta.files.map(inboundFile) } : {}),
    reply: (text: string) => postText(meta.channelId, text, meta.threadTs),
    sendFiles: async (outbound: ChannelOutboundFile[]) => {
      for (const file of outbound) await uploadFile(meta.channelId, file, meta.threadTs);
    },
  });

  const onEvent = (args: { ack?: () => Promise<void>; event?: SlackEventFields }): void => {
    // 先应答：Slack 要求 3 秒内 ack，处理（建会话、跑 Agent）耗时很久，不能在 ack 之后。
    void Promise.resolve(args.ack?.()).catch(() => undefined);
    const meta = slackInboundMeta(account, args.event, { botUserId, botThreads });
    if (!meta) return;
    if (!markSeen(`${meta.channelId}:${meta.eventTs}`)) return;
    void Promise.resolve(hooks.onMessage(toInbound(meta))).catch((error: unknown) => {
      console.warn(`[channel] Slack 入站消息处理失败：${describe(error)}`);
    });
  };

  const socket = new SocketModeClient({
    appToken,
    autoReconnectEnabled: true,
    logger,
    logLevel: LogLevel.WARN,
  });
  socket.on("message", onEvent);
  socket.on("app_mention", onEvent);
  socket.on("connected", () => hooks.onState("connected"));
  socket.on("reconnecting", () => hooks.onState("connecting"));
  socket.on("disconnected", () => hooks.onState("connecting"));
  socket.on("error", (error: unknown) => {
    console.warn(`[channel:${account.id}] Slack Socket Mode 出错：${describe(error)}`);
    hooks.onState("error", describe(error));
  });

  let stopped = false;
  void socket.start().catch((error: unknown) => {
    if (stopped) return;
    hooks.onState("error", `Slack Socket Mode 连接失败（请核对 App-Level Token 是否带 connections:write）：${describe(error)}`);
  });

  return {
    stop: async () => {
      stopped = true;
      await socket.disconnect().catch(() => undefined);
    },
  };
}
