// 把 ripgrep 打进随包目录：`vendor/rg/`（随发行包走，用户不必自己装 rg）。
//
// 为什么包里要自带（2026-12-07，用户要求「确保默认有 rg」）：
//  - 平台的 Gene 第 6 条让 Agent「先用 rg/grep 定位行号」，技能与记忆里也到处是 `rg`；
//    没有 rg 时 Agent 只能退回 `grep -r`（慢一个数量级，且不认 .gitignore）。
//  - pi 的 `grep` 工具底层就是 rg：它会去 `~/.pi/agent/bin` 找、找不到再**从 GitHub 下载**。
//    用户机器上没网 / 走代理 / GitHub 被墙时，下载失败 = Agent 少一个主力工具，且只在用的时候才炸。
//    「装完就有」只能靠随包，不能靠运行时下载。
//
// 取哪一家的二进制：**@vscode/ripgrep-<platform>-<arch>**（微软发布的预编译 ripgrep）。
//  - ripgrep 官方 release 只有 x64/arm64 的 tar/zip，解压要 tar.exe/Expand-Archive，且没有完整性清单
//    能直接校验（`.sha256` 是 CertUtil 输出格式）；
//  - npmmirror 上的 npm tarball 带 **sha512 integrity**（registry 声明），可直接校验，国内下载也快。
//  产物形态：`vendor/rg/rg`（Windows `rg.exe`）+ `vendor/rg/LICENSE.txt` + `vendor/rg/VERSION`。
//
// 用法：
//   node common/scripts/vendor-rg.mjs                 # 下到本仓 vendor/rg（打包脚本自己会调用）
//   node common/scripts/vendor-rg.mjs --out /tmp/x    # 换个落点（试打包时用）
//   node common/scripts/vendor-rg.mjs --from /path/to/bin/rg   # 用本机已有的二进制（离线/内网构建）
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readdirSync, statSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

/**
 * 版本与逐平台的包坐标。**升级就是改这张表**（version + 每个 tarball 的 integrity），
 * 然后各打包入口会自动跟着换——别在别处再写死版本号。
 */
export const RIPGREP = {
  /** ripgrep 本体的版本（`rg --version` 报的那个；NOTICE 与用户可见的版本都说这个）。 */
  version: "15.0.0",
  /** 承载二进制的 npm 包版本（@vscode/ripgrep-<platform>-<arch>）。升级时两个都要看。 */
  packageVersion: "1.18.0",
  upstream: "https://github.com/BurntSushi/ripgrep",
  wrapper: "https://github.com/microsoft/vscode-ripgrep",
  // 键 = `${process.platform}-${process.arch}`；值 = npm tarball 与它的 sha512 integrity（registry 声明值）。
  packages: {
    "linux-x64": { tarball: "https://registry.npmmirror.com/@vscode/ripgrep-linux-x64/-/ripgrep-linux-x64-1.18.0.tgz", integrity: "sha512-mQ3bVrUpnD2vs7QT0vX90Lt0cnUq467uFtEktIdsJJmW296RoSULRGqWgzG1AKxyBpNDD6l4ZO4qKf6SgyC23Q==" },
    "linux-arm64": { tarball: "https://registry.npmmirror.com/@vscode/ripgrep-linux-arm64/-/ripgrep-linux-arm64-1.18.0.tgz", integrity: "sha512-lQ/5zTG++U0E3IhVgS4EPTTn/U4okncaRMM5GOFfOYZywS4nuD31GhkHbNYlDk5CuDC68+hYJ0/eQeyCKJDA+g==" },
    "darwin-x64": { tarball: "https://registry.npmmirror.com/@vscode/ripgrep-darwin-x64/-/ripgrep-darwin-x64-1.18.0.tgz", integrity: "sha512-25b4gWbL138dGuQU244ebCKKc0q05ULBMoFSz9oAEUHNeqK/lOJViDS7DRvbDazzAzSEdan391Znks/R5mkaTQ==" },
    "darwin-arm64": { tarball: "https://registry.npmmirror.com/@vscode/ripgrep-darwin-arm64/-/ripgrep-darwin-arm64-1.18.0.tgz", integrity: "sha512-r3ktHSvbFycQNF6sl7sNDPocpsI7J+mEzh1IaZFkY0spm3k2Z9t8hPAeOK7+p0l6p6/swkQC14XWX01low+94Q==" },
    "win32-x64": { tarball: "https://registry.npmmirror.com/@vscode/ripgrep-win32-x64/-/ripgrep-win32-x64-1.18.0.tgz", integrity: "sha512-KNPvtElldqILHdnAetujPaowkNbpqJy3ssIGGN6F6Kve9Qi+nNLI2DN01O83JjCEVQbCzl8Ov3QZ9Eov3BR8Dg==" },
    "win32-arm64": { tarball: "https://registry.npmmirror.com/@vscode/ripgrep-win32-arm64/-/ripgrep-win32-arm64-1.18.0.tgz", integrity: "sha512-vfTIjq1OHnzUjxZcHVQAMbnggp8dpGf+0QKFOZHwWPqFwXxQC8eCWM+5NUdoJ6yrElCeMzoUTXoK/LdZaniB+Q==" },
  },
};

/** 随包 rg 的落点（与 `common/engine/runtime/bundled-rg.ts` 的 `bundledRgDir` 必须是同一个布局）。 */
export function bundledRgPath(root = ROOT) {
  return path.join(root, "vendor", "rg", process.platform === "win32" ? "rg.exe" : "rg");
}
export function bundledRgDir(root = ROOT) {
  return path.join(root, "vendor", "rg");
}

function spec(platform = process.platform, arch = process.arch) {
  const found = RIPGREP.packages[`${platform}-${arch}`];
  if (!found) {
    throw new Error(`没有 ${platform}-${arch} 的 ripgrep 预编译包（支持：${Object.keys(RIPGREP.packages).join(", ")}）`);
  }
  return found;
}

/** 缓存目录：同一台构建机重复打包不该重复下载。**不进 git、不进包**（release/ 已被 .gitignore）。 */
function cacheDir() {
  return path.join(ROOT, "release", ".rg-cache", `${process.platform}-${process.arch}`);
}

async function sha512Base64(file) {
  const hash = createHash("sha512");
  await pipeline(createReadStream(file), hash);
  return `sha512-${hash.digest("base64")}`;
}

/**
 * 下载 tarball。失败要说清「这是网络/镜像问题，不是代码问题」——否则排障的人会先怀疑编译。
 * 内网或断网构建可以改用 `--from <本机 rg>` 跳过下载（见文件头的用法）。
 */
async function download(tarball, dest) {
  let response;
  try {
    response = await fetch(tarball);
  } catch (error) {
    throw new Error(
      `下载随包 ripgrep 失败（网络/镜像问题，不是代码问题）：${tarball}\n` +
        `  ${error instanceof Error ? error.message : String(error)}\n` +
        `  断网或内网构建请改用：node common/scripts/vendor-rg.mjs --from <本机 rg 的绝对路径>`,
    );
  }
  if (!response.ok || !response.body) {
    throw new Error(
      `下载随包 ripgrep 失败 HTTP ${response.status}（网络/镜像问题，不是代码问题）：${tarball}\n` +
        `  断网或内网构建请改用：node common/scripts/vendor-rg.mjs --from <本机 rg 的绝对路径>`,
    );
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(dest));
}

/**
 * 解 tarball 里的 `package/bin/rg`（Windows 是 `package/bin/rg.exe`），解到调用方给的**空临时目录**。
 * 解压位置不用固定的 `cache/unpacked`：两台打包任务同跑时（同时出 Electron 包与精简包，
 * 镜头同 `dev-deploy-systemd-pidfile-race`）会互相 `rm -rf` 同一个目录，拿到半截二进制。
 */
function extractBinary(tarball, destDir) {
  // tar 在 Linux / macOS / Windows 10+ 上都有；Windows 精简包构建本身也在用 tar.exe 解 MinGit。
  const result = spawnSync("tar", ["-xzf", tarball, "-C", destDir], { stdio: "pipe" });
  if (result.error || result.status !== 0) {
    throw new Error(`解压失败（tar exit ${result.status}）：${result.stderr?.toString().trim() || result.error?.message}`);
  }
  const binDir = path.join(destDir, "package", "bin");
  const binary = readdirSync(binDir).find((name) => name === "rg" || name === "rg.exe");
  if (!binary) throw new Error(`tarball 里没有 package/bin/rg：${binDir}`);
  return path.join(binDir, binary);
}

/**
 * 冒烟：这个二进制必须**真能跑**，且版本与表里写的一致。
 * 半下载、架构不匹配、被 AV 拦下的二进制都在这里暴露，而不是等用户机器上 Agent 第一次检索时。
 * 返回值是 `rg --version` 报的版本。
 *
 * 导出来是为了让测试能直接验「坏二进制会被判死」，而不是靠改真文件。
 */
export function verifyRipgrepBinary(file) {
  const smoke = spawnSync(file, ["--version"], { stdio: "pipe" });
  const banner = smoke.stdout?.toString() ?? "";
  if (smoke.error || smoke.status !== 0 || !/^ripgrep \d/.test(banner)) {
    throw new Error(
      `装配出的 rg 跑不起来（exit ${smoke.status}）：${file}\n` +
        `  ${smoke.error?.message || smoke.stderr?.toString().trim() || banner.trim() || "没有任何输出"}`,
    );
  }
  // 版本表写错 = NOTICE 里的版本号是编的，法律上等于没有声明。对不上直接失败，让人去改 RIPGREP。
  const actual = /^ripgrep (\S+)/.exec(banner)?.[1];
  if (actual !== RIPGREP.version) {
    throw new Error(
      `二进制版本 ${actual} 与 RIPGREP.version ${RIPGREP.version} 不一致：\n` +
        `  出厂包（下载通道）：升级时要把 vendor-rg.mjs 里的 version / integrity 一起改；\n` +
        `  离线构建（--from）：本机 rg 版本必须与表里一致。要么装同版本的 rg，要么先把表改成 ${actual}\n` +
        `  并同步重取 integrity、重跑 NOTICE（否则声明与实际不符，等于没声明）。`,
    );
  }
  return actual;
}

/**
 * 组装 `vendor/rg/`：二进制 + 许可 + 版本戳。已存在且版本一致时直接复用（`force: true` 可强制重来）。
 * @param {{ out?: string, from?: string, force?: boolean }} [options]
 */
export async function vendorRipgrep(options = {}) {
  const out = options.out ? path.resolve(options.out) : bundledRgDir(ROOT);
  const target = path.join(out, process.platform === "win32" ? "rg.exe" : "rg");
  const stamp = path.join(out, "VERSION");
  const wanted = `${RIPGREP.version} ${RIPGREP.packageVersion} ${process.platform}-${process.arch}`;

  if (!options.force && existsSync(target) && existsSync(stamp)) {
    try {
      if ((await readFile(stamp, "utf8")).startsWith(wanted)) {
        // 缓存命中也要冒烟：版本戳对、二进制被换掉/截断时会静默产出一份不能用的包，
        // 而这道门禁存在的意义就是「装完就有 rg」。坏了就走下面的重新装配。
        verifyRipgrepBinary(target);
        return { version: RIPGREP.version, path: target, cached: true };
      }
    } catch { /* 读不到或跑不起来，就当没有，重新装配 */ }
  }

  await mkdir(out, { recursive: true });

  if (options.from) {
    const source = path.resolve(options.from);
    if (!existsSync(source)) throw new Error(`--from 指向的文件不存在：${source}`);
    await copyFile(source, target);
  } else {
    const { tarball, integrity } = spec();
    const cache = cacheDir();
    await mkdir(cache, { recursive: true });
    const archive = path.join(cache, path.basename(tarball));

    // 缓存命中也要校 integrity（不是只校新下载）：tarball 被截断/替换时不能直接拿去解。
    if (!existsSync(archive) || (await sha512Base64(archive)) !== integrity) {
      await download(tarball, archive);
      const actual = await sha512Base64(archive);
      if (actual !== integrity) {
        await rm(archive, { force: true });
        throw new Error(`integrity 对不上：期望 ${integrity}，实际 ${actual}（${tarball}）`);
      }
    }
    // 每次解到独立临时目录，用完即删：并发打包不会互相踩到半截产物。
    const unpack = await mkdtemp(path.join(os.tmpdir(), "proto-rg-"));
    try {
      await copyFile(extractBinary(archive, unpack), target);
    } finally {
      await rm(unpack, { recursive: true, force: true });
    }
  }

  if (process.platform !== "win32") await chmod(target, 0o755);
  // 冒烟：装配出来的东西必须**真能跑**（复用 verifyRipgrepBinary，与缓存命中时同一条判据）。
  verifyRipgrepBinary(target);
  // ripgrep 本体是 MIT OR Unlicense 双许可；外层 npm 包（@vscode/ripgrep）是 MIT。
  // 两份文本都随二进制放一起：GPL 之外的分发要求就是「许可跟着走」，打包脚本再把这段并进 NOTICE。
  const license = await readFile(path.join(ROOT, "common", "compliance", "ripgrep-LICENSE.txt"), "utf8");
  await writeFile(path.join(out, "LICENSE.txt"), license, "utf8");
  await writeFile(stamp, `${wanted}\nsource: ${options.from ? "本机二进制" : spec().tarball}\n`, "utf8");

  return { version: RIPGREP.version, path: target, cached: false };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const value = (flag) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
  try {
    const result = await vendorRipgrep({ out: value("--out"), from: value("--from"), force: args.includes("--force") });
    const size = (statSync(result.path).size / 1024 / 1024).toFixed(1);
    console.log(`${result.cached ? "复用" : "已装配"} vendor/rg：${result.path}（ripgrep ${result.version}，${size} MB）`);
  } catch (error) {
    console.error(`vendor-rg 失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

/** 随包 rg 的许可文本落点（vendor-rg.mjs 会写这份，NOTICE 把它并进去）。 */
export function ripgrepLicenseFile(root) {
  return path.join(bundledRgDir(root), "LICENSE.txt");
}

/** 供打包脚本做存在性门禁/日志用。 */
export function describeRipgrep() {
  return `ripgrep ${RIPGREP.version}（${process.platform}-${process.arch}）`;
}
