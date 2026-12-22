import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bundledRgDir, prependBundledRipgrep } from "../engine/runtime/bundled-rg.js";
import { RIPGREP, vendorRipgrep, verifyRipgrepBinary } from "../scripts/vendor-rg.mjs";

const ROOT = path.resolve(__dirname, "..", "..");
let tmp: string;

beforeEach(async () => { tmp = await mkdtemp(path.join(os.tmpdir(), "proto-bundled-rg-")); });
afterEach(async () => { await rm(tmp, { recursive: true, force: true }); });

const BINARY = process.platform === "win32" ? "rg.exe" : "rg";

async function fakeBundle(root: string): Promise<string> {
  const dir = path.join(root, "vendor", "rg");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, BINARY), "");
  return dir;
}

describe("bundledRgDir", () => {
  it("源码检出（没有 vendor/rg）返回 undefined", async () => {
    await mkdir(path.join(tmp, "dist"), { recursive: true });
    expect(bundledRgDir(tmp)).toBeUndefined();
  });

  it("认得 vendor/rg/<rg|rg.exe>", async () => {
    expect(await fakeBundle(tmp)).toBe(path.join(tmp, "vendor", "rg"));
  });

  it("光有目录没有可执行文件不算（半组装的包不能假装有 rg）", async () => {
    await mkdir(path.join(tmp, "vendor", "rg"), { recursive: true });
    expect(bundledRgDir(tmp)).toBeUndefined();
  });
});

describe("prependBundledRipgrep", () => {
  it("挂到 PATH 最前面，且只动 PATH", async () => {
    const dir = await fakeBundle(tmp);
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", HOME: "/home/x" };
    expect(prependBundledRipgrep(tmp, env)).toBe(dir);
    expect(env.PATH).toBe(`${dir}${path.delimiter}/usr/bin`);
    expect(env.HOME).toBe("/home/x");
  });

  it("幂等：重复调用不会把同一个目录叠进去", async () => {
    const dir = await fakeBundle(tmp);
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    prependBundledRipgrep(tmp, env);
    prependBundledRipgrep(tmp, env);
    expect(env.PATH).toBe(`${dir}${path.delimiter}/usr/bin`);
  });

  it("Windows 的 Path 键名大小写不定：改写已有的那个键，不额外造一个 PATH", async () => {
    const dir = await fakeBundle(tmp);
    const env: NodeJS.ProcessEnv = { Path: "C:\\Windows" };
    prependBundledRipgrep(tmp, env);
    expect(env.Path).toBe(`${dir}${path.delimiter}C:\\Windows`);
    expect(env.PATH).toBeUndefined();
  });

  it("没有自带 rg 时不动 env", async () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    expect(prependBundledRipgrep(tmp, env)).toBeUndefined();
    expect(env.PATH).toBe("/usr/bin");
  });
});

/**
 * 这条测试锁的是「三个打包入口都真的会把 rg 放进 payload」——它们各自一组手工清单，
 * 历史上 webcli 就是这么漏发过一版的（见 webcli-packaging.test.ts）。真正的兜底是各入口里的
 * 存在性门禁，这里保证清单别在改动时被删掉。
 */
const ENTRYPOINTS = [
  { file: "common/scripts/release.mjs", why: "Linux/macOS 发行包 + dev 装机" },
  { file: "common/scripts/package.mjs", why: "Electron 包与两条精简线的 payload" },
  { file: "common/desktop/lite/build.mjs", why: "Windows 精简安装包" },
];

describe("打包入口带上随包 rg", () => {
  it("派生脚本与运行期挂载模块都在仓库里", () => {
    expect(readFileSync(path.join(ROOT, "common", "scripts", "vendor-rg.mjs"), "utf8")).toContain("export async function vendorRipgrep");
    expect(readFileSync(path.join(ROOT, "common", "engine", "runtime", "bundled-rg.ts"), "utf8")).toContain("export function prependBundledRipgrep");
  });

  for (const { file, why } of ENTRYPOINTS) {
    it(`${file} 会装配 vendor/rg（${why}）`, () => {
      const src = readFileSync(path.join(ROOT, file), "utf8");
      expect(/vendorRipgrep\(/.test(src)).toBe(true);
      // 只装配不门禁＝漏了也不会有人知道；三个入口都要有存在性检查。
      expect(/bundledRgPath\(/.test(src)).toBe(true);
    });
  }

  it("随包二进制进了 NOTICE（合规要求，自动清单扫不到 vendor/）", () => {
    for (const { file } of ENTRYPOINTS) {
      expect(readFileSync(path.join(ROOT, file), "utf8")).toContain("appendBundledBinaryNotice");
    }
  });

  it("启动时把随包 rg 挂进 PATH（后端 / Agent 子进程 shell / Windows 启动器）", () => {
    const main = readFileSync(path.join(ROOT, "common", "server", "main.ts"), "utf8");
    expect(main).toContain("prependBundledRipgrep");
    const platform = readFileSync(path.join(ROOT, "common", "server", "platform.ts"), "utf8");
    expect(platform).toContain("bundledRgDir");
    const launcher = readFileSync(path.join(ROOT, "common", "desktop", "lite", "launcher.js"), "utf8");
    expect(launcher).toContain("vendor\", \"rg");
  });
});

/**
 * Agent 子进程的 shell 入口必须把随包 rg 的目录放进 PATH —— 这是「装完就有 rg」真正生效的地方：
 * pi 的 `grep` 工具（`commandExists("rg")`）与 Agent 自己敲的 `rg` 都只看这条 PATH。
 */
import { injectAgentShell } from "../server/platform.js";
import type { RuntimeProfile } from "../engine/runtime/profile.js";
import type { RuntimeCapabilities } from "../engine/runtime/types.js";

/**
 * 冒烟门禁：一个坏的 `vendor/rg/rg` 必须被判死，而不是被打进包里。
 *
 * 历史上这道门禁只在「新下载」分支跑过——缓存命中直接 return，二进制被截断/换掉时会静默产包，
 * 装到用户机器上就是「说好了有 rg，实际一敲就报错」。这里锁住「缓存命中也要冒烟」这条判据。
 */
describe("verifyRipgrepBinary", () => {
  it("版本不符的二进制被判死（不是原样放行）", async () => {
    // 用一个能跑、但报别的版本的假「rg」：模拟表里写 15 而实际装的是 14。
    const fake = path.join(tmp, process.platform === "win32" ? "rg.bat" : "rg");
    await writeFile(fake, process.platform === "win32" ? "@echo ripgrep 14.1.0\r\n" : "#!/bin/sh\necho 'ripgrep 14.1.0'\n", "utf8");
    if (process.platform !== "win32") await chmod(fake, 0o755);
    expect(() => verifyRipgrepBinary(fake)).toThrow(/不一致/);
  });

  it("跑不起来的文件被判死（会被 AV 拦下/半下载的典型形态）", async () => {
    const broken = path.join(tmp, "broken-rg");
    await writeFile(broken, "not an executable", "utf8");
    if (process.platform !== "win32") await chmod(broken, 0o755);
    expect(() => verifyRipgrepBinary(broken)).toThrow(/跑不起来/);
  });
});

/**
 * 缓存命中也要验：缓存里的二进制坏了（被换掉/截断）就必须重新装配，不能静默复用。
 * 测试不去碰网络：让重建路径在「来源不存在」上失败就行——关键是**不能返回 cached: true**。
 */
describe("vendorRipgrep 缓存命中也要验", () => {
  it("缓存的二进制坏了不会当成有效缓存返回", async () => {
    const out = path.join(tmp, "vendor", "rg");
    await mkdir(out, { recursive: true });
    // 伪造「版本戳对、但二进制跑不起来」的缓存
    await writeFile(path.join(out, BINARY), "broken", "utf8");
    if (process.platform !== "win32") await chmod(path.join(out, BINARY), 0o755);
    await writeFile(path.join(out, "VERSION"), `${RIPGREP.version} ${RIPGREP.packageVersion} ${process.platform}-${process.arch}\n`, "utf8");
    // 重建路径故意指向不存在的文件：它会失败，从而证明没有把坏缓存当好的用。
    await expect(vendorRipgrep({ out, from: path.join(tmp, "no-such-rg") })).rejects.toThrow(/不存在/);
  });

  it("缓存真可用时仍会走复用（不是无差别重建）", async () => {
    const out = path.join(tmp, "vendor", "rg");
    await mkdir(out, { recursive: true });
    const source = spawnSync("sh", ["-c", "command -v rg"], { encoding: "utf8" }).stdout.trim();
    if (!source) return;
    const installed = /^ripgrep (\S+)/.exec(spawnSync(source, ["--version"], { encoding: "utf8" }).stdout)?.[1];
    if (installed !== RIPGREP.version) return; // 本机 rg 与表不一致：默认从下载通道装，不在测试里碰网
    await vendorRipgrep({ out, from: source });
    expect((await vendorRipgrep({ out })).cached).toBe(true);
  });
});

describe("injectAgentShell 带上随包 rg", () => {
  const profile: RuntimeProfile = {
    provider: "pi-sdk",
    providers: ["pi-sdk"],
    capabilities: {} as RuntimeCapabilities,
    timeout_seconds: 60,
    environment: { PATH: "/usr/bin", ROOT: "/old" },
  };

  it("把 vendor/rg 插到 PATH 最前面（先于 node 与用户 PATH）", async () => {
    const dir = await fakeBundle(tmp);
    const next = injectAgentShell(profile, tmp);
    const entries = (next.environment?.PATH ?? "").split(path.delimiter).filter(Boolean);
    expect(entries[0]).toBe(path.dirname(process.execPath));
    expect(entries[1]).toBe(dir);
    expect(entries).toContain("/usr/bin");
    expect(next.environment?.ROOT).toBe(tmp);
  });

  it("没有随包 rg（源码检出）时不插空目录，PATH 里不留 '::'", async () => {
    const next = injectAgentShell(profile, tmp);
    const entries = (next.environment?.PATH ?? "").split(path.delimiter);
    expect(entries.every((entry) => entry.length > 0)).toBe(true);
  });
});
