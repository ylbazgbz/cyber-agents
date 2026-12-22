import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildOpenCodeConnectionConfig, OpenCodeRuntimeAdapter } from "../engine/runtime/adapters/opencode.js";
import { connectionProviderId } from "../engine/runtime/model-catalog.js";
import type { ModelConnection } from "../engine/model-connections/types.js";

const CONNECTION = { id: "conn-1", name: "Local", baseUrl: "http://127.0.0.1:9/v1", apiKey: "k", createdAt: "", updatedAt: "" } as ModelConnection;
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

/** Stub the OpenAI-compatible discovery call so the config builder sees one model. */
function stubDiscovery(): void {
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: [{ id: "m1", name: "M1" }] }), { status: 200 })) as typeof fetch;
}

function providerEntry(config: Record<string, unknown>): Record<string, { models: Record<string, { options?: unknown; reasoning?: boolean }> }> {
  return config.provider as Record<string, { models: Record<string, { options?: unknown; reasoning?: boolean }> }>;
}

describe("buildOpenCodeConnectionConfig", () => {
  it("passes the mapped reasoning effort through the model's provider options", async () => {
    stubDiscovery();
    const { config } = await buildOpenCodeConnectionConfig([CONNECTION], undefined, "/tmp/agent", "max");

    const model = providerEntry(config)[connectionProviderId(CONNECTION)].models.m1;
    // OpenCode tops out at `max`, so the platform's `max` maps straight through.
    expect(model.options).toEqual({ reasoningEffort: "max" });
    // Without this OpenCode resolves the model as non-reasoning and drops the effort.
    expect(model.reasoning).toBe(true);
  });

  it("omits the option when no effort is chosen, so the model default stands", async () => {
    stubDiscovery();
    const { config } = await buildOpenCodeConnectionConfig([CONNECTION], undefined, "/tmp/agent");

    const model = providerEntry(config)[connectionProviderId(CONNECTION)].models.m1;
    expect(model.options).toBeUndefined();
    expect(model.reasoning).toBeUndefined();
  });
});

describe("OpenCodeRuntimeAdapter", () => {
  it("loads agent.md as a workspace instruction", async () => {
    const { config } = await buildOpenCodeConnectionConfig([], undefined, "/tmp/agent");
    expect(config.instructions).toEqual(["agent.md"]);
  });

  it("exposes the configured capabilities", () => {
    const adapter = new OpenCodeRuntimeAdapter({ command: "opencode-test", sessionsRoot: "/tmp/runtime-tests" });
    expect(adapter.name).toBe("opencode");
    expect(adapter.capabilities()).toEqual(expect.objectContaining({
      shell: true,
      filesystem: true,
      web: true,
      mcp: true,
      sessionResume: true,
      streaming: true,
      cancel: true,
    }));
  });

  it("reports false when OpenCode is unavailable", async () => {
    const adapter = new OpenCodeRuntimeAdapter({ command: "definitely-not-installed-opencode", sessionsRoot: "/tmp/runtime-tests" });
    await expect(adapter.healthCheck()).resolves.toBe(false);
  });

  it("rejects createSession when the server binary is missing instead of crashing the process", async () => {
    const adapter = new OpenCodeRuntimeAdapter({ command: "/nonexistent/opencode-binary", sessionsRoot: "/tmp/runtime-tests" });
    await expect(adapter.createSession({ agentPath: process.cwd(), agentRevision: "r", connections: [] })).rejects.toThrow();
  });

  /**
   * 运行时目录每 30 秒重建一次，而这两个探测**每次都要起一个进程**（实测单次 100–170% CPU）。
   * 缓存加回来才有意义：第二次问必须不再 spawn，否则 CPU 尖峰照旧。用假 opencode 记调用次数来钉住。
   */
  it("asks the CLI once, then serves health and models from cache", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "opencode-probe-cache-"));
    const log = path.join(root, "calls.log");
    const binary = path.join(root, "opencode");
    await writeFile(binary, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${log}"\ncase "$1" in models) printf 'conn/model-a\\nconn/model-b\\n' ;; *) printf '1.0.0\\n' ;; esac\n`, "utf8");
    await chmod(binary, 0o755);
    try {
      const adapter = new OpenCodeRuntimeAdapter({ command: binary, sessionsRoot: path.join(root, "sessions") });
      await expect(adapter.healthCheck()).resolves.toBe(true);
      const first = await adapter.listModels([]);
      expect(first.map((model) => model.id)).toEqual(expect.arrayContaining(["conn/model-a", "conn/model-b"]));
      await expect(adapter.healthCheck()).resolves.toBe(true);
      const second = await adapter.listModels([]);
      expect(second).toEqual(first);
      const calls = (await readFile(log, "utf8")).trim().split("\n");
      // 两次 healthCheck + 两次 listModels → 只允许各一次真的子进程调用。
      expect(calls.filter((line) => line === "--version")).toHaveLength(1);
      expect(calls.filter((line) => line === "models")).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
