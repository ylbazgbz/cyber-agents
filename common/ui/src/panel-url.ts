/**
 * 「这段 http(s) 地址是不是平台自己的面板页面」——纯函数，给 `preview-store.ts` 的 `urlTarget` 用。
 *
 * 为什么需要它：面板地址（`/api/agents/<名字>/panels/<面板>/<文件>`）当作**普通网址**打开时，
 * 抽屉走的是跨站那套沙箱（不给 `allow-same-origin`），页面变成不透明源：
 *
 * - `localStorage` 抛 `SecurityError`（游戏存档写不进去）；
 * - `window.origin` 是 `"null"`，凡是按 origin 判断的逻辑全失效；
 * - 最要命的是**每个平台页面都自带一条 `sandbox` CSP**（`panelCsp()`），浏览器把它与 iframe 属性
 *   取交集——面板地址在网址那套沙箱下拿到的权限比它自己声明的还少。
 *
 * 2026-12-06 实测（无头 Chrome，两种沙箱各跑一遍同一个页面）：`http://127.0.0.1:8123/` 这种**普通
 * 第三方页面**在两种沙箱下样式与脚本都正常（`cssApplied: rgb(1, 2, 3)`、`scriptRan: true`），
 * 差别只有 `origin` 与 `localStorage`。所以这条识别不是"救样式"，是**把同源能力还给它本来就该有
 * 的那一档**——面板和本机文件本来就是这台机器上的东西。
 *
 * 识别**以 `url.origin` 为准**，不看主机名字面量：平台可能装在别的端口、被反代到别的域名、
 * 或用 `file://` 打开（那时 `url.origin` 是 `"null"`，永远不匹配——本机文件走 `file://` 那条路）。
 * 前缀 `location.origin + "/api/agents/"` 保证跨站地址（哪怕是别人的 `/api/agents/…`）**一定不匹配**。
 */

/** 解析 `panels/<面板>/<文件…>` 那一段。面板 id 与文件名都是单段，文件名里中文会被百分号编码。 */
export interface PanelPageRef {
  /** Agent 身份名（URL 里是编码过的，这里已经解回原样）。 */
  agent: string;
  /** 面板 id（`panels/<id>/` 的目录名）。 */
  panel: string;
  /** 入口文件名，缺省 `index.html`（与 `resolvePanelFile` 的默认一致）。 */
  file: string;
}

/**
 * `href` 是平台自己的面板页面 → 返回拆出来的三段；不是 → `null`。
 *
 * 只认**同一个 origin**：`origin` 相同即同一套服务端，面板路由由它自己鉴权与限定目录，
 * 不存在"把外部网页伪装成面板"的口子（外部网页的 origin 一定不同）。
 */
export function panelPageRef(href: string, origin: string): PanelPageRef | null {
  const trimmed = href.trim();
  if (!trimmed || !origin || origin === "null") return null;
  let url: URL;
  let base: URL;
  try {
    url = new URL(trimmed);
    base = new URL(origin);
  } catch {
    return null;
  }
  if (url.origin !== base.origin) return null;
  // 必须落在 `/api/agents/` 下面，且正好是 `…/panels/<panel>/<file>`（文件可省 = 入口页）。
  const prefix = "/api/agents/";
  if (!url.pathname.startsWith(prefix)) return null;
  const rest = url.pathname.slice(prefix.length).split("/");
  // <agent> / panels / <panel> / <file…>：文件只取第一段（面板目录是平铺的，不允许子目录）。
  if (rest.length < 3 || rest[1] !== "panels") return null;
  const rawAgent = rest[0]!;
  const rawPanel = rest[2]!;
  const rawFile = rest[3] ?? "index.html";
  if (!rawAgent || !rawPanel || !rawFile) return null;
  const decode = (value: string): string | null => {
    try {
      const out = decodeURIComponent(value);
      // `..`、空段、含分隔符的段都不是合法的面板文件（服务端 `isSafeAttachmentId` 会拒，这里提前判掉，
      // 免得把一个必然 400 的地址当成面板打开、抽屉里再显示一次失败）。
      return out && !out.includes("/") && !out.includes("\\") && out !== "." && out !== ".." ? out : null;
    } catch {
      return null;
    }
  };
  const agent = decode(rawAgent);
  const panel = decode(rawPanel);
  const file = decode(rawFile);
  if (!agent || !panel || !file) return null;
  return { agent, panel, file };
}
