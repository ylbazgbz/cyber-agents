import { describe, expect, it } from "vitest";
import { createDestructiveCommandGuardExtension, destructiveCommandReason } from "../engine/runtime/destructive-command-guard.js";
import { piToolsForPreset } from "../engine/runtime/permissions.js";

describe("破坏性命令闸门", () => {
  it("直接删除被拦下", () => {
    expect(destructiveCommandReason("rm -rf node_modules")).not.toBeNull();
    expect(destructiveCommandReason("rm file.txt")).not.toBeNull();
    expect(destructiveCommandReason("rmdir -p a/b")).not.toBeNull();
    expect(destructiveCommandReason("shred -u secret.key")).not.toBeNull();
  });

  it("命令链里的删除同样被拦（不能靠前置命令掩护）", () => {
    expect(destructiveCommandReason("cd /tmp && rm -rf x")).not.toBeNull();
    expect(destructiveCommandReason("ls; rm a.txt")).not.toBeNull();
    expect(destructiveCommandReason("sudo rm -rf /")).not.toBeNull();
    expect(destructiveCommandReason("env FOO=1 rm -rf build")).not.toBeNull();
  });

  it("不可逆的删库/格式化也被拦", () => {
    expect(destructiveCommandReason("mkfs.ext4 /dev/sdb1")).not.toBeNull();
    expect(destructiveCommandReason("dd if=/dev/zero of=/dev/sda")).not.toBeNull();
    expect(destructiveCommandReason('psql -c "DROP TABLE users"')).not.toBeNull();
    expect(destructiveCommandReason("git push --force origin main")).not.toBeNull();
    expect(destructiveCommandReason("git reset --hard HEAD~3")).not.toBeNull();
    expect(destructiveCommandReason("find . -name '*.log' -delete")).not.toBeNull();
  });

  it("藏在解释器参数里的删除也被拦（实测过的绕过路）", () => {
    // 2026-12-07 实测：`bash -c "rm -rf /"` 起初被放行——分段后命令位是 `bash`，
    // `rm` 藏在引号里。这条路一轮就能清空机器，必须递归判参数里的脚本。
    expect(destructiveCommandReason('bash -c "rm -rf /"')).not.toBeNull();
    expect(destructiveCommandReason('sh -lc "cd /tmp && rm -rf x"')).not.toBeNull();
    expect(destructiveCommandReason('zsh -c "rm a"')).not.toBeNull();
    // 脚本语言里的删目录 API。
    expect(destructiveCommandReason('python3 -c "import shutil;shutil.rmtree(1)"')).not.toBeNull();
    expect(destructiveCommandReason('node -e "require(fs).rmSync(1)"')).not.toBeNull();
    // 解释器跑普通脚本、普通命令不误伤。
    expect(destructiveCommandReason('bash -c "ls -la"')).toBeNull();
    expect(destructiveCommandReason("python3 script.py")).toBeNull();
    expect(destructiveCommandReason("node build.js")).toBeNull();
  });

  it("搜索与普通读取不被误伤", () => {
    // 关键：这三个里都含 "rm" 三个字母，但都不是执行删除。
    expect(destructiveCommandReason("rg \"rm -rf\" docs/")).toBeNull();
    expect(destructiveCommandReason("rg -n 'rm ' common/")).toBeNull();
    expect(destructiveCommandReason("ls rm.txt")).toBeNull();
    expect(destructiveCommandReason("cat README.md")).toBeNull();
    expect(destructiveCommandReason("git status")).toBeNull();
    // 路径里带 rm 目录名也不算。
    expect(destructiveCommandReason("node /home/x/rm-tool/index.js")).toBeNull();
    expect(destructiveCommandReason("git checkout -- src/")).toBeNull();
  });
});

describe("codemode 激活", () => {
  it("非只读会话拿到 codemode，且基础工具没被弄丢", () => {
    const tools = piToolsForPreset("danger-full-access");
    expect(tools).toContain("codemode");
    // `resolveDefaultTools` 对纯修饰符列表从空数组起步，写全名单才不会把 read/bash/edit/write 丢掉。
    for (const name of ["read", "bash", "edit", "write"]) expect(tools).toContain(name);
  });

  it("没有 bash 的机器用 powershell 顶上，codemode 仍在", () => {
    const tools = piToolsForPreset("workspace-write", { powershell: true });
    expect(tools).toContain("codemode");
    expect(tools).toContain("powershell");
    expect(tools).not.toContain("bash");
  });

  it("只读会话不给 codemode（它会成为绕过只读的入口）", () => {
    const tools = piToolsForPreset("read-only");
    expect(tools).not.toContain("codemode");
  });
});

/** 扩展层的判定：2026-12-08 起**不再拦截**（用户要求去掉硬性门禁）。 */
function mountGuard(workspace?: string) {
  const handlers = new Map<string, Array<(event: any) => any>>();
  const pi = { on: (name: string, handler: (event: any) => any) => { handlers.set(name, [...(handlers.get(name) ?? []), handler]); return () => {}; } };
  createDestructiveCommandGuardExtension(workspace ? { workspace } : {})(pi as never);
  return (command: string) => (handlers.get("tool_call") ?? []).map((handler) => handler({ toolName: "bash", input: { command } })).find(Boolean);
}

describe("扩展层不再拦截删除（2026-12-08 用户要求去掉硬性门禁）", () => {
  const guard = mountGuard("/home/u/agent");

  it("任何删除命令都不再被 block，且不注册 tool_call 钩子", () => {
    // 以前这里是「只放行 tmp/artifacts、其余一律拦」；现在平台不再代判删文件。
    expect(guard("rm -rf src")).toBeUndefined();
    expect(guard("rm -rf /")).toBeUndefined();
    expect(guard("rm -rf ~/Documents")).toBeUndefined();
    expect(guard("rm -rf tmp/x")).toBeUndefined();
    expect(guard('bash -c "rm -rf /"')).toBeUndefined();
    expect(guard("sudo rm -rf /")).toBeUndefined();
    expect(guard("git push --force origin main")).toBeUndefined();
  });

  it("识别能力仍在：危险命令字符串仍能被认出来（留给审计/提示层）", () => {
    // 不拦 ≠ 不知道。判定口径保留，将来做「只说一句」的提示层时不用重写。
    expect(destructiveCommandReason("rm -rf /")).not.toBeNull();
    expect(destructiveCommandReason("git reset --hard HEAD~3")).not.toBeNull();
    expect(destructiveCommandReason("ls -la")).toBeNull();
  });
});
