import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../server/app.js";
import type { AgentRepository } from "../engine/agent/repository.js";
import type { RuntimeRegistry, RuntimeProfile } from "../engine/runtime/index.js";
import type { SessionService } from "../engine/session/service.js";

/**
 * 本机文件预览通道（设计 31 §6.1b）。
 *
 * 这条路由等于「读这台机器上的任意文件」，所以测试重点只有两条：
 * 1. **只给本机**：`isLocalRequest` 判假时 403 —— 这是这条通道唯一的安全边界，必须锁住；
 * 2. **类型与新鲜度**：`/meta` 给的 MIME 要让界面按它画（界面不再按扩展名判一次），`ETag` 要能换回 304。
 */

const servers: ReturnType<typeof createApiServer>[] = [];
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function startApi(extra: Record<string, unknown> = {}, host = "127.0.0.1") {
  const agentRoot = await mkdtemp(path.join(os.tmpdir(), "local-file-"));
  roots.push(agentRoot);
  const agent = { name: "demo", description: "Demo", root: agentRoot, revision: "rev-1", manifest: { name: "demo" } };
  const agents = { agentsRoot: path.join(agentRoot, "agents"), list: vi.fn().mockResolvedValue([agent]), load: vi.fn().mockResolvedValue(agent), currentRevision: vi.fn().mockResolvedValue("rev-1"), create: vi.fn(), fork: vi.fn(), remove: vi.fn() } as unknown as AgentRepository;
  const runtime = { name: "pi", capabilities: () => ({ shell: true, filesystem: true, sessionResume: true, cancel: true }), healthCheck: vi.fn().mockResolvedValue(true) };
  const runtimes = { names: vi.fn().mockReturnValue(["pi"]), has: vi.fn().mockReturnValue(true), get: vi.fn().mockReturnValue(runtime) } as unknown as RuntimeRegistry;
  const sessions = {
    get: vi.fn().mockResolvedValue(null),
    list: vi.fn().mockResolvedValue([]),
    listSummaries: vi.fn().mockResolvedValue([]),
    countByAgent: vi.fn().mockResolvedValue(new Map()),
    create: vi.fn(),
    startSend: vi.fn(),
  } as unknown as SessionService;
  const runtimeProfile: RuntimeProfile = { provider: "pi", providers: ["pi"], model: "m", capabilities: { shell: true }, timeout_seconds: 3600 };
  const deps = {
    agents, runtimes, runtimeProfile, sessions,
    modelConnections: { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue(null), listForRuntime: vi.fn().mockResolvedValue([]) },
    scheduler: { start: vi.fn(), stop: vi.fn(), register: vi.fn(), unregister: vi.fn(), runNow: vi.fn() },
    scheduleStore: { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
    ...extra,
  } as unknown as Parameters<typeof createApiServer>[0];
  const server = createApiServer(deps);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, () => resolve()));
  const port = (server.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}`, root: agentRoot };
}

const q = (file: string): string => `/api/local-file?path=${encodeURIComponent(file)}`;

describe("/api/local-file", () => {
  it("把本机一个文本文件按 UTF-8 + 明文返回，并给出可复用的 ETag", async () => {
    const { base, root } = await startApi();
    const file = path.join(root, "note.md");
    await writeFile(file, "# 标题\n正文", "utf8");

    // 响应被 `send()` 包一层 `{data:…}`（同其它接口）。
    const meta = (await (await fetch(`${base}/api/local-file/meta?path=${encodeURIComponent(file)}`)).json()).data;
    expect(meta.mime).toBe("text/markdown");
    expect(meta.name).toBe("note.md");
    expect(meta.size).toBe(Buffer.byteLength("# 标题\n正文", "utf8"));
    expect(typeof meta.etag).toBe("string");

    const res = await fetch(`${base}${q(file)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    // 这一条是"抽屉能不能被嵌"的全部：全局 XFO 必须摘掉，否则 iframe 整条被拦。
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(await res.text()).toBe("# 标题\n正文");

    // 同一内容再要一次：304，不重传全文（抽屉刷新时靠它）。
    const cached = await fetch(`${base}${q(file)}`, { headers: { "if-none-match": meta.etag } });
    expect(cached.status).toBe(304);
  });

  it("HTML 走沙箱 CSP；不存在的文件 404；目录与非绝对路径 400", async () => {
    const { base, root } = await startApi();
    const html = path.join(root, "page.html");
    await writeFile(html, "<h1>hi</h1>", "utf8");

    const res = await fetch(`${base}${q(html)}`);
    expect(res.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
    /*
     * 本机 HTML 与面板同一档（2026-12-06 用户要求去掉抽屉限制）：`allow-same-origin` + `connect-src 'self'`
     * ——否则页面里的 `localStorage`、`fetch('data.json')`、兄弟 `style.css`/`app.js` 全被拦，游戏这类页面
     * 跑不起来。上传来的页面（`direction: "in"`）仍是 `script-src 'none'` + `connect-src 'none'`（见
     * `attachment-routes.test.ts` 那条）。
     */
    expect(res.headers.get("content-security-policy")).toContain("allow-same-origin");
    expect(res.headers.get("content-security-policy")).toContain("connect-src 'self'");
    // 本机 HTML 也是沙箱 iframe：注入外链桥接，让页面里的链接在抽屉里就地换页而不是点了没反应。
    const body = await res.text();
    expect(body).toContain("<h1>hi</h1>");
    expect(body).toContain("cyber-agents:preview-link");

    expect((await fetch(`${base}${q(path.join(root, "nope.txt"))}`)).status).toBe(404);
    expect((await fetch(`${base}${q(root)}`)).status).toBe(400);
    /*
     * 相对路径：**不再是 400**（用户 2026-12-06 报的 bug 本体）。
     *
     * 以前这里断言 400「path must be absolute」，结果 Agent 写 `artifacts/x.png`（文件就在工作区里）
     * 用户一点就是“文件已不在”。现在相对路径按 Agent 工作区解析：没给 `agent` 时解析不到基准目录，
     * 就如实回 404（而不是 400 “你路径写错了”），因为它确实找不到文件。
     */
    expect((await fetch(`${base}/api/local-file?path=relative.txt`)).status).toBe(404);
    expect((await fetch(`${base}/api/local-file`)).status).toBe(400);
  });

  it("相对路径：按 Agent 工作区解析到真实文件，而不是“路径写错了”", async () => {
    /*
     * 用户 2026-12-06 报的 bug 本体：Agent 在回答里写 `artifacts/x.png`，文件就在它工作区里，
     * 用户一点却是「文件已不在」。原因是服务端只收绝对路径，前端拼出来的是浏览器地址 → 404。
     *
     * 这条用例锁住“真的把字节吐出来了”，不是“换了个 404 状态码”。
     */
    const { base } = await startApi();
    const workspace = path.join(roots[0]!, "agents", "demo");
    await mkdir(path.join(workspace, "artifacts"), { recursive: true });
    await writeFile(path.join(workspace, "artifacts", "图 片.png"), "PNGDATA");

    const rel = "artifacts/图 片.png";
    const meta = await (await fetch(`${base}/api/local-file/meta?path=${encodeURIComponent(rel)}&agent=demo`)).json() as { data: { path: string; isDirectory: boolean } };
    expect(meta.data.path).toBe(path.join(workspace, "artifacts", "图 片.png"));
    expect(meta.data.isDirectory).toBe(false);

    const bytes = await fetch(`${base}/api/local-file?path=${encodeURIComponent(rel)}&agent=demo`);
    expect(bytes.status).toBe(200);
    expect(await bytes.text()).toBe("PNGDATA");

    // 没给 agent 时没有基准目录 → 如实 404，并带上试过的形态
    const noAgent = await fetch(`${base}/api/local-file/meta?path=${encodeURIComponent(rel)}`);
    expect(noAgent.status).toBe(404);
    expect(await noAgent.text()).toContain("tried");

    // 有 agent 但文件真不在：404 且能看出试了哪些
    const ghost = await fetch(`${base}/api/local-file/meta?path=${encodeURIComponent("artifacts/nope.png")}&agent=demo`);
    expect(ghost.status).toBe(404);
    expect(await ghost.text()).toContain("tried");
  });

  it("文件夹：meta 说是目录而不是 400，`/open` 把它交给本机系统（用户 2026-11-21）", async () => {
    const opened: string[] = [];
    const { base, root } = await startApi({ openExternal: async (target: string) => { opened.push(target); return { opened: true }; } });
    const dir = path.join(root, "剪映音色克隆");
    await mkdir(dir, { recursive: true });

    // 以前这里回 400「path is a directory」，界面于是画「预览失败」。回答里的 `file:///…` 目录链接
    // 必须能被认出来，才能走“直接打开文件夹”那条路。
    const meta = (await (await fetch(`${base}/api/local-file/meta?path=${encodeURIComponent(dir)}`)).json()).data;
    expect(meta.isDirectory).toBe(true);
    expect(meta.name).toBe("剪映音色克隆");
    // 字节流那条路对目录仍然 400：浏览器没法“预览一个目录”。
    expect((await fetch(`${base}${q(dir)}`)).status).toBe(400);

    const openedRes = (await (await fetch(`${base}/api/local-file/open`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: dir }),
    })).json()).data;
    expect(openedRes).toMatchObject({ opened: true, path: dir });
    expect(opened).toEqual([dir]);

    // 不存在的路径不当成功：`xdg-open` 对不存在的也会退出 0。
    const missing = await fetch(`${base}/api/local-file/open`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: path.join(root, "nope") }),
    });
    expect(missing.status).toBe(404);
    // 相对路径同样先解析再判存在：解析不到就 404（不再是因为“不是绝对路径”而 400）。
    expect((await fetch(`${base}/api/local-file/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "relative" }) })).status).toBe(404);
  });

  it("`/open` 走白名单：文档能开，exe/bat/未知后缀一律不交给桌面程序（用户 2026-12-06）", async () => {
    /*
     * 这条通路等于「让服务端把某个文件交给桌面程序」。对 `.docx` 是「打开」，对 `.exe`/`.bat`
     * 就是「执行」——所以白名单是硬边界，不是偏好。拒绝回 200 + `opened: false` + 原因，
     * 界面据此说一句并改成下载。
     */
    const opened: string[] = [];
    const { base, root } = await startApi({ openExternal: async (target: string) => { opened.push(target); return { opened: true }; } });
    const doc = path.join(root, "报告.docx");
    const exe = path.join(root, "安装包.exe");
    const script = path.join(root, "run.sh");
    const odd = path.join(root, "a.qqqzzz");
    for (const file of [doc, exe, script, odd]) await writeFile(file, "x");

    const post = async (file: string) => (await (await fetch(`${base}/api/local-file/open`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: file }),
    })).json()).data as { opened: boolean; reason?: string; refusal?: string };

    // 文档类：真的交给系统程序。
    expect(await post(doc)).toMatchObject({ opened: true, path: doc });
    expect(opened).toEqual([doc]);

    // 会被系统执行的一律不交给它，并说清是哪一种原因。
    expect(await post(exe)).toMatchObject({ opened: false, reason: "not-openable", refusal: "executable" });
    expect(await post(script)).toMatchObject({ opened: false, reason: "not-openable", refusal: "executable" });
    expect(await post(odd)).toMatchObject({ opened: false, reason: "not-openable", refusal: "unknown-type" });
    // 关键断言：上面三个真的没有到达 openExternal。
    expect(opened).toEqual([doc]);

    // meta 提前告诉界面能不能开，所以那个按钮本来就不会出现在 exe 上。
    const metaOf = async (file: string) => (await (await fetch(`${base}/api/local-file/meta?path=${encodeURIComponent(file)}`)).json()).data as { openable?: boolean; refusal?: string };
    expect(await metaOf(doc)).toMatchObject({ openable: true });
    expect(await metaOf(exe)).toMatchObject({ openable: false, refusal: "executable" });
    expect(await metaOf(odd)).toMatchObject({ openable: false, refusal: "unknown-type" });
  });

  it("`/open` 同样只给本机：局域网地址进来的请求开不了窗口", async () => {
    // 与附件那条一致：默认配置下 API 只接受 Host 为回环的请求（`isTrustedHost`），从别的电脑根本
    // 到不了这条路由；就算到了，`isLocalRequest` 也会让系统窗口“开在服务器上”，所以这里只验“没开”。
    const lan = Object.values(os.networkInterfaces()).flat().find((info) => info && info.family === "IPv4" && !info.internal)?.address;
    if (!lan) return;
    const opened: string[] = [];
    const { base, root } = await startApi({ openExternal: async (target: string) => { opened.push(target); return { opened: true }; } }, "0.0.0.0");
    const port = new URL(base).port;
    const res = await fetch(`http://${lan}:${port}/api/local-file/open`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: root }),
    });
    expect(res.status).toBe(403);
    expect(opened).toEqual([]);
  });

  it("文本的都得能看：扩展名认不出时按内容嗅探，二进制仍然照实说看不了", async () => {
    const { base, root } = await startApi();
    // 2026-11-16 用户原话「文本的都得能看」。实证起因：桌面上的一个 `.tsx` 在抽屉里显示「看不了」
    // —— MIME 表里没有它，一律落到 octet-stream。嗅探兜底后，表不再是判定上限。
    const code = path.join(root, "组件.view");
    await writeFile(code, "export const A = () => <div>你好</div>;\n", "utf8");
    const meta = (await (await fetch(`${base}/api/local-file/meta?path=${encodeURIComponent(code)}`)).json()).data;
    expect(meta.mime).toBe("text/plain");
    const res = await fetch(`${base}${q(code)}`);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toContain("你好");

    // 二进制不能被嗅探成文本：否则图片会被当纯文本吐一屏乱码。
    const png = path.join(root, "shot.bin");
    await writeFile(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));
    expect((await (await fetch(`${base}/api/local-file/meta?path=${encodeURIComponent(png)}`)).json()).data.mime).toBe("application/octet-stream");
  });

  it("Range：视频/PDF 拖进度条要能分段取", async () => {
    const { base, root } = await startApi();
    const file = path.join(root, "clip.mp4");
    await writeFile(file, Buffer.alloc(2048, 7));
    const res = await fetch(`${base}${q(file)}`, { headers: { range: "bytes=0-1023" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-1023/2048");
    expect((await res.arrayBuffer()).byteLength).toBe(1024);
  });

  it("非本机请求一律 403（这条通道等于任意文件读，不能给局域网）", async () => {
    const { base, root } = await startApi();
    // 从回环进来的请求会被判成本机；这里直接验判定函数本身，避免"测试机没有外部网卡"导致空跑。
    const { isLocalRequest } = await import("../server/open-external.js");
    expect(isLocalRequest("::1")).toBe(true);
    expect(isLocalRequest("::ffff:127.0.0.1")).toBe(true);
    expect(isLocalRequest("192.168.1.20")).toBe(false);
    expect(isLocalRequest(undefined)).toBe(false);
    // 端到端那一半：路由本身确实调了它（改成不调时这条会红）。
    const source = await (await import("node:fs/promises")).readFile(path.join(import.meta.dirname, "../server/routes/local-file.ts"), "utf8");
    expect(source).toContain("isLocalRequest(request.socket.remoteAddress)");
    const ok = await fetch(`${base}${q(path.join(root, "x.txt"))}`);
    expect([403, 404]).toContain(ok.status);
  });

  it("Windows 形态的路径：`file:///C:/x` 去掉协议后是 `/C:/x`，盘符前那个斜杠要剥掉", async () => {
    // 这条只能在真的 Windows 上验行为，这里验判定函数本身：Linux 的 `/c:/x` 是合法绝对路径，不许剥。
    const { normalizeLocalPath } = await import("../server/routes/local-file.js");
    if (process.platform === "win32") expect(normalizeLocalPath("/C:/Users/x/a.md")).toBe("C:\\Users\\x\\a.md");
    else expect(normalizeLocalPath("/C:/Users/x/a.md")).toBe("/C:/Users/x/a.md");
    // 相对路径照旧拒掉（这条通道读的是这台机器上的任意文件，不接工作区相对路径）。
    expect(() => normalizeLocalPath("relative.txt")).toThrow();
  });
});
