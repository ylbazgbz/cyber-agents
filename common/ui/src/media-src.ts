/**
 * 回答里的图片 / 视频地址要不要改写成平台自己的字节通道——纯函数，唯一判定点。
 *
 * 为什么必须改写（不是"顺手优化"）：页面是从 `http://127.0.0.1:8091` 打开的，浏览器**不允许**
 * 它去读 `file://` 的子资源（图片、视频一律被拦，控制台只有一行 `Not allowed to load local resource`），
 * 而相对路径（`artifacts/x.png`）会按页面地址解析成 `/artifacts/x.png`，服务端没有这个路由 → 404。
 * 实测（2026-12-06，`renderToStaticMarkup` 输出）：`![a](file:///tmp/x.png)` 渲染成
 * `<img src="file:///tmp/x.png">`，地址本身留着，但浏览器拿不到字节。所以「Agent 说图在哪」
 * 和「用户看得见图」之间差的就是这一层改写。
 *
 * 三条规则：
 * - `file://` / `file:` → 本机文件通道 `/api/local-file?path=…`（服务端只收**绝对**路径，回环请求才通）。
 * - 绝对路径（`/data/x.png`、`C:\\x.png`）→ 同上。**不**按扩展名猜"这是不是媒体"，只按形状判。
 * - 其它（`http(s):`、`data:`、`/api/…`、相对路径）→ 原样返回。相对路径没有基准目录可拼
 *   （浏览器端不知道 Agent 的工作区在哪），宁可如实空着，也不拼一个注定 404 的地址。
 *
 * 之所以只吃"地址形状"、不看扩展名：扩展名 → MIME 的表只有服务端一张
 * （`engine/session/attachments.ts`），界面再判一次就是第二张表，早晚漂移。
 */

/** `/api/local-file?path=…`（与 `api.ts` 的 `localFileUrl` 同一个形状；这里不 import，避免循环依赖）。
 *
 * `agent` 只在**相对路径**时带：服务端拿它当基准目录（`<数据根>/agents/<agent>/`），
 * 绝对路径不需要、也不该受它影响。
 */
function localFileUrl(path: string, agent?: string): string {
  const base = `/api/local-file?path=${encodeURIComponent(path)}`;
  return agent ? `${base}&agent=${encodeURIComponent(agent)}` : base;
}

/**
 * 这个地址是不是「本机相对路径」：`artifacts/x.png` 这种需要基准目录才能定位的。
 *
 * 拿不到 agent 时不能硬发请求（会被服务端拼到 `agents/` 根上，可能命中别人的同名文件），
 * 所以调用方需要能认出这一类并降级成卡片。
 */
export function isRelativePathSrc(value: string | undefined): boolean {
  const src = (value ?? "").trim();
  if (!src || src.startsWith("/api/") || /^(data|blob|https?):/i.test(src)) return false;
  if (fileUrlToPath(src) || isAbsolutePath(src)) return false;
  return looksLikeRelativePath(src);
}

/** `file:///home/a.png` / `file://C:/a.png` → `/home/a.png` / `C:/a.png`；不是 file: 就返回 `null`。 */
function fileUrlToPath(src: string): string | null {
  const lower = src.toLowerCase();
  if (!lower.startsWith("file:")) return null;
  let rest = src.slice(5);
  // `file://host/path` 这种带主机的形式只认空主机（`file:///path` 与 `file:///C:/path`）。
  if (rest.startsWith("//")) rest = rest.slice(2);
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // 坏掉的百分号编码：留着原样，交给服务端 400，界面会如实说"预览失败"。
  }
  // Windows 的 `file:///C:/x` 解码后是 `/C:/x`，去掉前导斜杠才是可用的绝对路径。
  if (/^\/[a-zA-Z]:[\\/]/.test(rest)) rest = rest.slice(1);
  return rest || null;
}

/** 绝对路径的形状：POSIX `/x` 或 Windows `C:\x` / `C:/x`。 */
function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(value);
}

/**
 * 「这看起来是个本机路径，不是网址」——用于把**相对路径**也接进本机文件通道。
 *
 * 为什么相对路径必须接（这是用户报的 bug 本体）：Agent 在回答里写 `artifacts/x.png`
 * 或者 `sessions/attachments/…/a.png`，文件就在它的工作区里**真实存在**；而页面是从
 * `http://127.0.0.1:8091` 打开的，浏览器把这个相对地址拼成 `/artifacts/x.png`，服务端没有这条路由 → 404。
 * 于是「Agent 说文件在这、用户一点却说没有」。原来这里刻意不改写（“没有基准目录可拼”），
 * 但那个理由只在**浏览器端**成立——服务端知道工作区在哪，把路径连同 Agent 名交给它就解得了。
 *
 * 不碰的：带协议的（`http:`/`data:`/`file:`/`mailto:` 等）、站内绝对地址（`/api/…`）、
 * 页内锚点（`#x`）、以及 `<img src>` 常见的空串。带协议的由各自代码分支先处理掉。
 */
function looksLikeRelativePath(value: string): boolean {
  if (!value || value.startsWith("#") || value.startsWith("?")) return false;
  // 有 scheme（`xxx:`）的一律不当路径：`mailto:`、`tel:`、`vscode:` 等都在这里出去。
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return false;
  if (value.startsWith("/api/")) return false;
  return true;
}

/**
 * 「这段 Markdown 里的地址该用哪个 HTML 元素画」。
 *
 * **与 `preview.ts` 的 `previewKind` 不是一回事**，别把两张表合成一张：
 * - `previewKind` 答的是「抽屉能不能预览、怎么预览」，它**只吃服务端给的 MIME**（那里的注释解释了
 *   为什么：扩展名→MIME 的表只该有一份）。
 * - 这里答的是「这段 Markdown 里出现一个地址，用哪个 HTML 元素画」，而 Markdown 只有 `![](...)`
 *   一种媒体语法，浏览器端拿不到 MIME（拿一次就得是异步请求，渲染期做不到）。所以只能看扩展名，
 *   而且只认**已知的容器格式**；认不出的一律 `unknown`，由调用方决定下一步（加载失败时再按真 MIME 判）。
 *
 * 为什么必须有 `audio` 这一档（2026-12-06 用户实测）：`![语音](a.mp3)` 以前走到「不是视频就当图片」，
 * 于是画成一张破图。Markdown 没有音频语法，音频只能从这一条路进来。
 */
export type MediaKind = "image" | "video" | "audio" | "unknown";

const VIDEO_EXT = /\.(mp4|webm|ogv|mov|m4v|mkv|avi)(?:[?#].*)?$/i;
/** `ogg` 既可能是音频也可能是视频（`ogv` 才是明确的视频）：按音频画，用户能听；按视频画就是一块黑。 */
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|flac|opus|weba|oga|ogg|amr|wma|aiff?)(?:[?#].*)?$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg|tiff?)(?:[?#].*)?$/i;

/**
 * 地址 → 该用哪个元素。**纯形状判定**，不看内容、不发请求。
 *
 * `data:` / `blob:` 自带类型（`data:audio/mpeg;…`）：从 MIME 前缀就能读出来，别当成 unknown。
 * 其余认不出的一律 `unknown`——调用方先按图片画，`onError` 时再用服务端 MIME 精判一次。
 */
export function mediaKindOf(value: string | undefined): MediaKind {
  const src = (value ?? "").trim();
  if (!src) return "unknown";
  const dataType = /^data:([a-z]+)\//i.exec(src);
  if (dataType) {
    const family = dataType[1]!.toLowerCase();
    if (family === "image") return "image";
    if (family === "video") return "video";
    if (family === "audio") return "audio";
    return "unknown";
  }
  // `blob:` 地址看不出类型（要看 blob 自身），当 unknown 让它按图片试一次。
  if (/^blob:/i.test(src)) return "unknown";
  if (VIDEO_EXT.test(src)) return "video";
  if (AUDIO_EXT.test(src)) return "audio";
  if (IMAGE_EXT.test(src)) return "image";
  return "unknown";
}

/** 地址的最后一段当名字：`/api/local-file?path=%2Ftmp%2Fcat.png` → `cat.png`。 */export function mediaName(value: string | undefined): string {
  const src = (value ?? "").trim();
  if (!src) return "";
  // 本机通道把真路径放在 `path=` 里，直接切地址会得到 `local-file` 这种假名字。
  const query = /[?&]path=([^&]*)/.exec(src);
  const direct = src.startsWith("/api/") && query?.[1] ? safeDecode(query[1]) : null;
  const path = direct ?? localPathOf(src) ?? src;
  const clean = path.split(/[?#]/)[0] ?? path;
  const last = clean.split(/[/\\]/).filter(Boolean).pop();
  if (!last) return "";
  return safeDecode(last);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 把一个「媒体地址」反解回「真路径 + 相对路径的基准 Agent」。
 *
 * 为什么必须一起解（评审 B 指出的坑）：渲染时相对路径被拼成了
 * `/api/local-file?path=artifacts%2Fx.png&agent=A`；到了要精判（加载失败后问一下真 MIME）的时候，
 * 如果只拿 `path=` 去请求，`agent` 就丢了——服务端没有基准目录 → 404 → 一张本该正常的小图标被
 * 降级成卡片，前面那条「相对路径能看」的修复等于白做。
 *
 * 不是本机通道的地址（`https:`、`data:`、附件通道、裸路径）→ `agent` 为空，路径用 `localPathOf` 同一套规则。
 */
export function parseMediaSrc(value: string | undefined): { path: string; agent?: string } | null {
  const src = (value ?? "").trim();
  if (!src) return null;
  if (src.startsWith("/api/local-file")) {
    const query = /[?&]path=([^&]*)/.exec(src);
    if (!query?.[1]) return null;
    const agentMatch = /[?&]agent=([^&]*)/.exec(src);
    const agent = agentMatch?.[1] ? safeDecode(agentMatch[1]) : undefined;
    return { path: safeDecode(query[1]), ...(agent ? { agent } : {}) };
  }
  // 其它来源（附件通道 `/api/sessions/…`、`data:`、`blob:`、`https:`）：没有本机路径可给。
  if (src.startsWith("/api/")) return null;
  const path = localPathOf(src);
  return path ? { path } : null;
}

/**
 * 把 Markdown 里的媒体地址换成浏览器真能取到字节的地址。
 *
 * @param src `<img>` / `<video>` 上的 `src`（已经过 `react-markdown` 的 `urlTransform`）
 * @returns 可用的地址；`""` 表示这个地址已经被过滤掉了（`urlTransform` 洗成了空串），别画一个坏图。
 */
export function mediaSrc(src: string | undefined, agent?: string): string {
  const value = (src ?? "").trim();
  if (!value) return "";
  const fromFile = fileUrlToPath(value);
  if (fromFile) return localFileUrl(fromFile, agent);
  // `data:` / `blob:` / `http(s):` / 站内绝对地址（`/api/…`）：原样。注意站内绝对地址形如 `/api/x`
  // 也算"以 / 开头"，所以要在本机路径判定之前先放行已知的站内前缀。
  if (/^(data|blob|https?):/i.test(value) || value.startsWith("/api/")) return value;
  if (isAbsolutePath(value)) return localFileUrl(decodePath(value), agent);
  // 相对路径：交给服务端按 Agent 工作区解析（见 `looksLikeRelativePath` 的注释）。
  // **没有 agent 就不发这条请求**（评审 A 的 P1）：服务端 `agentBases` 在缺 `agent` 时会把基准退到
  // `<数据根>/agents/`，于是 `artifacts/x.png` 会被拼成 `<数据根>/agents/artifacts/x.png`——如果那里
  // 真的有同名目录，界面就会**静默显示别的 Agent 的文件**。宁可让调用方画一张「找不到」卡片。
  if (looksLikeRelativePath(value)) return agent ? localFileUrl(decodePath(value), agent) : "";
  return value;
}

/**
 * 路径里的百分号编码先还原成字面字符，再交给 `localFileUrl` 编一次。
 *
 * 为什么必须还原：`react-markdown` 会先对 `![](/a/中文.png)` 这类的**非 ASCII 路径**做一次
 * `encodeURI`，`src` 到这里已经是 `%E4%B8%AD%E6%96%87`。再 `encodeURIComponent` 一次就变成
 * `%25E4%25B8%25AD…`，服务端解一次拿到字面 `%E4%B8%AD…`，`stat` 不到 → 400，用户看到的是一张破图
 * （实测 2026-12-06，工作区路径本来就带中文，所以第一次点开就炸）。
 * 反过来，`file://` 那条路已经在 `fileUrlToPath` 里解过码了，这里只处理裸路径。
 */
function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 地址是不是"本机文件通道给的"（点开时该进抽屉的 `source: "file"`，而不是灯箱里的原地址）。 */
export function localPathOf(src: string | undefined): string | null {
  const value = (src ?? "").trim();
  const fromFile = fileUrlToPath(value);
  if (fromFile) return fromFile;
  if (value.startsWith("/api/")) return null;
  // 同上：`react-markdown` 会把非 ASCII 路径先编码一次，这里要拿到字面路径才好当标题/写盘地址。
  if (isAbsolutePath(value)) return decodePath(value);
  // 相对路径也算本机文件（服务端按 Agent 工作区解析）；否则图片点开只能看不能下。
  return looksLikeRelativePath(value) ? decodePath(value) : null;
}
