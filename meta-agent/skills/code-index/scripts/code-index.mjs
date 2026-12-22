#!/usr/bin/env node
/**
 * code-index — builds a maintainable content index inside any (large) project, so "where is this feature" hits in one call.
 *
 * Index directory <project>/.codeindex/ — the machine part can be rebuilt at any time; the semantic part (map.md / aliases.json) is committed to git and gets sharper with use:
 *   files.json   per file: language/LOC/symbols/chunks(start-end)/token list/deps(from imports)/calls
 *   post.json    inverted index token → "gcid:weight,..." (gcid = fileIdx<<12 | chunkIdx)
 *   graph.json   route table + reverse deps (who imports whom) + test file table
 *   map.md       human/AI-curated "request → file" map; a hit jumps to the top
 *   aliases.json domain slang → English identifiers
 *   .gitignore   ignores everything except map.md / aliases.json
 *
 * Usage:
 *   node code-index.mjs init   [--root DIR] [--force]        # first-time index build (idempotent)
 *   node code-index.mjs build  [--root DIR] [--full]         # full/incremental rebuild
 *   node code-index.mjs sync   [--root DIR]                  # only refresh changed files
 *   node code-index.mjs find   "<one-line request>" [--root DIR] [--limit 6] [--in PATH] [--json] [--no-map]
 *   node code-index.mjs explain <symbol|file> [--root DIR]      # definition + who uses it + what it uses
 *   node code-index.mjs impact  <file|symbol> [--root DIR] [--depth 3]   # who is affected by changing this
 *   node code-index.mjs routes  [substring] [--root DIR]          # route/endpoint table
 *   node code-index.mjs doctor  [--root DIR]                 # freshness/gap/size checkup
 *   node code-index.mjs teach  "<request phrase>" "<file>[:line]" ["note"]  # = map-add + immediate re-rank (the gets-sharper entry point)
  node code-index.mjs map-add "<request phrase>" "<file>[:line]" ["note"]
 *   node code-index.mjs alias-add "<term>" "en1,en2"
  node code-index.mjs probe  <relative path> [line]              # show the tokens and weights a chunk actually indexed (debugging misses)
  node code-index.mjs check  [--root DIR]                  # same as doctor, but exit code 1 when the index is stale (for CI/hook)
  node code-index.mjs stats  [--root DIR]                  # doctor + usage stats (what was asked, which lines to teach)
  node code-index.mjs hook   [--root DIR] [--file F] [--check]   # write the "check the index first" rule into AGENTS.md/CLAUDE.md
 *
 * Zero dependencies (Node stdlib + optional git/rg). Queries auto-detect changes and sync incrementally (CODEINDEX_NO_SYNC=1 disables).
 * Usage records go to .codeindex/usage.jsonl (not committed); init also writes the "check the index first" rule into AGENTS.md.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const VERSION = 3;
const DIR = ".codeindex";
const F_FILES = "files.json";
const F_POST = "post.json";
const F_GRAPH = "graph.json";
const F_MAP = "map.md";
const F_ALIAS = "aliases.json";
const F_USAGE = "usage.jsonl";
const CHUNK_STRIDE = 4096;

let lastSync = null;

// ---------------------------------------------------------------- File kinds

const LANG_OF = {
  ts: "ts", tsx: "ts", mts: "ts", cts: "ts", js: "js", jsx: "js", mjs: "js", cjs: "js",
  vue: "vue", svelte: "svelte", astro: "astro",
  py: "py", pyi: "py", go: "go", rs: "rs", java: "java", kt: "kt", kts: "kt", scala: "scala",
  rb: "rb", php: "php", cs: "cs", swift: "swift", m: "c", mm: "c", c: "c", h: "c", cc: "c", cpp: "c", hpp: "c", hh: "c",
  sh: "sh", bash: "sh", zsh: "sh", lua: "lua", dart: "dart", ex: "ex", exs: "ex", clj: "clj", hs: "hs",
  sql: "sql", proto: "proto", graphql: "graphql", gql: "graphql", tf: "tf",
  md: "md", mdx: "md", rst: "md", txt: "md",
  json: "data", yaml: "data", yml: "data", toml: "data", ini: "data", conf: "data", env: "data",
};
const CODE_LANGS = new Set(["ts", "js", "vue", "svelte", "astro", "py", "go", "rs", "java", "kt", "scala", "rb", "php", "cs", "swift", "c", "sh", "lua", "dart", "ex", "clj", "hs", "sql", "proto", "graphql", "tf"]);
const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|release|coverage|\.git|\.cache|venv|\.venv|__pycache__|target|vendor|Pods|\.next|\.nuxt|\.svelte-kit|\.turbo|tmp|temp|\.codeindex)(\/|$)/i;
const SKIP_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock|go\.sum)(\.|$)/i;
const GEN_FILE = /\.(min|bundle|chunk)\.|\.generated\.|\.d\.ts$/i;
const TEST_FILE = /(^|\/)(__tests__|__mocks__|tests?|spec|e2e)\/|\.(test|spec)\.(ts|tsx|js|jsx|mjs|vue|py)$|(^|\/)test_[^/]+\.py$|_test\.go$/i;
const DOC_PATH = /(^|\/)(docs?|documentation)\//i;

const MAX_FILE_BYTES = 1_500_000;
const MAX_FILES = 60_000; // safety cap: don't hang if the home dir or the whole disk is mistaken for a project
const MAX_CHUNKS = 4096;
const MAX_TOKENS_PER_CHUNK = 140;
const MAX_CHUNK_LINES = 250;

/** Common slang → English identifiers (project-neutral; project-specific terms go into .codeindex/aliases.json). */
const BUILTIN_ALIAS = {
  会话: ["session", "conversation", "chat"], 数据: ["data", "dataset", "store", "persist"], 目录: ["dir", "directory", "folder", "home", "path"], 搜索: ["search", "query", "filter"], 定时任务: ["schedule", "cron", "timer"],
  后台任务: ["job", "task", "background"], 工作流: ["workflow", "pipeline", "step"], 技能: ["skill"],
  记忆: ["memory", "remember"], 渠道: ["channel", "provider"], 运行时: ["runtime", "driver"],
  智能体: ["agent", "assistant", "bot"], 打包: ["release", "package", "build", "bundle"], 通知: ["notify", "notification", "alert"],
  登录: ["login", "auth", "signin"], 用户: ["user", "account", "profile"], 权限: ["permission", "auth", "role", "acl"],
  配置: ["config", "settings", "option"], 日志: ["log", "logger", "logging"], 测试: ["test", "spec"],
  错误: ["error", "exception", "failure"], 支付: ["pay", "payment", "checkout"], 订单: ["order", "purchase"],
  商品: ["product", "item", "goods"], 视频: ["video", "media", "stream"], 图片: ["image", "img", "photo"],
  缓存: ["cache", "memo"], 数据库: ["db", "database", "store", "repo", "model"], 路由: ["route", "router", "endpoint", "controller"],
  上传: ["upload"], 下载: ["download"], 消息: ["message", "msg", "event"], 客户: ["customer", "client"],
  设备: ["device"], 部署: ["deploy", "release"], 重启: ["restart", "relaunch"], 导出: ["export", "dump"],
  导入: ["import", "load"], 归档: ["archive"], 模板: ["template", "scaffold"], 审批: ["approval", "approve", "confirm"],
  报表: ["report", "dashboard"], 统计: ["stats", "statistics", "metric"], 菜单: ["menu", "nav"],
  表单: ["form", "input"], 列表: ["list", "table", "grid"], 详情: ["detail", "info"], 分页: ["page", "paging", "offset"],
  新增: ["create", "add", "new"], 删除: ["delete", "remove", "destroy"], 修改: ["update", "edit", "patch"],
  校验: ["validate", "validator", "check"], 回调: ["callback", "hook", "resume"], 轮询: ["poll", "wait", "watch"],
  推送: ["push", "send", "publish"], 金额: ["amount", "price", "money"], 退款: ["refund"],
  库存: ["stock", "inventory"], 录音: ["record", "audio"], 外呼: ["call", "dial"],
  设置: ["setting", "config"], 安装: ["install", "setup"], 启动: ["start", "boot", "init"],
  状态: ["status", "state"], 健康: ["health", "ping"], 心跳: ["heartbeat", "keepalive"],
  重试: ["retry", "backoff"], 超时: ["timeout", "deadline"], 队列: ["queue", "worker"],
  多语言: ["i18n", "locale", "translation"], 文案: ["i18n", "dict", "copy", "label", "text"],
  表格: ["table", "grid", "list"], 弹窗: ["modal", "dialog", "popup"], 按钮: ["button", "btn"],
  搜索框: ["search", "input", "filter"], 快捷键: ["shortcut", "keybind", "hotkey"],
  注入: ["inject", "prompt", "context"], 上下文: ["context", "prompt"], 拼接: ["build", "assemble", "compose"],
  改名: ["rename", "alias", "update"], 接口: ["api", "endpoint", "route", "interface"],
  装配: ["assemble", "wire", "mount", "register", "bootstrap", "setup"], 派活: ["dispatch", "peer", "delegate", "task"],
  入口: ["entry", "main", "bootstrap"], 依赖: ["depend", "import", "require", "package"],
  引用: ["reference", "ref", "use"], 字段: ["field", "column", "property"], 参数: ["param", "arg", "option"],
  返回值: ["result", "return", "output"], 鉴权: ["auth", "token", "verify"], 令牌: ["token", "key", "secret"],
  锁: ["lock", "mutex", "semaphore"], 进程: ["process", "pid", "spawn"], 端口: ["port", "listen"],
  信号: ["signal", "event", "emit"], 关闭: ["close", "shutdown", "dispose"],
  文件: ["file", "path"], 注释: ["comment", "doc"], 文档: ["doc", "docstring", "readme"],
  报错: ["error", "throw", "fail"], 异常: ["exception", "error"], 堆栈: ["stack", "trace", "backtrace"],
  性能: ["performance", "perf", "bench", "latency"], 并发: ["concurrent", "async", "parallel", "pool"],
  事件: ["event", "emit", "listen", "subscribe"], 存储: ["store", "storage", "save", "persist"],
  读取: ["read", "load", "get", "fetch"], 查询: ["query", "search", "select", "find"],
  首页: ["home", "index", "landing"], 详情页: ["detail", "page"],
  连接: ["connection", "connect", "link", "client"], 轮次: ["turn", "round", "iteration"], 收件箱: ["inbox", "mailbox"],
  资产: ["asset", "resource"], 附件: ["attachment", "file", "upload"], 适配器: ["adapter", "driver", "provider"],
  协议: ["protocol", "contract", "spec"], 桌面: ["desktop", "app", "client"], 更新: ["update", "upgrade", "refresh"], 判定: ["gate", "judge", "condition", "decide", "criteria"],
  开关: ["toggle", "switch", "enable", "flag"], 表单校验: ["validate", "validation", "rule"],
  截断: ["truncate", "limit", "slice"], 分片: ["chunk", "shard", "segment", "piece"],
  摘要: ["summary", "digest", "brief"], 标题: ["title", "heading"], 描述: ["description", "desc", "about"],
  版本: ["version", "revision", "release"], 补丁: ["patch", "fix"], 合并: ["merge", "combine", "join"],
  队列消费: ["consumer", "worker", "workerpool"], 重放: ["replay", "retry"], 回滚: ["rollback", "revert", "undo"]
};

const STOP = new Set(`the and for not but you all any can are was were will with this that from have has had its it's our your their they them then than there here what when where which who why how
const let var function return export default import require class extends implements interface type enum struct pub fn func def self this new void true false null undefined none nil async await try catch finally throw throws if else elif for while do switch case break continue in of as is to via using namespace package module echo print console log
str int float bool boolean string number any object tuple unknown never
has is a an on at by or of`.split(/\s+/).filter(Boolean));

// ---------------------------------------------------------------- Helpers

const CJK = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const CJK_RUN = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
/** Read text: UTF-8 first; invalid bytes fall back to GBK (many legacy projects in China are GBK/GB18030), then latin1 — never drop a file. */
const readIf = (p) => {
  let buf;
  try { buf = fs.readFileSync(p); } catch { return ""; }
  if (buf.includes(0)) return ""; // binary
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { /* not UTF-8 */ }
  for (const enc of ["gb18030", "big5", "latin1"]) {
    try { return new TextDecoder(enc).decode(buf); } catch { /* encoding unavailable */ }
  }
  return buf.toString("latin1");
};
const writeJson = (p, v) => fs.writeFileSync(p, JSON.stringify(v));
const safeParse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const extOf = (p) => { const b = p.split("/").pop(); return b.includes(".") ? b.split(".").pop().toLowerCase() : ""; };
const langOf = (p) => LANG_OF[extOf(p)] ?? null;
const now = () => new Date().toISOString();

/** Identifier/path → words (splits camelCase, underscores, dots and slashes) */
function words(s) {
  const out = [];
  // uppercase right after digits stays together (A2A, S3, H264 are whole identifiers); camelCase splits only at lower→Upper or digit→Abc
  for (const piece of String(s)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([0-9])([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase().split(/[^a-z0-9\u3400-\u9fff]+/)) {
    if (piece.length >= 2 && piece.length <= 40) out.push(piece);
  }
  return out;
}

/** Normalization for matching: lowercase + strip whitespace (spaces in Chinese queries are just word-break noise and must not take part in substring comparison) */
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, "");

function stripNoise(q) {
  return String(q)
    .replace(/(在哪里|在哪儿|在哪个文件|在哪几个文件|是哪几个文件|在哪个目录|怎么实现|怎么做的|如何实现|怎么处理|干啥的|是什么|做什么|的实现|的代码|代码|的逻辑|逻辑|的功能|功能|的组件|的接口|接口|页面|部分|这块|那块|这个|那个|一下|帮我|请问|看看|需要|应该|可以|我该改哪|改哪里)/g, " ")
    .replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- CLI

const argv = process.argv.slice(2);
const KNOWN = new Set(["init", "build", "sync", "find", "search", "brief", "plan", "explain", "impact", "routes", "doctor", "check", "stats", "map-add", "alias-add", "probe", "teach", "hook", "help"]);
const first = argv.find((a) => !a.startsWith("--"));
const cmd = KNOWN.has(first) ? first : "find";
const flags = new Set(argv.filter((a) => a.startsWith("--")));
const WITH_VALUE = new Set(["--root", "--limit", "--in", "--depth", "--cases", "--top", "--max", "--file", "--p", "--probe", "--q", "--ctx"]);
function flag(name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
}
const positional = (() => {
  const out = [];
  const start = argv.indexOf(cmd) + 1;
  for (let i = Math.max(start, 0); i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) { if (WITH_VALUE.has(a)) i += 1; continue; }
    out.push(a);
  }
  return out;
})();

function findRoot(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.CODEINDEX_ROOT) return path.resolve(process.env.CODEINDEX_ROOT);
  let dir = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(dir, DIR))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return process.cwd();
}

const root = findRoot(flag("--root"));
const idxDir = path.join(root, DIR);
const limit = Math.max(1, Number(flag("--limit", "6")) || 6);
const asJson = flags.has("--json");
const useMap = !flags.has("--no-map");
const noSync = flags.has("--no-sync") || process.env.CODEINDEX_NO_SYNC === "1";

if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error(`Project root not found: ${root}`);
  process.exit(64);
}

// ---------------------------------------------------------------- File inventory

function gitFiles() {
  const r = spawnSync("git", ["-C", root, "ls-files", "-z", "-co", "--exclude-standard", "--", "."], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0 || !r.stdout) return null;
  return r.stdout.split("\0").filter(Boolean).map((p) => p.replace(/^\.\//, ""));
}

function walkFiles() {
  const out = [];
  const walk = (rel) => {
    let ents;
    try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (SKIP_DIR.test(next) || SKIP_FILE.test(next)) continue;
      if (out.length >= MAX_FILES) { console.error(`File count exceeds ${MAX_FILES}, truncated — point --root at a subdirectory or add .codeignore`); break; }
      if (e.isDirectory()) walk(next);
      else if (e.isFile()) out.push(next);
    }
  };
  walk("");
  return out;
}

/** Current file inventory (with size/mtime), keeping only the kinds that get indexed. */
function collect() {
  const list = gitFiles() ?? walkFiles();
  const out = [];
  for (const rel of list) {
    if (SKIP_DIR.test(rel) || SKIP_FILE.test(rel) || GEN_FILE.test(rel)) continue;
    const lang = langOf(rel);
    if (!lang) continue;
    let st;
    try { st = fs.statSync(path.join(root, rel)); } catch { continue; }
    if (!st.isFile() || st.size > MAX_FILE_BYTES || st.size === 0) continue;
    out.push({ p: rel, lang, size: st.size, mtime: Math.round(st.mtimeMs) });
  }
  return out;
}

const headCommit = () => {
  const r = spawnSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
};

// ---------------------------------------------------------------- Extraction

/** Structural declarations: function/class/interface/type/struct/fn/def… (language-neutral keyword list; better too many than missing) */
const DEF_RE = /(^|[^\w$.])((?:(?:export|default|declare|abstract|async|public|private|protected|internal|static|final|readonly|override|open|unsafe|pub|sealed|data|inline|extern|local)\s+)*)(function\*?|class|interface|namespace|module|enum|struct|trait|impl|protocol|record|actor|object|type|def|defp|defn|defmodule|fn|func)\s+([A-Za-z_$][\w$]{1,60})/g;
const ARROW_RE = /(^|[^\w$])(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]{1,60})\s*(?::[^=\n]{0,100})?=\s*(?:async\s*)?(?:function\b|\([^)\n]{0,160}\)\s*(?::[^=\n]{0,80})?=>|[A-Za-z_$][\w$]*\s*=>)/gm;
const MD_HEAD_RE = /^(#{1,6})\s+(.{2,140})$/gm;

/**
 * Language-specific member declarations: DEF_RE's "keyword + name" form cannot cover Java/C#/Scala's
 * "modifier + return type + method", Kotlin's fun, Go's method receivers, or C/C++'s definition-style functions.
 * Without them those projects can only land on the class line, never the method.
 */
const CTRL_NAMES = /^(if|for|while|switch|catch|return|new|typeof|sizeof|else|do|try|with|await|yield|print|range|len|str|int|super|self|using|lock|foreach|throw|when|assert|case|match)$/;
const MODS = "(?:public|private|protected|internal|static|final|abstract|synchronized|native|default|sealed|virtual|override|async|extern|unsafe|partial|readonly|const|open|suspend|inline|operator|infix|tailrec|external|vararg|lateinit|get|set)";
const JAVA_METHOD_RE = new RegExp(
  "^[ \\t]*(?:" + MODS + "\\s+|@[\\w.]+(?:\\([^)\\n]*\\))?\\s*|\\[[\\w.]+(?:\\([^)\\n]*\\))?\\]\\s*)*" +
  "((?:[\\w$<>\\[\\].,?]+)\\s+)?([A-Za-z_$][\\w$]{1,60})\\s*(?:<[^>\\n]{0,60}>)?" +
  "\\((?:[^()\\n]|\\([^()\\n]*\\)){0,300}\\)\\s*(?:const\\s*)?" +
  "(?::\\s*[\\w<>\\[\\]?.,\\s|]{1,60})?\\s*(?:throws\\s+[\\w,.\\s]{1,80})?\\s*(?:\\{.*)?$",
  "gm",
);
const KT_FUN_RE = new RegExp("^[ \\t]*(?:" + MODS + "\\s+)*fun\\s+(?:<[^>\\n]{0,40}>\\s*)?(?:[\\w.<>]+\\.)?([A-Za-z_]\\w*)\\s*\\(", "gm");
const GO_METHOD_RE = /^[ \t]*func[ \t]+\([^)\n]*?([A-Za-z_]\w*)[ \t]*\)[ \t]*([A-Za-z_]\w*)/gm;
const C_FUNC_RE = /^[ \t]{0,4}(?!#)(?:(?:static|inline|extern|const|unsigned|signed|struct|enum|union|volatile|register|virtual|explicit|constexpr|friend|typename|class)\s+)*(?:[A-Za-z_][\w:<>,\[\]\s*&]*?\s+)?\*?\s*([A-Za-z_]\w*)\s*\((?:[^;{}()]|\([^;{}()]*\)){0,300}\)\s*(?:const\s*)?\{/gm;
// TS/JS class methods (things like `async forkFromRoot(...)` used to be missed entirely and landed on the class line):
// requires "indent + name(args), optional return type + trailing {"; control keywords are filtered out by CTRL_NAMES
const JS_METHOD_RE = /^[ \t]{2,}(?:(?:public|private|protected|static|async|readonly|override|abstract|declare|get|set)\s+)*([A-Za-z_$][\w$]{1,60})\s*(?:<[^>\n]{0,40}>)?\((?:[^()\n]|\([^()\n]*\)){0,200}\)\s*(?::\s*[^{;=\n]{1,120})?\{\s*$/gm;
const LANGSYM_RES = {
  java: [[JAVA_METHOD_RE, 2]], cs: [[JAVA_METHOD_RE, 2]], scala: [[JAVA_METHOD_RE, 2], [KT_FUN_RE, 1]],
  kt: [[KT_FUN_RE, 1]], go: [[GO_METHOD_RE, 2]], c: [[C_FUNC_RE, 1]],
  ts: [[JS_METHOD_RE, 1]], js: [[JS_METHOD_RE, 1]], vue: [[JS_METHOD_RE, 1]], svelte: [[JS_METHOD_RE, 1]], astro: [[JS_METHOD_RE, 1]],
};

/** Language-specific members → [{name, line}] (1-based line numbers) */
function langSymbols(text, lang) {
  const res = LANGSYM_RES[lang];
  if (!res) return [];
  const out = [];
  for (const [re, idx] of res) {
    for (const m of text.matchAll(re)) {
      const name = m[idx];
      if (!name || CTRL_NAMES.test(name)) continue;
      out.push({ name, line: text.slice(0, m.index).split("\n").length });
    }
  }
  return out;
}
const ROUTE_RES = [
  /\.(get|post|put|patch|delete|del|options|head|all|use|route|add_route|include_router)\s*\(\s*['"`]([^'"`\s]{1,160})['"`]/g,
  /@(get|post|put|patch|delete|requestmapping|getmapping|postmapping|putmapping|deletemapping|route|app\.route)\s*\(\s*['"`]([^'"`\s]{1,160})['"`]/gi,
  /(?:path|re_path|url|route|HandleFunc|Handle)\s*\(\s*[rubf]?['"]([^'"]{1,160})['"]/g,
  /['"`](\/(?:api|v[0-9]|internal|admin|webhooks?)\/[^'"`\s]{0,140})['"`]/g,
];
const IMPORT_RES = [
  /\bfrom\s+['"]([^'"]{1,160})['"]/g,
  /\brequire\s*\(\s*['"]([^'"]{1,160})['"]\s*\)/g,
  /(^|\n)\s*import\s+(?:[^'"\n]*?\s+from\s+)?['"]([^'"]{1,160})['"]/g,
  /(^|\n)\s*from\s+([\w.]{2,120})\s+import\b/g,
  /(^|\n)\s*import\s+([\w.]{2,120})\s*(?:\n|$)/g,
  /(^|\n)\s*use\s+([\w:]{2,120})/g,
  /(^|\n)\s*#include\s*[<"]([^>"]{1,160})[>"]/g,
];
const IDENT_RE = /\b[A-Za-z_$][\w$]{2,40}\b/g;
const CALL_RE = /\b([A-Za-z_$][\w$]{2,60})\s*\(/g;
const STR_RE = /["'`]([^"'`\n]{2,300})["'`]/g;
const COMMENT_RE = /(?:\/\/+|#+|<!--|\*|--)\s*([^\n]{2,240})/g;

/** Source text → chunk boundaries [{s,e,name,kind}] */
function segments(text, lang) {
  const lines = text.split("\n");
  const starts = [];
  if (lang === "md") {
    for (const m of text.matchAll(MD_HEAD_RE)) {
      const line = text.slice(0, m.index).split("\n").length;
      starts.push({ line, name: m[2].replace(/[#*`]/g, "").trim().slice(0, 80), kind: "section" });
    }
  } else {
    for (const m of text.matchAll(DEF_RE)) {
      const kw = m[3];
      const name = m[4];
      if (/^(if|for|while|switch|catch|return|new|typeof|sizeof|else|do|try|with|await|yield|print|range|len|str|int|super|self)$/.test(name)) continue;
      const line = text.slice(0, m.index + m[1].length).split("\n").length;
      const kind = /^(def|defp|defn|defmodule|fn|func)$/.test(kw) ? "fn" : /^(class|struct|trait|impl|interface|protocol|record|actor|object|enum|type)$/.test(kw) ? "type" : "decl";
      starts.push({ line, name, kind });
    }
    for (const m of text.matchAll(ARROW_RE)) {
      const line = text.slice(0, m.index + m[1].length).split("\n").length;
      starts.push({ line, name: m[2], kind: "fn" });
    }
    for (const s of langSymbols(text, lang)) starts.push({ line: s.line, name: s.name, kind: "fn" });
  }
  const uniq = new Map();
  // When one line yields several candidates keep the one that looks like a real declaration: "static int order_total(...)"
  // is seen by DEF_RE as `struct order` and by the C-specific regex as order_total — the latter is the symbol callers want.
  const rankOf = (k) => (k === "fn" ? 3 : k === "type" ? 2 : k === "decl" ? 1 : 0);
  for (const s of starts) {
    const cur = uniq.get(s.line);
    if (!cur) uniq.set(s.line, s);
    else if (cur.kind !== "section" && rankOf(s.kind) > rankOf(cur.kind)) uniq.set(s.line, s);
  }
  const ordered = [...uniq.values()].sort((a, b) => a.line - b.line);
  // Content before the first symbol (table-driven dictionaries, big constant tables) must not be lost: add a header chunk
  if (ordered.length && ordered[0].line > 1) ordered.unshift({ line: 1, name: "", kind: "file" });
  const out = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const start = ordered[i].line;
    const regionEnd = Math.min(i + 1 < ordered.length ? ordered[i + 1].line - 1 : lines.length, lines.length);
    if (regionEnd < start) continue;
    // Slicing long chunks keeps the whole file covered — otherwise big files (dictionaries, wide components) leave most of their content unindexed
    let cur = start;
    for (;;) {
      const e = Math.min(regionEnd, cur + MAX_CHUNK_LINES - 1);
      out.push({ s: cur, e, name: cur === start ? ordered[i].name : `${ordered[i].name}…`, kind: ordered[i].kind });
      if (e >= regionEnd || out.length >= MAX_CHUNKS) break;
      if (regionEnd - e < 40) { out.push({ s: e + 1, e: regionEnd, name: `${ordered[i].name}…`, kind: ordered[i].kind }); break; }
      cur = e - 19;
    }
    if (out.length >= MAX_CHUNKS) break;
  }
  if (!out.length) out.push({ s: 1, e: Math.min(lines.length, 60), name: "", kind: "file" });
  return out;
}

function pushTokens(bag, tok, w) {
  if (!tok || tok.length < 2 || tok.length > 40 || STOP.has(tok)) return;
  const cur = bag.get(tok);
  if (cur === undefined || cur < w) bag.set(tok, w);
}

/** One file → index entry (not written to disk; build/sync does that) */
function analyze(rel, text, meta, locales = {}) {
  const lang = meta.lang;
  const lines = text.split("\n");
  const chunks = segments(text, lang);
  const syms = [];
  const routes = [];
  const imports = [];
  const calls = new Set();

  if (CODE_LANGS.has(lang) || lang === "md") {
    for (const m of text.matchAll(DEF_RE)) {
      const name = m[4];
      if (/^(if|for|while|switch|catch|return|new|typeof|sizeof|else|do|try|with|await|yield|print|range|len|str|int|super|self)$/.test(name)) continue;
      const line = text.slice(0, m.index + m[1].length).split("\n").length;
      syms.push([name, line]);
    }
    for (const m of text.matchAll(ARROW_RE)) syms.push([m[2], text.slice(0, m.index + m[1].length).split("\n").length]);
    for (const s of langSymbols(text, lang)) syms.push([s.name, s.line]);
    for (const re of ROUTE_RES) {
      for (const m of text.matchAll(re)) {
        const p = m[2] ?? m[1];
        if (!p || !(p.startsWith("/") || p.includes("/"))) continue;
        routes.push({ m: (m[1] ?? "").replace(/^@/, "").toLowerCase(), path: p, line: text.slice(0, m.index).split("\n").length });
      }
    }
    for (const re of IMPORT_RES) for (const m of text.matchAll(re)) { const v = m[2] ?? m[1]; if (v) imports.push(v); }
    for (const m of text.matchAll(CALL_RE)) calls.add(m[1]);
  }

  // Token bag per chunk: symbol name 3 > path 1.8 > identifier 1 > string/comment (incl. Chinese) 1.2
  const pathWords = new Set([...words(rel)]);
  const bags = chunks.map((c) => {
    const bag = new Map();
    const body = lines.slice(c.s - 1, c.e).join("\n");
    for (const w of words(c.name)) pushTokens(bag, w, 3);
    if (c.name) pushTokens(bag, c.name.toLowerCase(), 2.6);
    for (const w of pathWords) pushTokens(bag, w, 1.8);
    for (const w of words(rel.split("/").pop().replace(/\.[^.]+$/, ""))) pushTokens(bag, w, 2.4);
    for (const m of body.matchAll(IDENT_RE)) { const w = m[0].toLowerCase(); pushTokens(bag, w, 1); for (const p of words(w)) pushTokens(bag, p, 0.8); }
    for (const m of body.matchAll(STR_RE)) {
      addText(bag, m[1]);
      const hit = locales[m[1]];
      if (hit && hit[0]) addText(bag, hit[0], 1.15);
    }
    for (const m of body.matchAll(COMMENT_RE)) addText(bag, m[1]);
    for (const r of routes) if (r.line >= c.s && r.line <= c.e) { for (const w of words(r.path)) pushTokens(bag, w, 1.4); pushTokens(bag, r.path.toLowerCase(), 1.6); }
    return trimBag(bag);
  });

  return {
    p: rel, lang, size: meta.size, mtime: meta.mtime, loc: lines.length,
    syms: dedupSym(syms).slice(0, 400),
    deps: [...new Set(imports)].slice(0, 120),
    calls: [...calls].slice(0, 200),
    routes: routes.slice(0, 60),
    chunks, toks: bags,
  };
}

function addText(bag, s, base = 1.2) {
  if (!s) return;
  for (const w of words(s)) pushTokens(bag, w, base);
  if (!CJK.test(s)) return;
  let n = 0;
  for (const run of s.match(CJK_RUN) ?? []) {
    const t = run.slice(0, 24);
    pushTokens(bag, t, base + 0.3);
    for (let i = 0; i + 2 <= t.length && n < 60; i += 1, n += 1) pushTokens(bag, t.slice(i, i + 2), base * 0.8);
    for (let i = 0; i + 3 <= t.length && n < 80; i += 1, n += 1) pushTokens(bag, t.slice(i, i + 3), base * 0.7);
    if (n >= 60) break;
  }
}

/**
 * Token bag trimming: Chinese tokens explode naturally (every label emits a dozen bigrams/trigrams),
 * and a flat weight cutoff would squeeze English identifiers out — so the two get separate quotas, identifiers first.
 */
function trimBag(bag) {
  if (bag.size <= MAX_TOKENS_PER_CHUNK) return bag;
  const cjk = [];
  const ascii = [];
  for (const e of bag) (CJK.test(e[0]) ? cjk : ascii).push(e);
  ascii.sort((a, b) => b[1] - a[1]);
  cjk.sort((a, b) => b[1] - a[1]);
  const keepCjk = Math.min(cjk.length, Math.max(30, MAX_TOKENS_PER_CHUNK - ascii.length));
  return new Map([...ascii.slice(0, MAX_TOKENS_PER_CHUNK), ...cjk.slice(0, keepCjk)]);
}

function dedupSym(syms) {
  const seen = new Map();
  for (const [n, l] of syms) if (!seen.has(n)) seen.set(n, l);
  return [...seen.entries()].map(([n, l]) => [n, l]);
}

// ---------------------------------------------------------------- Index I/O

let cache = { files: null, post: null, graph: null };
function loadFiles() { if (!cache.files) cache.files = safeParse(readIf(path.join(idxDir, F_FILES))); return cache.files; }
function loadPost() { if (!cache.post) cache.post = safeParse(readIf(path.join(idxDir, F_POST))) ?? {}; return cache.post; }
function loadGraph() { if (!cache.graph) cache.graph = safeParse(readIf(path.join(idxDir, F_GRAPH))) ?? { routes: [], importers: {}, tests: [] }; return cache.graph; }
function saveIndex(files, post, graph) {
  cache = { files: null, post: null, graph: null };
  fs.mkdirSync(idxDir, { recursive: true });
  writeJson(path.join(idxDir, F_FILES), files);
  writeJson(path.join(idxDir, F_POST), post);
  writeJson(path.join(idxDir, F_GRAPH), graph);
}
const gcid = (fi, ci) => (fi << 12) | ci;
const fileOfG = (g) => g >> 12;
const chunkOfG = (g) => g & 0xfff;

/** Append all postings for one file; returns the number of chunks written */
function addPostings(post, fi, entry, maxDf) {
  entry.chunks.forEach((c, ci) => {
    const bag = entry.toks[ci];
    if (!bag) return;
    for (const [tok, w] of bag) {
      const key = tok;
      if (w < 0.9) continue;
      const cur = post[key];
      const item = `${gcid(fi, ci)}:${w}`;
      post[key] = cur ? `${cur},${item}` : item;
    }
  });
  return entry.chunks.length;
}

function stripFilePostings(post, fi) {
  for (const k of Object.keys(post)) {
    const raw = post[k];
    if (!raw) { delete post[k]; continue; }
    const parts = raw.split(",");
    const kept = parts.filter((x) => (Number(x.split(":")[0]) >> 12) !== fi);
    if (kept.length === parts.length) continue;
    if (!kept.length) delete post[k];
    else post[k] = kept.join(",");
  }
}

function buildGraph(files) {
  const live = [];
  files.forEach((e, i) => { if (e) live.push([i, e]); });

  // Module name → file index, used for import resolution
  const modules = new Map();
  for (const [i, e] of live) {
    const k = e.p.replace(/\.[^.\/]+$/, "");
    modules.set(k, i);
    if (k.endsWith("/index") || k.endsWith("/__init__") || k.endsWith("/mod")) modules.set(k.replace(/\/(index|__init__|mod)$/, ""), i);
    modules.set(e.p, i);
  }
  const byBase = new Map();
  for (const [k, i] of modules) {
    const b = k.split("/").pop();
    if (!byBase.has(b)) byBase.set(b, i);
  }
  const resolve = (fromFile, spec) => {
    if (!spec) return -1;
    let s = spec.replace(/\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte)$/, "").replace(/[?#].*$/, "");
    if (s.startsWith(".")) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), s));
      for (const cand of [base, `${base}/index`, `${base}/__init__`, `${base}/mod`]) if (modules.has(cand)) return modules.get(cand);
      return -1;
    }
    if (s.includes("::")) s = s.split("::").join("/");
    s = s.replace(/^(crate|self|super)::/, "").replace(/\./g, "/");
    if (modules.has(s)) return modules.get(s);
    const suffix = `/${s}`;
    for (const [k, i] of modules) if (k.endsWith(suffix)) return i;
    const base = s.split("/").pop();
    if (byBase.has(base)) return byBase.get(base);
    return -1;
  };

  const importers = {};
  const routes = [];
  const tests = [];
  const symbolFiles = new Map(); // lowercase symbol name → [fileIdx]
  for (const [i, e] of live) for (const [n] of e.syms) {
    const k = n.toLowerCase();
    if (!symbolFiles.has(k)) symbolFiles.set(k, []);
    const arr = symbolFiles.get(k);
    if (arr.length < 40 && arr[arr.length - 1] !== i) arr.push(i);
  }

  for (const [i, e] of live) {
    const deps = new Set();
    for (const spec of e.deps) { const t = resolve(e.p, spec); if (t >= 0 && t !== i) deps.add(t); }
    // Calls: this file calls a symbol defined in another file → counts as a dependency too (closer to the real coupling than imports)
    const called = new Set();
    for (const name of e.calls) {
      const defs = symbolFiles.get(name.toLowerCase());
      if (!defs || defs.length > 6) continue;
      for (const d of defs) if (d !== i) { deps.add(d); called.add(d); }
    }
    e.refs = [...deps];
    for (const d of deps) (importers[d] ??= []).push(i);
    for (const r of e.routes) routes.push({ p: e.p, i, m: r.m, path: r.path, line: r.line });
    if (TEST_FILE.test(e.p)) tests.push(i);
  }
  for (const k of Object.keys(importers)) importers[k] = [...new Set(importers[k])];
  return { routes, importers, tests, symbolFiles };
}

/** Copy table: key → Chinese text. Connects the chain "Chinese question → key → component using that key" (works for any i18n project). */
const LOCALE_PATH = /(i18n|locale|locales|lang|messages|translations?|dict|strings|labels)/i;
function collectLocales(rels) {
  const out = Object.create(null);
  let n = 0;
  for (const rel of rels) {
    if (!LOCALE_PATH.test(rel) || !/\.(json|ts|js|mjs|cjs|py|po|yaml|yml|php|properties|resx|xml)$/i.test(rel)) continue;
    const text = readIf(path.join(root, rel));
    if (!text || text.length > MAX_FILE_BYTES) continue;
    for (const m of text.matchAll(/["']([A-Za-z][\w.\-]{1,80})["']\s*:\s*["']([^"'\n]{1,240})["']/g)) {
      const key = m[1]; const val = m[2];
      const slot = out[key] ?? (out[key] = ["", ""]);
      if (CJK.test(val)) { if (!slot[0]) slot[0] = val; }
      else if (val.length >= 2 && val.length <= 80 && !slot[1]) slot[1] = val;
      if (++n > 30000) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------- build / sync

function freshIndex() { return { v: VERSION, builtAt: now(), root, head: headCommit(), total: 0, files: [] }; }
function liveCount(files) { let n = 0; files.forEach((e) => { if (e) n += 1; }); return n; }
function chunkCount(files) { let n = 0; files.forEach((e) => { if (e) n += e.chunks.length; }); return n; }

/**
 * Incremental refresh: only re-parse files whose mtime/size changed and replace them in place (file indices stay stable, postings need no remapping).
 * Returns { changed, added, removed, total, full }.
 */
function sync({ full = false, quiet = false } = {}) {
  const t0 = Date.now();
  let files = full ? freshIndex() : loadFiles();
  let post = full ? {} : loadPost();
  if (!files) { files = freshIndex(); post = {}; }

  const current = collect();
  const locales = collectLocales(current.map((m) => m.p));
  const byRel = new Map();
  files.files.forEach((e, i) => { if (e) byRel.set(e.p, i); });

  const changed = [];
  const added = [];
  const seen = new Set();
  for (const meta of current) {
    seen.add(meta.p);
    const i = byRel.get(meta.p);
    if (i === undefined) { added.push(meta); continue; }
    const old = files.files[i];
    if (old.mtime !== meta.mtime || old.size !== meta.size) changed.push([i, meta]);
  }
  const removed = [];
  files.files.forEach((e, i) => { if (e && !seen.has(e.p)) removed.push(i); });

  const touch = changed.length + added.length + removed.length;
  if (!touch) {
    if (!quiet) console.log(`Index is up to date: ${liveCount(files.files)} files / ${chunkCount(files.files)} chunks (${((Date.now() - t0) / 1000).toFixed(2)}s)`);
    return { changed: 0, added: 0, removed: 0, total: liveCount(files.files), full };
  }

  for (const i of removed) { stripFilePostings(post, i); files.files[i] = null; }
  for (const [i, meta] of changed) {
    stripFilePostings(post, i);
    files.files[i] = analyze(meta.p, readIf(path.join(root, meta.p)), meta, locales);
    addPostings(post, i, files.files[i]);
  }
  for (const meta of added) {
    const entry = analyze(meta.p, readIf(path.join(root, meta.p)), meta, locales);
    const i = files.files.length;
    files.files.push(entry);
    addPostings(post, i, entry);
  }

  const graph = buildGraph(files.files);
  graph.locale = locales;
  files.builtAt = now();
  files.head = headCommit();
  files.total = chunkCount(files.files);
  saveIndex(files, post, graph);
  ensureScaffold();

  if (!quiet) {
    console.log(`Index refreshed: +${added.length} added, ${changed.length} changed, -${removed.length} removed → ${liveCount(files.files)} files / ${files.total} chunks (${((Date.now() - t0) / 1000).toFixed(2)}s)`);
  }
  return { changed: changed.length, added: added.length, removed: removed.length, total: liveCount(files.files), full, ms: Date.now() - t0 };
}

/** Ensure freshness before reading the index: incremental when few files changed, full rebuild when many did. */
function ensureFresh() {
  const files = loadFiles();
  if (!files) return null;
  if (noSync) return files;
  const current = collect();
  const stamp = new Map();
  files.files.forEach((e) => { if (e) stamp.set(e.p, `${e.mtime}:${e.size}`); });
  let dirty = 0;
  for (const m of current) if (stamp.get(m.p) !== `${m.mtime}:${m.size}`) dirty += 1;
  const missing = files.files.filter((e) => e && !current.some((m) => m.p === e.p)).length;
  dirty += missing;
  if (!dirty) return files;
  const total = Math.max(1, liveCount(files.files));
  if (dirty > Math.max(400, total * 0.25)) sync({ full: true, quiet: true });
  else sync({ quiet: true });
  return loadFiles();
}

// ---------------------------------------------------------------- Semantic layer (map / aliases)

function ensureScaffold() {
  fs.mkdirSync(idxDir, { recursive: true });
  const gi = path.join(idxDir, ".gitignore");
  const want = ["*", "!.gitignore", `!${F_MAP}`, `!${F_ALIAS}`].join("\n") + "\n";
  if (readIf(gi) !== want) fs.writeFileSync(gi, want);
  const mp = path.join(idxDir, F_MAP);
  if (!fs.existsSync(mp)) {
    fs.writeFileSync(mp, [
      "# Semantic map · request → file",
      "",
      "> Whenever a `find` turns up an answer you have confirmed, record one row with `map-add`; if two finds on the same topic both miss, add a row.",
      "> This table goes into git; it is the only part of this index that gets sharper with use.",
      "",
      "| 需求（人话） | 主要文件 | 说明 |",
      "|---|---|---|",
      "",
    ].join("\n"));
  }
  const ap = path.join(idxDir, F_ALIAS);
  if (!fs.existsSync(ap)) writeJson(ap, { _说明: "Project slang → English identifiers (merged with the built-in table); add here when find's hit rate falls short", aliases: {} });
}

function loadAliases() {
  const mine = safeParse(readIf(path.join(idxDir, F_ALIAS)))?.aliases ?? {};
  const out = {};
  for (const [k, v] of Object.entries(BUILTIN_ALIAS)) out[k] = [...v];
  for (const [k, v] of Object.entries(mine)) out[k] = [...new Set([...(out[k] ?? []), ...(Array.isArray(v) ? v : [v])])];
  return out;
}

function loadMapRows() {
  if (!useMap) return [];
  const text = readIf(path.join(idxDir, F_MAP));
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 4) continue;
    const need = cells[1];
    if (!need || need === "需求（人话）" || /^[-: ]+$/.test(need)) continue;
    // Cells accept "path:line" (multiple rows separated by commas/semicolons) — the map can pin an exact line and hand it back on a hit
    const pins = {};
    const files = cells[2].split(/[、,，;；\s]+/).map((raw) => {
      const s = raw.replace(/[`"']/g, "");
      const m = s.match(/^(.*?):(\d+)(?:-\d+)?$/);
      if (!m) return s;
      pins[m[1]] = Number(m[2]);
      return m[1];
    }).filter(Boolean);
    rows.push({ need, keys: need.split(/[、,，/;；\s]+/).filter((s) => s.length >= 2), files, pins, note: cells[3] ?? "" });
  }
  return rows;
}

// ---------------------------------------------------------------- find

function parsePosting(raw) {
  const out = [];
  let i = 0;
  while (i < raw.length) {
    let c = raw.indexOf(":", i);
    let e = raw.indexOf(",", c);
    if (e < 0) e = raw.length;
    out.push(Number(raw.slice(i, c)), Number(raw.slice(c + 1, e)));
    i = e + 1;
  }
  return out;
}

function queryTerms(q) {
  const cleaned = stripNoise(q);
  const terms = new Map();
  const add = (t, w) => {
    if (!t || t.length < 2 || t.length > 40) return;
    const cur = terms.get(t);
    if (cur === undefined || cur < w) terms.set(t, w);
  };
  for (const w of words(cleaned)) add(w, 1);
  const alias = loadAliases();
  for (const run of cleaned.match(CJK_RUN) ?? []) {
    add(run.slice(0, 24), 1);
    for (let i = 0; i + 2 <= run.length; i += 1) add(run.slice(i, i + 2), 0.5);
    for (let i = 0; i + 3 <= run.length; i += 1) add(run.slice(i, i + 3), 0.7);
    // Greedily take the longest non-overlapping matches (an i18n phrase expands to its two dictionary terms;
    // but a phrase like "data directory" does not expand every 2-char slice, so dictionary terms don't drown each other)
    const taken = new Array(run.length).fill(false);
    const marks = [];
    for (const k of Object.keys(alias)) if (k.length >= 2 && run.includes(k)) marks.push(k);
    marks.sort((a, b) => b.length - a.length || a.localeCompare(b));
    for (const k of marks) {
      let at = run.indexOf(k);
      while (at >= 0) {
        if (taken.slice(at, at + k.length).every((x) => !x)) {
          for (let i = at; i < at + k.length; i += 1) taken[i] = true;
          for (const en of alias[k]) for (const w of words(en)) add(w, 0.7);
          break;
        }
        at = run.indexOf(k, at + 1);
      }
    }
  }
  // Bilingual bridge: Chinese question → entry (zh copy) → key / English copy → English identifiers.
  // Any project with parallel language files (i18n/locale/messages/dict) gets a free zh→en layer, with no dictionary to maintain.
  const loc = loadGraph().locale;
  const runs = (cleaned.match(CJK_RUN) ?? []).filter((r) => r.length >= 2);
  if (loc && runs.length) {
    const bg = new Set();
    for (const r of runs) for (let i = 0; i + 2 <= r.length; i += 1) bg.add(r.slice(i, i + 2));
    const hits = [];
    for (const key of Object.keys(loc)) {
      const [zh, en] = loc[key];
      if (!en || !zh) continue;
      let sc = 0;
      for (let i = 0; i + 2 <= zh.length; i += 1) if (bg.has(zh.slice(i, i + 2))) sc += 1;
      if (sc) hits.push([key, en, sc / Math.sqrt(zh.length + 2)]);
    }
    hits.sort((a, b) => b[2] - a[2]);
    // Only enabled for purely Chinese questions: once the user already supplied an English identifier, using it directly is more precise and the bridge only adds noise
    const hasAscii = /[A-Za-z]{3,}/.test(cleaned);
    for (const [key, en, sc] of hasAscii ? [] : hits.slice(0, 3)) {
      const zh = loc[key][0];
      const overlap = sc * Math.sqrt(zh.length + 2);
      if (overlap < 2 || sc < 0.3 * Math.sqrt(zh.length + 2)) continue; // at least two characters overlap, and at least 30% of that copy
      for (const w of words(en)) add(w, 0.55);
      for (const w of words(key.replace(/[._\-]/g, " "))) add(w, 0.45);
    }
  }
  // English morphology: plurals/derivations (connection → connections, validate → validation) come from prefix expansion, with a weight discount
  const keys = Object.keys(loadPost()).sort();
  const lowerBound = (arr, x) => {
    let lo = 0; let hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; }
    return lo;
  };
  const extra = [];
  for (const [t, mult] of terms) {
    if (!/^[a-z][a-z0-9]{2,}$/.test(t)) continue;
    const raw = loadPost()[t];
    if (raw && raw.split(",").length > 220) continue; // prefix expansion of a high-frequency term only amplifies noise and would parse tens of thousands of postings for nothing
    let n = 0;
    for (let i = lowerBound(keys, t); i < keys.length && n < 24; i += 1) {
      const k = keys[i];
      if (!k.startsWith(t)) break;
      if (k === t || k.length > t.length + 8) continue;
      extra.push([k, mult * 0.5]);
      n += 1;
    }
    if (t.length > 4 && t.endsWith("s")) extra.push([t.slice(0, -1), mult * 0.7]);
  }
  for (const [t, w] of extra) {
    const cur = terms.get(t);
    if (cur === undefined || cur < w) terms.set(t, w);
  }
  return { cleaned, terms: [...terms.entries()] };
}

function pathWordsOf(rel) { return new Set(words(rel)); }

function find(query, { log = true } = {}) {
  const files = ensureFresh();
  if (!files) { console.error(`No index at: ${idxDir}`); console.error(`Run this once first: node ${process.argv[1]} init --root "${root}"`); process.exit(3); }
  const t0 = Date.now();
  const post = loadPost();
  const N = Math.max(1, files.total || chunkCount(files.files));
  const { cleaned, terms: termList } = queryTerms(query);
  const terms = new Map(termList);
  const scope = flag("--in", "");

  // The AI turns the question into "index-friendly keywords" (--kw "englishIdentifier,plainTerm"): these are picked
  // deliberately, so they weigh more than the loose words of a plain query, and are tracked separately for "coverage" —
  // a candidate must cover several keywords at once, or one high-frequency term (agent / fork / page) drags
  // unrelated files to the top (this was the root cause of teach entries cross-firing).
  const kwRaw = flag("--kw", "");
  const kwGroups = kwRaw
    ? kwRaw.split(/[,，、;；]+/).map((s) => s.trim()).filter(Boolean).map((raw) => ({ raw, terms: new Set(queryTerms(raw).terms.keys()) }))
    : [];
  for (const g of kwGroups) {
    for (const t of g.terms) {
      const boosted = (t.length >= 4 ? 2.2 : 1.6);
      if ((terms.get(t) ?? 0) < boosted) terms.set(t, boosted);
    }
  }

  const chunkScore = new Map();
  const chunkHits = new Map();
  const matched = [];
  for (const [t, mult] of terms) {
    const raw = post[t];
    if (!raw) continue;
    const list = parsePosting(raw);
    const df = list.length / 2;
    const idf = Math.log(1 + N / (1 + df));
    matched.push({ t, df, mult });
    for (let i = 0; i < list.length; i += 2) {
      const g = list[i];
      const w = list[i + 1];
      chunkScore.set(g, (chunkScore.get(g) ?? 0) + idf * w * mult);
      const hs = chunkHits.get(g) ?? [];
      if (hs.length < 6) hs.push(t);
      chunkHits.set(g, hs);
    }
  }

  // Aggregate per file: best + 0.35*second + 0.18*third
  const perFile = new Map();
  for (const [g, s] of chunkScore) {
    const fi = fileOfG(g);
    const arr = perFile.get(fi) ?? [];
    arr.push([chunkOfG(g), s, g]);
    perFile.set(fi, arr);
  }

  const mapRows = loadMapRows();
  const qn = norm(query);
  // Coverage threshold for a map row: at least 60% of its keys must match (all of them for a 1–2 key row).
  // The old "any shared word jumps to the top" let terms like agent / fork sweep everything — in practice 3 of 5 queries cross-fired after teaching 5 lines.
  const mapCover = (row) => {
    const hit = row.keys.filter((k) => qn.includes(norm(k))).length;
    const need = row.keys.length <= 2 ? row.keys.length : Math.ceil(row.keys.length * 0.6);
    return hit >= need ? hit / row.keys.length : 0;
  };
  const routeByFile = new Map();
  for (const r of loadGraph().routes ?? []) { if (!routeByFile.has(r.i)) routeByFile.set(r.i, []); routeByFile.get(r.i).push(r); }

  const docQuery = /(文档|规范|说明|指南|怎么用|用法|readme|design|spec|doc)/i.test(query);
  // When the question hints at a layer, converge on that layer first: an API question should not rank engine internals up top
  const wantApi = /(接口|端点|路由|api|endpoint|rest|http)/i.test(query);
  const wantUi = /(页面|界面|按钮|弹窗|前端|组件|ui|样式|样式表)/i.test(query);
  const wantTest = /(测试|用例|单测|spec|test)/i.test(query);
  const API_LAYER = /(^|\/)(routes?|api|controllers?|handlers?|endpoints?)\//i;
  const UI_LAYER = /\.(tsx|jsx|vue|svelte|astro|css|scss|less)$/i;
  const results = [];
  for (const [fi, arr] of perFile) {
    const e = files.files[fi];
    if (!e) continue;
    if (scope && !e.p.includes(scope)) continue;
    arr.sort((a, b) => b[1] - a[1]);
    const top3 = arr.slice(0, 3).map((x) => x[1]);
    let s = top3[0] + (top3[1] ?? 0) * 0.35 + (top3[2] ?? 0) * 0.18;
    // Term coverage: a chunk hitting more query terms at once is more trustworthy than one high-frequency term ("job" and "callback" both show up in waiter.ts)
    const covHits = new Set(arr.slice(0, 3).flatMap(([, , g]) => chunkHits.get(g) ?? [])).size;
    s *= 0.7 + 0.5 * Math.min(1, covHits / Math.min(terms.size, 6));
    // Multiple chunks hitting: the whole file is about this (typical of big pages/modules) — give it a little, but not enough to beat the most precise chunk
    const rest = arr.slice(3, 12).reduce((a, x) => a + x[1], 0);
    s += Math.min(top3[0] * 0.5, rest * 0.12);
    const why = [];
    const pw = pathWordsOf(e.p);
    const hits = new Set(arr.slice(0, 3).flatMap(([, , g]) => chunkHits.get(g) ?? []));
    // Keyword coverage: how many AI-supplied keywords hit. Zero hits eliminates the file; more than half is needed to rank well.
    let cov = null;
    if (kwGroups.length) {
      const covered = kwGroups.filter((g) => [...g.terms].some((t) => hits.has(t))).length;
      if (!covered) continue;
      cov = { covered, total: kwGroups.length };
      s *= 0.3 + 0.7 * (covered / kwGroups.length);
      if (covered < kwGroups.length) why.push(`cov ${covered}/${kwGroups.length}`);
    }
    // Path hits get a "concept coverage" boost: model+connection together in the path looks more like the answer than scattered words in the body
    const inPath = (t) => {
      if (pw.has(t)) return true;
      for (const w of pw) if (w.length > 2 && (w === `${t}s` || t === `${w}s` || (w.startsWith(t) && w.length <= t.length + 2))) return true;
      return false;
    };
    let pn = 0;
    for (const t of hits) if (inPath(t)) { pn += 1; if (pn <= 3) why.push(`path~${t}`); }
    if (pn) s *= 1 + 0.45 * Math.min(pn, 3);
    for (const t of hits) {
      if (e.syms.some(([n]) => n.toLowerCase() === t)) { s += 14; why.push(`sym=${t}`); break; }
      if (e.syms.some(([n]) => n.toLowerCase().includes(t) && t.length > 3)) { s += 5; why.push(`sym~${t}`); break; }
    }
    for (const r of routeByFile.get(fi) ?? []) {
      if ([...terms.keys()].some((t) => r.path.toLowerCase().includes(t) && t.length > 2)) { s += 8; why.push(`route ${r.m.toUpperCase()} ${r.path}`); break; }
    }
    let pin = 0;
    let mapHit = false;
    for (const row of mapRows) {
      const cover = mapCover(row);
      if (!cover) continue;
      const f = row.files.find((x) => e.p === x || e.p.endsWith("/" + x) || e.p.includes(x));
      if (!f) continue;
      const hitPin = Object.entries(row.pins).find(([k2]) => e.p === k2 || e.p.endsWith("/" + k2) || e.p.includes(k2))?.[1] ?? 0;
      s += Math.round(45 * cover); why.push(`map"${row.need}"`);
      pin = hitPin;
      mapHit = true;
      break;
    }
    if (wantApi && API_LAYER.test(e.p)) { s *= 1.35; why.push("layer:api"); }
    if (wantUi && UI_LAYER.test(e.p)) { s *= 1.3; why.push("layer:ui"); }
    if (TEST_FILE.test(e.p)) { s *= wantTest ? 1.6 : 0.5; if (!wantTest) why.push("test-"); }
    if (e.lang === "md" && !docQuery) s *= DOC_PATH.test(e.p) || /(^|\/)skills?\//.test(e.p) ? 0.4 : 0.62;
    if (e.lang === "data") s *= 0.5;
    const got = [...hits].filter((t) => terms.has(t) && !STOP.has(t));
    results.push({ fi, p: e.p, e, score: Math.round(s * 10) / 10, why, chunks: arr.slice(0, 3), pin, mapHit, cov, got });
  }

  // Map comes first: when the query's words do not match the code at all (zero lexical hits), a taught file must still be a candidate, or teach would have no effect.
  const byFi = new Map(results.map((r) => [r.fi, r]));
  for (const row of mapRows) {
    const cover = mapCover(row);
    if (!cover) continue;
    for (const f of row.files) {
      const fi = files.files.findIndex((e) => e && (e.p === f || e.p.endsWith("/" + f) || e.p.includes(f)));
      if (fi < 0) continue;
      const pin = Number(Object.entries(row.pins).find(([k2]) => files.files[fi].p === k2 || files.files[fi].p.endsWith("/" + k2) || files.files[fi].p.includes(k2))?.[1] ?? 0);
      const bonus = Math.round(45 * cover);
      const old = byFi.get(fi);
      if (old) { if (!old.mapHit) { old.mapHit = true; old.score += bonus; old.why.push(`map"${row.need}"`); old.pin = old.pin || pin; } continue; }
      const e = files.files[fi];
      const seeded = { fi, p: e.p, e, score: bonus, why: [`map"${row.need}"`], chunks: [], pin, mapHit: true, cov: null, got: [] };
      byFi.set(fi, seeded);
      results.push(seeded);
    }
  }

  // Sort purely by score: the map bonus already scales with coverage (full coverage +45), no more
  // "everything taught always on top" — otherwise a broad entry buries a sharper taught answer (teach entries fought each other in practice).
  results.sort((a, b) => b.score - a.score);
  const top = results.slice(0, limit);
  if (flags.has("--debug")) for (const r of results.slice(0, 15)) {
    console.log(`  ${String(r.score).padStart(7)}  ${r.p}  ${r.why.join(" ")}  terms=${[...new Set(r.chunks.flatMap(([, , g]) => chunkHits.get(g) ?? []))].join(",")}`);
  }

  // Hit lines: only search the best chunks of the selected files, avoiding a whole-repo grep
  const probe = [...new Set([...terms.keys()].filter((t) => t.length >= 2 && !STOP.has(t)))];
  for (const r of top) {
    r.lines = [];
    const seen = new Set();
    const fileText = readIf(path.join(root, r.p));
    if (!fileText) { r.sym = ""; r.at = 1; continue; }
    const lines = fileText.split("\n");
    r.at = r.pin || (r.chunks[0]?.[0] ?? 0) + 1;
    if (r.pin) {
      const text = (lines[r.pin - 1] ?? "").trim();
      if (text) { r.sym = pickChunkSymbol(r.e, r.chunks[0]); r.lines.push({ line: r.pin, text: text.slice(0, 160) }); continue; }
    }
    r.sym = pickChunkSymbol(r.e, r.chunks[0]);
    for (const c of r.chunks.slice(0, 2)) {
      let best = null;
      let bestN = 0;
      for (let ln = c[0] + 1; ln <= Math.min(c[0] + 150, lines.length); ln += 1) {
        const text = lines[ln - 1] ?? "";
        if (/^\s*(import|from|#include|use |require\()/.test(text)) continue;
        let n = 0;
        for (const t of probe) if (text.toLowerCase().includes(t)) n += 1;
        if (n > bestN) { bestN = n; best = { line: ln, text: text.trim().slice(0, 160) }; }
      }
      if (best && !seen.has(best.line)) { seen.add(best.line); r.lines.push(best); }
      if (r.lines.length >= 2) break;
    }
    if (!r.lines.length) {
      const text = (lines[r.at - 1] ?? "").trim();
      if (text) r.lines.push({ line: r.at, text: text.slice(0, 160) });
    }
  }

  if (log) logUsage({ t: now(), q: query, ms: Date.now() - t0, top: top.map((r) => r.p), mapped: top.some((r) => r.why.some((w) => w.startsWith("map"))) });
  return { query, root, scope, ms: Date.now() - t0, totalFiles: liveCount(files.files), chunks: files.total, terms: [...terms.entries()].map(([t, m]) => `${t}×${m}`), matched: matched.sort((a, b) => b.df - a.df).slice(0, 8), top, candidates: results.length, mapRows: mapRows.length, builtAt: files.builtAt, synced: lastSync };
}

/** Symbol name for the chunk's start line (chunks are cut at definitions) */
function pickChunkSymbol(entry, chunkTriple) {
  if (!chunkTriple) return entry.syms?.[0]?.[0] ?? "";
  const startLine = chunkTriple[0] + 1;
  // The chunk's own name is most reliable (it was named after a real declaration when cut); syms may contain phantom symbols from same-line parameter lists (C's `struct order`)
  const own = entry.chunks?.find((c) => c.s === startLine)?.name;
  if (own) return own;
  const hit = entry.syms.find(([, ln]) => ln === startLine);
  if (hit) return hit[0];
  const near = entry.syms.filter(([, ln]) => ln >= startLine && ln <= startLine + 3);
  return near.length ? near[0][0] : "";
}

function showFind(res) {
  if (!res.top.length) {
    console.log(`No candidates: "${res.query}"`);
    console.log(`This is an index gap, not bad keywords. Confirm the location with rg or similar, then teach it with one command:`);
    console.log(`  node ${path.basename(process.argv[1])} teach "${res.query.replace(/"/g, "'")}" "<file path>[:line]" "<one-line note>"`);
    console.log(`(teach writes to ${DIR}/${F_MAP} and re-ranks immediately; the same question hits next time)`);
    return;
  }
  const head = `q: ${res.cleaned || res.query}   ${res.totalFiles} files / ${res.chunks} chunks · ${res.ms}ms${res.synced ? ` · synced(${res.synced.changed || res.synced.added || res.synced.removed})` : ""}`;
  console.log(head);
  res.top.forEach((r, i) => {
    const flags = r.why.length ? `  ${r.why.join(" ")}` : "";
    console.log(`${i + 1}. ${r.p}:${r.at}${r.sym ? `  ${r.sym}` : ""}  [${r.score}]${flags}`);
    for (const l of r.lines) console.log(`   ${l.line}: ${l.text}`);
  });
  if (res.candidates > res.top.length) console.log(`… ${res.candidates - res.top.length} more weak candidates (--limit N to expand)`);
  const first = res.top[0];
  console.log(`next: read the hit line above → for global relations use explain ${first.sym || first.p} / impact ${first.p}`);
  if (!first.why.some((w) => w.startsWith("map"))) console.log(`      once confirmed add a line: teach "${res.query.replace(/"/g, "'")}" ${first.p}${first.at > 1 ? ":" + first.at : ""} "<note>"`);
}

// ---------------------------------------------------------------- AI-driven lookup (brief / plan)
//
// Division of labor: the machine only "searches the given clues and merges the ranking"; **the calling Agent writes the clues**.
// The Agent first runs `brief` to skim the project digest (dirs/vocabulary/map/routes), then writes 2~5 probes,
// and one `plan` runs them in parallel and merges the evidence. Plain words → code is the model's job; retrieval is the inverted index's job.

const PROBE_KIND = new Set(["pin", "sym", "ident", "regex", "path", "word", "route", "map"]);
const PROBE_W = { pin: 6, sym: 3, map: 3.5, route: 2.2, ident: 2, regex: 1.8, path: 1.5, word: 1.2 };
const LINE_RANK = { pin: 0, sym: 0, map: 1, ident: 2, regex: 2, route: 2, word: 3, path: 4 };
const DOC_Q = /(文档|规范|说明|指南|怎么用|用法|readme|design|spec|doc)/i;
const TEST_Q = /(测试|用例|单测|spec|test|e2e)/i;
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const DEFISH = /(function|class|interface|enum|struct|trait|impl|def |fn |func |const |let |var |=>|public |private |protected |async )/;

const _textCache = new Map();
function fileText(rel) {
  if (_textCache.has(rel)) return _textCache.get(rel);
  let t = "";
  try { if (fs.statSync(path.join(root, rel)).size <= 400_000) t = readIf(path.join(root, rel)); } catch { /* unreadable counts as empty */ }
  _textCache.set(rel, t);
  return t;
}

/** Repeatable value flags (--p / --probe); plain flag() only takes the first */
function flagAll() {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a !== "--p" && a !== "--probe") continue;
    if (argv[i + 1] && !argv[i + 1].startsWith("--")) { out.push(argv[i + 1]); i += 1; }
  }
  return out;
}

function entryOfPath(files, rel) {
  const want = String(rel).replace(/^\.\//, "");
  let hit = files.files.find((e) => e && e.p === want);
  if (hit) return hit;
  hit = files.files.find((e) => e && e.p.endsWith("/" + want));
  if (hit) return hit;
  return files.files.find((e) => e && e.p.includes(want)) ?? null;
}

function symAt(entry, line) {
  if (!entry) return "";
  const own = (entry.chunks ?? []).find((c) => c.s <= line && line <= c.e);
  const near = (entry.syms ?? []).filter(([, ln]) => ln <= line && line - ln <= 40).sort((a, b) => b[1] - a[1]);
  return near[0]?.[0] ?? own?.name ?? "";
}

// ---------------------------------------------------------------- brief

/** Project digest for the Agent to decide "how to search"; not a directory tree for humans. With --q it leads with answers already in the map. */
function brief() {
  const files = ensureFresh();
  if (!files) {
    console.error(`No index at: ${idxDir}`);
    console.error(`Run this once first: node ${path.basename(process.argv[1])} init --root "${root}"`);
    process.exit(3);
  }
  const t0 = Date.now();
  const q = flag("--q", "");
  const depth = Math.max(1, Number(flag("--depth", "2")) || 2);
  const scope = flag("--in", "");
  const live = [];
  files.files.forEach((e) => { if (e && (!scope || e.p.includes(scope))) live.push(e); });
  const out = [];
  out.push(`# Index digest  ${scope ? `(scoped to ${scope})` : ""}`);
  out.push(`root ${root} · ${live.length} files / ${chunkCount(files.files)} chunks · built ${files.builtAt ?? "?"} · head ${files.head || "(no git)"}`);
  const langs = new Map();
  for (const e of live) langs.set(e.lang, (langs.get(e.lang) ?? 0) + 1);
  out.push(`langs ${[...langs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => `${k} ${n}`).join(" · ")}`);

  // Directory clusters + next level (the cheapest structural clue: knowing the rough directory enables a path probe)
  const dirs = new Map();
  for (const e of live) {
    const parts = e.p.split("/");
    const key = parts.length === 1 ? "(root)" : parts.slice(0, Math.min(depth, parts.length - 1)).join("/");
    const d = dirs.get(key) ?? { n: 0, sub: new Set(), syms: [] };
    d.n += 1;
    if (parts.length > depth) d.sub.add(parts[depth]);
    if (d.syms.length < 60) for (const [n] of e.syms ?? []) if (!d.syms.includes(n)) d.syms.push(n);
    dirs.set(key, d);
  }
  const topDirs = [...dirs.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 24);
  const wmax = Math.min(30, Math.max(...topDirs.map(([k]) => k.length), 4));
  out.push("", `directories (depth ${depth}, by file count; names after → are the next level and work directly as path probes)`);
  for (const [k, d] of topDirs) {
    const sub = [...d.sub].slice(0, 9).join(" ");
    out.push(`  ${k.padEnd(wmax)} ${String(d.n).padStart(5)}  ${sub ? `→ ${sub}` : ""}`);
  }

  // High-frequency identifiers: words that really exist in the code, more reliable than loose words from the question
  const post = loadPost();
  const N = Math.max(1, files.total || chunkCount(files.files));
  const dfCap = Math.max(12, Math.round(N * 0.06));
  const vocab = [];
  for (const k of Object.keys(post)) {
    if (!/^[a-z][a-z0-9]{3,}$/.test(k) || STOP.has(k)) continue;
    const df = (post[k].split(",").length / 2) | 0;
    if (df < 2 || df > dfCap) continue;
    vocab.push([k, df]);
  }
  vocab.sort((a, b) => b[1] - a[1]);
  out.push("", `top identifiers (df 2~${dfCap}): use directly as sym / ident probes`);
  out.push("  " + vocab.slice(0, 56).map(([k, n]) => `${k}(${n})`).join(" "));

  const graph = loadGraph();
  if (graph.routes?.length) {
    out.push("", `routes: ${graph.routes.length} (use a route probe for API questions, or routes for the full table)`);
    out.push("  " + graph.routes.slice(0, 8).map((r) => `${String(r.m || "").toUpperCase()} ${r.path}`).join(" · "));
  }
  const mine = Object.entries(safeParse(readIf(path.join(idxDir, F_ALIAS)))?.aliases ?? {});
  if (mine.length) out.push("", `slang table, ${mine.length} entries: ` + mine.slice(0, 12).map(([k, v]) => `${k}→${[].concat(v).join(",")}`).join(" · "));

  const rows = loadMapRows();
  if (q && rows.length) {
    const qn = norm(q);
    const hits = rows.map((row) => {
      const keys = row.keys.filter((k) => qn.includes(norm(k)));
      return { row, cover: keys.length ? keys.length / row.keys.length : 0 };
    }).filter((x) => x.cover > 0).sort((a, b) => b.cover - a.cover);
    if (hits.length) {
      out.push("", "map hit: this question was answered before — read the lines below, don't search from scratch");
      for (const { row, cover } of hits.slice(0, 4)) {
        out.push(`  ${row.files.join(" ")}${row.note ? `  (${row.note})` : ""}  [map "${row.need}" covers ${Math.round(cover * 100)}%]`);
        for (const f of (row.pins ? Object.keys(row.pins) : []).slice(0, 2)) {
          const at = Number(row.pins[f]) || 1;
          const text = (readIf(path.join(root, f)).split("\n")[at - 1] ?? "").trim();
          if (text) out.push(`     ${f}:${at}  ${text.slice(0, 120)}`);
        }
      }
    }
  }
  if (rows.length) {
    out.push("", `map rows: ${rows.length} (confirmed answers; if the question looks like one of these, pin it directly — no need to search)`);
    const shown = q ? rows.filter((r) => r.keys.some((k) => norm(q).includes(norm(k)))) : rows;
    for (const row of (shown.length ? shown : rows).slice(0, 12)) out.push(`  ${row.files.join(" ")}  ← ${row.need}`);
  }

  out.push("", "Next: turn the question into 2~5 probes and run them in one command in parallel (don't try them one by one)");
  out.push(`  plan --root . --q "<original question>" --p pin:"<file>:<line>" --p sym:"<identifier>" --p path:"<directory>" --p word:"<plain words>" --p ident:"<literal>" --p regex:"<regex>"`);
  out.push("  Picking probes: know the rough file→pin · can guess the function name→sym · regular naming→regex · only the module→path · plain words/Chinese→word (i18n reverse lookup applies automatically)");
  out.push("  If results look wrong, adjust the probes and rerun (~0.2s each, faster than a whole-repo grep); once confirmed, teach one line and the next brief --q answers directly");
  out.push(`(${Date.now() - t0}ms)`);
  console.log(out.join("\n"));
}

// ---------------------------------------------------------------- plan

function normProbe(raw) {
  let kind = "word";
  let v = "";
  let w = null;
  let line = 0;
  if (typeof raw === "string") {
    const i = raw.search(/[:=]/);
    const k = i > 0 ? raw.slice(0, i).trim().toLowerCase() : "";
    if (PROBE_KIND.has(k)) { kind = k; v = raw.slice(i + 1).trim(); } else v = raw.trim();
  } else if (raw && typeof raw === "object") {
    const k = String(raw.kind ?? raw.k ?? "word").trim().toLowerCase();
    kind = PROBE_KIND.has(k) ? k : "word";
    v = String(raw.v ?? raw.value ?? raw.q ?? raw.probe ?? "").trim();
    if (raw.w) w = Number(raw.w);
    if (raw.line) line = Number(raw.line);
    if (kind === "pin" && line && !/:\d+/.test(v)) v = `${v}:${line}`;
  }
  if (!w || !Number.isFinite(w)) w = PROBE_W[kind];
  return { kind, v, w, line };
}

/** Literal scan (ident / regex): the fallback when the index has no symbol, and the most precise probe when you know the exact code fragment */
function scanLiteral(pr, add) {
  let re;
  try {
    if (pr.kind === "regex") re = new RegExp(pr.v, "i");
    else {
      // Identifiers match on word boundaries (`JobWaiter` must not hit `JobWaiterOptions`); literals with punctuation match verbatim
      const wordish = /^[\w$]+$/.test(pr.v);
      re = new RegExp(wordish ? `\\b${escRe(pr.v)}\\b` : escRe(pr.v));
    }
  } catch { return 0; }
  let filesHit = 0;
  for (const e of loadFiles().files) {
    if (!e || filesHit > 400) continue;
    const text = fileText(e.p);
    if (!text || !re.test(text)) continue;
    filesHit += 1;
    const lines = text.split("\n");
    let n = 0;
    for (let i = 0; i < lines.length && n < 3; i += 1) {
      if (!re.test(lines[i])) continue;
      const defish = DEFISH.test(lines[i]);
      add(e.p, i + 1, Math.max(0.5, (defish ? 1 : 0.82) - n * 0.1), symAt(e, i + 1), defish ? "def" : "hit");
      n += 1;
    }
  }
  return filesHit;
}

function runPlan(plan) {
  const files = ensureFresh();
  if (!files) {
    console.error(`No index at: ${idxDir}`);
    console.error(`Run this once first: node ${path.basename(process.argv[1])} init --root "${root}"`);
    process.exit(3);
  }
  const t0 = Date.now();
  const q = String(plan.q ?? "").trim();
  const scope = flag("--in", "") || String(plan.in ?? "");
  const ctx = Math.max(0, Number(flag("--ctx", String(plan.ctx ?? 0))) || 0);
  const probes = (plan.probes ?? []).map(normProbe).filter((p) => p.v);
  if (!probes.length) {
    console.error('Usage: plan --p sym:"<identifier>" --p path:"<directory>" --p word:"<plain words>" [--q "<original question>"] [--ctx N]');
    console.error('      plan --file plan.json ({"q":"…","probes":[{"kind":"sym","v":"…"}]}); run brief first to see the project digest');
    process.exit(64);
  }
  if (useMap && q) probes.push({ kind: "map", v: q, w: PROBE_W.map });

  const acc = new Map();
  const report = [];
  for (const pr of probes) {
    const raw = [];
    const add = (p, line, s, sym, ev) => { if (p && (!scope || p.includes(scope))) raw.push({ p, line: Number(line) || 0, s: Math.max(0, s), sym: sym ?? "", ev: ev ?? "" }); };

    if (pr.kind === "pin") {
      const m = pr.v.match(/^(.*?)(?::(\d+))?$/);
      const e = entryOfPath(files, m[1]);
      if (e) {
        const line = Number(m[2] || 0) || (pr.line && !m[2] ? pr.line : 0) || e.syms?.[0]?.[1] || 1;
        add(e.p, line, 1, symAt(e, line), "pin");
      }
    } else if (pr.kind === "sym") {
      const v = pr.v.replace(/\(.*$/, "").trim();
      const low = v.toLowerCase();
      files.files.forEach((e) => {
        if (!e) return;
        for (const [n, ln] of e.syms ?? []) {
          const nl = n.toLowerCase();
          if (nl === low) add(e.p, ln, 1, n, "sym=");
          else if (low.length >= 3 && nl.startsWith(low)) add(e.p, ln, 0.72, n, "sym~");
          else if (low.length >= 4 && nl.includes(low)) add(e.p, ln, 0.45, n, "sym?");
        }
      });
      if (!raw.length) scanLiteral({ kind: "ident", v }, add);
    } else if (pr.kind === "ident" || pr.kind === "regex") {
      scanLiteral(pr, add);
    } else if (pr.kind === "path") {
      const toks = [...new Set(words(pr.v))].filter((t) => t.length >= 2);
      if (!toks.length) { report.push({ kind: pr.kind, v: pr.v, n: 0, files: 0 }); continue; }
      files.files.forEach((e) => {
        if (!e) return;
        const lp = e.p.toLowerCase();
        const n = toks.filter((t) => lp.includes(t)).length;
        if (n) add(e.p, e.syms?.[0]?.[1] ?? 1, n / toks.length, "", `path ${n}/${toks.length}`);
      });
    } else if (pr.kind === "word") {
      const { terms } = queryTerms(pr.v);
      const post = loadPost();
      const N = Math.max(1, files.total || chunkCount(files.files));
      const chunkScore = new Map();
      for (const [t, mult] of terms) {
        const rawP = post[t];
        if (!rawP) continue;
        const list = parsePosting(rawP);
        const idf = Math.log(1 + N / (1 + list.length / 2));
        for (let i = 0; i < list.length; i += 2) chunkScore.set(list[i], (chunkScore.get(list[i]) ?? 0) + idf * list[i + 1] * mult);
      }
      const best = new Map();
      for (const [g, s] of chunkScore) {
        const fi = fileOfG(g);
        const cur = best.get(fi);
        if (!cur || s > cur[1]) best.set(fi, [chunkOfG(g), s]);
      }
      for (const [fi, [ci, s]] of best) {
        const e = files.files[fi];
        if (!e) continue;
        const ch = e.chunks?.[ci];
        add(e.p, ch ? ch.s : 1, s, ch?.name ?? "", "word");
      }
    } else if (pr.kind === "route") {
      const v = pr.v.replace(/^\//, "").toLowerCase();
      for (const r of loadGraph().routes ?? []) {
        const e = files.files[r.i];
        if (!e) continue;
        const hay = `${r.m ?? ""} ${r.path ?? ""}`.toLowerCase();
        if (hay.includes(v)) add(e.p, r.line ?? 1, 1, "", `route ${r.path}`);
      }
    } else if (pr.kind === "map") {
      const qn = norm(pr.v);
      for (const row of loadMapRows()) {
        const cover = (() => { const hit = row.keys.filter((k) => qn.includes(norm(k))).length; return hit ? hit / row.keys.length : 0; })();
        if (!cover) continue;
        for (const f of row.files) {
          const e = entryOfPath(files, f);
          if (!e) continue;
          const pin = Number(Object.entries(row.pins ?? {}).find(([k]) => e.p === k || e.p.endsWith("/" + k) || e.p.includes(k))?.[1] ?? 0);
          add(e.p, pin, cover, "", `map"${row.need}"`);
        }
      }
    }

    // Normalize within each probe (keeps ordering, removes scale), then accumulate by probe weight; one best hit per file per probe
    const mx = raw.reduce((a, h) => Math.max(a, h.s), 0) || 1;
    for (const h of raw) {
      const rec = acc.get(h.p) ?? { p: h.p, score: 0, probes: new Set(), hits: [] };
      const s = h.s / mx;
      rec.score += pr.w * s;
      rec.probes.add(pr.kind);
      const same = rec.hits.find((x) => x.kind === pr.kind);
      if (same) { if (s > same.s) Object.assign(same, { s, line: h.line, sym: h.sym, ev: h.ev }); }
      else rec.hits.push({ kind: pr.kind, s, line: h.line, sym: h.sym, ev: h.ev, v: pr.v });
      acc.set(h.p, rec);
    }
    report.push({ kind: pr.kind, v: pr.v, n: raw.length, files: new Set(raw.map((h) => h.p)).size });
  }

  const all = [...acc.values()].filter((r) => !scope || r.p.includes(scope));
  for (const r of all) {
    // Probe coverage: several probes pointing at the same file is more trustworthy than one high-scoring probe
    r.score *= 0.55 + 0.45 * (r.probes.size / probes.length);
    if (TEST_FILE.test(r.p) && !TEST_Q.test(q)) r.score *= 0.45;
    if (/\.md$/.test(r.p) && !DOC_Q.test(q)) r.score *= 0.55;
    if (/\.(json|ya?ml|lock)$/.test(r.p) && !DOC_Q.test(q)) r.score *= 0.6;
    r.hits.sort((a, b) => (LINE_RANK[a.kind] ?? 9) - (LINE_RANK[b.kind] ?? 9) || b.s - a.s);
    const best = r.hits.find((h) => h.line) ?? r.hits[0];
    r.at = best?.line || 1;
    r.sym = best?.sym || symAt(entryOfPath(files, r.p), r.at);
    r.probe = r.hits.map((h) => (h.ev ? `${h.kind}:${h.ev}` : h.kind)).slice(0, 4).join(" ");
    r.score = Math.round(r.score * 100) / 100;
  }
  all.sort((a, b) => b.score - a.score);
  const top = all.slice(0, limit);
  for (const r of top) {
    const text = fileText(r.p);
    const lines = text ? text.split("\n") : [];
    const at = Math.min(Math.max(1, r.at), Math.max(1, lines.length));
    r.at = at;
    r.lines = [{ line: at, text: (lines[at - 1] ?? "").trim().slice(0, 160) }];
    if (ctx) {
      const from = Math.max(1, at - ctx);
      const to = Math.min(lines.length, at + ctx);
      r.ctx = [];
      for (let ln = from; ln <= to && r.ctx.length < ctx * 2 + 1; ln += 1) r.ctx.push({ line: ln, text: (lines[ln - 1] ?? "").slice(0, 200) });
    }
  }

  const res = {
    q, root, scope, ms: Date.now() - t0, totalFiles: liveCount(files.files),
    probes: probes.map((p) => ({ kind: p.kind, v: p.v })), report, top,
    candidates: all.length, mapRows: loadMapRows().length, builtAt: files.builtAt, synced: lastSync,
  };
  logUsage({ t: now(), q: q || probes.map((p) => p.v).join(" "), ms: res.ms, top: top.map((r) => r.p), plan: probes.length, kinds: report.map((r) => r.kind), mapped: top.some((r) => r.hits.some((h) => h.kind === "map")) });
  return res;
}

function showPlan(res) {
  console.log(`q: ${res.q || "(probes only)"}   ${res.probes.length} probes · ${res.totalFiles} files · ${res.ms}ms`);
  const leg = res.report.map((r) => `${r.kind}"${r.v.length > 26 ? r.v.slice(0, 26) + "…" : r.v}"→${r.files} files`).join(" · ");
  if (leg) console.log(`probes: ${leg}`);
  if (!res.top.length) {
    console.log("0 hits: the probes share no words with the code. Try another kind (best value first):");
    console.log("  pin   \"<file>:<line>\"      you already know roughly where — pin it, cheapest");
    console.log("  ident \"TeamView\"         exact identifier/literal (English, match the code's casing)");
    console.log("  regex \"fork\\w*From\"      you recall the naming pattern but not the full name");
    console.log("  path  \"engine/agent\"     you only know the module/directory");
    console.log("  word  \"derive snapshot commit\"  plain words, Chinese (includes i18n copy reverse lookup)");
    console.log(`  You can also narrow with brief --in <dir>, or fall back to lexical retrieval with find "<original question>"`);
    return;
  }
  res.top.forEach((r, i) => {
    console.log(`${i + 1}. ${r.p}:${r.at}${r.sym ? `  ${r.sym}` : ""}  [${r.score}]  ${r.probe}`);
    if (r.ctx) {
      for (const l of r.ctx) console.log(`   ${l.line === r.at ? ">" : " "} ${String(l.line).padStart(4)}: ${l.text}`);
    } else {
      for (const l of r.lines) console.log(`   ${l.line}: ${l.text}`);
    }
  });
  if (res.candidates > res.top.length) console.log(`… ${res.candidates - res.top.length} more weak candidates (--limit N to expand)`);
  const best = res.top[0];
  console.log(`next: read the hit line above to confirm → if it matches, teach "${(res.q || "").replace(/"/g, "'")}" ${best.p}:${best.at} "note" (1-step hit next time)`);
  if (!best.hits.some((h) => h.kind === "pin" || h.kind === "sym")) console.log(`      want it sharper: add a sym/ident probe (rerun with the symbol name above), or brief --in ${path.posix.dirname(best.p)}`);
}

function loadPlan() {
  const plan = { q: flag("--q", "") || positional.join(" ").trim(), probes: [] };
  const file = flag("--file", "");
  if (file) {
    let text = "";
    try { text = file === "-" ? fs.readFileSync(0, "utf8") : readIf(path.resolve(file)); } catch { text = ""; }
    const j = safeParse(text);
    if (!j) { console.error(`Cannot read JSON from plan file: ${file}`); process.exit(64); }
    plan.q = String(j.q ?? plan.q ?? "").trim();
    if (j.in) plan.in = j.in;
    if (j.ctx) plan.ctx = j.ctx;
    plan.probes.push(...(Array.isArray(j.probes) ? j.probes : []));
  }
  plan.probes.push(...flagAll());
  return plan;
}

// ---------------------------------------------------------------- explain / impact / routes

function needIndex() {
  const files = ensureFresh();
  if (!files) { console.error(`No index at: ${idxDir}; run init first`); process.exit(3); }
  return files;
}

/** Argument → set of file indices (accepts path fragments, a:line, symbol names) */
function resolveTargets(files, arg) {
  const graph = loadGraph();
  const out = new Set();
  const asFile = arg.replace(/:\d+(-\d+)?$/, "");
  files.files.forEach((e, i) => {
    if (!e) return;
    if (e.p === asFile || e.p.endsWith("/" + asFile) || e.p.includes(asFile)) out.add(i);
  });
  if (out.size) return { kind: "file", idx: [...out] };
  const key = arg.toLowerCase();
  files.files.forEach((e, i) => {
    if (!e) return;
    for (const [n] of e.syms) if (n.toLowerCase() === key) { out.add(i); break; }
  });
  if (out.size) return { kind: "symbol", idx: [...out] };
  // Fuzzy: the path or a symbol contains this word
  const fuzzy = new Set();
  files.files.forEach((e, i) => { if (e && (e.p.toLowerCase().includes(key) || e.syms.some(([n]) => n.toLowerCase().includes(key)))) fuzzy.add(i); });
  return { kind: fuzzy.size ? "fuzzy" : "none", idx: [...fuzzy].slice(0, 20), graph };
}

function explain(arg) {
  const files = needIndex();
  const graph = loadGraph();
  const t = resolveTargets(files, arg);

  if (t.kind === "none") {
    console.log(`Not found: ${arg} (exit code 0 — not finding it is a result too)`);
    console.log(`Try a shorter fragment, or enter from the semantic side with find "<one-line request>"`);
    return;
  }

  if (t.kind === "file" || t.kind === "fuzzy") {
    for (const i of t.idx.slice(0, 3)) {
      const e = files.files[i];
      if (!e) continue;
      console.log(`${e.p}   ${e.lang} · ${e.loc} lines · ${e.chunks.length} chunks`);
      const syms = e.syms.slice(0, 12).map(([n, l]) => `${n}@${l}`).join(" ");
      if (syms) console.log(`  definitions: ${syms}${e.syms.length > 12 ? ` …(+${e.syms.length - 12})` : ""}`);
      const chunks = e.chunks.slice(0, 8).map((c) => `${c.name || "?"}[${c.s}:${c.e}]`).join(" ");
      if (chunks) console.log(`  structure: ${chunks}${e.chunks.length > 8 ? " …" : ""}`);
      const rts = (graph.routes ?? []).filter((r) => r.i === i);
      if (rts.length) console.log(`  routes: ${rts.map((r) => `${r.m.toUpperCase()} ${r.path}`).join(" · ")}`);
      const deps = (e.refs ?? []).map((d) => files.files[d]?.p).filter(Boolean);
      if (deps.length) console.log(`  deps(${deps.length}): ${deps.slice(0, 8).join(" ")}${deps.length > 8 ? " …" : ""}`);
      const rev = (graph.importers?.[i] ?? []).map((d) => files.files[d]?.p).filter(Boolean);
      if (rev.length) console.log(`  imported by(${rev.length}): ${rev.slice(0, 8).join(" ")}${rev.length > 8 ? " …" : ""}`);
      const hist = history(e.p);
      if (hist) console.log(`  recent: ${hist}`);
    }
    return;
  }

  // Symbol mode
  const key = arg.toLowerCase();
  const defs = [];
  files.files.forEach((e, i) => {
    if (!e) return;
    for (const [n, ln] of e.syms) if (n.toLowerCase() === key) defs.push({ i, p: e.p, n, ln, e });
  });
  if (!defs.length) { console.log(`Symbol not found: ${arg}`); return; }
  const callers = [];
  files.files.forEach((e, i) => { if (e && e.calls?.includes(defs[0].n)) callers.push(e.p); });
  for (const d of defs.slice(0, 6)) {
    const chunk = d.e.chunks.find((c) => c.s <= d.ln && d.ln <= c.e) ?? d.e.chunks[0];
    console.log(`${d.n}  ${d.p}:${d.ln}${chunk ? `  [${chunk.s}-${chunk.e}]` : ""}`);
  }
  if (callers.length) console.log(`callers(${callers.length}): ${callers.slice(0, 10).join(" ")}${callers.length > 10 ? " …" : ""}`);
  const defIdx = new Set(defs.map((d) => d.i));
  const users = [...new Set(defIdx)].flatMap((i) => (graph.importers?.[i] ?? []).map((d) => files.files[d]?.p)).filter(Boolean);
  const uniq = [...new Set(users)];
  if (uniq.length) console.log(`importers of that file(${uniq.length}): ${uniq.slice(0, 10).join(" ")}${uniq.length > 10 ? " …" : ""}`);
  const h = history(defs[0].p);
  if (h) console.log(`recent: ${h}`);
}

function history(rel) {
  const r = spawnSync("git", ["-C", root, "log", "-2", "--format=%h %ad %s", "--date=short", "--", rel], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return "";
  return r.stdout.trim().split("\n").join(" | ").slice(0, 220);
}

function impact(arg) {
  const files = needIndex();
  const graph = loadGraph();
  const depth = Math.max(1, Math.min(8, Number(flag("--depth", "3")) || 3));
  const t = resolveTargets(files, arg);
  if (t.kind === "none") { console.log(`Not found: ${arg}`); return; }
  const seen = new Map();
  let frontier = t.idx.filter((i) => files.files[i]);
  for (const i of frontier) seen.set(i, 0);
  for (let d = 1; d <= depth && frontier.length; d += 1) {
    const next = [];
    for (const i of frontier) {
      for (const from of graph.importers?.[i] ?? []) {
        if (seen.has(from) || !files.files[from]) continue;
        seen.set(from, d);
        next.push(from);
      }
    }
    frontier = next;
  }
  const byLevel = new Map();
  for (const [i, d] of seen) {
    if (d === 0) continue;
    const p = files.files[i].p;
    if (!byLevel.has(d)) byLevel.set(d, []);
    byLevel.get(d).push(p);
  }
  console.log(`start: ${t.idx.map((i) => files.files[i]?.p).filter(Boolean).join(" ")}`);
  for (const [d, list] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
    const tests = list.filter((p) => TEST_FILE.test(p));
    console.log(`affects ${d} hop(s) (${list.length})${tests.length ? ` · tests ${tests.length}` : ""}: ${list.slice(0, 12).join(" ")}${list.length > 12 ? ` …(+${list.length - 12})` : ""}`);
  }
  const all = [...seen.keys()].filter((i) => TEST_FILE.test(files.files[i].p));
  if (all.length) console.log(`run first: ${all.slice(0, 12).map((i) => files.files[i].p).join(" ")}`);
  if (seen.size === 1) console.log("No other file imports it: the impact of changing this is just this file itself (still run build/typecheck)");
}

function routes(filter = "") {
  const files = needIndex();
  const graph = loadGraph();
  const list = (graph.routes ?? []).filter((r) => !filter || r.path.includes(filter) || r.p.includes(filter));
  if (!list.length) { console.log(`No route records${filter ? ` (filter: ${filter})` : ""}: this project may have no framework routes, or use syntax this index doesn't recognise`); return; }
  for (const r of list.slice(0, 80)) console.log(`${(r.m || "any").toUpperCase().padEnd(6)} ${r.path}   ${r.p}:${r.line}`);
  if (list.length > 80) console.log(`… ${list.length} total`);
}

// ---------------------------------------------------------------- doctor / stats / writes

function doctor() {
  const files = loadFiles();
  const size = (f) => { try { return fs.statSync(path.join(idxDir, f)).size; } catch { return 0; } };
  if (!files) { console.log(`No index at: ${idxDir}`); console.log(`node ${process.argv[1]} init --root "${root}"`); process.exit(1); }
  const current = collect();
  const stamp = new Map();
  files.files.forEach((e) => { if (e) stamp.set(e.p, `${e.mtime}:${e.size}`); });
  const changed = current.filter((m) => stamp.get(m.p) !== `${m.mtime}:${m.size}`).length;
  const curSet = new Set(current.map((m) => m.p));
  const removed = files.files.filter((e) => e && !curSet.has(e.p)).length;
  const live = files.files.filter(Boolean);
  const noSym = live.filter((e) => CODE_LANGS.has(e.lang) && e.syms.length === 0);
  const byLang = {};
  for (const e of live) byLang[e.lang] = (byLang[e.lang] ?? 0) + 1;
  const mb = (n) => `${(n / 1e6).toFixed(1)}MB`;
  const g = loadGraph();
  console.log(`root      ${files.root}`);
  console.log(`builtAt   ${files.builtAt}  (${((Date.now() - Date.parse(files.builtAt)) / 3600e3).toFixed(1)}h ago)`);
  console.log(`commit    ${files.head || "(no git)"}${files.head && headCommit() && files.head !== headCommit() ? `  ← current ${headCommit()} (index lags behind the code; find will catch up)` : ""}`);
  console.log(`size      ${live.length} files · ${files.total} chunks · ${Object.keys(loadPost()).length} inverted terms`);
  console.log(`index size files ${mb(size(F_FILES))} · post ${mb(size(F_POST))} · graph ${mb(size(F_GRAPH))}`);
  console.log(`freshness changed ${changed} · removed ${removed}${changed + removed ? " (next find syncs automatically)" : " ✅"}`);
  console.log(`semantics map ${loadMapRows().length} rows · aliases ${Object.keys(loadAliasFile())}/builtin ${Object.keys(BUILTIN_ALIAS).length}`);
  console.log(`routes    ${(g.routes ?? []).length} · test files ${(g.tests ?? []).length}`);
  console.log(`languages ${Object.entries(byLang).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k}:${v}`).join(" ")}`);
  if (noSym.length) console.log(`no symbols  ${noSym.length} (no structure extracted → keyword hits only): ${noSym.slice(0, 5).map((e) => e.p).join(" ")}`);
  console.log(`verdict   ${changed + removed > live.length * 0.3 ? "too stale → build --full" : "usable"}`);
  return changed + removed;
}

function loadAliasFile() {
  return safeParse(readIf(path.join(idxDir, F_ALIAS)))?.aliases ?? {};
}

function mapAdd(need, file, note = "") {
  ensureScaffold();
  const p = path.join(idxDir, F_MAP);
  const row = `| ${need} | \`${file.replace(/`/g, "")}\` | ${note} |`;
  let text = readIf(p);
  if (!text.includes("| 需求（人话） |")) text = text.replace(/\n*$/, "\n") + "\n| 需求（人话） | 主要文件 | 说明 |\n|---|---|---|\n";
  // One row per request: teaching the same request again means "changed my mind", not "one more row"
  const lines = text.split("\n").filter((l) => !l.startsWith(`| ${need} |`));
  const tail = lines.join("\n").replace(/\n+$/, "\n");
  fs.writeFileSync(p, tail + row + "\n");
  console.log(`Recorded a map row: ${need} → ${file}`);
}

function aliasAdd(zh, en) {
  ensureScaffold();
  const p = path.join(idxDir, F_ALIAS);
  const data = safeParse(readIf(p)) ?? { aliases: {} };
  data.aliases = data.aliases ?? {};
  data.aliases[zh] = [...new Set([...(data.aliases[zh] ?? []), ...String(en).split(/[,、\s]+/).filter(Boolean)])];
  writeJson(p, data);
  console.log(`Recorded alias: ${zh} → ${data.aliases[zh].join(", ")}`);
}


// ---------------------------------------------------------------- Closed loop: usage log / teach / hook / stats

const noUsage = flags.has("--no-usage") || process.env.CODEINDEX_NO_USAGE === "1";

/** One line per find (not committed): q / duration / top hits / whether a map hit. Answers "which lines should be taught". */
function logUsage(rec) {
  if (noUsage) return;
  try {
    const p = path.join(idxDir, F_USAGE);
    let size = 0;
    try { size = fs.statSync(p).size; } catch { /* first run */ }
    if (size > 512 * 1024) {
      const keep = readIf(p).split("\n").filter(Boolean).slice(-300);
      fs.writeFileSync(p, keep.join("\n") + "\n");
    }
    fs.appendFileSync(p, JSON.stringify(rec) + "\n");
  } catch { /* failing to log must not break a query */ }
}

function readUsage() {
  return readIf(path.join(idxDir, F_USAGE)).split("\n").filter(Boolean).map(safeParse).filter(Boolean);
}

/** map-add + immediate re-rank: one command does "teach → verify", the only entry point that makes this index sharper. */
function teach(need, file, note = "") {
  ensureScaffold();
  const tgt = file.replace(/:\d+(?:-\d+)?$/, "").replace(/^\.\//, "");
  const files = loadFiles();
  if (files && !files.files.some((e) => e && (e.p === tgt || e.p.endsWith("/" + tgt)))) {
    console.log(`Not written: ${tgt} is not in the index (wrong path? use a path from find's output; no index yet? run init)`);
    return 2;
  }
  mapAdd(need, file, note);
  const res = find(need, { log: false });
  const rank = res.top.findIndex((r) => r.p === tgt || r.p.endsWith("/" + tgt)) + 1;
  logUsage({ t: now(), q: need, ms: res.ms, top: res.top.map((r) => r.p), teach: tgt, mapped: true });
  if (rank === 1) console.log(`Re-ranked: #1 ${res.top[0].p}:${res.top[0].at} · ${res.ms}ms — the same question hits directly next time`);
  else if (rank > 1) console.log(`Re-ranked: #${rank} (${res.ms}ms) — now in the top ${rank}; phrasing closer to the code's words will hold more reliably`);
  else console.log(`Re-ranked: still not a candidate (${res.ms}ms) — this question is too far from that file's words: add an alias-add or rephrase and teach again`);
  return 0;
}

const HOOK_BEGIN = "<!-- code-index:begin";
const HOOK_END = "<!-- code-index:end -->";

function hookBlock() {
  const me = path.resolve(process.argv[1]);
  return [
    `${HOOK_BEGIN} — generated by code-index; rerun hook to refresh, do not edit by hand -->`,
    "## Check the code index before searching (don't grep the whole repo first)",
    "",
    "This directory has a machine index under `.codeindex/`. Locating a feature takes three steps (≈1s, including reading code):",
    "",
    "```bash",
    `node ${me} brief --root . --q "<your question>"      # 1. digest: directory clusters / top identifiers / confirmed answers`,
    `node ${me} plan  --root . --q "<your question>" \\   # 2. run several probes at once (--ctx brings the context)`,
    `  --p sym:"<guessed identifier>" --p path:"<directory>" --p word:"<plain words>" --ctx 3`,
    `node ${me} teach "<how you asked>" <file>[:line] "note"  # 3. wrong answer? teach one line — 1-step hit next time`,
    `node ${me} explain <symbol|file> --root .             # definition + who uses it + recent commits`,
    `node ${me} impact <file|symbol> --root .              # which files changing this affects / which tests to run first`,
    "```",
    "",
    "Probes: `pin` file:line · `sym` identifier · `ident` literal · `regex` regex · `path` directory · `word` plain words/Chinese · `route` endpoint.",
    "Rules: (1) start locating with brief/plan, and on a hit stop to read those lines instead of grepping the whole repo; (2) the index follows changes on its own (incremental sync before each query), no manual sync; (3) on a miss or wrong answer teach one line (writes `.codeindex/map.md`, committed with the repo, sharper with use); (4) at most 5 tool calls per lookup (1 brief + ≤3 plan + 1 read), otherwise switch probe kinds or narrow with --in; (5) deleting `.codeindex/` is lossless.",
    HOOK_END,
  ].join("\n");
}

function writeHook(rel) {
  const p = path.join(root, rel);
  const body = hookBlock();
  let text = readIf(p);
  if (text.includes(HOOK_BEGIN)) text = text.replace(/<!-- code-index:begin[\s\S]*?<!-- code-index:end -->/, body);
  else if (text) text = text.replace(/\n*$/, "\n\n") + body + "\n";
  else text = `# ${path.basename(root)} — Agent notes\n\n${body}\n`;
  if (readIf(p) !== text) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return { file: rel, changed: true };
  }
  return { file: rel, changed: false };
}

/** Write the "check the index first" rule into files any Agent in the project will read (idempotent, only touches the marker block). */
function hook() {
  const explicit = flag("--file", "");
  const known = ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md", "CONTRIBUTING.md"];
  const targets = explicit ? [explicit] : known.filter((f) => fs.existsSync(path.join(root, f)));
  const list = targets.length ? targets : ["AGENTS.md"];
  if (flags.has("--check")) {
    const missing = list.filter((f) => !readIf(path.join(root, f)).includes(HOOK_BEGIN));
    if (missing.length) { console.error(`Index rule not installed: ${missing.join(", ")}`); process.exit(1); }
    console.log(`Installed: ${list.join(", ")}`);
    return;
  }
  for (const f of list) {
    const r = writeHook(f);
    console.log(`${r.changed ? "written" : "up to date"}: ${r.file}`);
  }
}

function stats() {
  const stale = doctor();
  const rows = readUsage();
  const mapRows = loadMapRows();
  const covered = (q) => mapRows.some((r) => r.keys.some((k) => norm(q).includes(norm(k))));
  const byQ = new Map();
  for (const r of rows) {
    if (!r.q || r.teach) continue;
    const a = byQ.get(r.q) ?? { n: 0, miss: 0, mapped: 0, top: [] };
    a.n += 1;
    if (!r.top?.length) a.miss += 1;
    if (r.mapped) a.mapped += 1;
    a.top = r.top ?? a.top;
    byQ.set(r.q, a);
  }
  const asked = [...byQ.entries()];
  const avg = rows.length ? Math.round(rows.reduce((s, r) => s + (r.ms ?? 0), 0) / rows.length) : 0;
  console.log("");
  console.log(`usage     ${rows.length} queries (plan ${rows.filter((r) => r.plan).length}) · empty results ${rows.filter((r) => !r.top?.length).length} · avg ${avg}ms · taught ${rows.filter((r) => r.teach).length} lines`);
  if (!asked.length) { console.log(`advice    no usage records yet: run find a few times; this will list "asked repeatedly, still missing" and "which lines to teach"`); return stale; }
  const unfixed = asked.filter(([q, a]) => a.miss > 0 && a.miss === a.n && !covered(q)).sort((a, b) => b[1].n - a[1].n);
  const hot = asked.filter(([q, a]) => a.n >= 2 && !covered(q) && !unfixed.some(([x]) => x === q)).sort((a, b) => b[1].n - a[1].n);
  if (unfixed.length) {
    console.log(`still missing    ${unfixed.length} queries (${unfixed.reduce((s, [, a]) => s + a.n, 0)} asks with no answer — teach these first)`);
    for (const [q, a] of unfixed.slice(0, 5)) console.log(`          ${a.n}× ${q}`);
  }
  if (hot.length) {
    console.log(`worth teaching   ${hot.length} queries asked ≥2 times and still relying on live search (one taught line makes them solid)`);
    for (const [q, a] of hot.slice(0, 5)) console.log(`          ${a.n}× ${q}   → current top1: ${a.top[0] ?? "(empty)"}`);
  }
  if (!unfixed.length && !hot.length) console.log(`advice    the common questions are all on the map; keep teaching`);
  return stale;
}

// ---------------------------------------------------------------- Main


if (cmd === "help" || flags.has("--help")) {
  console.log(readIf(process.argv[1]).split("*/")[0].replace(/^#!.*\n/, "").replace(/^\/\*\*?/, "").replace(/^ \* ?/gm, ""));
} else if (cmd === "init" || cmd === "build") {
  ensureScaffold();
  const r = sync({ full: flags.has("--full") || flags.has("--force") || cmd === "init" });
  if (!fs.existsSync(path.join(idxDir, F_FILES))) process.exit(1);
  if (!flags.has("--no-hook")) {
    for (const f of ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"].filter((x) => fs.existsSync(path.join(root, x)) || x === "AGENTS.md")) {
      const w = writeHook(f);
      if (w.changed) console.log(`Wrote the "check the index first" rule into ${w.file} (Agents will read it on their own; --no-hook disables)`);
    }
  }
  console.log(`Ready: node ${path.basename(process.argv[1])} find "<one-line request>"  ·  index at ${path.join(root, DIR)}`);
} else if (cmd === "sync") {
  lastSync = sync({});
} else if (cmd === "find" || cmd === "search") {
  const q = positional.join(" ").trim();
  if (!q) { console.error('Usage: find "<one-line request>" [--root DIR] [--limit 6] [--in PATH]'); process.exit(64); }
  const res = find(q);
  if (asJson) console.log(JSON.stringify({ ...res, top: res.top.map((r) => ({ p: r.p, at: r.at, sym: r.sym, score: r.score, why: r.why, lines: r.lines })) }, null, 2));
  else showFind(res);
  process.exit(res.top.length ? 0 : 2);
} else if (cmd === "brief") {
  brief();
} else if (cmd === "plan") {
  const res = runPlan(loadPlan());
  if (asJson) console.log(JSON.stringify({ ...res, top: res.top.map((r) => ({ p: r.p, at: r.at, sym: r.sym, score: r.score, probe: r.probe, lines: r.lines, ctx: r.ctx })) }, null, 2));
  else showPlan(res);
  process.exit(res.top.length ? 0 : 2);
} else if (cmd === "explain") {
  explain(positional.join(" ").trim());
} else if (cmd === "impact") {
  impact(positional.join(" ").trim());
} else if (cmd === "routes") {
  routes(positional.join(" ").trim());
} else if (cmd === "stats") {
  stats();
} else if (cmd === "doctor" || cmd === "check") {
  const stale = doctor();
  // check is for CI / git hooks: exit 1 when the index lags behind the working tree
  if (cmd === "check" && stale > 0) { console.error(`Index stale: ${stale} files not synced (node code-index.mjs sync)`); process.exit(1); }
} else if (cmd === "probe") {
  const [rel, lineArg] = positional;
  if (!rel) { console.error('Usage: probe <relative path> [line]   # show the tokens and weights a chunk actually indexed'); process.exit(64); }
  const files = loadFiles();
  const meta = collect().find((m) => m.p === rel || m.p.endsWith("/" + rel));
  if (!meta) { console.error("File is not in the index: " + rel); process.exit(2); }
  const entry = analyze(meta.p, readIf(path.join(root, meta.p)), meta, loadGraph().locale ?? {});
  const at = Number(lineArg ?? 0);
  console.log(`${entry.p}  ${entry.loc} lines · ${entry.chunks.length} chunks · symbols ${entry.syms.map((x) => x[0]).slice(0, 8).join(" ")}`);
  entry.chunks.forEach((c, ci) => {
    if (at && !(c.s <= at && at <= c.e)) return;
    const bag = entry.toks[ci] ?? new Map();
    const top = [...bag.entries()].sort((a, b) => b[1] - a[1]);
    console.log(`[${ci}] ${c.name || "(unnamed)"} ${c.s}-${c.e} · ${bag.size} tokens`);
    if (!at) return;
    console.log("  " + top.slice(0, 40).map(([t, w]) => `${t}:${w}`).join("  "));
  });
} else if (cmd === "map-add") {
  const [need, file, note] = positional;
  if (!need || !file) { console.error('Usage: map-add "<request phrase>" "<relative path>[:line]" ["note"]'); process.exit(64); }
  mapAdd(need, file, note ?? "");
} else if (cmd === "teach") {
  const [need, file, note] = positional;
  if (!need || !file) { console.error('Usage: teach "<how you asked>" "<relative path>[:line]" ["note"]'); process.exit(64); }
  const rc = teach(need, file, note ?? "");
  if (rc) process.exit(rc);
} else if (cmd === "hook") {
  hook();
} else if (cmd === "alias-add") {
  const [zh, en] = positional;
  if (!zh || !en) { console.error('Usage: alias-add "<term>" "en1,en2"'); process.exit(64); }
  aliasAdd(zh, en);
} else {
  console.error(`Unknown command: ${cmd}`);
  process.exit(64);
}
