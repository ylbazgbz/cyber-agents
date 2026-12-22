import { describe, expect, it } from "vitest";
import { clampPermissionPreset, isPermissionPreset, PERMISSION_PRESETS, piToolsForPreset } from "../engine/runtime/permissions.js";

describe("permission presets", () => {
  it("is ordered from least to most access, which is what a ceiling needs", () => {
    expect(PERMISSION_PRESETS).toEqual(["read-only", "workspace-write", "danger-full-access"]);
  });

  it("recognises exactly the presets it lists", () => {
    for (const preset of PERMISSION_PRESETS) expect(isPermissionPreset(preset)).toBe(true);
    for (const other of ["root", "", "read-only ", undefined, null, 7, {}]) expect(isPermissionPreset(other)).toBe(false);
  });
});

describe("clampPermissionPreset", () => {
  it("honours a request that asks for no more than the ceiling", () => {
    expect(clampPermissionPreset("read-only", "read-only")).toBe("read-only");
    expect(clampPermissionPreset("read-only", "danger-full-access")).toBe("read-only");
    expect(clampPermissionPreset("workspace-write", "danger-full-access")).toBe("workspace-write");
    expect(clampPermissionPreset("danger-full-access", "danger-full-access")).toBe("danger-full-access");
  });

  it("falls back to the ceiling when a request asks for more", () => {
    expect(clampPermissionPreset("danger-full-access", "workspace-write")).toBe("workspace-write");
    expect(clampPermissionPreset("danger-full-access", "read-only")).toBe("read-only");
    expect(clampPermissionPreset("workspace-write", "read-only")).toBe("read-only");
  });
});

describe("piToolsForPreset", () => {
  it("restricts a read-only session to the non-mutating tools", () => {
    const tools = piToolsForPreset("read-only");
    expect(tools).toEqual(["parallel_probe", "read", "grep", "find", "ls"]);
    // The whole point of the preset: none of the tools that can change the workspace are active.
    for (const mutating of ["bash", "edit", "write"]) expect(tools).not.toContain(mutating);
  });

  it("writable presets get the SDK defaults plus codemode", () => {
    // 2026-12-07：由「返回 undefined = 用 SDK 默认集」改成显式列全名单——因为要额外开 `codemode`，
    // 而纯修饰符列表（`["+codemode"]`）会让 `resolveDefaultTools` 从空数组起步，把 read/bash/edit/write 弄丢。
    // 平台自有工具（subagent / parallel_probe / webcli 的 mcp__* 模式）也必须列全，否则会被静默关掉。
    const platform = ["mcp__*", "subagent", "update_plan"];
    for (const preset of ["workspace-write", "danger-full-access", undefined] as const) {
      expect(piToolsForPreset(preset)).toEqual(["parallel_probe", "read", "bash", "edit", "write", "codemode", ...platform]);
    }
  });

  it("swaps bash out for PowerShell when the machine has no bash", () => {
    // 没有 bash 的机器上，`bash` 工具每次调用都必然 `No bash shell found`——留着它只会让模型先撞一次墙。
    const platform = ["mcp__*", "subagent", "update_plan"];
    const expected = ["parallel_probe", "read", "powershell", "edit", "write", "codemode", ...platform];
    expect(piToolsForPreset("workspace-write", { powershell: true })).toEqual(expected);
    expect(piToolsForPreset("danger-full-access", { powershell: true })).toEqual(expected);
    expect(piToolsForPreset("workspace-write", { powershell: false })).toEqual(["parallel_probe", "read", "bash", "edit", "write", "codemode", ...platform]);
  });

  it("never hands a read-only session a shell that can write", () => {
    // PowerShell 能写盘，正是 read-only 要禁的事——不能因为"Windows 上没 bash"就破例。
    expect(piToolsForPreset("read-only", { powershell: true })).not.toContain("powershell");
    expect(piToolsForPreset("read-only", { powershell: true })).not.toContain("bash");
  });
});
