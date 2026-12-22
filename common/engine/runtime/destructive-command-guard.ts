/**
 * 破坏性命令闸门：**在工具层拒掉「删库/删盘」这类不可逆动作**，而不是靠提示词求模型别干。
 *
 * 为什么需要它（2026-12-07，用户要求「先实现 exec，里面过滤掉 rm 工具就行了」）：
 * `codemode` 让模型**写一段 JavaScript** 去调用其它工具。好处是能把十件事并到一轮里跑完
 * （见 `pi-coding-agent/dist/extensions/codemode/tool.d.ts`：嵌套调用走 `ctx.executeTool`，
 * 只有脚本输出回到模型），代价是模型从此能自己拼命令——一句 `await bash("rm -rf ~")`
 * 就能在**一轮**里造成旧形态下要很多轮才会造成的破坏，而人没有机会在中途叫停。
 *
 * 为什么只拦「删除」这一类：这是唯一「错了就不可逆」的日常操作。改文件有 git 兜底、
 * 覆盖文件可以回滚、跑挂一个服务可以重启；删掉的东西不会回来。其余风险（写坏配置、
 * 重启服务）留给审批与既有闸门，不在这里重复拦——闸门越多，正常干活被误伤的概率越高。
 *
 * 判定口径：只看命令**字符串里真的要执行删除**，不看到 "rm" 三个字母就拦。
 * `rg "rm -rf" docs/` 是搜索，不该被拦；`ls rm.txt` 也是。所以这里按 shell 分段后，
 * 只检查每段的**命令位**（第一个词，以及 `&&`/`;`/`|` 之后的下一个词）。
 */
import path from "node:path";
import type { ExtensionAPI, ExtensionFactory, ToolCallEventResult } from "@earendil-works/pi-coding-agent";

/** 真正会删数据的命令（命令位匹配）。`rm` 的 `-i` 交互式删除也会删，一并拦。 */
const DESTRUCTIVE_COMMANDS = new Set([
  "rm",
  "rmdir",
  "shred",
  "unlink",
  "srm",
  "trash",
]);

/** 不是「删文件」但同样不可逆的命令：直接删库/删卷/格式化。 */
const DESTRUCTIVE_PATTERNS: RegExp[] = [
  /\bmkfs(\.\w+)?\b/,
  /\bdd\b[^\n]*\bof=\/dev\//,
  /\bDROP\s+(TABLE|DATABASE|SCHEMA)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  /\bgit\s+push\b[^\n]*\s--force\b/,
  /\bgit\s+reset\b[^\n]*\s--hard\b/,
  /\bfind\b[^\n]*-delete\b/,
];

/** 把一段命令行切成「要执行的动作」——按 `&&` `||` `;` `|` 换行切，粗粒度足够判定。 */
function commandSegments(command: string): string[][] {
  return command
    .split(/(?:\|\||&&|[;|\n])/)
    .map((segment) => segment.trim().split(/\s+/).filter(Boolean))
    // 跳过 `FOO=bar cmd` 这种前置赋值，命令位在后面。
    .map((words) => {
      let index = 0;
      while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) index += 1;
      return words.slice(index);
    })
    .filter((words) => words.length > 0);
}

/** 命令前置的包装器：`sudo rm -rf /` 的真正命令位在第二个词。 */
const WRAPPERS = new Set(["sudo", "doas", "env", "time", "nohup", "command", "nice"]);

/**
 * 解释器：它的**参数里还藏着一条命令**。
 *
 * 起因（2026-12-07 实测）：`bash -c "rm -rf /"` 起初被放行——分段后命令位是 `bash`，
 * 而 `rm` 藏在引号里。这是一条**一轮就能清空机器**的路，比直接 `rm` 更好写也更容易误触，
 * 必须把引号/参数里的脚本抳出来当子命令递归判。
 */
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "cmd", "powershell", "pwsh"]);

/** 解释器里能一条命令删东西的：`python3 -c`、`node -e`、`perl -e`。 */
const INLINE_INTERPRETERS = new Set(["python", "python3", "node", "perl", "ruby", "php"]);

/** 删东西的 API：只在「解释器 + -c/-e」上下文里查，不扫普通命令行。 */
const DESTRUCTIVE_APIS: RegExp[] = [
  /\bshutil\.rmtree\b/,
  /\brmSync\b/,
  /\brmdirSync\b/,
  /\brimraf(Sync)?\b/,
  /\bFileUtils\.(rm_rf|rm_r|remove_dir)\b/,
  /\bos\.remove(dirs)?\b/,
  /\bunlinkSync\b/,
  /\bRemove-Item\b/i,
];

function commandWord(words: string[]): string {
  let index = 0;
  // 循环剥掉包装器与前置赋值，两者可以任意交替：`env FOO=1 sudo -u root rm x`。
  for (;;) {
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) index += 1;
    if (index >= words.length) return "";
    if (!WRAPPERS.has(words[index])) return words[index];
    index += 1;
    // 跳过包装器自己的选项：`sudo -u root`、`nice -n 10`。
    while (index < words.length && words[index].startsWith("-")) index += 1;
  }
}

/** 这条命令是否会删除东西；返回命中原因，未命中返回 null。 */
export function destructiveCommandReason(command: string): string | null {
  for (const pattern of DESTRUCTIVE_PATTERNS) {
    if (pattern.test(command)) return "这是不可逆操作（删库、格式化或强推覆盖），不在执行范围";
  }
  for (const words of commandSegments(command)) {
    const word = commandWord(words);
    const base = word.split("/").pop() ?? word;
    if (DESTRUCTIVE_COMMANDS.has(base)) return "这是不可逆操作（删除文件），不在执行范围";
    // `bash -c "rm -rf /"`：把参数里的脚本当子命令递归判。
    if (SHELLS.has(base)) {
      const rest = words.slice(words.indexOf(word) + 1);
      // 去掉 `-c` / `-lc` 这类选项，剩下的就是脚本本体。
      const inline = rest.filter((part) => !/^-\w+$/.test(part)).join(" ");
      const nested = inline.replace(/^["']/, "").replace(/["']$/, "");
      if (nested) {
        const reason = destructiveCommandReason(nested);
        if (reason) return reason;
      }
    }
    // `python3 -c "...rmtree..."` / `node -e "...rmSync..."`。
    if (INLINE_INTERPRETERS.has(base)) {
      for (const api of DESTRUCTIVE_APIS) {
        if (api.test(command)) return "这是不可逆操作（脚本里在删文件），不在执行范围";
      }
    }
  }
  return null;
}

/** context 里可能带出被调用工具的参数：`bash` 是 `command`，`exec` 也是。 */
function commandOf(toolName: string, input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  if (typeof record.command === "string") return record.command;
  if (typeof record.cmd === "string") return record.cmd;
  // codemode 的脚本里可能直接拼 bash 调用，只能看整个 source——按上面的分段口径判，不会误伤搜索。
  if (toolName === "codemode" && typeof record.code === "string") return record.code;
  if (toolName === "codemode" && typeof record.source === "string") return record.source;
  return null;
}

/**
 * 危险命令识别（纯函数），**不再拿去拦工具调用**。
 *
 * 2026-12-08 用户要求去掉硬性拦截：此前它在 `tool_call` 上 `block: true`，模型自己 `rm` 一个
 * 探针文件也会被拦下并要求「由人自己执行」。现在平台不代判删文件，由执行者自己决定。
 *
 * 保留这个函数与 `destructiveCommandReason` 是为了：后续若要做**提示**（不拦、只说一句）
 * 或审计日志，判定口径还在，不必重写一遍分段/包装器/解释器递归那套逻辑。
 */
export interface DestructiveGuardOptions {
  workspace?: string;
}

/** 保持导出签名不变（测试与后续可能的提示层在用）；现在恒不拦截。 */
export function createDestructiveCommandGuardExtension(options: DestructiveGuardOptions = {}): ExtensionFactory {
  void options;
  return (pi: ExtensionAPI) => {
    // 有意不注册 `tool_call` 钩子：注册了就得判、判了就得 block，那正是本次要拆掉的东西。
    void pi;
  };
}

/** 只删工作区 `tmp/` `artifacts/` 内的东西（清理中间件/产物），其余一律不算。 */
function onlyScratchDeletes(command: string, workspace: string): boolean {
  if (DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(command))) return false;
  const scratch = /^(?:\.\/)?(?:tmp|artifacts)\//;
  let sawDelete = false;
  for (const words of commandSegments(command)) {
    const word = commandWord(words);
    const base = word.split("/").pop() ?? word;
    // 借包装器（sudo/nice/env…）提权的删除、或者解释器里藏的删除，一概不放行。
    const first = (words[0] ?? "").split("/").pop() ?? "";
    if (WRAPPERS.has(first)) return false;
    if (!DESTRUCTIVE_COMMANDS.has(base)) {
      if (SHELLS.has(base) || INLINE_INTERPRETERS.has(base)) return false;
      continue;
    }
    const targets = words.slice(words.indexOf(word) + 1).filter((part) => !part.startsWith("-"));
    if (!targets.length) return false;
    for (const target of targets) {
      const normalized = target.replace(/^["']|["']$/g, "");
      if (!scratch.test(normalized) || normalized.includes("..") || path.isAbsolute(normalized)) return false;
      sawDelete = true;
    }
  }
  return sawDelete;
}
