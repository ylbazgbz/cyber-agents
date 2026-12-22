import { describe, expect, it } from "vitest";

import { piToolsForPreset } from "../engine/runtime/permissions.js";
import {
  PLATFORM_TOOLS,
  READ_ONLY_PRESET_TOOLS,
  READ_ONLY_TOOLS,
  SDK_BASE_TOOLS,
  TOOL_POOL_EXEMPT,
  toolsForPreset,
} from "../engine/runtime/tool-catalog.js";
import { READ_ONLY_TOOLS as POOL_READ_ONLY, TOOL_POOL_EXEMPT as POOL_EXEMPT } from "../engine/runtime/tool-pool.js";

/**
 * 这些用例钉住的是「名单只有一处」这件事本身——起因是两份名单各写各的，漏列会静默生效：
 * `["+codemode"]` 把基础工具全弄丢、`subagent` 被新名单挤掉、`tool_search` 在只读泳道却不在 allowlist。
 */
describe("tool catalog: 单一来源", () => {
  it("tool-pool 转出的就是目录里那两张表（同一个集合，不是复制）", () => {
    expect(POOL_READ_ONLY).toBe(READ_ONLY_TOOLS);
    expect(POOL_EXEMPT).toBe(TOOL_POOL_EXEMPT);
  });

  it("permissions.piToolsForPreset 与目录的 toolsForPreset 完全一致", () => {
    for (const preset of ["read-only", "workspace-write", "danger-full-access"] as const) {
      for (const powershell of [false, true]) {
        expect(piToolsForPreset(preset, { powershell })).toEqual(toolsForPreset(preset, { powershell }));
      }
    }
  });
});

describe("tool catalog: 名单不能漏", () => {
  it("完整权限下 SDK 基础工具、codemode 与全部平台工具都在激活名单里", () => {
    const active = toolsForPreset("danger-full-access");
    for (const name of [...SDK_BASE_TOOLS, "codemode", ...PLATFORM_TOOLS]) {
      expect(active, `${name} 被 allowlist 漏掉了就等于静默关掉它`).toContain(name);
    }
  });

  it("只读 preset 只给读类工具，且不含任何写工具或能间接拉起任意工具的东西", () => {
    const active = toolsForPreset("read-only");
    expect(new Set(active)).toEqual(new Set(READ_ONLY_PRESET_TOOLS));
    for (const forbidden of ["bash", "powershell", "edit", "write", "codemode", "subagent"]) {
      expect(active).not.toContain(forbidden);
    }
  });

  it("激活名单里的每个工具都有明确归类：只读、豁免或写泳道", () => {
    const active = [toolsForPreset("danger-full-access"), toolsForPreset("workspace-write")].flat();
    const classified = new Set([...READ_ONLY_TOOLS, ...TOOL_POOL_EXEMPT, ...SDK_BASE_TOOLS, ...PLATFORM_TOOLS, "codemode"]);
    for (const name of active) {
      expect(classified, `${name} 既不在只读也不在豁免也不在写基础集里，新工具要同时登记归类`).toContain(name);
    }
  });

  it("没有 bash 的机器上用 powershell 顶上，且不残留 bash", () => {
    const active = toolsForPreset("danger-full-access", { powershell: true });
    expect(active).toContain("powershell");
    expect(active).not.toContain("bash");
  });

  it("MCP 条目必须是能命中真实工具名的模式，不是服务器裸名", () => {
    // 2026-12-13 实坑：裸名 "webcli" 匹配不到 `mcp__webcli__web_search`，direct 曝光的工具被静默关掉。
    // pi 的匹配语义（createToolNameMatcher）：条目是精确名或 `*` 模式；这里用同构的 glob 钉住语义。
    const matches = (pattern: string, name: string): boolean =>
      new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(name);
    const active = toolsForPreset("danger-full-access");
    const mcpEntries = active.filter((name) => name.startsWith("mcp__"));
    expect(mcpEntries.length, "allowlist 里要有 MCP 模式条目，否则 web_search 被静默关掉").toBeGreaterThan(0);
    for (const realName of ["mcp__webcli__web_search", "mcp__webcli__web_read", "mcp__webcli__web_sites"]) {
      expect(mcpEntries.some((pattern) => matches(pattern, realName)), `没有 MCP 模式命中 ${realName}`).toBe(true);
    }
    // 必须盖全命名空间：pi 见到 `mcp__` 开头的条目就切换成严格过滤，窄模式会把其他 server 踢出注册表。
    for (const pattern of mcpEntries) expect(pattern, "窄模式会严格过滤掉其他 MCP server 的工具").toBe("mcp__*");
    expect(active, "裸服务器名匹配不到任何工具，不要再写回来").not.toContain("webcli");
  });
});
