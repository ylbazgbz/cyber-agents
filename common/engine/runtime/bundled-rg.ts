import { existsSync } from "node:fs";
import path from "node:path";

/**
 * 安装包自带的那份 `rg`（ripgrep）在哪（随包产物见 `common/scripts/vendor-rg.mjs`）。
 *
 * 为什么包里要自带（2026-12-07，用户要求「确保默认有 rg」）：
 *  - 平台的 Gene 第 6 条与各技能都要求 Agent「先用 rg/grep 定位行号再读」，没有 rg 时它只能退回
 *    `grep -r`（慢一个数量级、不认 .gitignore、二进制文件还会把输出淹掉）。
 *  - pi 的 `grep` 工具底层就是 rg：先看 `~/.pi/agent/bin`，再扫 PATH，都没有就**从 GitHub 下载**。
 *    用户机器没网、走代理、或 GitHub 不通时下载必然失败 —— Agent 少一个主力工具，而且只在用到那一刻才炸。
 *  「装完就有」只能靠随包，不能靠运行时下载。
 *
 * 布局：`vendor/rg/rg`（Windows `vendor/rg/rg.exe`）。在源码检出里这个函数返回 `undefined`：
 * 开发态直接扫机器上装的那份 rg，没必要为了跑测试先派生一个二进制。
 *
 * 不读进程的平台标识（「core 里判断平台只允许在 `platforms/index.ts`」——见 platform-boundary 测试）：
 * 两条候选路径依次试就够用，与 `bundled-git.ts` 同一个写法。
 */
export function bundledRgDir(root: string): string | undefined {
  const dir = path.join(root, "vendor", "rg");
  const candidates = ["rg", "rg.exe"];
  return candidates.some((name) => existsSync(path.join(dir, name))) ? dir : undefined;
}

/**
 * 把 {@link bundledRgDir} 那份 rg 的目录挂到 `env.PATH` 最前面，返回所用目录（没有自带 rg 时
 * 返回 `undefined` 且不动 `env`）。**幂等**：重复调用不会把同一个目录叠进去。
 *
 * 为什么改 PATH 而不是让每个调用点显式指向二进制：
 *  - Agent 在 shell 里敲的 `rg ...` 是它的主力检索手段（记忆与技能里到处是这条），必须和用户手敲的一致；
 *  - pi 的 `grep` 工具走 `commandExists("rg")`，只认 PATH 上的名字，没有"指定 exe"的入口；
 *  - 调用点有三个（后端启动、Agent 子进程 shell、Windows 启动器），改一次 PATH 全部生效。
 *
 * 与 `bundled-git.ts` 同一个口径、同一个坑：Windows 的 PATH 键名大小写不定（`Path` / `PATH` 都见过），
 * 必须改**已存在**的那个键，否则 env 里会同时出现两个 PATH，子进程拿到哪一个取决于实现细节。
 */
export function prependBundledRipgrep(root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir = bundledRgDir(root);
  if (!dir) return undefined;
  const key = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "PATH";
  const current = env[key] ?? "";
  const entries = current.split(path.delimiter).filter(Boolean);
  if (entries.includes(dir)) return dir;
  env[key] = [dir, ...entries].join(path.delimiter);
  return dir;
}
