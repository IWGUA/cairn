import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { Store } from "../src/store.ts";
import { CLI, copyFixture, tempDir } from "./helpers.ts";

interface RpcResponse {
  jsonrpc: string;
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function runMcpAsync(root: string, requests: unknown[]): Promise<{ code: number; responses: RpcResponse[]; stderr: string }> {
  const proc = Bun.spawn({
    cmd: [process.execPath, CLI, "--root", root, "mcp"],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.write(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
  proc.stdin.end();
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return {
    code,
    responses: stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as RpcResponse),
    stderr,
  };
}

describe("mcp", () => {
  test("initialize / tools/list / brief / check 冒烟", async () => {
    const fixture = copyFixture();
    try {
      const result = await runMcpAsync(fixture.root, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "brief", arguments: { limit: 2 } },
        },
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "check", arguments: { query: "换编译器" } },
        },
      ]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.responses).toHaveLength(4);
      const initialize = result.responses[0]!.result as { serverInfo: { name: string }; protocolVersion: string };
      expect(initialize.serverInfo.name).toBe("cairn");
      expect(initialize.protocolVersion).toBe("2024-11-05");
      const tools = result.responses[1]!.result as {
        tools: Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>;
      };
      expect(tools.tools.map((tool) => tool.name)).toEqual(["check", "log", "verdict", "frontier", "why", "brief"]);
      expect(tools.tools.find((tool) => tool.name === "log")?.inputSchema?.properties).toHaveProperty("reopen");
      expect(tools.tools.find((tool) => tool.name === "log")?.inputSchema?.properties).toHaveProperty("bead");
      expect(tools.tools.find((tool) => tool.name === "log")?.inputSchema?.properties).toHaveProperty("replicates");
      expect(tools.tools.find((tool) => tool.name === "verdict")?.inputSchema?.properties).toHaveProperty("reopen");
      expect(tools.tools.find((tool) => tool.name === "verdict")?.inputSchema?.properties).toHaveProperty("bead");
      const brief = result.responses[2]!.result as { structuredContent: { command: string; graph: { nodes: number } } };
      expect(brief.structuredContent.command).toBe("brief");
      expect(brief.structuredContent.graph.nodes).toBe(49);
      const check = result.responses[3]!.result as { structuredContent: { command: string; exitCode: number }; isError?: boolean };
      expect(check.structuredContent.command).toBe("check");
      expect(check.structuredContent.exitCode).toBe(3);
      expect(check.isError).toBeUndefined();
    } finally {
      fixture.cleanup();
    }
  });

  test("log 工具写入节点，未知工具返回 JSON-RPC 错误", async () => {
    const fixture = copyFixture();
    try {
      const result = await runMcpAsync(fixture.root, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "log",
            arguments: { title: "MCP 记录", verdict: "open", evidence: "runs://mcp/test.json", id: "exp-mcp-test" },
          },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "nope", arguments: {} },
        },
      ]);
      expect(result.code, result.stderr).toBe(0);
      const logged = result.responses[0]!.result as { structuredContent: { command: string; node: { id: string } } };
      expect(logged.structuredContent.command).toBe("log");
      expect(logged.structuredContent.node.id).toBe("exp-mcp-test");
      expect(result.responses[1]!.error?.code).toBe(-32602);
    } finally {
      fixture.cleanup();
    }
  });

  test("tool root 不能指向另一个项目", async () => {
    const pinned = copyFixture();
    const other = copyFixture();
    try {
      const result = await runMcpAsync(pinned.root, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "brief", arguments: { root: other.root } },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "brief", arguments: { root: pinned.root, limit: 1 } },
        },
      ]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.responses[0]!.error?.code).toBe(-32602);
      expect(result.responses[0]!.error?.message).toContain("pinned");
      const brief = result.responses[1]!.result as { structuredContent: { graph: { nodes: number } } };
      expect(brief.structuredContent.graph.nodes).toBe(49);
    } finally {
      pinned.cleanup();
      other.cleanup();
    }
  });

  test("同一项目的尾斜杠和 .. 路径仍算钉住的根", async () => {
    const fixture = copyFixture();
    try {
      const result = await runMcpAsync(fixture.root, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "brief", arguments: { root: `${fixture.root}/`, limit: 1 } },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "brief", arguments: { root: `${fixture.root}/nodes/..`, limit: 1 } },
        },
      ]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.responses[0]!.error).toBeUndefined();
      expect(result.responses[1]!.error).toBeUndefined();
    } finally {
      fixture.cleanup();
    }
  });

  test("log 的 bead 写入实验 frontmatter，且不进 evidence", async () => {
    const fixture = copyFixture();
    try {
      const before = Store.open(fixture.root).nodes.size;
      const result = await runMcpAsync(fixture.root, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "log",
            arguments: {
              title: "MCP bead",
              id: "exp-mcp-bead",
              bead: "bd-a1b2",
              evidence: "runs://mcp/bead",
            },
          },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "log",
            arguments: { title: "MCP 层级 bead", id: "exp-mcp-bead-dotted", bead: "  bd-a3f8.1  " },
          },
        },
      ]);
      expect(result.code, result.stderr).toBe(0);

      const logged = result.responses[0]!.result as {
        isError?: boolean;
        structuredContent: { command: string; node: { id: string; bead: string; evidence: string[] } };
      };
      expect(logged.isError).toBeUndefined();
      expect(logged.structuredContent.command).toBe("log");
      expect(logged.structuredContent.node.id).toBe("exp-mcp-bead");
      expect(logged.structuredContent.node.bead).toBe("bd-a1b2");
      expect(logged.structuredContent.node.evidence).toEqual(["runs://mcp/bead"]);

      const dotted = result.responses[1]!.result as {
        isError?: boolean;
        structuredContent: { node: { bead: string } };
      };
      expect(dotted.isError).toBeUndefined();
      expect(dotted.structuredContent.node.bead).toBe("bd-a3f8.1");

      const store = Store.open(fixture.root);
      expect(store.nodes.size).toBe(before + 2);
      const node = store.nodes.get("exp-mcp-bead");
      expect(node?.kind).toBe("experiment");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.bead).toBe("bd-a1b2");
      expect(node.evidence).toEqual(["runs://mcp/bead"]);
      expect(node.extra.bead).toBeUndefined();
      const text = readFileSync(node.file!, "utf8");
      expect(text).toContain("\nbead: bd-a1b2\n");
      expect(text.split("\nbead:")[0]).not.toContain("bd-a1b2");
    } finally {
      fixture.cleanup();
    }
  });

  test("非法 bead 在工具结果里报错，且不建节点", async () => {
    const fixture = copyFixture();
    try {
      const before = Store.open(fixture.root).nodes.size;
      const result = await runMcpAsync(fixture.root, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "log",
            arguments: { title: "坏 bead", id: "exp-mcp-bad-bead", bead: "bad bead!", hits: "new:不该出现的卡点" },
          },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "log",
            arguments: { title: "非字符串 bead", id: "exp-mcp-bead-type", bead: 1 },
          },
        },
      ]);
      expect(result.code, result.stderr).toBe(0);

      const nope = result.responses[0]!.result as {
        isError?: boolean;
        structuredContent: { ok: boolean; error?: { code: string; message: string } };
      };
      expect(nope.isError).toBe(true);
      expect(nope.structuredContent.ok).toBe(false);
      expect(nope.structuredContent.error?.code).toBe("bad-bead");
      expect(nope.structuredContent.error?.message).toContain("不合法");

      const typed = result.responses[1]!.result as {
        isError?: boolean;
        structuredContent: { ok: boolean; error?: { code: string; message: string } };
      };
      expect(typed.isError).toBe(true);
      expect(typed.structuredContent.ok).toBe(false);
      expect(typed.structuredContent.error?.code).toBe("bad-bead");
      expect(typed.structuredContent.error?.message).toContain("字符串");

      const store = Store.open(fixture.root);
      expect(store.nodes.size).toBe(before);
      expect(store.nodes.has("exp-mcp-bad-bead")).toBe(false);
      expect(store.nodes.has("exp-mcp-bead-type")).toBe(false);
      expect([...store.nodes.values()].some((node) => node.title === "坏 bead")).toBe(false);
      expect([...store.nodes.values()].some((node) => node.title === "不该出现的卡点")).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  test("verdict 的 bead 写入实验 frontmatter；非法 id 不改实验", async () => {
    const fixture = copyFixture();
    const file = join(fixture.root, ".cairn/nodes/exp-261206-06.md");
    try {
      const before = readFileSync(file, "utf8");
      const beforeCount = Store.open(fixture.root).nodes.size;
      const rejected = await runMcpAsync(fixture.root, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "verdict",
            arguments: { id: "exp-261206-06", verdict: "support", bead: "bad bead!", hits: "new:不该出现的卡点" },
          },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "verdict",
            arguments: { id: "exp-261206-06", verdict: "support", bead: 1 },
          },
        },
      ]);
      expect(rejected.code, rejected.stderr).toBe(0);
      const nope = rejected.responses[0]!.result as {
        isError?: boolean;
        structuredContent: { ok: boolean; error?: { code: string; message: string } };
      };
      expect(nope.isError).toBe(true);
      expect(nope.structuredContent.ok).toBe(false);
      expect(nope.structuredContent.error?.code).toBe("bad-bead");
      expect(nope.structuredContent.error?.message).toContain("不合法");
      const typed = rejected.responses[1]!.result as {
        isError?: boolean;
        structuredContent: { ok: boolean; error?: { code: string; message: string } };
      };
      expect(typed.isError).toBe(true);
      expect(typed.structuredContent.error?.code).toBe("bad-bead");
      expect(readFileSync(file, "utf8")).toBe(before);
      const untouched = Store.open(fixture.root);
      expect(untouched.nodes.size).toBe(beforeCount);
      const stillOpen = untouched.nodes.get("exp-261206-06");
      if (stillOpen?.kind !== "experiment") throw new Error("unexpected");
      expect(stillOpen.verdict).toBe("open");
      expect(stillOpen.bead).toBe("");
      expect([...untouched.nodes.values()].some((node) => node.title === "不该出现的卡点")).toBe(false);

      const accepted = await runMcpAsync(fixture.root, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "verdict",
            arguments: { id: "exp-261206-06", verdict: "support", bead: "bd-a1b2" },
          },
        },
      ]);
      expect(accepted.code, accepted.stderr).toBe(0);
      const logged = accepted.responses[0]!.result as {
        isError?: boolean;
        structuredContent: { command: string; node: { bead: string; evidence: string[]; verdict: string } };
      };
      expect(logged.isError).toBeUndefined();
      expect(logged.structuredContent.command).toBe("verdict");
      expect(logged.structuredContent.node.bead).toBe("bd-a1b2");
      expect(logged.structuredContent.node.verdict).toBe("support");
      expect(logged.structuredContent.node.evidence).not.toContain("bd-a1b2");

      const node = Store.open(fixture.root).nodes.get("exp-261206-06");
      if (node?.kind !== "experiment") throw new Error("unexpected");
      expect(node.bead).toBe("bd-a1b2");
      expect(node.verdict).toBe("support");
      expect(node.evidence).not.toContain("bd-a1b2");
      expect(node.extra.bead).toBeUndefined();
      const text = readFileSync(node.file!, "utf8");
      expect(text).toContain("\nbead: bd-a1b2\n");
      expect(text.split("\nbead:")[0]).not.toContain("bd-a1b2");
    } finally {
      fixture.cleanup();
    }
  });

  test("钉不住项目根时 MCP 启动即失败", async () => {
    const empty = tempDir("cairn-mcp-empty-");
    try {
      const result = await runMcpAsync(empty.root, [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      ]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("未钉住项目根");
      expect(result.responses).toEqual([]);
    } finally {
      empty.cleanup();
    }
  });
});
