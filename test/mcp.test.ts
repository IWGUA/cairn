import { describe, expect, test } from "bun:test";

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
      expect(tools.tools.find((tool) => tool.name === "verdict")?.inputSchema?.properties).toHaveProperty("reopen");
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
